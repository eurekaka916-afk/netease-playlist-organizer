// 适配器测试：Node 服务器（真实 HTTP）、Cloudflare Worker 入口与边缘缓存、云开发事件格式。
import test from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../adapters/node-server.js";
import { handleEvent } from "../adapters/cloudbase.js";
import worker, { createEdgeCache } from "../adapters/worker.js";
import { createFakeUpstream, SECRET_MUSIC_U, jsonRes } from "./helpers.js";

const quietLogger = { info() {}, error() {} };
const BIG_LIMITS = { RATE_LIMIT_READ: "100000", RATE_LIMIT_LOGIN: "100000", RATE_LIMIT_WIKI: "100000" };

test("node 适配器：默认只监听 127.0.0.1，真实 HTTP 往返，64KB 上限，CORS 预检", async () => {
  const up = createFakeUpstream({});
  const server = await startServer({ port: 0, env: { ...BIG_LIMITS }, fetchImpl: up.fetchImpl, logger: quietLogger });
  try {
    const addr = server.address();
    assert.equal(addr.address, "127.0.0.1");
    const base = `http://127.0.0.1:${addr.port}`;
    const ping = await fetch(`${base}/v1/ping`, { headers: { Origin: "http://localhost:5173" } });
    assert.equal(ping.status, 200);
    assert.equal(ping.headers.get("access-control-allow-origin"), "http://localhost:5173");
    assert.equal((await ping.json()).data.service, "npo-relay");

    const pre = await fetch(`${base}/v1/playlist/add`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:5173", "Access-Control-Request-Method": "POST" },
    });
    assert.equal(pre.status, 204);

    const big = await fetch(`${base}/v1/auth/cookie`, { method: "POST", body: JSON.stringify({ raw: "x".repeat(70 * 1024) }) });
    assert.equal(big.status, 413);
    assert.equal((await big.json()).error.code, "PAYLOAD_TOO_LARGE");

    const nf = await fetch(`${base}/v1/nope`);
    assert.equal(nf.status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("node 适配器：以 socket 地址限流（不信任伪造的 X-Forwarded-For）", async () => {
  const server = await startServer({
    port: 0,
    env: { RATE_LIMIT_READ: "2" },
    fetchImpl: createFakeUpstream({}).fetchImpl,
    logger: quietLogger,
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const codes = [];
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${base}/v1/ping`, { headers: { "X-Forwarded-For": `10.0.0.${i}` } });
      codes.push(r.status);
    }
    assert.deepEqual(codes, [200, 429, 429]);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("云开发适配器：事件 -> 响应格式（GET 查询串、POST base64 请求体、超限）", async () => {
  const up = createFakeUpstream({
    "/weapi/w/nuser/account/get": { code: 200, profile: { userId: 1, nickname: "n", avatarUrl: "a" }, account: { id: 1 } },
    "GET /": () => jsonRes({}),
  });
  const deps = { fetchImpl: up.fetchImpl, logger: quietLogger };
  const env = { ...BIG_LIMITS };
  const ping = await handleEvent(
    { path: "/v1/ping", httpMethod: "GET", headers: { Host: "x.com" }, queryString: {}, requestContext: { sourceIp: "5.5.5.5" } },
    env,
    deps,
  );
  assert.equal(ping.statusCode, 200);
  assert.equal(ping.isBase64Encoded, false);
  assert.equal(JSON.parse(ping.body).data.service, "npo-relay");

  const bad = await handleEvent(
    { path: "/v1/playlist", httpMethod: "GET", headers: {}, queryString: { id: "abc" }, requestContext: { sourceIp: "5.5.5.5" } },
    env,
    deps,
  );
  assert.equal(bad.statusCode, 400);

  const body = Buffer.from(JSON.stringify({ raw: SECRET_MUSIC_U })).toString("base64");
  const login = await handleEvent(
    { path: "/v1/auth/cookie", httpMethod: "POST", headers: { "Content-Type": "application/json" }, body, isBase64Encoded: true, requestContext: { sourceIp: "5.5.5.5" } },
    env,
    deps,
  );
  assert.equal(login.statusCode, 200);
  assert.equal(JSON.parse(login.body).data.account.user_id, 1);

  const huge = await handleEvent(
    { path: "/v1/auth/cookie", httpMethod: "POST", headers: {}, body: "x".repeat(70 * 1024), requestContext: { sourceIp: "5.5.5.5" } },
    env,
    deps,
  );
  assert.equal(huge.statusCode, 413);
});

test("worker 适配器：入口可用，边缘缓存两层读写（内存 + Cache API）", async () => {
  const store = new Map();
  const puts = [];
  globalThis.caches = {
    default: {
      async match(req) {
        return store.get(req.url)?.clone();
      },
      async put(req, res) {
        puts.push({ url: req.url, cacheControl: res.headers.get("cache-control") });
        store.set(req.url, res);
      },
    },
  };
  try {
    const res = await worker.fetch(new Request("https://relay.example.com/v1/ping"), { RATE_LIMIT_READ: "100000", LOG_LEVEL: "silent" });
    assert.equal(res.status, 200);

    const c1 = createEdgeCache();
    await c1.put("wiki:v1:1", { genres: ["流行"] }, 30 * 86400);
    assert.equal(puts.length, 1);
    assert.equal(puts[0].cacheControl, "public, max-age=2592000");
    const c2 = createEdgeCache(); // 全新实例：内存为空，只能从 Cache API 读到
    assert.deepEqual(await c2.get("wiki:v1:1"), { genres: ["流行"] });
    assert.equal(await c2.get("wiki:v1:none"), null);
  } finally {
    delete globalThis.caches;
  }
});

test("worker 适配器：没有 Cache API 时静默降级为内存缓存", async () => {
  delete globalThis.caches;
  const c = createEdgeCache();
  await c.put("k", { a: 1 }, 60);
  assert.deepEqual(await c.get("k"), { a: 1 });
});
