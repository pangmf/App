// 橘汁视频4K  Rex 模块
// 由 TVBox/AVBox Python spider（橘汁视频4K.py）移植。
//
// 协议要点（与原脚本一致）：
//   1) SAFECODE / SAFE 两把固定 AES 密钥由本地算法推导，无需联网；
//   2) 请求头 publicParams 里的 sig 用服务器二级 RSA 公钥签名（原脚本从 zone 接口取，
//      Rex 里改成本地内置 + 可手动覆盖）；
//   3) proto/v5 接口的请求体是 protobuf，字段 4 要求真实毫秒时间戳；
//      响应同样是 protobuf，用 base64Data 取回原始字节后本地解析。
//
// 传输说明：请求体是二进制 protobuf。Rex 会把字符串请求体按 UTF-8 重新编码，
// 非 ASCII 字节会被改写。这里的办法是让整段请求体本身成为**合法 UTF-8**：
// 唯一非 ASCII 的是时间戳 varint，于是在服务器允许的时间窗口内挑一个
// “varint 字节正好构成合法 UTF-8 序列”的时间戳，必要时调整 field1/field2
// 的切分点让所有长度前缀都是单字节 ASCII。发送时用 UTF-8 字符串承载，
// 运行时编码回原字节；同时保留原始字节串 / base64 两种模式做自适应兜底。

var WidgetMetadata = {
  id: "rex.spider.juzi4k",
  title: "橘汁视频4K",
  version: "1.0.0",
  requiredVersion: "0.0.7",
  description: "橘汁视频 4K 影视库：电影/剧集/动漫/综艺/短剧，含多线路解析播放",
  author: "Rex 模块转换",
  site: "https://gdsaj.hzhcbkj.cn",
  contentType: "video",
  detailCacheDuration: 300,
  globalParams: [
    { name: "rsaKey", title: "二级公钥（可选）", type: "input",
      description: "留空使用内置公钥；服务器换密钥后把 zone 接口返回的公钥粘进来",
      placeholders: [{ title: "留空即可", value: "" }] }
  ],
  modules: [
    { id: "movie", title: "电影", functionName: "loadMovie", params: [{ name: "page", title: "页码", type: "page" }] },
    { id: "tv", title: "剧集", functionName: "loadTv", params: [{ name: "page", title: "页码", type: "page" }] },
    { id: "anime", title: "动漫", functionName: "loadAnime", params: [{ name: "page", title: "页码", type: "page" }] },
    { id: "show", title: "综艺", functionName: "loadShow", params: [{ name: "page", title: "页码", type: "page" }] },
    { id: "short", title: "短剧", functionName: "loadShort", params: [{ name: "page", title: "页码", type: "page" }] },
    { id: "manhua", title: "漫剧", functionName: "loadManhua", params: [{ name: "page", title: "页码", type: "page" }] },
    { id: "resource", title: "播放线路", functionName: "loadResource", type: "stream", params: [] }
  ],
  search: { id: "search", title: "搜索", functionName: "search", params: [
    { name: "keyword", title: "关键词", type: "input", placeholders: [{ title: "片名", value: "仙逆" }] },
    { name: "page", title: "页码", type: "page" }
  ] }
};

/* ============================ 常量 ============================ */
var JZ_HOST = "https://gdsaj.hzhcbkj.cn";
var JZ_UA = "okhttp/3.12.1";
var JZ_PKG = "com.exxammpea.a1";
var JZ_VC = "3026";
var JZ_VNAME = "3.0.2.6";
var JZ_PUB1_B64 = "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCr8SzZhjYy+rsya1K09t8d2K50pWFoBkgUqMpKOiW+3IEVKd4eTdvg9RSOjQ82kypL6R9BnsmrS1V8s4PVDwjQbUtYhTPPC9Hz16qY7rpD6m0d2vr09/UpWQ5uOy9PR0QTrsioveZ+DIe9jc3C+zBCu/kZSY/R8stwJoiitki3gwIDAQAB";
var JZ_PUB2_B64 = "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCUkPmOD0LDjTcDZbhAEMD3r0oLO6ULdFAmekW9RsISj0SpHttVwSDehiYL4fBuqgRLpf8odkGfF4Fmyz/Z9IZxE4d6StO29+uYFGE1fJ1MWRt94C4lS2L/96/sUjbsOSzf5Uase+6FUD2DmFLrIhZyaZz7ZW3pYwEYtV1L71teywIDAQAB";
var JZ_SAFE_STR = "OC1A06E197EF10CF3F6058CA7A803B5E";
var JZ_PW_SAFE_STR = "11GK2we32144LO&hilUITB)FMd1khdaF";
var JZ_CERT_MD5 = "6457E81AF1F6D3BC229E33ED60F248A5";
var JZ_CERT_SHA1 = "8350E6AAEC7A4D8A174377892B4364CFA2066B85";
var JZ_PAGESIZE = 24;
var JZ_MODE_KEY = "juzi4k.bodyMode";
var JZ_UDID_KEY = "juzi4k.udid";

