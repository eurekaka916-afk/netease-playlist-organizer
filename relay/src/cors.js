// CORS 白名单匹配与响应头生成。
// 支持的 ALLOW_ORIGINS 写法：
//   *                          放行任意来源（仅建议本地调试）
//   https://app.example.com    完整来源，精确匹配
//   http://localhost:*         端口通配（可不带端口）
//   *.example.com              子域通配（http/https，任意端口，不含根域名本身）
//   https://*.example.com      带协议的子域通配
//   app.example.com            不带协议的主机名，匹配 http/https

const ALLOW_METHODS = "GET, POST, OPTIONS";
const ALLOW_HEADERS = "Content-Type, X-NE-Cookie, X-Auth-Cookie, X-Platform";

function escapeRegex(s) {
  return s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

/** 把单条白名单规则编译成正则；"*" 返回 null 表示全放行。 */
export function compileOriginRule(rule) {
  const raw = rule.trim().toLowerCase();
  if (raw === "*") return null;
  if (raw === "null") return /^null$/;
  let rest = raw;
  let scheme = "https?://";
  const m = /^(https?):\/\//.exec(rest);
  if (m) {
    scheme = `${m[1]}://`;
    rest = rest.slice(m[0].length);
  }
  rest = rest.replace(/\/+$/, "");
  let portPart = "";
  if (rest.endsWith(":*")) {
    rest = rest.slice(0, -2);
    portPart = "(?::\\d{1,5})?";
  }
  let host = "";
  if (rest.startsWith("*.")) {
    host = `(?:[a-z0-9-]+\\.)+${escapeRegex(rest.slice(2))}`;
    portPart = "(?::\\d{1,5})?"; // 通配子域默认允许任意端口，与文档一致
  } else {
    host = escapeRegex(rest);
  }
  return new RegExp(`^${scheme}${host}${portPart}$`);
}

export function createOriginMatcher(rules) {
  const compiled = [];
  let allowAll = false;
  for (const rule of rules) {
    const re = compileOriginRule(rule);
    if (re === null) allowAll = true;
    else compiled.push(re);
  }
  return (origin) => {
    if (!origin) return false;
    if (allowAll) return true;
    const o = origin.toLowerCase();
    return compiled.some((re) => re.test(o));
  };
}

/** 针对允许的来源生成 CORS 响应头。 */
export function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": ALLOW_METHODS,
    "Access-Control-Allow-Headers": ALLOW_HEADERS,
    "Access-Control-Expose-Headers": "Retry-After",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}
