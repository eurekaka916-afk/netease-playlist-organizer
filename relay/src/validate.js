// 输入校验：严格、短小、错误信息对用户友好，支持 netease / qq / kugou 多平台 ID 格式。
import { badRequest } from "./errors.js";

const DIGITS = /^\d{1,16}$/;
const QQ_DIGITS = /^[1-9]\d{0,19}$/;
const KG_HASH = /^[0-9a-fA-F]{32}$/;
const KG_COLLECTION = /^(?:collection|gcid)_[A-Za-z0-9_]{3,120}$/;

export const SUPPORTED_PLATFORMS = new Set(["netease", "qq", "kugou"]);

export function parsePlatform(raw) {
  const p = String(raw ?? "netease").trim().toLowerCase();
  if (!SUPPORTED_PLATFORMS.has(p)) {
    throw badRequest("不支持的音乐平台，仅支持 netease、qq 或 kugou", "BAD_PLATFORM");
  }
  return p;
}

/** 把查询串/JSON 里的网易云数字 ID 解析为正整数；允许数字或纯数字字符串。 */
export function parseId(value, label = "ID") {
  let n;
  if (typeof value === "number") n = value;
  else if (typeof value === "string" && DIGITS.test(value.trim())) n = Number(value.trim());
  else n = NaN;
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw badRequest(`${label}必须是正整数`);
  }
  return n;
}

export function parseIdList(value, { label = "歌曲 ID", min = 1, max = 50, dedupe = false } = {}) {
  if (!Array.isArray(value)) throw badRequest(`${label}列表格式不对`);
  if (value.length < min) throw badRequest(`请至少提供 ${min} 个${label}`);
  if (value.length > max) throw badRequest(`一次最多处理 ${max} 个${label}`);
  const ids = value.map((v) => parseId(v, label));
  return dedupe ? [...new Set(ids)] : ids;
}

/** 解析各平台歌单 ID：netease 返回正整数；qq 返回 "qq:<tid>" 或 "qq:dir_<dirid>"；kugou 返回规范化字符串。 */
export function parsePlatformPlaylistId(raw, platform = "netease") {
  if (platform === "netease") {
    const stripped = typeof raw === "string" ? raw.trim().replace(/^netease:/i, "") : raw;
    return parseId(stripped, "歌单 ID");
  }

  if (raw === null || raw === undefined) throw badRequest("请提供歌单 ID");
  const s = String(raw).trim();
  if (!s || s.length > 160) throw badRequest("歌单 ID 格式不正确");

  if (platform === "qq") {
    const body = s.replace(/^qq:/i, "");
    const dirMatch = /^dir_([1-9]\d{0,9})$/i.exec(body);
    if (dirMatch) return `qq:dir_${dirMatch[1]}`;
    if (QQ_DIGITS.test(body)) return `qq:${body}`;
    throw badRequest("QQ 音乐歌单 ID 格式不正确");
  }

  if (platform === "kugou") {
    const body = s.replace(/^kugou:/i, "");
    const listMatch = /^list_([1-9]\d{0,15})$/i.exec(body);
    if (listMatch) return `kugou:list_${listMatch[1]}`;
    const spMatch = /^sp_([1-9]\d{0,15})$/i.exec(body);
    if (spMatch) return `kugou:sp_${spMatch[1]}`;
    if (KG_COLLECTION.test(body)) return `kugou:${body}`;
    if (QQ_DIGITS.test(body)) return `kugou:sp_${body}`;
    throw badRequest("酷狗歌单 ID 格式不正确");
  }

  throw badRequest("不支持的音乐平台", "BAD_PLATFORM");
}

function parseSinglePlatformTrackId(raw, platform, label) {
  if (platform === "netease") {
    const stripped = typeof raw === "string" ? raw.trim().replace(/^netease:/i, "") : raw;
    return parseId(stripped, label);
  }
  if (raw === null || raw === undefined || typeof raw === "boolean" || typeof raw === "object") {
    throw badRequest(`${label}格式不正确`);
  }
  if (platform === "qq") {
    if (typeof raw === "number") {
      if (!Number.isSafeInteger(raw) || raw <= 0) throw badRequest(`${label}必须是正整数`);
      return raw;
    }
    const s = String(raw).trim().replace(/^qq:/i, "");
    if (!DIGITS.test(s)) throw badRequest(`QQ 音乐${label}格式不正确`);
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n <= 0) throw badRequest(`QQ 音乐${label}格式不正确`);
    return n;
  }
  if (platform === "kugou") {
    if (typeof raw !== "string") throw badRequest(`酷狗${label}必须是哈希字符串`);
    const s = raw.trim().replace(/^kugou:/i, "");
    if (!KG_HASH.test(s)) throw badRequest(`酷狗${label}必须是 32 位十六进制哈希`);
    return s.toUpperCase();
  }
  throw badRequest("不支持的音乐平台", "BAD_PLATFORM");
}

/** 解析各平台曲目 ID 列表（单次默认 1..50 首）。 */
export function parsePlatformTrackIds(
  value,
  platform = "netease",
  { label = "歌曲 ID", min = 1, max = 50, dedupe = false } = {},
) {
  if (platform === "netease") return parseIdList(value, { label, min, max, dedupe });
  if (!Array.isArray(value)) throw badRequest(`${label}列表格式不对`);
  if (value.length < min) throw badRequest(`请至少提供 ${min} 个${label}`);
  if (value.length > max) throw badRequest(`一次最多处理 ${max} 个${label}`);
  const ids = value.map((v) => parseSinglePlatformTrackId(v, platform, label));
  return dedupe ? [...new Set(ids)] : ids;
}

export function parsePlaylistName(value) {
  if (typeof value !== "string") throw badRequest("请输入歌单名称");
  const name = value.trim();
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw badRequest("歌单名称需要在 1 到 40 个字之间，且不能包含特殊控制字符");
  }
  return name;
}

export function parseUnikey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(value)) {
    throw badRequest("二维码标识不正确，请重新获取二维码");
  }
  return value;
}

export function parsePlatformUnikey(value, platform = "netease") {
  if (platform === "netease") return parseUnikey(value);
  if (typeof value !== "string" || value.includes("..")) {
    throw badRequest("二维码标识不正确，请重新获取二维码");
  }
  if (platform === "qq") {
    if (!/^(?:(?:qq|wx):)?[A-Za-z0-9_.*+/=-]{8,256}$/.test(value)) {
      throw badRequest("二维码标识不正确，请重新获取二维码");
    }
    return value;
  }
  if (platform === "kugou") {
    if (!/^(?:kugou:)?[A-Za-z0-9_.-]{8,256}$/.test(value)) {
      throw badRequest("二维码标识不正确，请重新获取二维码");
    }
    return value.replace(/^kugou:/i, "");
  }
  throw badRequest("不支持的音乐平台", "BAD_PLATFORM");
}

export function parseBoolFlag(value, fallback = false) {
  if (value === null || value === undefined || value === "") return fallback;
  const s = String(value).toLowerCase();
  if (s === "1" || s === "true") return true;
  if (s === "0" || s === "false") return false;
  throw badRequest("参数取值只能是 0 或 1");
}
