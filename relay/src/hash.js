// 零依赖纯 JS 哈希、编码与跨平台曲目匹配工具（兼容 Node 18+、Cloudflare Workers、腾讯云 SCF）。

const encoder = new TextEncoder();

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

export function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return encoder.encode(String(input ?? ""));
}

export function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/** 纯 JS MD5（Cloudflare Workers 的 WebCrypto 不支持 MD5），返回 32 位小写十六进制字符串。 */
export function md5Hex(input) {
  const msg = toBytes(input);
  const len = msg.length;
  const totalLen = (((len + 8) >>> 6) + 1) << 6;
  const buf = new Uint8Array(totalLen);
  buf.set(msg);
  buf[len] = 0x80;

  const view = new DataView(buf.buffer);
  const bitLen = len * 8;
  view.setUint32(totalLen - 8, bitLen >>> 0, true);
  view.setUint32(totalLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const m = new Int32Array(16);

  for (let off = 0; off < totalLen; off += 64) {
    for (let j = 0; j < 16; j++) m[j] = view.getInt32(off + j * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const sum = (f + a + MD5_K[i] + m[g]) | 0;
      const s = MD5_S[i];
      a = d;
      d = c;
      c = b;
      b = (b + ((sum << s) | (sum >>> (32 - s)))) | 0;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setInt32(0, a0, true);
  outView.setInt32(4, b0, true);
  outView.setInt32(8, c0, true);
  outView.setInt32(12, d0, true);
  return bytesToHex(out);
}

/** 纯 JS SHA-1，同步计算，返回 40 位小写十六进制字符串。 */
export function sha1Hex(input) {
  const msg = toBytes(input);
  const len = msg.length;
  const totalLen = (((len + 8) >>> 6) + 1) << 6;
  const buf = new Uint8Array(totalLen);
  buf.set(msg);
  buf[len] = 0x80;

  const view = new DataView(buf.buffer);
  const bitLen = len * 8;
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000) >>> 0, false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Int32Array(80);

  for (let off = 0; off < totalLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(off + i * 4, false);
    for (let i = 16; i < 80; i++) {
      const n = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (n << 1) | (n >>> 31);
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i++) {
      let f;
      let k;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  return [h0, h1, h2, h3, h4].map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

/** 将 YYYY-MM-DD 等发行日期解析为毫秒时间戳；无效或 1970 占位值返回 null。 */
export function parsePublishDateMs(raw) {
  if (!raw || typeof raw !== "string") return null;
  const s = raw.trim().replace(/[./]/g, "-");
  if (!s || s.startsWith("0000") || s === "1970-01-01") return null;
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/.exec(s);
  if (!m) return null;
  const year = Number(m[1]);
  if (year < 1900 || year > 2100) return null;
  const month = m[2] ? Math.min(12, Math.max(1, Number(m[2]))) : 1;
  const day = m[3] ? Math.min(31, Math.max(1, Number(m[3]))) : 1;
  const ts = Date.UTC(year, month - 1, day);
  return Number.isFinite(ts) ? ts : null;
}

export function stripHtmlTags(text) {
  return String(text ?? "").replace(/<[^>]*>/g, "").trim();
}

function normText(s) {
  return stripHtmlTags(s)
    .toLowerCase()
    .replace(/[（【［]/g, "(")
    .replace(/[）】］]/g, ")")
    .replace(/\s+/g, " ")
    .trim();
}

function stripParens(s) {
  return s.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
}

/**
 * 在候选曲目列表中按歌名、歌手、专辑与可播状态打分挑选最佳匹配。
 * @template T
 * @param {T[]} candidates 已映射为统一曲目结构（含 name, artists, album, playable）的列表
 * @param {{title:string, artist?:string, album?:string}} query
 * @returns {T|null}
 */
export function pickBestTrackMatch(candidates, { title, artist = "", album = "" }) {
  const qTitle = normText(title);
  if (!qTitle || !Array.isArray(candidates) || candidates.length === 0) return null;
  const qCore = stripParens(qTitle) || qTitle;
  const qArtists = normText(artist)
    .split(/[\s/、,&;|]+/)
    .filter(Boolean);
  const qAlbum = normText(album);

  let best = null;
  let bestScore = -1;

  for (const cand of candidates) {
    const cTitle = normText(cand.name);
    if (!cTitle) continue;
    const cCore = stripParens(cTitle) || cTitle;

    let titleScore = 0;
    if (cTitle === qTitle) titleScore = 60;
    else if (cCore === qCore) titleScore = 48;
    else if (qCore.length >= 2 && (cTitle.includes(qCore) || qTitle.includes(cCore))) titleScore = 32;
    else continue;

    let score = titleScore;
    if (qArtists.length > 0) {
      const cArtists = (cand.artists || []).map((a) => normText(a)).filter(Boolean);
      const cJoined = cArtists.join(" ");
      let hits = 0;
      for (const qa of qArtists) {
        if (cArtists.some((ca) => ca === qa || ca.includes(qa) || qa.includes(ca)) || cJoined.includes(qa)) {
          hits++;
        }
      }
      if (hits === qArtists.length) score += 30;
      else if (hits > 0) score += 18;
      else score -= 25;
    }

    if (qAlbum && cand.album) {
      const cAlbum = normText(cand.album);
      if (cAlbum === qAlbum) score += 10;
      else if (cAlbum && (cAlbum.includes(qAlbum) || qAlbum.includes(cAlbum))) score += 5;
    }

    if (cand.playable === "ok") score += 4;
    else if (cand.playable === "vip") score += 2;

    const minThreshold = qArtists.length > 0 ? 35 : 30;
    if (score >= minThreshold && score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}
