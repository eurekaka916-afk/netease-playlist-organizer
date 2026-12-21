// 输入校验：严格、短小、错误信息对用户友好。
import { badRequest } from "./errors.js";

const DIGITS = /^\d{1,16}$/;

/** 把查询串/JSON 里的 ID 解析为正整数；允许数字或纯数字字符串。 */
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

export function parseBoolFlag(value, fallback = false) {
  if (value === null || value === undefined || value === "") return fallback;
  const s = String(value).toLowerCase();
  if (s === "1" || s === "true") return true;
  if (s === "0" || s === "false") return false;
  throw badRequest("参数取值只能是 0 或 1");
}