/* ============================ 字节 / 字符串 ============================ */
var JZ_B64C = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function jzB64e(u8) {
  var s = "", i;
  for (i = 0; i + 2 < u8.length; i += 3) {
    var n = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
    s += JZ_B64C[(n >> 18) & 63] + JZ_B64C[(n >> 12) & 63] + JZ_B64C[(n >> 6) & 63] + JZ_B64C[n & 63];
  }
  var rest = u8.length - i;
  if (rest === 1) {
    var a = u8[i] << 16;
    s += JZ_B64C[(a >> 18) & 63] + JZ_B64C[(a >> 12) & 63] + "==";
  } else if (rest === 2) {
    var b = (u8[i] << 16) | (u8[i + 1] << 8);
    s += JZ_B64C[(b >> 18) & 63] + JZ_B64C[(b >> 12) & 63] + JZ_B64C[(b >> 6) & 63] + "=";
  }
  return s;
}
function jzB64d(str) {
  var s = String(str || "").replace(/[^A-Za-z0-9+/=]/g, ""), out = [], buf = 0, bits = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (c === "=") break;
    var v = JZ_B64C.indexOf(c);
    if (v < 0) continue;
    buf = (buf << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 255); }
  }
  return new Uint8Array(out);
}
function jzB64Url(u8) {
  return jzB64e(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function jzB64UrlDecode(str) {
  var s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return jzB64d(s);
}
function jzUtf8e(str) {
  var out = [], i, c;
  str = String(str == null ? "" : str);
  for (i = 0; i < str.length; i++) {
    c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length &&
             str.charCodeAt(i + 1) >= 0xDC00 && str.charCodeAt(i + 1) <= 0xDFFF) {
      var cp = 0x10000 + ((c - 0xD800) << 10) + (str.charCodeAt(i + 1) - 0xDC00);
      out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      i++;
    } else out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}
function jzUtf8d(u8) {
  var out = "", i = 0, n = u8.length;
  while (i < n) {
    var b = u8[i++], c;
    if (b < 0x80) c = b;
    else if (b >= 0xC0 && b < 0xE0) c = ((b & 31) << 6) | (u8[i++] & 63);
    else if (b >= 0xE0 && b < 0xF0) c = ((b & 15) << 12) | ((u8[i++] & 63) << 6) | (u8[i++] & 63);
    else if (b >= 0xF0) {
      c = ((b & 7) << 18) | ((u8[i++] & 63) << 12) | ((u8[i++] & 63) << 6) | (u8[i++] & 63);
      c -= 0x10000;
      out += String.fromCharCode(0xD800 + (c >> 10), 0xDC00 + (c & 1023));
      continue;
    } else c = 0xFFFD;
    out += String.fromCharCode(c);
  }
  return out;
}
function jzBin(u8) {
  var s = "", i;
  for (i = 0; i < u8.length; i += 4096) {
    var chunk = "";
    for (var j = i; j < Math.min(i + 4096, u8.length); j++) chunk += String.fromCharCode(u8[j]);
    s += chunk;
  }
  return s;
}
function jzCat() {
  var total = 0, i, args = arguments;
  for (i = 0; i < args.length; i++) total += args[i].length;
  var out = new Uint8Array(total), at = 0;
  for (i = 0; i < args.length; i++) { out.set(args[i], at); at += args[i].length; }
  return out;
}
var JZ_RND_CH = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
function jzRnd(n) {
  // 与原脚本一致：n-1 个随机字母数字 + 一个 '='
  var s = "";
  for (var i = 0; i < n - 1; i++) s += JZ_RND_CH.charAt(Math.floor(Math.random() * JZ_RND_CH.length));
  return s + "=";
}
function jzMd5(str) {
  var bytes = jzUtf8e(str), len = bytes.length, words = [], i;
  for (i = 0; i < len; i++) words[i >> 2] = (words[i >> 2] || 0) | (bytes[i] << ((i % 4) * 8));
  words[len >> 2] = (words[len >> 2] || 0) | (0x80 << ((len % 4) * 8));
  var wordLen = (((len + 8) >> 6) + 1) * 16;
  for (i = 0; i < wordLen; i++) if (words[i] === undefined) words[i] = 0;
  words[(((len + 8) >> 6) * 16) + 14] = len * 8;
  var S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
           4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  var K = [], a0 = 0x67452301, b0 = 0xEFCDAB89, c0 = 0x98BADCFE, d0 = 0x10325476;
  for (i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  for (var block = 0; block < wordLen; block += 16) {
    var A = a0, B = b0, C = c0, D = d0;
    for (i = 0; i < 64; i++) {
      var F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + (words[block + g] | 0)) | 0;
      A = D; D = C; C = B;
      B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) | 0;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }
  var hex = "", vals = [a0, b0, c0, d0];
  for (i = 0; i < 4; i++) for (var j = 0; j < 4; j++) {
    var b = (vals[i] >> (j * 8)) & 255;
    hex += (b < 16 ? "0" : "") + b.toString(16);
  }
  return hex;
}
function jzStorageGet(key) {
  try {
    var v = Widget.storage.get(key);
    if (typeof v === "string" && v) return v;
  } catch (e) { /* ignore */ }
  return "";
}
function jzStorageSet(key, value) {
  try { Widget.storage.set(key, value); } catch (e) { /* ignore */ }
}

/* ============================ AES-ECB ============================ */
var JZ_SBOX = null, JZ_INV_SBOX = null;
function jzAesInit() {
  if (JZ_SBOX) return;
  var alog = new Array(256), log = new Array(256), x = 1, i;
  for (i = 0; i < 255; i++) {
    alog[i] = x; log[x] = i;
    var h = ((x << 1) ^ ((x & 0x80) ? 0x1B : 0)) & 0xFF;
    x = h ^ x;
  }
  var sb = new Array(256), inv = new Array(256);
  for (i = 0; i < 256; i++) {
    var s = (i === 0) ? 0 : alog[(255 - log[i]) % 255];
    var r = s;
    for (var k = 0; k < 4; k++) { s = ((s << 1) | (s >> 7)) & 0xFF; r ^= s; }
    sb[i] = r ^ 0x63;
  }
  for (i = 0; i < 256; i++) inv[sb[i]] = i;
  JZ_SBOX = sb; JZ_INV_SBOX = inv;
}
function jzXt(a) { return ((a << 1) ^ ((a & 0x80) ? 0x1B : 0)) & 0xFF; }
function jzMul(a, b) { var r = 0; while (b) { if (b & 1) r ^= a; a = jzXt(a); b >>= 1; } return r; }
function jzExpand(key) {
  jzAesInit();
  var nk = key.length >> 2, nr = nk + 6, w = [], i;
  for (i = 0; i < nk; i++) w.push([key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]]);
  var rcon = 1;
  for (i = nk; i < 4 * (nr + 1); i++) {
    var t = w[i - 1].slice();
    if (i % nk === 0) {
      t = [t[1], t[2], t[3], t[0]];
      t = [JZ_SBOX[t[0]], JZ_SBOX[t[1]], JZ_SBOX[t[2]], JZ_SBOX[t[3]]];
      t[0] ^= rcon; rcon = jzXt(rcon);
    } else if (nk > 6 && i % nk === 4) {
      t = [JZ_SBOX[t[0]], JZ_SBOX[t[1]], JZ_SBOX[t[2]], JZ_SBOX[t[3]]];
    }
    w.push([w[i - nk][0] ^ t[0], w[i - nk][1] ^ t[1], w[i - nk][2] ^ t[2], w[i - nk][3] ^ t[3]]);
  }
  return { w: w, nr: nr };
}
function jzEncBlock(blk, ks) {
  var st = Array.prototype.slice.call(blk), r, i, c;
  function addKey(rnd) {
    for (c = 0; c < 4; c++) {
      var kw = ks.w[4 * rnd + c];
      st[4 * c] ^= kw[0]; st[4 * c + 1] ^= kw[1]; st[4 * c + 2] ^= kw[2]; st[4 * c + 3] ^= kw[3];
    }
  }
  function shift() {
    for (var rr = 1; rr < 4; rr++) {
      var row = [st[rr], st[rr + 4], st[rr + 8], st[rr + 12]];
      for (var cc = 0; cc < 4; cc++) st[rr + 4 * cc] = row[(cc + rr) % 4];
    }
  }
  function mix() {
    for (var cc = 0; cc < 4; cc++) {
      var a0 = st[4 * cc], a1 = st[4 * cc + 1], a2 = st[4 * cc + 2], a3 = st[4 * cc + 3];
      st[4 * cc]     = jzMul(a0, 2) ^ jzMul(a1, 3) ^ a2 ^ a3;
      st[4 * cc + 1] = a0 ^ jzMul(a1, 2) ^ jzMul(a2, 3) ^ a3;
      st[4 * cc + 2] = a0 ^ a1 ^ jzMul(a2, 2) ^ jzMul(a3, 3);
      st[4 * cc + 3] = jzMul(a0, 3) ^ a1 ^ a2 ^ jzMul(a3, 2);
    }
  }
  addKey(0);
  for (r = 1; r < ks.nr; r++) {
    for (i = 0; i < 16; i++) st[i] = JZ_SBOX[st[i]];
    shift(); mix(); addKey(r);
  }
  for (i = 0; i < 16; i++) st[i] = JZ_SBOX[st[i]];
  shift(); addKey(ks.nr);
  return new Uint8Array(st);
}
function jzPad(data) {
  var n = 16 - (data.length % 16);
  var out = new Uint8Array(data.length + n);
  out.set(data);
  for (var i = 0; i < n; i++) out[data.length + i] = n;
  return out;
}
function jzEcbEnc(data, key) {
  var ks = jzExpand(key), out = new Uint8Array(data.length);
  for (var i = 0; i < data.length; i += 16) out.set(jzEncBlock(data.subarray(i, i + 16), ks), i);
  return out;
}
var JZ_SAFE = null;
function jzSafeKey() {
  if (!JZ_SAFE) JZ_SAFE = jzUtf8e(JZ_SAFE_STR);
  return JZ_SAFE;
}
var JZ_SAFECODE = null;
function jzSafeCode() {
  if (JZ_SAFECODE) return JZ_SAFECODE;
  var raw = JZ_CERT_MD5 + "######" + JZ_CERT_SHA1 + "~~~~~~" + JZ_PKG + ">>>+++" + JZ_VC;
  var e1 = jzB64e(jzEcbEnc(jzPad(jzUtf8e(raw)), jzUtf8e(JZ_PW_SAFE_STR)));
  var e2 = jzB64e(jzUtf8e(e1));
  JZ_SAFECODE = (e2.slice(0, 16) + e2.slice(-16)).toUpperCase();
  return JZ_SAFECODE;
}

/* ============================ RSA / protobuf ============================ */
function jzBytesToBig(u8) {
  var v = BigInt(0);
  for (var i = 0; i < u8.length; i++) v = (v << BigInt(8)) | BigInt(u8[i]);
  return v;
}
function jzBigPowMod(base, exp, mod) {
  var result = BigInt(1);
  base = base % mod;
  while (exp > BigInt(0)) {
    if (exp & BigInt(1)) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= BigInt(1);
  }
  return result;
}
function jzDerRead(buf, i) {
  var tag = buf[i], ln = buf[i + 1], p = i + 2;
  if (ln & 0x80) {
    var n = ln & 0x7F;
    ln = 0;
    for (var k = 0; k < n; k++) ln = (ln << 8) | buf[p + k];
    p += n;
  }
  return { tag: tag, body: buf.subarray(p, p + ln), end: p + ln };
}
var JZ_RSA_CACHE = {};
function jzRsaPub(b64) {
  var key = b64 || JZ_PUB2_B64;
  if (JZ_RSA_CACHE[key]) return JZ_RSA_CACHE[key];
  var der = jzB64d(key);
  var top = jzDerRead(der, 0);
  if (top.tag !== 0x30) throw new Error("橘汁：公钥格式错误");
  var first = jzDerRead(top.body, 0);
  var second = jzDerRead(top.body, first.end);
  var rs;
  if (second.tag === 0x03) rs = jzDerRead(second.body.subarray(1), 0).body;
  else if (second.tag === 0x30) rs = second.body;
  else throw new Error("橘汁：公钥格式错误");
  var nb = jzDerRead(rs, 0);
  var eb = jzDerRead(rs, nb.end);
  var pub = { n: jzBytesToBig(nb.body), e: jzBytesToBig(eb.body) };
  JZ_RSA_CACHE[key] = pub;
  return pub;
}
function jzRsaEncrypt(msg, pub) {
  var k = Math.ceil(pub.n.toString(2).length / 8);
  if (msg.length > k - 11) throw new Error("橘汁：RSA 数据过长");
  var psLen = k - msg.length - 3, ps = new Uint8Array(psLen);
  for (var i = 0; i < psLen; i++) {
    var b = 0;
    while (b === 0) b = Math.floor(Math.random() * 255) + 1;
    ps[i] = b;
  }
  var em = jzCat(new Uint8Array([0, 2]), ps, new Uint8Array([0]), msg);
  var c = jzBigPowMod(jzBytesToBig(em), pub.e, pub.n);
  var out = new Uint8Array(k), v = c;
  for (i = k - 1; i >= 0; i--) { out[i] = Number(v & BigInt(255)); v >>= BigInt(8); }
  return out;
}
function jzVarint(value) {
  var out = [], v = BigInt(value);
  if (v < BigInt(0)) throw new Error("橘汁：负 varint");
  while (v >= BigInt(128)) {
    out.push(Number((v & BigInt(127)) | BigInt(128)));
    v >>= BigInt(7);
  }
  out.push(Number(v));
  return new Uint8Array(out);
}
function jzFBytes(num, payload) {
  if (typeof payload === "string") payload = jzUtf8e(payload);
  return jzCat(jzVarint(num * 8 + 2), jzVarint(payload.length), payload);
}
function jzFVarint(num, value) {
  return jzCat(jzVarint(num * 8), jzVarint(value));
}
function jzPbParse(buf) {
  var out = [], i = 0, n = buf.length;
  while (i < n) {
    var tag = 0, sh = 0, x;
    while (i < n) {
      x = buf[i++]; tag += (x & 0x7F) * Math.pow(2, sh); sh += 7;
      if (!(x & 0x80)) break;
    }
    var fn = Math.floor(tag / 8), wt = tag & 7;
    if (fn === 0) break;
    if (wt === 0) {
      var val = 0; sh = 0;
      while (i < n) {
        x = buf[i++]; val += (x & 0x7F) * Math.pow(2, sh); sh += 7;
        if (!(x & 0x80)) break;
      }
      out.push({ n: fn, w: 0, v: val });
    } else if (wt === 2) {
      var ln = 0; sh = 0;
      while (i < n) {
        x = buf[i++]; ln += (x & 0x7F) * Math.pow(2, sh); sh += 7;
        if (!(x & 0x80)) break;
      }
      out.push({ n: fn, w: 2, v: buf.subarray(i, i + ln) });
      i += ln;
    } else if (wt === 5) { out.push({ n: fn, w: 5, v: buf.subarray(i, i + 4) }); i += 4; }
    else if (wt === 1) { out.push({ n: fn, w: 1, v: buf.subarray(i, i + 8) }); i += 8; }
    else break;
  }
  return out;
}
function jzFirst(fields, num, wire) {
  for (var i = 0; i < fields.length; i++)
    if (fields[i].n === num && (wire === undefined || fields[i].w === wire)) return fields[i].v;
  return undefined;
}
function jzAll(fields, num, wire) {
  var out = [];
  for (var i = 0; i < fields.length; i++)
    if (fields[i].n === num && (wire === undefined || fields[i].w === wire)) out.push(fields[i].v);
  return out;
}
function jzStr(v) {
  if (v === undefined || v === null) return "";
  if (typeof v === "number") return String(v);
  return jzUtf8d(v);
}

/* ============================ 请求 ============================ */
function jzHdr() {
  var ts = Date.now(), r = jzRnd(16);
  var sigKey = jzStorageGet("juzi4k.rsaKey");
  var rsa = jzRsaPub(sigKey || JZ_PUB2_B64);
  var sig = jzB64e(jzRsaEncrypt(jzUtf8e(String(ts) + r + JZ_VC), rsa));
  var ao = jzB64e(jzEcbEnc(jzPad(jzUtf8e(String(ts) + r)), jzSafeKey()));
  var udid = jzUdid();
  var J = {
    country: "CN", vName: JZ_VNAME, cpuId: "", young: 0, facturer: "OnePlus", pkg: JZ_PKG, uuid: udid,
    resolution: "1080x2256", mac: "02%3A00%3A00%3A00%3A00", sig: sig, abid: "7470", model: "PJX110", plat: "tv",
    udid: udid, dpi: "480", net: "1", lang: "zh", random_str: r, brand: "OnePlus", timestamp: ts,
    density: "3.0", appName: "%E6%A9%98%E6%B1%81", cpu: "arm64-v8a", chid: "10000", carrier: "%E8%81%94%E9%80%9A",
    sig2: ao.slice(0, 8), v: 1, sig3: ao.slice(8), tenantId: "*", _vOsCode: "36", vOs: "16", vApp: JZ_VC, device: 0,
    androidID: udid
  };
  return {
    "User-Agent": JZ_UA, Accept: "application/x-protobuf", "Cache-Control": "no-cache",
    "Content-Type": "application/x-protobuf", publicParams: JSON.stringify(J)
  };
}
function jzUdid() {
  var saved = jzStorageGet(JZ_UDID_KEY);
  if (saved && saved.length >= 10) return saved;
  var raw = jzMd5(String(Date.now()) + Math.random().toString(36)).toUpperCase();
  var udid = raw.slice(0, 16);
  jzStorageSet(JZ_UDID_KEY, udid);
  return udid;
}
// _secure_map：把 "k=v&k2=v2" 拼上毫秒时间戳，用 SAFECODE 单层 AES-ECB 加密后塞进 protobuf
function jzUtf8Seq(u8, i) {
  var b = u8[i], n = u8.length, need, lo = 0x80, hi = 0xBF;
  if (b < 0x80) return 1;
  if (b >= 0xC2 && b <= 0xDF) need = 1;
  else if (b >= 0xE0 && b <= 0xEF) {
    need = 2;
    if (b === 0xE0) lo = 0xA0;
    if (b === 0xED) hi = 0x9F;
  } else if (b >= 0xF0 && b <= 0xF4) {
    need = 3;
    if (b === 0xF0) lo = 0x90;
    if (b === 0xF4) hi = 0x8F;
  } else return 0;
  if (i + need >= n) return 0;
  if (u8[i + 1] < lo || u8[i + 1] > hi) return 0;
  for (var k = 2; k <= need; k++) {
    var c = u8[i + k];
    if (c < 0x80 || c > 0xBF) return 0;
  }
  return need + 1;
}
function jzUtf8OK(u8) {
  var i = 0, n = u8.length;
  while (i < n) {
    var len = jzUtf8Seq(u8, i);
    if (!len) return false;
    i += len;
  }
  return true;
}
/* 有些运行时会把字符串请求体按 UTF-8 重新编码，非 ASCII 字节会被改写。
   这个请求体里唯一不是 ASCII 的地方只有时间戳 varint，所以在服务器允许的
   时间窗口内挑一个“varint 本身正好是合法 UTF-8 序列”的时间戳，
   整段 protobuf 就成了合法 UTF-8，可以原样穿过 UTF-8 编码。 */
var JZ_TS_WINDOW = 110000;
function jzPickUtf8Ts(now) {
  for (var d = 0; d <= JZ_TS_WINDOW; d++) {
    var t = now + d;
    if (jzUtf8OK(jzFVarint(4, t))) return t;
    if (d) {
      t = now - d;
      if (jzUtf8OK(jzFVarint(4, t))) return t;
    }
  }
  return 0;
}
function jzSecureMap(param) {
  var now = Date.now(), r = jzRnd(16);
  var safe = jzUtf8e(jzSafeCode());
  var probe = jzB64e(jzEcbEnc(jzPad(jzUtf8e(param + String(now))), safe));
  var len = probe.length;
  /* field1 = 随机串(16) + b64 前段，field2 = b64 后段；两段长度都必须 <128，
     否则 protobuf 的两字节长度前缀会带出非法 UTF-8 字节。 */
  var split = 4;
  if (16 + len > 246) return { bytes: jzSecureMapRaw(param, now, 4, safe, r), b64: probe, utf8: false };
  if (len - split > 123) {
    split = len - 123;
    if (split > 107) split = 107;
  }
  var ts = jzPickUtf8Ts(now) || now;
  var b64 = jzB64e(jzEcbEnc(jzPad(jzUtf8e(param + String(ts))), safe));
  var bytes = jzCat(jzFBytes(1, r + b64.slice(0, split)), jzFBytes(2, b64.slice(split)),
                    jzFBytes(3, jzRnd(20)), jzFVarint(4, ts), jzFBytes(5, r));
  return { bytes: bytes, b64: b64, utf8: jzUtf8OK(bytes) };
}
function jzSecureMapRaw(param, ts, split, safe, r) {
  var b64 = jzB64e(jzEcbEnc(jzPad(jzUtf8e(param + String(ts))), safe));
  return jzCat(jzFBytes(1, r + b64.slice(0, split)), jzFBytes(2, b64.slice(split)),
               jzFBytes(3, jzRnd(20)), jzFVarint(4, ts), jzFBytes(5, r));
}
function jzBodyMode() {
  var m = jzStorageGet(JZ_MODE_KEY);
  return m === "b64" || m === "bin" ? m : "utf8";
}
async function jzPostBytes(path, bytes, extraHeaders, canUtf8) {
  var prefer = jzBodyMode();
  var order = canUtf8 === false ? ["bin", "b64"] : [prefer, "utf8", "bin", "b64"];
  var seen = {}, modes = [];
  for (var q = 0; q < order.length; q++) {
    var mm = order[q];
    if (seen[mm] || mm === "utf8" && canUtf8 === false) continue;
    seen[mm] = 1;
    modes.push(mm);
  }
  var lastErr = null;
  for (var attempt = 0; attempt < modes.length; attempt++) {
    var mode = modes[attempt];
    var headers = jzHdr();
    if (extraHeaders) for (var k in extraHeaders) if (Object.prototype.hasOwnProperty.call(extraHeaders, k)) headers[k] = extraHeaders[k];
    var options = {
      url: JZ_HOST + path, method: "POST", headers: headers, timeout: 25,
      base64Data: true, decodable: false
    };
    if (mode === "b64") {
      options.data = jzB64e(bytes);
      options.dataEncoding = "base64";
      options.requestBodyBase64 = true;
    } else if (mode === "utf8") {
      options.data = jzUtf8d(bytes);
    } else {
      options.data = jzBin(bytes);
    }
    var r;
    try {
      r = await Widget.http.request(options);
    } catch (e) {
      lastErr = e;
      continue;
    }
    var raw = typeof r.data === "string" ? r.data : "";
    var top = jzPbParse(jzB64d(raw));
    var code = jzFirst(top, 1, 0);
    var errMsg = jzStr(jzFirst(top, 2, 2));
    if (code === 200) {
      jzStoreMode(mode);
      return top;
    }
    if (code === undefined || code === 100010 || code === 100002) {
      lastErr = new Error(errMsg || ("接口返回 " + code));
      continue;
    }
    /* 其他业务错误码：编码没问题，直接把服务端的话带出去 */
    throw new Error("橘汁：" + (errMsg || ("接口返回 " + code)));
  }
  throw new Error("橘汁：请求体没能原样送达服务端（" + String((lastErr && lastErr.message) || lastErr) + "）。" +
    "这个接口只收二进制 protobuf，当前运行时把字符串请求体按 UTF-8 重编码，字节被改写。");
}
function jzStoreMode(mode) {
  jzStorageSet(JZ_MODE_KEY, mode);
}
async function jzProto(path, param) {
  var body = jzSecureMap(param);
  var top = await jzPostBytes(path, body.bytes, null, body.utf8);
  var data = jzFirst(top, 3, 2);
  if (!data) throw new Error("橘汁：响应缺少数据体");
  return jzPbParse(data);
}
async function jzJson(path, body) {
  var r = await Widget.http.request({
    url: JZ_HOST + path, method: "POST", data: JSON.stringify(body), timeout: 20,
    headers: { "User-Agent": JZ_UA, "Content-Type": "application/json" }
  });
  var data = r.data;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch (e) { data = null; }
  }
  return data || {};
}

