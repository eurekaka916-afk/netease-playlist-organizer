// Cookie 工具：解析、校验、序列化与 Set-Cookie 收集。
// 约定：客户端保存的 cookie 是 `名=值; 名=值` 字符串，请求时放在 X-NE-Cookie 头里。
// 这里只接受“看起来合法”的键值对，拒绝换行等可能造成头注入的字符。

export const MAX_COOKIE_CHARS = 8192;
const NAME_RE = /^[A-Za-z0-9_.\-]{1,64}$/;
const VALUE_RE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/; // 可见 ASCII，排除空格、双引号、逗号、分号、反斜杠
const ATTRIBUTE_NAMES = new Set([
  "path", "domain", "expires", "max-age", "samesite", "secure", "httponly", "priority", "version", "comment",
]);

export const DEFAULT_COOKIES = Object.freeze({ os: "pc", appver: "3.0.18" });

function addPair(out, name, rawValue) {
  const k = name.trim();
  const v = rawValue.trim().replace(/^"|"$/g, "");
  if (!NAME_RE.test(k) || !VALUE_RE.test(v) || v === "") return;
  out[k] = v;
}

/** 解析 `a=1; b=2` 或换行分隔的字符串，丢弃非法项。 */
export function parseCookieString(raw) {
  const out = {};
  if (typeof raw !== "string" || raw.length > MAX_COOKIE_CHARS) return out;
  for (const part of raw.replace(/[\r\n]+/g, ";").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    addPair(out, part.slice(0, i), part.slice(i + 1));
  }
  return out;
}

export function serializeCookie(obj) {
  return Object.entries(obj)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

/** 移植自 login_with_cookie：支持纯 MUSIC_U 值或完整 Cookie 串；非法返回 null。 */
export function parseLoginInput(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text || text.length > MAX_COOKIE_CHARS) return null;
  let parsed;
  if (text.includes("=")) {
    parsed = parseCookieString(text);
  } else {
    parsed = {};
    addPair(parsed, "MUSIC_U", text.replace(/^"|"$/g, ""));
  }
  return parsed.MUSIC_U ? parsed : null;
}

function isExpiredSetCookie(attrs) {
  for (const a of attrs) {
    const i = a.indexOf("=");
    if (i < 0) continue;
    const key = a.slice(0, i).trim().toLowerCase();
    const val = a.slice(i + 1).trim();
    if (key === "max-age" && Number(val) <= 0) return true;
    if (key === "expires") {
      const t = Date.parse(val);
      if (Number.isFinite(t) && t < Date.now()) return true;
    }
  }
  return false;
}

/** 读取响应里的全部 Set-Cookie 行。 */
export function readSetCookieLines(headers) {
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const joined = headers.get("set-cookie");
  if (!joined) return [];
  return joined.split(/,(?=\s*[A-Za-z0-9_.\-]+=)/);
}

/** 从 Set-Cookie 行收集有效的 名=值（忽略已删除/过期项）。 */
export function collectSetCookies(headers) {
  const out = {};
  for (const line of readSetCookieLines(headers)) {
    const segs = line.split(";");
    const first = segs.shift() || "";
    if (isExpiredSetCookie(segs)) continue;
    const i = first.indexOf("=");
    if (i > 0) addPair(out, first.slice(0, i), first.slice(i + 1));
  }
  return out;
}

/** 解析登录响应体里的 cookie 字段（多条 Set-Cookie 用分号拼成的长串）。 */
export function parseCookieBlob(blob) {
  const out = {};
  if (typeof blob !== "string") return out;
  for (const part of blob.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    if (ATTRIBUTE_NAMES.has(name.toLowerCase())) continue;
    addPair(out, name, part.slice(i + 1));
  }
  return out;
}

/** 从 X-NE-Cookie 头解析登录 Cookie；缺少 MUSIC_U 视为未登录，返回 null。 */
export function cookieFromHeader(headerValue) {
  if (!headerValue) return null;
  const c = parseCookieString(headerValue);
  return c.MUSIC_U ? c : null;
}
