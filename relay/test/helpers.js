import { createDecipheriv } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHandler } from "../src/core.js";
import { createMemoryCache } from "../src/cache.js";
import { FIXED_SEC_KEY, IV, PRESET_KEY } from "../src/netease/weapi.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "../..");

/** 查找仓库虚拟环境里的 Python，可用环境变量 NPO_PYTHON 覆盖。 */
export function findPython() {
  const cands = [
    process.env.NPO_PYTHON,
    path.join(repoRoot, ".venv", "Scripts", "python.exe"),
    path.join(repoRoot, ".venv", "bin", "python"),
  ].filter(Boolean);
  return cands.find((p) => existsSync(p)) || null;
}

export const SECRET_MUSIC_U = "SECRETMUSICU0123456789abcdef0123456789abcdef0123456789abcdef";
export const SECRET_COOKIE = `MUSIC_U=${SECRET_MUSIC_U}; __csrf=csrfsecret1234; os=pc; appver=3.0.18`;
export const SECRET_PHONE = "13812345678";
export const SECRET_CAPTCHA = "987654";

/** 解密 weapi 请求体，便于假上游读取明文参数。 */
export function decryptWeapi(params) {
  const d1 = createDecipheriv("aes-128-cbc", FIXED_SEC_KEY, IV);
  const first = Buffer.concat([d1.update(Buffer.from(params, "base64")), d1.final()]).toString("utf8");
  const d2 = createDecipheriv("aes-128-cbc", PRESET_KEY, IV);
  const plain = Buffer.concat([d2.update(Buffer.from(first, "base64")), d2.final()]).toString("utf8");
  return JSON.parse(plain);
}

export function jsonRes(obj, { status = 200, setCookie = [] } = {}) {
  const h = new Headers({ "content-type": "application/json" });
  for (const c of setCookie) h.append("set-cookie", c);
  return new Response(JSON.stringify(obj), { status, headers: h });
}

/** 假上游：路由键为路径（或 "METHOD 路径"），值为对象或 (call) => 对象/Response。 */
export function createFakeUpstream(routes) {
  const calls = [];
  let inflight = 0;
  let maxInflight = 0;
  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    if (u.hostname !== "music.163.com" || u.protocol !== "https:") {
      throw new Error(`请求了非法上游：${u.origin}`);
    }
    const headers = new Headers(init.headers || {});
    const call = {
      url: u.href,
      path: u.pathname,
      search: u.search,
      method: init.method || "GET",
      headers,
      cookie: headers.get("cookie") || "",
      form: null,
      payload: null,
    };
    if (init.body) {
      call.form = Object.fromEntries(new URLSearchParams(String(init.body)));
      if (call.form.params) call.payload = decryptWeapi(call.form.params);
    }
    calls.push(call);
    const handler = routes[`${call.method} ${u.pathname}`] ?? routes[u.pathname];
    if (!handler) throw new Error(`未模拟的上游路径：${u.pathname}`);
    inflight++;
    maxInflight = Math.max(maxInflight, inflight);
    try {
      const r = typeof handler === "function" ? await handler(call) : handler;
      return r instanceof Response ? r : jsonRes(r);
    } finally {
      inflight--;
    }
  }
  return {
    fetchImpl,
    calls,
    count: (path) => calls.filter((c) => c.path === path).length,
    maxInflight: () => maxInflight,
  };
}

const BIG = 100000;
/** 组装一个带假上游的中转实例。 */
export function makeRelay({ routes = {}, env = {}, cache, now, sleepLog } = {}) {
  const upstream = createFakeUpstream(routes);
  const logs = [];
  const logger = {
    info: (...a) => logs.push(a.join(" ")),
    error: (...a) => logs.push(a.map((x) => (x instanceof Error ? `${x.name}: ${x.message}` : String(x))).join(" ")),
  };
  const mergedEnv = {
    RATE_LIMIT_READ: BIG,
    RATE_LIMIT_WIKI: BIG,
    RATE_LIMIT_WRITE: BIG,
    RATE_LIMIT_LOGIN: BIG,
    ...env,
  };
  const theCache = cache || createMemoryCache();
  const handler = createHandler({
    cache: theCache,
    env: mergedEnv,
    fetchImpl: upstream.fetchImpl,
    logger,
    now,
    sleep: async (ms) => {
      if (sleepLog) sleepLog.push(ms);
    },
    random: () => 0.5,
  });

  async function call(path, { method = "GET", headers = {}, json, rawBody, origin, ip = "1.2.3.4" } = {}) {
    const h = new Headers(headers);
    if (origin) h.set("origin", origin);
    let body;
    if (json !== undefined) {
      body = JSON.stringify(json);
      h.set("content-type", "application/json");
    } else if (rawBody !== undefined) {
      body = rawBody;
    }
    const req = new Request(`http://relay.test${path}`, { method, headers: h, body });
    const res = await handler(req, { ip });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { status: res.status, headers: res.headers, json: parsed, text };
  }

  return { call, upstream, logs, cache: theCache };
}

// ---------- 常用假上游数据 ----------

export function songDetailRoute() {
  return (call) => {
    const ids = JSON.parse(call.form.c).map((x) => x.id);
    return {
      code: 200,
      songs: ids.map((id) => ({
        id,
        name: `歌${id}`,
        ar: [{ id: 1, name: "歌手甲" }, { id: 2, name: "歌手乙" }],
        al: { name: "专辑" },
        publishTime: 1600000000000,
        dt: 215000,
        pop: 80,
        alia: [],
        tns: [],
        fee: id % 5 === 0 ? 1 : 0,
      })),
      privileges: ids.map((id) => (id === 7 ? { id, st: -200 } : { id, st: 0 })),
    };
  };
}

export function playlistDetailRoute(ids, extra = {}) {
  return {
    code: 200,
    playlist: { name: "测试歌单", trackCount: ids.length, trackIds: ids.map((id) => ({ id })), ...extra },
  };
}

export const ACCOUNT_OK = {
  code: 200,
  profile: { userId: 42, nickname: "小明", avatarUrl: "http://p/a.jpg" },
  account: { id: 42 },
};

export function userPlaylistRoute(total = 130) {
  const all = [];
  for (let i = 0; i < total; i++) {
    all.push({
      id: 1000 + i,
      name: i === 0 ? "我喜欢的音乐" : `歌单${i}`,
      trackCount: i,
      privacy: 0,
      specialType: i === 0 ? 5 : 0,
      creator: { userId: i % 10 === 5 ? 99 : 42, nickname: i % 10 === 5 ? "别人" : "小明" },
    });
  }
  return (call) => {
    const { offset, limit } = call.payload;
    const page = all.slice(offset, offset + limit);
    return { code: 200, playlist: page, more: offset + limit < all.length };
  };
}

