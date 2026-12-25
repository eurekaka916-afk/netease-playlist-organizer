// 路由、安全与行为单元测试：全部使用注入的假 fetchImpl，不访问真实网络。
import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNT_OK,
  SECRET_CAPTCHA,
  SECRET_COOKIE,
  SECRET_MUSIC_U,
  SECRET_PHONE,
  jsonRes,
  makeRelay,
  playlistDetailRoute,
  songDetailRoute,
  userPlaylistRoute,
} from "./helpers.js";
import { createMemoryCache } from "../src/cache.js";
import { redact, maskPhone } from "../src/log.js";
import { createOriginMatcher } from "../src/cors.js";

const AUTH = { "x-ne-cookie": SECRET_COOKIE };
const ORIGIN_OK = "http://localhost:5173";

const wikiBody = (genre = "流行") => ({
  code: 200,
  data: {
    blocks: [
      {
        code: "SONG_PLAY_ABOUT_SONG_BASIC",
        creatives: [
          {
            creativeType: "tag",
            uiElement: { mainTitle: { title: "曲风" } },
            resources: [{ uiElement: { mainTitle: { title: genre } } }],
          },
          {
            creativeType: "tag",
            uiElement: { mainTitle: { title: "推荐标签" } },
            resources: [{ uiElement: { mainTitle: { title: "治愈" } } }, { uiElement: { mainTitle: { title: "安静" } } }],
          },
          { creativeType: "language", uiElement: { mainTitle: { title: "语种" }, textLinks: [{ text: "国语" }] } },
          { creativeType: "bpm", uiElement: { mainTitle: { title: "BPM" }, textLinks: [{ text: "96" }] } },
          {
            creativeType: "tag",
            uiElement: { mainTitle: { title: "影视节目" } },
            resources: [{ uiElement: { mainTitle: { title: "某剧" } } }],
          },
        ],
      },
    ],
  },
});
const WIKI_PATH = "/weapi/song/play/about/block/page";

// ---------- 通用：ping / 路由 / CORS ----------

test("ping 返回契约字段", async () => {
  const r = makeRelay();
  const res = await r.call("/v1/ping");
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.service, "npo-relay");
  assert.equal(res.json.data.version, "2.4.0");
  assert.equal(typeof res.json.data.time, "number");
});

test("未开放的路径 404，方法不对 405，且不会请求上游", async () => {
  const r = makeRelay();
  assert.equal((await r.call("/")).status, 404);
  assert.equal((await r.call("/v1/proxy?url=https://music.163.com")).status, 404);
  assert.equal((await r.call("/v1/ping", { method: "POST" })).status, 405);
  assert.equal((await r.call("/v1/ping", { method: "DELETE" })).status, 405);
  assert.equal(r.upstream.calls.length, 0);
});

test("CORS：默认放行 localhost/127.0.0.1 任意端口，其它来源 403 且不带放行头", async () => {
  const r = makeRelay();
  for (const o of ["http://localhost:5173", "http://127.0.0.1:8080", "http://localhost"]) {
    const res = await r.call("/v1/ping", { origin: o });
    assert.equal(res.status, 200, o);
    assert.equal(res.headers.get("access-control-allow-origin"), o);
    assert.equal(res.headers.get("vary"), "Origin");
  }
  const bad = await r.call("/v1/ping", { origin: "https://evil.example.com" });
  assert.equal(bad.status, 403);
  assert.equal(bad.json.error.code, "ORIGIN_NOT_ALLOWED");
  assert.equal(bad.headers.get("access-control-allow-origin"), null);
  const trick = await r.call("/v1/ping", { origin: "http://localhost.evil.com" });
  assert.equal(trick.status, 403);
});

test("CORS 预检：允许方法与请求头正确，非白名单 403", async () => {
  const r = makeRelay({ env: { ALLOW_ORIGINS: "https://me.github.io" } });
  const ok = await r.call("/v1/playlist/add", {
    method: "OPTIONS",
    origin: "https://me.github.io",
    headers: { "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-ne-cookie" },
  });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://me.github.io");
  assert.equal(ok.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
  assert.equal(
    ok.headers.get("access-control-allow-headers"),
    "Content-Type, X-NE-Cookie, X-Auth-Cookie, X-Platform",
  );
  const bad = await r.call("/v1/playlist/add", { method: "OPTIONS", origin: "https://other.github.io" });
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get("access-control-allow-origin"), null);
});

test("CORS 白名单规则：通配子域、端口通配、精确匹配、星号", () => {
  const m = createOriginMatcher(["*.example.com", "https://app.foo.org", "http://localhost:*"]);
  assert.ok(m("https://a.example.com"));
  assert.ok(m("http://a.b.example.com:8080"));
  assert.ok(!m("https://example.com"), "通配子域不应匹配根域名");
  assert.ok(!m("https://evilexample.com"));
  assert.ok(!m("https://a.example.com.evil.com"));
  assert.ok(m("https://app.foo.org"));
  assert.ok(!m("http://app.foo.org"));
  assert.ok(!m("https://app.foo.org:444"));
  assert.ok(m("http://localhost:3000"));
  assert.ok(!m("http://localhost:abc"));
  assert.ok(createOriginMatcher(["*"])("https://anything.dev"));
  assert.ok(!createOriginMatcher([])("https://a.com"));
});

test("响应在错误时同样带上 CORS 头", async () => {
  const r = makeRelay();
  const res = await r.call("/v1/playlist?id=abc", { origin: ORIGIN_OK });
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN_OK);
});

// ---------- 限流 / 体积 ----------

