// 中转服务核心：只依赖 Web 标准 API（Request/Response/fetch/crypto.subtle/URL）与纯 JS 哈希，
// 可同时运行在 Node 18+、Cloudflare Workers 与腾讯云开发云函数。
//
// 用法：const handler = createHandler({ cache, env, fetchImpl }); const res = await handler(request, { ip });

import { loadConfig, MAX_BODY_BYTES } from "./config.js";
import { RelayError, badRequest } from "./errors.js";
import { corsHeaders, createOriginMatcher } from "./cors.js";
import { createRateLimiter } from "./ratelimit.js";
import { createLogger } from "./log.js";
import { createMemoryCache } from "./cache.js";
import { parsePlatform } from "./validate.js";
import { createNeteaseClient } from "./netease/client.js";
import { cookieFromHeader, MAX_COOKIE_CHARS } from "./netease/cookies.js";
import { createQqMusicClient } from "./qqmusic/client.js";
import { parseQqCookie } from "./qqmusic/sign.js";
import { createKugouClient } from "./kugou/client.js";
import { parseKugouCookie } from "./kugou/crypto.js";
import { createOwnerGuard } from "./routes/guard.js";
import { ROUTES } from "./routes/index.js";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

const AUTH_PROMPTS = {
  netease: "请先登录网易云账号",
  qq: "请先登录 QQ 音乐账号",
  kugou: "请先登录酷狗音乐账号",
};

function jsonResponse(status, payload, extraHeaders) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...JSON_HEADERS, ...(extraHeaders || {}) },
  });
}

function errorPayload(code, message) {
  return { ok: false, error: { code, message } };
}

/** 读取并解析 JSON 请求体，严格限制大小（含无 Content-Length 的流式请求）。 */
async function readJsonBody(request) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new RelayError(413, "PAYLOAD_TOO_LARGE", "请求内容太大了，单次最多 64KB");
  }
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      try {
        await reader.cancel();
      } catch {
        /* 忽略 */
      }
      throw new RelayError(413, "PAYLOAD_TOO_LARGE", "请求内容太大了，单次最多 64KB");
    }
    chunks.push(value);
  }
  if (total === 0) return {};
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(merged));
  } catch {
    throw badRequest("请求内容不是有效的 JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw badRequest("请求内容必须是 JSON 对象");
  }
  return parsed;
}

function clientIp(request, info) {
  if (info && info.ip) return String(info.ip);
  const cf = request.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}

function parsePlatformCookie(platform, headerCookie) {
  if (!headerCookie || headerCookie.length > MAX_COOKIE_CHARS) return null;
  if (platform === "qq") return parseQqCookie(headerCookie);
  if (platform === "kugou") return parseKugouCookie(headerCookie);
  return cookieFromHeader(headerCookie);
}

/** 缓存读写失败不应拖垮请求：降级为未命中。 */
function guardCache(cache, logger) {
  return {
    async get(key) {
      try {
        return await cache.get(key);
      } catch (e) {
        logger.error("cache.get 失败", e);
        return null;
      }
    },
    async put(key, value, ttl) {
      try {
        await cache.put(key, value, ttl);
      } catch (e) {
        logger.error("cache.put 失败", e);
      }
    },
  };
}

/**
 * @param {object} opts
 * @param {{get:Function,put:Function}} [opts.cache] 共享缓存，缺省为内存 LRU
 * @param {Record<string,string>} [opts.env] 环境变量
 * @param {typeof fetch} [opts.fetchImpl] 上游请求实现，测试可注入
 * @param {object} [opts.logger] 日志器（info/error），缺省使用脱敏的 console
 * @param {() => number} [opts.now] 毫秒时钟，测试可注入
 * @param {(ms:number) => Promise<void>} [opts.sleep] 延时，测试可注入
 * @param {() => number} [opts.random] 随机数，测试可注入
 * @returns {(request: Request, info?: {ip?: string}) => Promise<Response>}
 */
