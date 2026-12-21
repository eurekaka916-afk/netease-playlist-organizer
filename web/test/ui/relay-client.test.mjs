import test from "node:test";
import assert from "node:assert/strict";
import { createRelayClient, RelayError } from "../../js/relay-client.js";

function jsonResp(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

const ok = (data) => jsonResp(200, { ok: true, data });
const noSleep = async () => {};

function make(responses, extra = {}) {
  const calls = [];
  const sleeps = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (typeof next === "function") return next(url, init);
    return next;
  };
  const client = createRelayClient({
    baseUrl: "http://relay.test/",
    fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
  return { client, calls, sleeps };
}

test("成功返回 data，并拼出带 /v1 的地址", async () => {
  const { client, calls } = make([ok({ service: "npo-relay" })]);
  const data = await client.ping();
  assert.equal(data.service, "npo-relay");
  assert.equal(calls[0].url, "http://relay.test/v1/ping");
});

test("带 Cookie 的请求放进 X-NE-Cookie，不带 Cookie 的接口不发", async () => {
  const { client, calls } = make([ok({}), ok({})], { getCookie: () => "MUSIC_U=abc" });
  await client.getMe();
  await client.ping();
  assert.equal(calls[0].init.headers["X-NE-Cookie"], "MUSIC_U=abc");
  assert.equal(calls[1].init.headers["X-NE-Cookie"], undefined);
});

test("5xx 与网络错误自动重试，最多 retries 次", async () => {
  const { client, calls, sleeps } = make([jsonResp(502, { ok: false, error: { code: "UPSTREAM_ERROR", message: "上游错" } }), ok({ done: 1 })]);
  const data = await client.getPlaylist(1);
  assert.equal(data.done, 1);
  assert.equal(calls.length, 2);
  assert.equal(sleeps.length, 1);

  const net = make([() => Promise.reject(new TypeError("fetch failed"))], { retries: 2 });
  await assert.rejects(net.client.ping(), (e) => e instanceof RelayError && e.network && e.code === "NETWORK");
  assert.equal(net.calls.length, 3);
});

test("非幂等请求（创建歌单）网络失败不重试", async () => {
  const { client, calls } = make([() => Promise.reject(new TypeError("fetch failed"))], { getCookie: () => "c=1" });
  await assert.rejects(client.createPlaylist("A", true));
  assert.equal(calls.length, 1);
});

test("加歌与删歌是幂等的，可以重试", async () => {
  const { client, calls } = make([jsonResp(504, { ok: false, error: { code: "UPSTREAM_TIMEOUT", message: "超时" } }), ok({ added: 2 })], {
    getCookie: () => "c=1",
  });
  const r = await client.addTracks(5, [1, 2]);
  assert.equal(r.added, 2);
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[0].init.body), { pid: 5, track_ids: [1, 2] });
});

test("401：带 Cookie 时触发一次登录失效回调，且不重试", async () => {
  let expired = 0;
  const { client, calls } = make([jsonResp(401, { ok: false, error: { code: "UNAUTHORIZED", message: "请登录" } })], {
    getCookie: () => "MUSIC_U=x",
    onAuthExpired: () => {
      expired += 1;
    },
  });
  await assert.rejects(client.getMe(), (e) => e.authExpired === true && e.status === 401);
  assert.equal(expired, 1);
  assert.equal(calls.length, 1);
});

test("401：登录类接口（不带凭证）返回 401 不算登录失效", async () => {
  let expired = 0;
  const { client } = make([jsonResp(401, { ok: false, error: { code: "INVALID_COOKIE", message: "Cookie 无效" } })], {
    getCookie: () => "MUSIC_U=x",
    onAuthExpired: () => {
      expired += 1;
    },
  });
  await assert.rejects(client.qrCheck("abc"), (e) => e.code === "INVALID_COOKIE" && !e.authExpired);
  assert.equal(expired, 0);
});

test("429：按 Retry-After 退避后重试，超过次数才报错", async () => {
  const limited = jsonResp(429, { ok: false, error: { code: "RATE_LIMITED", message: "慢点" } }, { "Retry-After": "2" });
  const { client, calls, sleeps } = make([limited, ok({ items: {} })]);
  const r = await client.getWiki([1, 2]);
  assert.deepEqual(r, { items: {} });
  assert.equal(calls.length, 2);
  assert.ok(sleeps[0] >= 2000, "应至少等 Retry-After 指定的时间");
  assert.match(calls[0].url, /ids=1%2C2/);

  const always = make([limited], { retries429: 2 });
  await assert.rejects(always.client.getWiki([1]), (e) => e.status === 429 && e.code === "RATE_LIMITED");
  assert.equal(always.calls.length, 3);
});

test("超时：请求挂住时按超时报错，并按重试次数重试", async () => {
  const hang = (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  const { client, calls } = make([hang], { timeoutMs: 20, retries: 1 });
  await assert.rejects(client.ping(), (e) => e.code === "TIMEOUT" && e.network);
  assert.equal(calls.length, 2);
});

test("外部取消：抛出 ABORTED，不重试", async () => {
  const ctrl = new AbortController();
  const hang = (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  const { client, calls } = make([hang], { timeoutMs: 5000 });
  const p = client.ping({ signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 10);
  await assert.rejects(p, (e) => e.code === "ABORTED");
  assert.equal(calls.length, 1);
});

test("业务失败（HTTP 200 但 ok:false）与非 JSON 响应", async () => {
  const a = make([jsonResp(200, { ok: false, error: { code: "NEED_VERIFY", message: "网易云要求额外验证，请稍后再试" } })]);
  await assert.rejects(a.client.qrCreate(), (e) => e.code === "NEED_VERIFY" && /稍后/.test(e.message));
  const b = make([jsonResp(200, "<html>oops</html>")]);
  await assert.rejects(b.client.ping(), (e) => e.code === "BAD_RESPONSE");
});

test("403 被保护的操作原样抛出，不重试", async () => {
  const { client, calls } = make([jsonResp(403, { ok: false, error: { code: "PROTECTED_PLAYLIST", message: "红心歌单不能写" } })], {
    getCookie: () => "c=1",
  });
  await assert.rejects(client.addTracks(1, [2]), (e) => e.code === "PROTECTED_PLAYLIST" && e.status === 403);
  assert.equal(calls.length, 1);
});