test("限流：超出令牌桶返回 429 与 Retry-After，时间推进后恢复，不同 IP 互不影响", async () => {
  let t = 1_000_000;
  const r = makeRelay({ env: { RATE_LIMIT_READ: "2" }, now: () => t });
  assert.equal((await r.call("/v1/ping")).status, 200);
  const second = await r.call("/v1/ping");
  assert.equal(second.status, 429);
  assert.equal(second.json.error.code, "RATE_LIMITED");
  assert.ok(Number(second.headers.get("retry-after")) >= 1);
  assert.equal((await r.call("/v1/ping", { ip: "9.9.9.9" })).status, 200);
  t += 31_000; // 每分钟 2 个，补充一个需 30 秒
  assert.equal((await r.call("/v1/ping")).status, 200);
});

test("写接口与登录接口使用各自更严的桶", async () => {
  const r = makeRelay({ env: { RATE_LIMIT_LOGIN: "2" } });
  assert.equal((await r.call("/v1/auth/cookie", { method: "POST", json: { raw: "" } })).status, 400);
  assert.equal((await r.call("/v1/auth/cookie", { method: "POST", json: { raw: "" } })).status, 429);
  assert.equal((await r.call("/v1/ping")).status, 200, "读桶不受登录桶影响");
});

test("请求体上限 64KB：声明长度超限与流式超限都被拒绝", async () => {
  const r = makeRelay();
  const big = "x".repeat(70 * 1024);
  const a = await r.call("/v1/auth/cookie", { method: "POST", rawBody: JSON.stringify({ raw: big }) });
  assert.equal(a.status, 413);
  assert.equal(a.json.error.code, "PAYLOAD_TOO_LARGE");
  const b = await r.call("/v1/auth/cookie", {
    method: "POST",
    headers: { "content-length": String(70 * 1024) },
    rawBody: "{}",
  });
  assert.equal(b.status, 413);
  const ok = await r.call("/v1/auth/cookie", { method: "POST", json: { raw: "" } });
  assert.equal(ok.status, 400);
});

test("请求体不是 JSON 对象时 400", async () => {
  const r = makeRelay();
  assert.equal((await r.call("/v1/auth/cookie", { method: "POST", rawBody: "not json" })).status, 400);
  assert.equal((await r.call("/v1/auth/cookie", { method: "POST", rawBody: "[1,2]" })).status, 400);
});

// ---------- /v1/playlist ----------

test("playlist：成功时字段与桌面版一致，playable 判定正确，并按 300 首分批", async () => {
  const ids = Array.from({ length: 301 }, (_, i) => i + 1);
  const sleeps = [];
  const r = makeRelay({
    sleepLog: sleeps,
    routes: { "/api/v6/playlist/detail": playlistDetailRoute(ids), "/api/v3/song/detail": songDetailRoute() },
  });
  const res = await r.call("/v1/playlist?id=3778678");
  assert.equal(res.status, 200);
  const d = res.json.data;
  assert.equal(d.playlist_id, 3778678);
  assert.equal(d.name, "测试歌单");
  assert.equal(d.trackCount, 301);
  assert.equal(d.songs.length, 301);
  assert.deepEqual(Object.keys(d.songs[0]).sort(), [
    "album", "alia", "artist_ids", "artists", "dt", "fee", "id", "name", "originCoverType", "playable", "pop", "publishTime", "tns",
  ].sort());
  assert.deepEqual(d.songs[0].artists, ["歌手甲", "歌手乙"]);
  assert.deepEqual(d.songs[0].artist_ids, [1, 2]);
  assert.equal(d.songs[6].playable, "unavailable");
  assert.equal(d.songs[4].playable, "vip");
  assert.equal(d.songs[0].playable, "ok");
  assert.equal(r.upstream.count("/api/v3/song/detail"), 2);
  assert.ok(sleeps.includes(250), "批间应有礼貌间隔");
  assert.equal(r.upstream.calls[0].cookie, "", "匿名请求不应带 Cookie");
});

test("playlist：参数校验", async () => {
  const r = makeRelay();
  for (const q of ["", "?id=", "?id=abc", "?id=-1", "?id=1.5", "?id=0", "?id=99999999999999999999", "?id=1;2"]) {
    const res = await r.call(`/v1/playlist${q}`);
    assert.equal(res.status, 400, q);
    assert.equal(res.json.ok, false);
    assert.ok(res.json.error.message.length > 0);
  }
  assert.equal(r.upstream.calls.length, 0);
});

test("playlist：空歌单 404 PLAYLIST_EMPTY，不返回空列表", async () => {
  const r = makeRelay({ routes: { "/api/v6/playlist/detail": playlistDetailRoute([]) } });
  const res = await r.call("/v1/playlist?id=5");
  assert.equal(res.status, 404);
  assert.equal(res.json.error.code, "PLAYLIST_EMPTY");
});

