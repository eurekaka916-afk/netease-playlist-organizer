// Cloudflare Workers 适配器（module worker）。
// 共享缓存分两层：实例内存（快，仅当前 isolate 可见）+ Cache API（同一数据中心共享）。
// 注意：Cache API 在 workers.dev 域名下通常不生效，建议绑定自定义域名；不生效时自动退化为仅内存缓存。

import { createHandler } from "../src/core.js";
import { createMemoryCache } from "../src/cache.js";

const CACHE_ORIGIN = "https://npo-relay-cache.invalid/";

export function createEdgeCache() {
  const mem = createMemoryCache({ maxEntries: 2000 });
  const edge = () => (typeof caches !== "undefined" ? caches.default : null);
  const keyReq = (key) => new Request(CACHE_ORIGIN + encodeURIComponent(key));
  return {
    async get(key) {
      const hit = await mem.get(key);
      if (hit) return hit;
      try {
        const c = edge();
        const res = c && (await c.match(keyReq(key)));
        if (res) {
          const value = await res.json();
          const ttl = Number(res.headers.get("x-npo-ttl")) || 3600;
          await mem.put(key, value, Math.min(ttl, 3600));
          return value;
        }
      } catch {
        /* Cache API 不可用时静默降级 */
      }
      return null;
    },
    async put(key, value, ttlSeconds) {
      await mem.put(key, value, Math.min(ttlSeconds, 3600));
      try {
        const c = edge();
        if (c) {
          await c.put(
            keyReq(key),
            new Response(JSON.stringify(value), {
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": `public, max-age=${ttlSeconds}`,
                "x-npo-ttl": String(ttlSeconds),
              },
            }),
          );
        }
      } catch {
        /* 忽略 */
      }
    },
  };
}

let handler = null;

export default {
  async fetch(request, env) {
    if (!handler) handler = createHandler({ cache: createEdgeCache(), env: env || {} });
    return handler(request);
  },
};