export function createHandler({ cache, env = {}, fetchImpl, logger, now, sleep, random } = {}) {
  const cfg = loadConfig(env);
  const clock = now || (() => Date.now());
  const doSleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const rnd = random || Math.random;
  const log = logger || createLogger({ level: cfg.logLevel });
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const sharedCache = guardCache(cache || createMemoryCache({ now: clock }), log);

  const ne = createNeteaseClient({ fetchImpl: doFetch, sleep: doSleep, timeoutMs: cfg.upstreamTimeoutMs });
  const qq = createQqMusicClient({
    fetchImpl: doFetch,
    sleep: doSleep,
    now: clock,
    random: rnd,
    timeoutMs: cfg.upstreamTimeoutMs,
  });
  const kg = createKugouClient({
    fetchImpl: doFetch,
    sleep: doSleep,
    now: clock,
    random: rnd,
    timeoutMs: cfg.upstreamTimeoutMs,
  });
  const guard = createOwnerGuard({ ne, qq, kg, ttlSec: cfg.ownerCacheTtlSec, now: clock });
  const limiter = createRateLimiter({ limits: cfg.limits, now: clock });
  const originAllowed = createOriginMatcher(cfg.allowOrigins);
  const routeIndex = new Map(ROUTES.map((r) => [`${r.method} ${r.path}`, r]));
  const knownPaths = new Set(ROUTES.map((r) => r.path));

  return async function handle(request, info = {}) {
    const started = clock();
    const url = new URL(request.url);
    let pathname = url.pathname;
    if (cfg.basePath && pathname.startsWith(cfg.basePath)) pathname = pathname.slice(cfg.basePath.length) || "/";
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, "");

    const origin = request.headers.get("origin");
    let cors = {};
    let status = 500;

    const finish = (res) => {
      status = res.status;
      log.info(`${request.method} ${pathname} ${status} ${clock() - started}ms`);
      return res;
    };

    try {
      if (origin) {
        if (!originAllowed(origin)) {
          return finish(
            jsonResponse(
              403,
              errorPayload("ORIGIN_NOT_ALLOWED", "这个网站没有被允许使用本中转服务，请检查中转的 ALLOW_ORIGINS 配置"),
            ),
          );
        }
        cors = corsHeaders(origin);
      }

      if (request.method === "OPTIONS") {
        return finish(new Response(null, { status: 204, headers: cors }));
      }

      const route = routeIndex.get(`${request.method} ${pathname}`);
      if (!route) {
        if (knownPaths.has(pathname)) {
          return finish(jsonResponse(405, errorPayload("METHOD_NOT_ALLOWED", "不支持这种请求方式"), cors));
        }
        return finish(jsonResponse(404, errorPayload("NOT_FOUND", "接口不存在"), cors));
      }

      const rl = limiter.take(clientIp(request, info), route.limit);
      if (!rl.allowed) {
        throw new RelayError(429, "RATE_LIMITED", `请求太频繁了，请 ${rl.retryAfterSec} 秒后再试`, {
          "Retry-After": String(rl.retryAfterSec),
        });
      }

      const body = route.body ? await readJsonBody(request) : {};
      const rawPlatform =
        url.searchParams.get("platform") ||
        (body && body.platform) ||
        request.headers.get("x-platform") ||
        "netease";
      const platform = parsePlatform(rawPlatform);

      const headerCookie = request.headers.get("x-auth-cookie") || request.headers.get("x-ne-cookie");
      const cookie = parsePlatformCookie(platform, headerCookie);
      if (route.auth && !cookie) {
        throw new RelayError(401, "UNAUTHORIZED", AUTH_PROMPTS[platform] || AUTH_PROMPTS.netease);
      }

      const ctx = {
        request,
        query: url.searchParams,
        body,
        platform,
        cookie,
        cfg,
        cache: sharedCache,
        fetchImpl: doFetch,
        ne,
        qq,
        kg,
        guard,
        now: clock,
        sleep: doSleep,
        random: rnd,
        log,
      };
      const data = await route.handler(ctx);
      return finish(jsonResponse(200, { ok: true, data }, cors));
    } catch (e) {
      if (e instanceof RelayError) {
        return finish(jsonResponse(e.status, errorPayload(e.code, e.message), { ...cors, ...(e.headers || {}) }));
      }
      log.error("未预期的内部错误", e);
      return finish(jsonResponse(500, errorPayload("INTERNAL", "服务出了点问题，请稍后再试"), cors));
    }
  };
}