test("playlist：歌单不存在、业务码异常、上游 HTTP 错误、超时、断网", async () => {
  let r = makeRelay({ routes: { "/api/v6/playlist/detail": { code: 404 } } });
  assert.equal((await r.call("/v1/playlist?id=5")).json.error.code, "PLAYLIST_NOT_FOUND");

  r = makeRelay({ routes: { "/api/v6/playlist/detail": { code: 500 } } });
  let res = await r.call("/v1/playlist?id=5");
  assert.equal(res.status, 502);
  assert.equal(res.json.error.code, "UPSTREAM_ERROR");

  r = makeRelay({ routes: { "/api/v6/playlist/detail": () => new Response("oops", { status: 500 }) } });
  assert.equal((await r.call("/v1/playlist?id=5")).status, 502);

  r = makeRelay({ routes: { "/api/v6/playlist/detail": () => new Response("blocked", { status: 460 }) } });
  res = await r.call("/v1/playlist?id=5");
  assert.equal(res.status, 502);
  assert.match(res.json.error.message, /风控/);

  r = makeRelay({
    routes: {
      "/api/v6/playlist/detail": () => {
        throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
      },
    },
  });
  res = await r.call("/v1/playlist?id=5");
  assert.equal(res.status, 504);
  assert.equal(res.json.error.code, "UPSTREAM_TIMEOUT");

  r = makeRelay({
    routes: {
      "/api/v6/playlist/detail": () => {
        throw new TypeError("fetch failed");
      },
    },
  });
  assert.equal((await r.call("/v1/playlist?id=5")).status, 502);

  r = makeRelay({ routes: { "/api/v6/playlist/detail": () => new Response("<html>", { status: 200 }) } });
  assert.equal((await r.call("/v1/playlist?id=5")).status, 502);
});

test("playlist：歌曲详情批次业务码异常时整体失败", async () => {
  const r = makeRelay({
    routes: { "/api/v6/playlist/detail": playlistDetailRoute([1, 2]), "/api/v3/song/detail": { code: 400 } },
  });
  const res = await r.call("/v1/playlist?id=5");
  assert.equal(res.status, 502);
});

test("playlist：带 X-NE-Cookie 时转发 Cookie，首次为空则回退 weapi 读取私密歌单", async () => {
  const r = makeRelay({
    routes: {
      "/api/v6/playlist/detail": playlistDetailRoute([]),
      "/weapi/v6/playlist/detail": playlistDetailRoute([1, 2, 3]),
      "/api/v3/song/detail": songDetailRoute(),
    },
  });
  const res = await r.call("/v1/playlist?id=9", { headers: AUTH });
  assert.equal(res.status, 200);
  assert.equal(res.json.data.songs.length, 3);
  const weapiCall = r.upstream.calls.find((c) => c.path === "/weapi/v6/playlist/detail");
  assert.deepEqual(weapiCall.payload, { id: 9, n: 1000, s: 8, csrf_token: "csrfsecret1234" });
  assert.match(weapiCall.search, /csrf_token=csrfsecret1234/);
  assert.ok(weapiCall.cookie.includes(`MUSIC_U=${SECRET_MUSIC_U}`));
  assert.ok(r.upstream.calls[0].cookie.includes("MUSIC_U="));
});

test("playlist：未登录读取到私密歌单（无曲目）时提示先登录", async () => {
  const r = makeRelay({ routes: { "/api/v6/playlist/detail": playlistDetailRoute([]) } });
  const res = await r.call("/v1/playlist?id=9");
  assert.equal(res.status, 404);
  assert.match(res.json.error.message, /登录/);
});

test("playlist：伪造的 X-NE-Cookie（无 MUSIC_U 或含非法字符）被当作匿名", async () => {
  const r = makeRelay({ routes: { "/api/v6/playlist/detail": playlistDetailRoute([1]), "/api/v3/song/detail": songDetailRoute() } });
  await r.call("/v1/playlist?id=9", { headers: { "x-ne-cookie": "foo=bar; evil=a b" } });
  assert.equal(r.upstream.calls[0].cookie, "");
});

// ---------- /v1/wiki ----------

test("wiki：字段与桌面版一致，重复 ID 去重，部分失败返回 null", async () => {
  const r = makeRelay({
    routes: {
      [WIKI_PATH]: (call) => {
        if (call.payload.songId === 2) return { code: 200, data: { blocks: [] } };
        if (call.payload.songId === 3) return { code: 500 };
        return wikiBody();
      },
    },
  });
  const res = await r.call("/v1/wiki?ids=1,2,3,1,1");
  assert.equal(res.status, 200);
  const items = res.json.data.items;
  assert.deepEqual(Object.keys(items), ["1", "2", "3"]);
  assert.deepEqual(items["1"].genres, ["流行"]);
  assert.deepEqual(items["1"].tags, ["治愈", "安静"]);
  assert.equal(items["1"].language, "国语");
  assert.equal(items["1"].bpm, 96);
  assert.deepEqual(items["1"].ost, ["某剧"]);
  assert.equal(items["1"].empty, false);
  assert.equal(typeof items["1"].fetched_at, "number");
  assert.equal(items["2"].empty, true);
  assert.equal(items["2"].bpm, null);
  assert.equal(items["3"], null);
  assert.equal(r.upstream.count(WIKI_PATH), 3, "重复 ID 只请求一次");
});

test("wiki：上游整体异常时每个 ID 都是 null，而不是整体报错", async () => {
  const r = makeRelay({
    routes: {
      [WIKI_PATH]: () => {
        throw new TypeError("fetch failed");
      },
    },
  });
  const res = await r.call("/v1/wiki?ids=1,2");
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.data.items, { 1: null, 2: null });
});

test("wiki：命中共享缓存后不再请求上游；失败结果不入缓存", async () => {
  const r = makeRelay({
    routes: { [WIKI_PATH]: (call) => (call.payload.songId === 9 ? { code: 500 } : wikiBody()) },
  });
  await r.call("/v1/wiki?ids=1,2,9");
  assert.equal(r.upstream.count(WIKI_PATH), 3);
  const again = await r.call("/v1/wiki?ids=1,2,9");
  assert.equal(r.upstream.count(WIKI_PATH), 4, "仅失败的 9 号被重试");
  assert.ok(again.json.data.items["1"] && again.json.data.items["2"]);
  assert.equal(again.json.data.items["9"], null);
});

