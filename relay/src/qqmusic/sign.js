// QQ 音乐 zzc 请求签名、Hash33（g_tk / ptqrtoken）与 Cookie 解析工具。
import { bytesToBase64, sha1Hex } from "../hash.js";
import { MAX_COOKIE_CHARS, parseCookieString } from "../netease/cookies.js";

const PART_1_INDEXES = [23, 14, 6, 36, 16, 7, 19];
const PART_2_INDEXES = [16, 1, 32, 12, 19, 27, 8, 5];
const SCRAMBLE_VALUES = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];

/** 计算 QQ 音乐 musics.fcg 的 zzc 签名。 */
export function zzcSign(payload) {
  const hashHex = sha1Hex(payload).toUpperCase();
  let part1 = "";
  for (const idx of PART_1_INDEXES) part1 += hashHex[idx];
  let part2 = "";
  for (const idx of PART_2_INDEXES) part2 += hashHex[idx];

  const part3 = new Uint8Array(20);
  for (let i = 0; i < 20; i++) {
    part3[i] = SCRAMBLE_VALUES[i] ^ parseInt(hashHex.slice(i * 2, i * 2 + 2), 16);
  }
  const b64Part = bytesToBase64(part3).replace(/[\\/+=]/g, "");
  return `zzc${part1}${b64Part}${part2}`.toLowerCase();
}

/** 计算 QQ 登录 ptqrtoken（seed=0）与 g_tk（seed=5381）。每步对 2^31 取掩码避免 JS 53 位精度溢出。 */
export function hash33(str, seed = 0) {
  let h = seed & 0x7fffffff;
  const s = String(str ?? "");
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) & 0x7fffffff;
  }
  return h;
}

/**
 * 解析 QQ 音乐登录 Cookie 字符串。
 * 要求同时具备 uin（uin/p_uin/wxuin/qqmusic_uin）与密钥（qm_keyst/qqmusic_key），否则返回 null。
 */
export function parseQqCookie(raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > MAX_COOKIE_CHARS) return null;
  const c = parseCookieString(raw);
  const rawUin = c.qqmusic_uin || c.wxuin || c.uin || c.p_uin || c.musicid || "";
  const strMusicid = String(rawUin).trim().replace(/^[oO]/, "").replace(/^0+/, "");
  if (!/^[1-9]\d{3,20}$/.test(strMusicid)) return null;

  const musickey = String(c.qm_keyst || c.qqmusic_key || c.musickey || "").trim();
  if (!musickey) return null;

  const euin = String(c.euin || c.enc_uin || c.encryptUin || "").trim();
  const loginTypeRaw = Number(c.tmeLoginType);
  const login_type =
    loginTypeRaw === 1 || loginTypeRaw === 2 ? loginTypeRaw : musickey.startsWith("W_X_") ? 1 : 2;
  const asNum = Number(strMusicid);
  const musicid = Number.isSafeInteger(asNum) ? asNum : strMusicid;

  return {
    raw: c,
    musicid,
    str_musicid: strMusicid,
    musickey,
    euin,
    login_type,
  };
}

export function serializeQqCookie(cookie) {
  const parts = [`uin=${cookie.str_musicid}`, `qm_keyst=${cookie.musickey}`];
  if (cookie.euin) parts.push(`euin=${cookie.euin}`);
  parts.push(`tmeLoginType=${cookie.login_type || 2}`);
  return parts.join("; ");
}