/* ============================ 条目映射 ============================ */
// 全局参数里的二级公钥写进存储，loadDetail / loadResource 也能读到
function jzApply(params) {
  try {
    var key = String((params && params.rsaKey) || "").trim();
    if (key) jzStorageSet("juzi4k.rsaKey", key);
    else if (key === "") jzStorageSet("juzi4k.rsaKey", "");
  } catch (e) { /* ignore */ }
}
function jzPage(v) {
  var n = parseInt(String(v || "").replace(/[^\d]/g, ""), 10);
  return (!n || n < 1) ? 1 : n;
}
function jzPickPic(nested) {
  var cands = [];
  var fields = jzPbParse(nested);
  for (var i = 0; i < fields.length; i++) {
    if (fields[i].w !== 2) continue;
    var t = jzStr(fields[i].v);
    if (t.indexOf("http") === 0) cands.push(t);
  }
  for (var j = 0; j < cands.length; j++) if (cands[j].indexOf("https") === 0) return cands[j];
  return cands.length ? cands[0] : "";
}
function jzItemFrom(fields) {
  var id = jzFirst(fields, 3, 0);
  var name = jzStr(jzFirst(fields, 5, 2));
  if (!id || !name) return null;
  var picField = jzFirst(fields, 2, 2);
  return {
    id: "jz:" + id,
    type: "url",
    link: "jz:" + id,
    title: name,
    subtitle: jzStr(jzFirst(fields, 13, 2)),
    coverUrl: picField ? jzPickPic(picField) : "",
    description: jzStr(jzFirst(fields, 4, 2))
  };
}