test("wiki：成功结果 TTL 默认 30 天、empty 结果 3 天，WIKI_TTL_DAYS 可调", async () => {
  const puts = [];
  const base = createMemoryCache();
  const cache = {
    get: (k) => base.get(k),
    put: (k, v, ttl) => {
      puts.push([k, ttl]);
      return base.put(k, v, ttl);
    },
  };
  let r = makeRelay({
    cache,
    routes: { [WIKI_PATH]: (call) => (call.payload.songId === 2 ? { code: 200, data: { blocks: [] } } : wikiBody()) },
  });
  await r.call("/v1/wiki?ids=1,2");
  const ttl = Object.fromEntries(puts);
  assert.equal(ttl["wiki:v1:1"], 30 * 86400);
  assert.equal(ttl["wiki:v1:2"], 3 * 86400);

  puts.length = 0;
  r = makeRelay({ cache: createMemoryCache(), env: { WIKI_TTL_DAYS: "7" }, routes: { [WIKI_PATH]: wikiBody() } });
  const spy = [];
  const base2 = createMemoryCache();
  r = makeRelay({
    env: { WIKI_TTL_DAYS: "7" },
    cache: { get: (k) => base2.get(k), put: (k, v, t) => (spy.push(t), base2.put(k, v, t)) },
    routes: { [WIKI_PATH]: wikiBody() },
  });
  await r.call("/v1/wiki?ids=1");
  assert.deepEqual(spy, [7 * 86400]);
});

test("wiki：缓存过期后重新请求", async () => {
  let t = 0;
  const r = makeRelay({
    now: () => t,
    cache: createMemoryCache({ now: () => t }),
    routes: { [WIKI_PATH]: wikiBody() },
  });
  await r.call("/v1/wiki?ids=1");
  t += 29 * 86400 * 1000;
  await r.call("/v1/wiki?ids=1");
  assert.equal(r.upstream.count(WIKI_PATH), 1);
  t += 2 * 86400 * 1000;
  await r.call("/v1/wiki?ids=1");
  assert.equal(r.upstream.count(WIKI_PATH), 2);
});

test("wiki：内部最多 4 并发，且每次请求前有 60 到 140 毫秒的间隔", async () => {
  const sleeps = [];
  const r = makeRelay({
    sleepLog: sleeps,
    routes: {
      [WIKI_PATH]: async () => {
        await new Promise((res) => setTimeout(res, 5));
        return wikiBody();
      },
    },
  });
  const ids = Array.from({ length: 20 }, (_, i) => i + 1).join(",");
  const res = await r.call(`/v1/wiki?ids=${ids}`);
  assert.equal(res.status, 200);
  assert.equal(r.upstream.count(WIKI_PATH), 20);
  assert.ok(r.upstream.maxInflight() <= 4, `并发 ${r.upstream.maxInflight()} 超过 4`);
  assert.ok(r.upstream.maxInflight() >= 2, "应当真的并发");
  assert.equal(sleeps.length, 20);
  assert.ok(sleeps.every((s) => s >= 60 && s <= 140));
});

test("wiki：参数校验与不转发 Cookie", async () => {
  const r = makeRelay({ routes: { [WIKI_PATH]: wikiBody() } });
  const many = Array.from({ length: 21 }, (_, i) => i + 1).join(",");
  for (const q of ["", "?ids=", `?ids=${many}`, "?ids=1,a", "?ids=1,,", "?ids=-5", "?ids=1.2"]) {
    const res = await r.call(`/v1/wiki${q}`);
    assert.equal(res.status, 400, q);
  }
  assert.equal(r.upstream.calls.length, 0);
  await r.call("/v1/wiki?ids=1", { headers: AUTH });
  assert.equal(r.upstream.calls[0].cookie, "", "百科与用户无关，不应转发登录 Cookie");
});

// ---------- 登录 ----------

test("qr/create：返回 unikey、qr_url 与内联 SVG，使用 type=3 与 os/appver Cookie", async () => {
  const r = makeRelay({ routes: { "/weapi/login/qrcode/unikey": { code: 200, unikey: "11111111-2222-3333-4444-555555555555" } } });
  const res = await r.call("/v1/auth/qr/create", { method: "POST" });
  assert.equal(res.status, 200);
  const d = res.json.data;
  assert.equal(d.unikey, "11111111-2222-3333-4444-555555555555");
  assert.equal(d.qr_url, "https://music.163.com/login?codekey=11111111-2222-3333-4444-555555555555");
  assert.match(d.qr_svg, /^<svg /);
  assert.deepEqual(r.upstream.calls[0].payload, { type: 3, csrf_token: "" });
  assert.equal(r.upstream.calls[0].cookie, "os=pc; appver=3.0.18");
});

test("qr/create：上游失败返回 502", async () => {
  const r = makeRelay({ routes: { "/weapi/login/qrcode/unikey": { code: 500 } } });
  assert.equal((await r.call("/v1/auth/qr/create", { method: "POST" })).status, 502);
});

