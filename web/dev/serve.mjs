// 开发用静态服务：把 web/ 目录当网站根目录。
// 用法：node web/dev/serve.mjs [--port 8790]
// 若 web/js/config.js 不存在，则临时提供一份默认配置（指向本机 8787 的模拟中转），不会写入磁盘。

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const args = process.argv.slice(2);
const i = args.indexOf("--port");
const PORT = Number(i >= 0 ? args[i + 1] : process.env.PORT || 8790);
const relayArg = args.indexOf("--relay");
const RELAY = relayArg >= 0 ? args[relayArg + 1] : "http://127.0.0.1:8787";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root)) {
    res.writeHead(403);
    res.end("forbidden");
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      if (rel === "/js/config.js") {
        res.writeHead(200, { "Content-Type": MIME[".js"], "Cache-Control": "no-cache" });
        res.end(`export const DEFAULT_RELAY_URL = ${JSON.stringify(RELAY)};\n`);
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(data);
  });
});

const HOST = process.env.HOST || "127.0.0.1";
server.listen(PORT, HOST, () => {
  console.log(`[serve] http://${HOST}:${PORT} root=${root} pid=${process.pid}`);
});