/* ============================ 列表 ============================ */
async function jzList(tid, params) {
  jzApply(params);
  var page = jzPage(params.page);
  var fields = await jzProto("/api/proto/v5/drama/category",
    "page=" + page + "&pagesize=" + JZ_PAGESIZE + "&typeId1=" + tid);
  var out = [];
  for (var i = 0; i < fields.length; i++) {
    if (fields[i].n !== 1 || fields[i].w !== 2) continue;
    var item = jzItemFrom(jzPbParse(fields[i].v));
    if (item) out.push(item);
  }
  if (!out.length && page === 1) throw new Error("橘汁：该分类暂无内容");
  return out;
}
function loadMovie(params) { return jzList("21", params || {}); }
function loadTv(params) { return jzList("22", params || {}); }
function loadAnime(params) { return jzList("25", params || {}); }
function loadShow(params) { return jzList("26", params || {}); }
function loadShort(params) { return jzList("27", params || {}); }
function loadManhua(params) { return jzList("28", params || {}); }

/* ============================ 搜索 ============================ */
async function search(params) {
  jzApply(params);
  var kw = String((params && params.keyword) || "").trim();
  var page = jzPage(params && params.page);
  if (!kw) return [];
  // 请求体长度上限：加密后的 base64 要能放进单字节长度（<128）
  var probe = jzSecureMap("page=" + page + "&pagesize=" + JZ_PAGESIZE + "&searchKeys=" + kw);
  while (probe.b64.length - 4 >= 120 && kw.length > 1) {
    kw = kw.slice(0, kw.length - 1);
    probe = jzSecureMap("page=" + page + "&pagesize=" + JZ_PAGESIZE + "&searchKeys=" + kw);
  }
  var fields = await jzProto("/api/proto/v5/drama/search",
    "page=" + page + "&pagesize=" + JZ_PAGESIZE + "&searchKeys=" + kw);
  var out = [];
  for (var i = 0; i < fields.length; i++) {
    if (fields[i].w !== 2 || fields[i].n === 0 || fields[i].n > 100) continue;
    var item = jzItemFrom(jzPbParse(fields[i].v));
    if (item) out.push(item);
  }
  return out;
}