test("qr/check：800/801/802 状态映射，非法 unikey 400", async () => {
  const codes = { a1111111: 801, b2222222: 800, c3333333: 802 };
  const r = makeRelay({
    routes: {
      "/weapi/login/qrcode/client/login": (call) => ({
        code: codes[call.payload.key],
        message: "x",
        nickname: "小红",
        avatarUrl: "http://p/b.jpg",
      }),
    },
  });
  const r801 = await r.call("/v1/auth/qr/check?unikey=a1111111");
  assert.equal(r801.json.data.code, 801);
  assert.ok(r801.json.data.message);
  assert.equal((await r.call("/v1/auth/qr/check?unikey=b2222222")).json.data.code, 800);
  const r802 = await r.call("/v1/auth/qr/check?unikey=c3333333");
  assert.equal(r802.json.data.code, 802);
  assert.equal(r802.json.data.nickname, "小红");
  for (const q of ["", "?unikey=", "?unikey=a b", "?unikey=../..", "?unikey=short"]) {
    assert.equal((await r.call(`/v1/auth/qr/check${q}`)).status, 400, q);
  }
  assert.deepEqual(r.upstream.calls[0].payload, { type: 3, key: "a1111111", noCheckToken: true, csrf_token: "" });
});

test("qr/check：803 时合并 Set-Cookie 并返回 cookie 与 account", async () => {
  const r = makeRelay({
    routes: {
      "/weapi/login/qrcode/client/login": () =>
        jsonRes(
          { code: 803, message: "ok", cookie: "MUSIC_U=bodyfallback; Path=/; Max-Age=999; __csrf=bodycsrf; Expires=Wed, 21 Oct 2037 07:28:00 GMT" },
          { setCookie: [`MUSIC_U=${SECRET_MUSIC_U}; Path=/; Max-Age=1296000; HttpOnly`, "__csrf=hdrcsrf; Path=/", "gone=; Max-Age=0; Path=/"] },
        ),
      "/weapi/w/nuser/account/get": ACCOUNT_OK,
    },
  });
  const res = await r.call("/v1/auth/qr/check?unikey=abcdefgh1234");
  assert.equal(res.status, 200);
  const d = res.json.data;
  assert.equal(d.code, 803);
  assert.deepEqual(d.account, { user_id: 42, nickname: "小明", avatar_url: "http://p/a.jpg" });
  assert.ok(d.cookie.includes(`MUSIC_U=${SECRET_MUSIC_U}`), "响应头优先于响应体");
  assert.ok(d.cookie.includes("__csrf=hdrcsrf"));
  assert.ok(d.cookie.includes("os=pc") && d.cookie.includes("appver=3.0.18"));
  assert.ok(!/Max-Age|Expires|Path|gone=/i.test(d.cookie), "不应混入 Cookie 属性或已删除项");
  const acct = r.upstream.calls.find((c) => c.path === "/weapi/w/nuser/account/get");
  assert.ok(acct.cookie.includes(`MUSIC_U=${SECRET_MUSIC_U}`));
});

test("qr/check：8821 风控与未知码", async () => {
  let code = 8821;
  const r = makeRelay({ routes: { "/weapi/login/qrcode/client/login": () => ({ code }) } });
  const a = await r.call("/v1/auth/qr/check?unikey=abcdefgh1234");
  assert.equal(a.json.data.code, 8821);
  assert.match(a.json.data.message, /安全验证/);
  code = 123;
  assert.equal((await r.call("/v1/auth/qr/check?unikey=abcdefgh1234")).status, 502);
});

