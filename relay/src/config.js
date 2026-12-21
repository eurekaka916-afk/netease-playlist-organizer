// 环境变量解析：所有配置都有安全默认值，非法值回退默认值而不是抛错。

export const VERSION = "2.3.0";
export const SERVICE_NAME = "npo-relay";
export const MAX_BODY_BYTES = 64 * 1024;

const DEFAULT_ALLOW_ORIGINS = "http://localhost:*,http://127.0.0.1:*";

function readInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/**
 * 限速类别（每分钟令牌数）。突发容量取每分钟额度的一半（至少 1）。
 * RATE_LIMIT_READ / WIKI / WRITE / LOGIN
 */
const RATE_DEFAULTS = { read: 90, wiki: 120, write: 90, login: 12 };

export function loadConfig(env = {}) {
  const origins = String(env.ALLOW_ORIGINS ?? DEFAULT_ALLOW_ORIGINS)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const limits = {};
  for (const [cls, def] of Object.entries(RATE_DEFAULTS)) {
    limits[cls] = readInt(env[`RATE_LIMIT_${cls.toUpperCase()}`], def, 1, 100000);
  }

  let basePath = String(env.BASE_PATH ?? "").trim();
  if (basePath && !basePath.startsWith("/")) basePath = `/${basePath}`;
  basePath = basePath.replace(/\/+$/, "");

  return {
    allowOrigins: origins,
    limits,
    wikiTtlDays: readInt(env.WIKI_TTL_DAYS, 30, 1, 365),
    ownerCacheTtlSec: readInt(env.OWNER_CACHE_TTL_SECONDS, 120, 5, 3600),
    upstreamTimeoutMs: readInt(env.UPSTREAM_TIMEOUT_MS, 15000, 1000, 60000),
    basePath,
    logLevel: String(env.LOG_LEVEL ?? "info").toLowerCase(),
  };
}