/* ============================ 详情 ============================ */
var JZ_LINE_ORDER = ["自建4K-2", "自建4K-3", "自建4K-4", "自建4K", "JD4K"];
function jzLineRank(name) {
  var n = String(name || "");
  for (var i = 0; i < JZ_LINE_ORDER.length; i++) if (n.indexOf(JZ_LINE_ORDER[i]) === 0) return i;
  if (n.indexOf("超高清") >= 0) return 50;
  if (n.indexOf("蓝光") >= 0) return 60;
  return 80;
}
function jzIsMedia(u) {
  return /^https?:\/\//i.test(u || "") &&
    /\.(mp4|m3u8|flv|mkv|avi|ts|mov|mpd|m4a|wmv)(\?.*)?$/i.test(u || "");
}
async function jzDetail(vid) {
  var fields = await jzProto("/api/proto/v5/drama/getDetail", "id=" + vid);
  var out = { id: vid };
  var eps = [];
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if (f.n === 29 && f.w === 2) {
      var ep = {};
      var sub = jzPbParse(f.v);
      for (var j = 0; j < sub.length; j++) if (sub[j].w === 2) ep[sub[j].n] = jzStr(sub[j].v);
      if (ep[4]) eps.push(ep);
      continue;
    }
    if (f.w !== 2) {
      if (f.n === 18 && out.year === undefined) out.year = String(f.v);
      continue;
    }
    if (f.n === 9 && out.name === undefined) out.name = jzStr(f.v);
    else if (f.n === 1 && out.area === undefined) out.area = jzStr(f.v);
    else if (f.n === 2 && out.pic === undefined) out.pic = jzPickPic(f.v);
    else if (f.n === 6 && out.content === undefined) out.content = jzStr(f.v).replace(/<[^>]+>/g, "").trim();
    else if (f.n === 12 && out.director === undefined) out.director = jzStr(f.v);
    else if (f.n === 25 && out.actor === undefined) out.actor = jzStr(f.v);
    else if (f.n === 26 && out.remarks === undefined) out.remarks = jzStr(f.v);
    else if (f.n === 28 && out.note === undefined) out.note = jzStr(f.v);
  }
  var lines = [], order = [];
  for (var k = 0; k < eps.length; k++) {
    var e = eps[k];
    var line = e[10] || e[9] || "正片";
    if (!lines[line]) { lines[line] = []; order.push(line); }
    var title = e[2] || e[3] || "正片";
    var m = /^第?0*(\d{1,4})[集话期](?:完结)?$/.exec(title);
    if (m) title = m[1];
    lines[line].push({ title: title, path: e[4], src: e[9] || "", line: line });
  }
  order.sort(function (a, b) {
    var ra = jzLineRank(a), rb = jzLineRank(b);
    return ra === rb ? (a < b ? -1 : a > b ? 1 : 0) : ra - rb;
  });
  out.lines = order.map(function (nm) { return { name: nm, episodes: lines[nm] }; });
  return out;
}
function jzEpisodeLink(vid, lineIdx, epIdx) {
  return "jzp:" + vid + ":" + lineIdx + ":" + epIdx;
}
async function loadDetail(link) {
  var m = /^jz:(\d+)$/.exec(String(link || ""));
  if (!m) throw new Error("无法识别的详情链接：" + link);
  var vid = m[1];
  var d = await jzDetail(vid);
  if (!d.name) throw new Error("橘汁：详情获取失败，影片可能已下架");
  if (!d.lines.length) throw new Error("橘汁：该影片没有可用播放线路");
  var primary = d.lines[0];
  var items = [];
  for (var i = 0; i < primary.episodes.length; i++) {
    var ep = primary.episodes[i];
    items.push({
      id: jzEpisodeLink(vid, 0, i + 1),
      type: "url",
      link: jzEpisodeLink(vid, 0, i + 1),
      title: ep.title || ("第" + (i + 1) + "集"),
      episode: i + 1,
      subtitle: primary.name
    });
  }
  var detail = {
    id: "jz:" + vid,
    type: "url",
    link: "jz:" + vid,
    title: d.name,
    coverUrl: d.pic || "",
    description: d.content || d.note || "",
    episodeItems: items,
    subtitle: d.lines.length > 1 ? (d.lines.length + " 条线路") : primary.name,
    customHeaders: { "User-Agent": JZ_UA }
  };
  if (d.actor) {
    detail.peoples = d.actor.split(",").filter(function (x) { return x.trim(); }).slice(0, 12)
      .map(function (n) { return { id: n.trim(), title: n.trim(), role: "演员" }; });
  }
  if (d.year) detail.releaseDate = d.year + "-01-01";
  return detail;
}