test("cookie 登录：纯 MUSIC_U、完整 Cookie 串都能验证并补齐 os/appver/__csrf", async () => {
  const r = makeRelay({
    routes: {
      "GET /": () => jsonRes({}, { setCookie: ["__csrf=fromhome; Path=/"] }),
      "/weapi/w/nuser/account/get": ACCOUNT_OK,
    },
  });
  let res = await r.call("/v1/auth/cookie", { method: "POST", json: { raw: `"${SECRET_MUSIC_U}"` } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.data.account, { user_id: 42, nickname: "小明", avatar_url: "http://p/a.jpg" });
  assert.equal(res.json.data.cookie, `os=pc; appver=3.0.18; MUSIC_U=${SECRET_MUSIC_U}; __csrf=fromhome`);

  res = await r.call("/v1/auth/cookie", { method: "POST", json: { raw: `NMTID=abc; MUSIC_U=${SECRET_MUSIC_U};\n__csrf=mine` } });
  assert.equal(res.status, 200);
  assert.ok(res.json.data.cookie.includes("__csrf=mine"));
  assert.ok(res.json.data.cookie.includes("NMTID=abc"));
});

test("cookie 登录：缺少 MUSIC_U 返回 400，验证失败返回 401，上游断网返回 502", async () => {
  let r = makeRelay({ routes: { "GET /": () => jsonRes({}), "/weapi/w/nuser/account/get": { code: 200, profile: null, account: null } } });
  assert.equal((await r.call("/v1/auth/cookie", { method: "POST", json: { raw: "foo=bar" } })).status, 400);
  assert.equal((await r.call("/v1/auth/cookie", { method: "POST", json: {} })).status, 400);
  assert.equal((await r.call("/v1/auth/cookie", { method: "POST", json: { raw: 123 } })).status, 400);
  const bad = await r.call("/v1/auth/cookie", { method: "POST", json: { raw: `MUSIC_U=${SECRET_MUSIC_U}` } });
  assert.equal(bad.status, 401);
  assert.equal(bad.json.error.code, "UNAUTHORIZED");

  r = makeRelay({
    routes: {
      "GET /": () => jsonRes({}),
      "/weapi/w/nuser/account/get": () => {
        throw new TypeError("fetch failed");
      },
    },
  });
  assert.equal((await r.call("/v1/auth/cookie", { method: "POST", json: { raw: SECRET_MUSIC_U } })).status, 502);
});

// ---------- 需要登录的接口 ----------

test("需要登录的接口：缺少或无效 X-NE-Cookie 返回 401，且不请求上游", async () => {
  const r = makeRelay();
  for (const [m, p] of [
    ["GET", "/v1/me"],
    ["GET", "/v1/me/playlists"],
    ["GET", "/v1/playlist/tracks?id=1"],
    ["POST", "/v1/playlist/create"],
    ["POST", "/v1/playlist/add"],
    ["POST", "/v1/playlist/remove"],
  ]) {
    const res = await r.call(p, { method: m, json: m === "POST" ? {} : undefined });
    assert.equal(res.status, 401, p);
    assert.equal(res.json.error.code, "UNAUTHORIZED");
  }
  assert.equal((await r.call("/v1/me", { headers: { "x-ne-cookie": "os=pc" } })).status, 401);
  assert.equal(r.upstream.calls.length, 0);
});

test("me：成功；登录失效时 401 并提示重新登录", async () => {
  let acct = ACCOUNT_OK;
  const r = makeRelay({ routes: { "/weapi/w/nuser/account/get": () => acct } });
  const ok = await r.call("/v1/me", { headers: AUTH });
  assert.deepEqual(ok.json.data.account, { user_id: 42, nickname: "小明", avatar_url: "http://p/a.jpg" });
  acct = { code: 200, profile: null, account: null };
  const bad = await r.call("/v1/me", { headers: AUTH });
  assert.equal(bad.status, 401);
  assert.equal(bad.json.error.message, "登录已失效，请重新登录");
});

test("me/playlists：分页拉全、默认仅自建、include_subscribed=1 含收藏", async () => {
  const r = makeRelay({
    routes: { "/weapi/w/nuser/account/get": ACCOUNT_OK, "/weapi/user/playlist": userPlaylistRoute(130) },
  });
  const own = await r.call("/v1/me/playlists", { headers: AUTH });
  assert.equal(own.status, 200);
  const list = own.json.data.playlists;
  assert.equal(list.length, 130 - 13); // 130 个里每 10 个有一个是收藏（i%10==5）
  assert.deepEqual(Object.keys(list[0]).sort(), ["creator_name", "id", "is_owner", "name", "privacy", "specialType", "trackCount"]);
  assert.equal(list[0].specialType, 5);
  assert.ok(list.every((p) => p.is_owner));
  assert.equal(r.upstream.count("/weapi/user/playlist"), 2, "应分两页拉取");
  const offsets = r.upstream.calls.filter((c) => c.path === "/weapi/user/playlist").map((c) => c.payload.offset);
  assert.deepEqual(offsets, [0, 100]);

  const all = await r.call("/v1/me/playlists?include_subscribed=1", { headers: AUTH });
  assert.equal(all.json.data.playlists.length, 130);
  assert.ok(all.json.data.playlists.some((p) => !p.is_owner));
  assert.equal((await r.call("/v1/me/playlists?include_subscribed=maybe", { headers: AUTH })).status, 400);
});

test("playlist/tracks：返回 track_ids，参数校验", async () => {
  const r = makeRelay({ routes: { "/weapi/v6/playlist/detail": playlistDetailRoute([5, 6, 7]) } });
  const res = await r.call("/v1/playlist/tracks?id=123", { headers: AUTH });
  assert.deepEqual(res.json.data, { track_ids: [5, 6, 7] });
  assert.deepEqual(r.upstream.calls[0].payload, { id: 123, n: 1000, s: 0, csrf_token: "csrfsecret1234" });
  assert.equal((await r.call("/v1/playlist/tracks?id=x", { headers: AUTH })).status, 400);
});

test("playlist/tracks：未登录态返回 301 时转为 401", async () => {
  const r = makeRelay({ routes: { "/weapi/v6/playlist/detail": { code: 301 } } });
  assert.equal((await r.call("/v1/playlist/tracks?id=123", { headers: AUTH })).status, 401);
});

test("playlist/create：默认隐私歌单，privacy=false 为公开；名称与类型校验", async () => {
  const r = makeRelay({
    routes: { "/weapi/playlist/create": (c) => ({ code: 200, id: 555, playlist: { id: 555, name: c.payload.name } }) },
  });
  let res = await r.call("/v1/playlist/create", { method: "POST", headers: AUTH, json: { name: " 夜跑 " } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.data, { id: 555, name: "夜跑", privacy: true });
  assert.deepEqual(r.upstream.calls[0].payload, { name: "夜跑", privacy: "10", type: "NORMAL", csrf_token: "csrfsecret1234" });
  res = await r.call("/v1/playlist/create", { method: "POST", headers: AUTH, json: { name: "公开", privacy: false } });
  assert.equal(r.upstream.calls[1].payload.privacy, "0");
  assert.equal(res.json.data.privacy, false);
  for (const body of [{}, { name: "" }, { name: "a".repeat(41) }, { name: "ab\ncd" }, { name: 5 }, { name: "ok", privacy: "yes" }]) {
    assert.equal((await r.call("/v1/playlist/create", { method: "POST", headers: AUTH, json: body })).status, 400, JSON.stringify(body));
  }
});

function writeRoutes(extra = {}) {
  return {
    "/weapi/w/nuser/account/get": ACCOUNT_OK,
    "/weapi/user/playlist": userPlaylistRoute(30),
    "/weapi/playlist/manipulate/tracks": { code: 200 },
    ...extra,
  };
}

test("playlist/add：成功转发单批，200 与 502 都视为成功", async () => {
  let code = 200;
  const r = makeRelay({ routes: writeRoutes({ "/weapi/playlist/manipulate/tracks": () => ({ code }) }) });
  let res = await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [3, 2, 1] } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.data, { added: 3 });
  const call = r.upstream.calls.find((c) => c.path === "/weapi/playlist/manipulate/tracks");
  assert.deepEqual(call.payload, { op: "add", pid: 1001, trackIds: "[3,2,1]", imme: "true", csrf_token: "csrfsecret1234" });
  code = 502;
  res = await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [1] } });
  assert.equal(res.status, 200);
  code = 404;
  res = await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [1] } });
  assert.equal(res.status, 502);
  code = 301;
  res = await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [1] } });
  assert.equal(res.status, 401);
});

