// 腾讯云开发（CloudBase）云函数 / API 网关集成请求格式适配器。
// 状态：未在真实平台验证。事件字段按腾讯云 API 网关「集成请求」格式编写：
//   { path, httpMethod, headers, queryString / queryStringParameters, body, isBase64Encoded, requestContext: { sourceIp } }
// 如果云函数经 HTTP 访问服务（CloudBase HTTP 触发）使用同样的字段，同样适用；字段名以平台实际为准。
// 环境变量在云函数控制台配置；如网关带有路径前缀（如 /release），设置 BASE_PATH=/release。
// 云函数运行时需 Node.js 18 或更高（需要内置 fetch、WebCrypto）。

import { webcrypto } from "node:crypto";
import { createHandler } from "../src/core.js";
import { createMemoryCache } from "../src/cache.js";
import { MAX_BODY_BYTES } from "../src/config.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

// 云函数实例会被复用，内存缓存在热实例内有效；冷启动后清空（可按需替换成云数据库实现）。
const cache = createMemoryCache({ maxEntries: 5000 });
let handler = null;

function lowerHeaders(h) {
  const out = {};
  for (const [k, v] of Object.entries(h || {})) out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v);
  return out;
}

function buildQuery(event) {
  if (typeof event.queryString === "string") return event.queryString;
  const params = event.queryStringParameters || event.queryString || {};
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, x));
    else sp.append(k, String(v));
  }
  return sp.toString();
}

/** 事件 -> Response -> 网关响应，导出以便单测。 */
export async function handleEvent(event, env = process.env, deps = {}) {
  if (!handler) handler = createHandler({ cache, env, ...deps });
  const headers = lowerHeaders(event.headers);
  const method = (event.httpMethod || event.method || "GET").toUpperCase();
  let body;
  if (event.body && method !== "GET" && method !== "HEAD") {
    const buf = event.isBase64Encoded ? Buffer.from(event.body, "base64") : Buffer.from(event.body, "utf8");
    if (buf.length > MAX_BODY_BYTES) {
      return {
        isBase64Encoded: false,
        statusCode: 413,
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          ok: false,
          error: { code: "PAYLOAD_TOO_LARGE", message: "请求内容太大了，单次最多 64KB" },
        }),
      };
    }
    body = buf;
  }
  const qs = buildQuery(event);
  const host = headers.host || "localhost";
  const request = new Request(`https://${host}${event.path || "/"}${qs ? `?${qs}` : ""}`, {
    method,
    headers,
    body,
  });
  const ip = event.requestContext && event.requestContext.sourceIp;
  const res = await handler(request, { ip });
  const outHeaders = {};
  res.headers.forEach((v, k) => {
    outHeaders[k] = v;
  });
  return {
    isBase64Encoded: false,
    statusCode: res.status,
    headers: outHeaders,
    body: await res.text(),
  };
}

export const main_handler = (event) => handleEvent(event);
export const main = main_handler;