/* ============================ 播放 ============================ */
async function jzPlayUrl(src, path) {
  if (!path) return "";
  if (jzIsMedia(path)) return path;
  var param = "vodPlayFrom=" + encodeURIComponent(src || "") + "&playUrl=" + encodeURIComponent(path);
  var fields = await jzProto("/api/proto/v5/videoUsableUrl", param);
  var url = jzStr(jzFirst(fields, 1, 2));
  if (url.indexOf("http") === 0) return url;
  // 兜底：从响应里扫一个 http 地址
  var m = /\bhttps?:\/\/[\x21-\x7e]+/.exec(jzStr(jzFirst(fields, 1, 2)) + " " + JSON.stringify(fields.map(function (f) {
    return f.w === 2 ? jzStr(f.v) : "";
  })));
  return m ? m[0] : "";
}
async function loadResource(params) {
  var link = String((params && params.link) || "");
  var m = /^jzp:(\d+):(\d+):(\d+)$/.exec(link);
  if (!m) {
    var m2 = /^jz:(\d+)$/.exec(link);
    if (!m2) throw new Error("橘汁：播放参数缺失");
    m = [link, m2[1], "0", "1"];
  }
  var vid = m[1], lineIdx = parseInt(m[2], 10), epIdx = parseInt(m[3], 10);
  var d = await jzDetail(vid);
  if (!d.lines.length) throw new Error("橘汁：该影片没有可用播放线路");

  var ordered = [];
  if (d.lines[lineIdx]) ordered.push(d.lines[lineIdx]);
  for (var i = 0; i < d.lines.length; i++) if (i !== lineIdx) ordered.push(d.lines[i]);
  /* 上次解析成功的线路排到最前面：同一条线路稳定可用，省掉反复试错 */
  var goodName = jzStorageGet("juzi4k.line." + vid);
  if (goodName) {
    var picked = [];
    for (var q = 0; q < ordered.length; q++) if (ordered[q].name === goodName) picked.push(ordered[q]);
    for (var w = 0; w < ordered.length; w++) if (ordered[w].name !== goodName) picked.push(ordered[w]);
    ordered = picked;
  }

  var targets = [];
  for (var t = 0; t < ordered.length && targets.length < 6; t++) {
    var eps = ordered[t].episodes;
    var ep = eps[Math.min(epIdx - 1, eps.length - 1)];
    if (!ep) continue;
    targets.push({ name: ordered[t].name, ep: ep });
  }
  var urls = await Promise.all(targets.map(function (item) {
    return jzPlayUrl(item.ep.src, item.ep.path).catch(function () { return ""; });
  }));
  var out = [];
  for (var r = 0; r < targets.length; r++) {
    if (!urls[r]) continue;
    out.push({
      name: targets[r].name,
      url: urls[r],
      description: targets[r].ep.title,
      customHeaders: { "User-Agent": JZ_UA },
      playerType: "system"
    });
  }
  if (!out.length) throw new Error("橘汁：解析失败，该线路可能需要 VIP 或已失效");
  jzStorageSet("juzi4k.line." + vid, out[0].name);
  return out;
}