test("playlist/remove：成功只认 200", async () => {
  let code = 200;
  const r = makeRelay({ routes: writeRoutes({ "/weapi/playlist/manipulate/tracks": () => ({ code }) }) });
  let res = await r.call("/v1/playlist/remove", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [1, 2] } });
  assert.deepEqual(res.json.data, { removed: 2 });
  assert.equal(r.upstream.calls.find((c) => c.path === "/weapi/playlist/manipulate/tracks").payload.op, "del");
  code = 502;
  res = await r.call("/v1/playlist/remove", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [1] } });
  assert.equal(res.status, 502);
});

test("写接口参数校验：pid 与 track_ids（最多 50、必须整数）", async () => {
  const r = makeRelay({ routes: writeRoutes() });
  const ids51 = Array.from({ length: 51 }, (_, i) => i + 1);
  const bodies = [
    {},
    { pid: 1001 },
    { pid: "abc", track_ids: [1] },
    { pid: 1001, track_ids: [] },
    { pid: 1001, track_ids: ids51 },
    { pid: 1001, track_ids: [1, "x"] },
    { pid: 1001, track_ids: [1.5] },
    { pid: 1001, track_ids: [-1] },
    { pid: 1001, track_ids: "1,2" },
    { pid: 1001, track_ids: [null] },
  ];
  for (const op of ["add", "remove"]) {
    for (const b of bodies) {
      assert.equal((await r.call(`/v1/playlist/${op}`, { method: "POST", headers: AUTH, json: b })).status, 400, `${op} ${JSON.stringify(b).slice(0, 40)}`);
    }
  }
  assert.equal(r.upstream.calls.length, 0, "校验失败时不应请求上游");
  const exactly50 = Array.from({ length: 50 }, (_, i) => i + 1);
  assert.equal((await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: exactly50 } })).status, 200);
});

test("写保护：红心歌单（specialType=5）403 PROTECTED_PLAYLIST，且不会调用写入接口", async () => {
  const r = makeRelay({ routes: writeRoutes() });
  for (const op of ["add", "remove"]) {
    const res = await r.call(`/v1/playlist/${op}`, { method: "POST", headers: AUTH, json: { pid: 1000, track_ids: [1] } });
    assert.equal(res.status, 403, op);
    assert.equal(res.json.error.code, "PROTECTED_PLAYLIST");
    assert.match(res.json.error.message, /我喜欢/);
  }
  assert.equal(r.upstream.count("/weapi/playlist/manipulate/tracks"), 0);
});

test("写保护：不属于当前用户的歌单（收藏的别人歌单、不存在的歌单）一律 403", async () => {
  const r = makeRelay({ routes: writeRoutes() });
  const others = [1005, 1015]; // i%10==5 为他人歌单
  for (const pid of [...others, 999999]) {
    const res = await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid, track_ids: [1] } });
    assert.equal(res.status, 403, String(pid));
    assert.equal(res.json.error.code, "PROTECTED_PLAYLIST");
  }
  assert.equal(r.upstream.count("/weapi/playlist/manipulate/tracks"), 0);
});

test("写保护校验结果短时缓存：多批写入只拉一次歌单列表，过期后重拉", async () => {
  let t = 1_000_000;
  const r = makeRelay({ now: () => t, routes: writeRoutes() });
  for (let i = 0; i < 4; i++) {
    const res = await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [i + 1] } });
    assert.equal(res.status, 200);
  }
  assert.equal(r.upstream.count("/weapi/user/playlist"), 1, "歌单列表只应拉取一次");
  assert.equal(r.upstream.count("/weapi/w/nuser/account/get"), 1);
  t += 121_000;
  await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [9] } });
  assert.equal(r.upstream.count("/weapi/user/playlist"), 1 + 1, "缓存过期后重新校验（拉取一次，分页数以实际为准）");
});

test("新建歌单后立刻写入：新歌单被登记，不会被误判为他人歌单", async () => {
  const r = makeRelay({
    routes: writeRoutes({ "/weapi/playlist/create": { code: 200, id: 777777, playlist: { id: 777777, name: "新" } } }),
  });
  // 先让缓存建立（不含 777777）
  await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [1] } });
  const created = await r.call("/v1/playlist/create", { method: "POST", headers: AUTH, json: { name: "新" } });
  assert.equal(created.json.data.id, 777777);
  const res = await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 777777, track_ids: [1] } });
  assert.equal(res.status, 200);
});

test("不同登录凭证的写保护缓存互相隔离", async () => {
  const r = makeRelay({ routes: writeRoutes() });
  await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [1] } });
  await r.call("/v1/playlist/add", {
    method: "POST",
    headers: { "x-ne-cookie": "MUSIC_U=anotheruser123456; __csrf=zzz" },
    json: { pid: 1001, track_ids: [1] },
  });
  assert.equal(r.upstream.count("/weapi/w/nuser/account/get"), 2);
});

