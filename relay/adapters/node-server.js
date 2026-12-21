// Node 适配器：本地开发与自部署。内存 LRU 缓存；默认监听 127.0.0.1:8787。
//   PORT  监听端口（默认 8787）
//   HOST  监听地址（默认 127.0.0.1；要对外提供服务时显式设置，例如 0.0.0.0）
//   TRUST_PROXY=1  位于可信反向代理之后时，用 X-Forwarded-For 识别客户端 IP 做限流
// 其余环境变量见 README（ALLOW_ORIGINS、RATE_LIMIT_*、WIKI_TTL_DAYS 等）。

import http from "node:http";
import { webcrypto } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createHandler } from "../src/core.js";
import { createMemoryCache } from "../src/cache.js";
import { MAX_BODY_BYTES } from "../src/config.js";

// Node 18 没有全局 crypto，这里补齐，核心代码保持只依赖 Web 标准 API
if (!globalThis.crypto) globalThis.crypto = webcrypto;

const TOO_LARGE = JSON.stringify({
  ok: false,
  error: { code: "PAYLOAD_TOO_LARGE", message: "请求内容太大了，单次最多 64KB" },
});

/**
 * 启动服务。options 主要用于测试与联调注入：cache、fetchImpl、logger、env。
 * @returns {Promise<http.Server>}
 */
export function startServer(options = {}) {
  const env = options.env || process.env;
  const port = Number(options.port ?? env.PORT ?? 8787);
  const host = options.host ?? env.HOST ?? "127.0.0.1";
  const trustProxy = String(env.TRUST_PROXY || "") === "1";
  const cache = options.cache || createMemoryCache({ maxEntries: Number(env.CACHE_MAX_ENTRIES) || 20000 });
  const handler = createHandler({ cache, env, fetchImpl: options.fetchImpl, logger: options.logger });

  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      let total = 0;
      let tooLarge = false;
      if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
        for await (const chunk of req) {
          total += chunk.length;
          if (total > MAX_BODY_BYTES) {
            tooLarge = true;
            break;
          }
          chunks.push(chunk);
        }
      }
      if (tooLarge) {
        res.writeHead(413, { "Content-Type": "application/json; charset=utf-8", Connection: "close" });
        res.end(TOO_LARGE);
        req.destroy();
        return;
      }

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) for (const item of v) headers.append(k, item);
        else if (v !== undefined) headers.set(k, v);
      }
      const request = new Request(`http://${req.headers.host || "localhost"}${req.url}`, {
        method: req.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      const response = await handler(request, { ip: trustProxy ? undefined : req.socket.remoteAddress });
      const out = {};
      response.headers.forEach((v, k) => {
        out[k] = v;
      });
      res.writeHead(response.status, out);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: { code: "INTERNAL", message: "服务出了点问题，请稍后再试" } }));
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  startServer().then((server) => {
    const addr = server.address();
    console.log(`npo-relay 已启动：http://${addr.address}:${addr.port}/v1/ping`);
    const stop = () => server.close(() => process.exit(0));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
}
