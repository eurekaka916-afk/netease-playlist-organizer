// 日志：所有输出统一经过脱敏，绝不记录 Cookie、MUSIC_U、验证码、完整手机号。
// 路由层本身也不会把请求头、请求体、查询串交给日志，这里是第二道防线。

const COOKIE_PAIR =
  /\b(MUSIC_[A-Z_]+|__csrf|NMTID|__remember_me|qm_keyst|qqmusic_key|p_skey|skey|pt4_token|qrsig|musickey|Kugoo|token|X-NE-Cookie|X-Auth-Cookie|Cookie)\b"?\s*[=:]\s*"?[^;\s,"'}]+/gi;
const LONG_TOKEN = /[A-Za-z0-9+/_-]{40,}={0,2}/g;
const PHONE = /(?<!\d)(1\d{2})\d{4}(\d{4})(?!\d)/g;
const CAPTCHA_FIELD = /("?captcha"?\s*[:=]\s*"?)\d{3,8}/gi;

/** 字符串脱敏。 */
export function redact(input) {
  let s = typeof input === "string" ? input : safeToString(input);
  s = s.replace(COOKIE_PAIR, "$1=[已隐藏]");
  s = s.replace(CAPTCHA_FIELD, "$1[已隐藏]");
  s = s.replace(PHONE, "$1****$2");
  s = s.replace(LONG_TOKEN, "[已隐藏]");
  return s;
}

function safeToString(v) {
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  try {
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  } catch {
    return "[无法序列化]";
  }
}

/** 手机号展示脱敏：13800000000 -> 138****0000 */
export function maskPhone(phone) {
  return String(phone).replace(/^(\d{3})\d{4}(\d{4})$/, "$1****$2");
}

/**
 * 创建日志器。sink 默认使用 console，测试可注入收集器。
 * level: silent 不输出；info 输出请求摘要与错误；error 仅输出错误。
 */
export function createLogger({ level = "info", sink = console } = {}) {
  const emit = (fn, args) => {
    const line = args.map((a) => redact(a)).join(" ");
    fn.call(sink, line);
  };
  return {
    info: (...args) => {
      if (level === "info") emit(sink.log || sink.info, args);
    },
    error: (...args) => {
      if (level !== "silent") emit(sink.error || sink.log, args);
    },
  };
}