// ---------- 日志与脱敏 ----------

test("日志脱敏函数：Cookie、MUSIC_U、验证码、长令牌、手机号", () => {
  assert.equal(maskPhone("13812345678"), "138****5678");
  const dirty = `Cookie: MUSIC_U=${SECRET_MUSIC_U}; __csrf=abc phone 13812345678 {"captcha":"987654"} token ${"A".repeat(60)}`;
  const clean = redact(dirty);
  assert.ok(!clean.includes(SECRET_MUSIC_U));
  assert.ok(!clean.includes("13812345678"));
  assert.ok(!clean.includes("987654"));
  assert.ok(!clean.includes("A".repeat(40)));
  assert.ok(clean.includes("138****5678"));
});

test("日志里没有 Cookie、MUSIC_U、验证码和完整手机号（成功与失败路径都覆盖）", async () => {
  const r = makeRelay({
    routes: {
      ...writeRoutes(),
      "/api/v6/playlist/detail": playlistDetailRoute([1]),
      "/api/v3/song/detail": songDetailRoute(),
      "/weapi/playlist/create": () => {
        throw new Error(`boom Cookie: ${SECRET_COOKIE} phone ${SECRET_PHONE} captcha=${SECRET_CAPTCHA}`);
      },
    },
  });
  await r.call("/v1/playlist?id=1", { headers: AUTH });
  await r.call("/v1/auth/cookie", { method: "POST", json: { raw: SECRET_COOKIE } });
  await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1001, track_ids: [1] } });
  await r.call("/v1/playlist/add", { method: "POST", headers: AUTH, json: { pid: 1000, track_ids: [1] } });
  await r.call("/v1/playlist/create", { method: "POST", headers: AUTH, json: { name: "x" } });
  await r.call("/v1/me", { headers: { "x-ne-cookie": "bad" } });
  assert.ok(r.logs.length >= 6, "应当有请求日志");
  const all = r.logs.join("\n");
  for (const secret of [SECRET_MUSIC_U, "csrfsecret1234", SECRET_PHONE, SECRET_CAPTCHA, "x-ne-cookie"]) {
    assert.ok(!all.toLowerCase().includes(secret.toLowerCase()), `日志泄露了：${secret}`);
  }
  assert.ok(!/\?/.test(all), "日志不应包含查询串");
});

test("默认日志器写入 console 前脱敏（真实 console 输出断言）", async () => {
  const { createHandler } = await import("../src/core.js");
  const lines = [];
  const orig = { log: console.log, error: console.error, info: console.info };
  console.log = (...a) => lines.push(a.join(" "));
  console.error = (...a) => lines.push(a.join(" "));
  console.info = (...a) => lines.push(a.join(" "));
  try {
    const h = createHandler({
      env: { RATE_LIMIT_READ: "100000" },
      fetchImpl: async () => {
        throw new Error(`leak Cookie: ${SECRET_COOKIE} ${SECRET_PHONE}`);
      },
      sleep: async () => {},
    });
    const req = new Request("http://x/v1/playlist/tracks?id=1", { headers: { "x-ne-cookie": SECRET_COOKIE } });
    await h(req, { ip: "1.1.1.1" });
    // 触发未预期异常，确认走脱敏路径
    const h2 = createHandler({
      env: {},
      fetchImpl: async () => {
        throw new RangeError(`weird ${SECRET_MUSIC_U}`);
      },
    });
    await h2(new Request("http://x/v1/ping"), { ip: "2.2.2.2" });
  } finally {
    Object.assign(console, orig);
  }
  assert.ok(lines.length >= 2);
  const all = lines.join("\n");
  assert.ok(!all.includes(SECRET_MUSIC_U) && !all.includes(SECRET_PHONE) && !all.includes("csrfsecret1234"));
});

test("未预期异常返回 500 且信息不含内部细节", async () => {
  const r = makeRelay({
    cache: {
      get: async () => null,
      put: async () => {},
    },
    routes: {
      "/api/v6/playlist/detail": () => ({ code: 200, playlist: { trackIds: 5 } }), // trackIds 不是数组 -> 内部 TypeError
    },
  });
  const res = await r.call("/v1/playlist?id=1");
  assert.equal(res.status, 500);
  assert.equal(res.json.error.code, "INTERNAL");
  assert.ok(!/TypeError|map|undefined/.test(res.text));
});

test("缓存读写抛错时降级为未命中，请求仍成功", async () => {
  const r = makeRelay({
    cache: {
      get: async () => {
        throw new Error("cache down");
      },
      put: async () => {
        throw new Error("cache down");
      },
    },
    routes: { [WIKI_PATH]: wikiBody() },
  });
  const res = await r.call("/v1/wiki?ids=1");
  assert.equal(res.status, 200);
  assert.ok(res.json.data.items["1"]);
});

test("上游请求只发往 music.163.com，且带桌面版相同的请求头", async () => {
  const r = makeRelay({ routes: { "/api/v6/playlist/detail": playlistDetailRoute([1]), "/api/v3/song/detail": songDetailRoute() } });
  await r.call("/v1/playlist?id=1");
  for (const c of r.upstream.calls) {
    assert.equal(new URL(c.url).hostname, "music.163.com");
    assert.equal(c.headers.get("referer"), "https://music.163.com/");
    assert.equal(c.headers.get("origin"), "https://music.163.com");
    assert.match(c.headers.get("user-agent"), /Chrome\/124/);
  }
});
