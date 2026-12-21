// 开发用模拟中转：遵守 docs/mobile-architecture.md 第 3 节，只用 Node 内置模块。
// 用法：node web/dev/mock-relay.mjs [--port 8787] [--latency 80]
// 歌单 ID：3778678 为 200 首（有 web/test/fixtures/hot200.json 时用它，否则内置假数据）；
//          99999 为 1500 首（压测长列表）；1001 为私密歌单（需要登录）。
// 控制接口（仅开发）：POST /__mock/set 修改行为，GET /__mock/state 查看内部状态。

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argVal = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const PORT = Number(argVal("port", process.env.MOCK_PORT || 8787));
let LATENCY = Number(argVal("latency", 80));

const behavior = {
  failAdd: false, // 新增请求返回 502
  failAddOnce: 0, // 前 N 次新增失败
  unauthorized: false, // 所有登录接口返回 401
  rateLimitWiki: 0, // 前 N 次 wiki 返回 429
  wikiNullEvery: 0, // 每 N 个 ID 里有 1 个返回 null（模拟上游失败）
  offline: false, // 直接断开连接
  wikiFailBatches: 0, // 前 N 个 wiki 请求返回 502
};
const counters = { wiki: 0, add: 0, remove: 0, create: 0, requests: 0 };

// ---------- 假数据 ----------
const ZH_TITLES = ["晴天", "夜曲", "稻香", "七里香", "后来", "平凡之路", "成都", "南山南", "起风了", "光年之外", "告白气球", "小幸运", "体面", "红玫瑰", "十年", "好久不见", "海阔天空", "光辉岁月", "富士山下", "无地自容", "理想", "消愁", "斑马斑马", "漠河舞厅", "孤勇者", "大鱼", "嘉宾", "阿衣莫", "万疆", "千千阙歌", "春风十里", "凉凉", "虚拟", "知我", "来迟", "纸短情长", "追光者", "演员", "丑八怪", "刚好遇见你"];
const ZH_ARTISTS = ["周杰伦", "陈奕迅", "毛不易", "李荣浩", "薛之谦", "朴树", "赵雷", "马頔", "Beyond", "邓紫棋", "林俊杰", "五月天", "张学友", "王菲", "李健", "许嵩", "陈粒", "华晨宇", "周深", "田馥甄"];
const EN_TITLES = ["Shape of You", "Blinding Lights", "Someone Like You", "Lose Yourself", "Bad Guy", "Believer", "Counting Stars", "Perfect", "Stay", "Levitating", "Hello", "Happier", "Faded", "Numb", "In the End", "Closer", "Thunder", "Radioactive", "Yellow", "Viva La Vida"];
const EN_ARTISTS = ["Ed Sheeran", "The Weeknd", "Adele", "Eminem", "Billie Eilish", "Imagine Dragons", "OneRepublic", "Justin Bieber", "Dua Lipa", "Linkin Park", "Coldplay", "Alan Walker"];
const JP_TITLES = ["夜に駆ける", "残酷な天使のテーゼ", "千本桜", "紅蓮華", "打上花火", "Lemon", "メルト", "ドライフラワー", "うっせぇわ", "怪物"];
const JP_ARTISTS = ["YOASOBI", "高橋洋子", "初音ミク", "LiSA", "DAOKO", "米津玄師", "優里", "Ado"];
const KR_TITLES = ["봄날", "Dynamite", "Love Dive", "Hype Boy", "Ditto", "Next Level"];
const KR_ARTISTS = ["BTS", "IVE", "NewJeans", "aespa"];
const YUE_TITLES = ["喜欢你", "富士山下", "月半小夜曲", "最佳损友", "旧欢如梦", "容易受伤的女人"];
const YUE_ARTISTS = ["Beyond", "陈奕迅", "李克勤", "张国荣", "王菲"];

const GROUPS = [
  { key: "zh", titles: ZH_TITLES, artists: ZH_ARTISTS, language: "国语", weight: 40, genres: ["流行-华语流行", "民谣-都市民谣", "摇滚-流行摇滚", "流行-国风流行", "嘻哈说唱-中文说唱"] },
  { key: "en", titles: EN_TITLES, artists: EN_ARTISTS, language: "英语", weight: 28, genres: ["流行-欧美流行", "嘻哈说唱-流行说唱", "电子-电子舞曲", "摇滚-另类摇滚", "R&B-当代R&B"] },
  { key: "jp", titles: JP_TITLES, artists: JP_ARTISTS, language: "日语", weight: 12, genres: ["二次元-动漫原声", "二次元-歌声合成", "流行-日系流行", "摇滚-日系摇滚"] },
  { key: "kr", titles: KR_TITLES, artists: KR_ARTISTS, language: "韩语", weight: 6, genres: ["流行-韩语流行", "舞曲-K-Pop"] },
  { key: "yue", titles: YUE_TITLES, artists: YUE_ARTISTS, language: "粤语", weight: 14, genres: ["流行-粤语流行", "摇滚-港式摇滚"] },
];
const TAGS = ["治愈", "浪漫", "伤感", "励志", "怀旧", "夜晚", "清新", "热血", "放松", "回忆", "安静", "甜蜜", "孤独", "运动", "学习"];

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function pickGroup(r) {
  const total = GROUPS.reduce((n, g) => n + g.weight, 0);
  let x = r() * total;
  for (const g of GROUPS) {
    x -= g.weight;
    if (x <= 0) return g;
  }
  return GROUPS[0];
}

function synthSong(index, baseId) {
  const id = baseId + index;
  const r = rng(id * 7919);
  const g = pickGroup(r);
  const title = g.titles[Math.floor(r() * g.titles.length)];
  const artist = g.artists[Math.floor(r() * g.artists.length)];
  const variant = index >= g.titles.length * 2 ? ` (${["Live", "Remix", "Acoustic", "伴奏版", "2.0"][index % 5]})` : "";
  const year = 2003 + Math.floor(r() * 22);
  const roll = r();
  const playable = roll < 0.06 ? "unavailable" : roll < 0.2 ? "vip" : "ok";
  return {
    id,
    name: `${title}${variant}`,
    artists: [artist],
    artist_ids: [100 + (index % 97)],
    album: `${artist}精选 ${year}`,
    publishTime: Date.UTC(year, Math.floor(r() * 12), 1 + Math.floor(r() * 27)),
    dt: 150000 + Math.floor(r() * 150000),
    pop: Math.floor(r() * 100),
    alia: [],
    tns: [],
    originCoverType: 0,
    fee: playable === "vip" ? 1 : 0,
    playable,
    _g: g.key,
  };
}

function synthWiki(song) {
  const g = GROUPS.find((x) => x.key === song._g) || GROUPS[0];
  const r = rng(song.id * 31337);
  const main = g.genres[Math.floor(r() * g.genres.length)];
  const t = [TAGS[Math.floor(r() * TAGS.length)], TAGS[Math.floor(r() * TAGS.length)]];
  const hasOst = r() < 0.08;
  return {
    genres: [main.split("-")[0], main],
    tags: [...new Set(t)],
    language: g.language,
    bpm: r() < 0.9 ? 70 + Math.floor(r() * 100) : null,
    ost: hasOst ? ["电视剧《示例》"] : [],
    empty: false,
    fetched_at: Math.floor(Date.now() / 1000),
  };
}

function loadFixture() {
  const p = path.resolve(here, "../test/fixtures/hot200.json");
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    const songs = Array.isArray(raw) ? raw : raw.songs || (raw.data && raw.data.songs) || null;
    if (!Array.isArray(songs) || !songs.length) return null;
    return { songs, wiki: (!Array.isArray(raw) && (raw.wiki || raw.wikiCache)) || {}, name: raw.name || raw.playlist_name || "热歌榜" };
  } catch (_) {
    return null;
  }
}

const fixture = loadFixture();
const songStore = new Map(); // id -> song（供百科按 ID 查询）
const playlistCache = new Map();

function normalizeSong(s) {
  const artists = Array.isArray(s.artists) ? s.artists.map((a) => (typeof a === "string" ? a : a.name)) : [];
  return {
    id: Number(s.id),
    name: s.name || "",
    artists,
    artist_ids: s.artist_ids || [],
    album: s.album || "",
    publishTime: s.publishTime || 0,
    dt: s.dt || 0,
    pop: s.pop || 0,
    alia: s.alia || [],
    tns: s.tns || [],
    originCoverType: s.originCoverType || 0,
    fee: s.fee || 0,
    playable: s.playable || "ok",
  };
}

function getPlaylist(id) {
  if (playlistCache.has(id)) return playlistCache.get(id);
  let result = null;
  if (id === 3778678) {
    const songs = fixture ? fixture.songs.map(normalizeSong) : Array.from({ length: 200 }, (_, i) => synthSong(i, 1_000_000));
    result = { playlist_id: id, name: fixture ? fixture.name : "云音乐热歌榜", songs };
  } else if (id === 99999) {
    result = { playlist_id: id, name: "压力测试歌单", songs: Array.from({ length: 1500 }, (_, i) => synthSong(i, 2_000_000)) };
  } else if (id === 1001) {
    result = { playlist_id: id, name: "我的私密歌单", private: true, songs: Array.from({ length: 40 }, (_, i) => synthSong(i, 3_000_000)) };
  } else if (id === 2002) {
    result = { playlist_id: id, name: "补充歌单", songs: [...Array.from({ length: 20 }, (_, i) => synthSong(i, 1_000_000)), ...Array.from({ length: 30 }, (_, i) => synthSong(i, 4_000_000))] };
  }
  if (result) {
    for (const s of result.songs) songStore.set(s.id, s);
    result.trackCount = result.songs.length;
    playlistCache.set(id, result);
  }
  return result;
}

function wikiFor(id) {
  if (fixture && fixture.wiki && fixture.wiki[id]) return fixture.wiki[id];
  const s = songStore.get(id);
  if (s && s._g) return synthWiki(s);
  if (s) return synthWiki({ ...s, _g: "zh" });
  // 未知 ID：按空百科返回
  return { genres: [], tags: [], language: "", bpm: null, ost: [], empty: true, fetched_at: Math.floor(Date.now() / 1000) };
}

// ---------- 登录与我的歌单状态 ----------
const MOCK_COOKIE = "MUSIC_U=mock_music_u_value; __csrf=mockcsrf";
const ACCOUNT = {
  user_id: 20240001,
  nickname: "测试用户",
  avatar_url:
    "data:image/svg+xml;utf8," +
    encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#ec4141"/><text x="48" y="62" font-size="44" text-anchor="middle" fill="#fff">测</text></svg>'),
};
const myPlaylists = [
  { id: 1, name: "测试用户喜欢的音乐", trackCount: 30, privacy: 0, specialType: 5, is_owner: true, creator_name: "测试用户" },
  { id: 2, name: "粤语经典", trackCount: 3, privacy: 10, specialType: 0, is_owner: true, creator_name: "测试用户" },
  { id: 3, name: "通勤路上", trackCount: 40, privacy: 0, specialType: 0, is_owner: true, creator_name: "测试用户" },
];
const tracksOf = new Map([
  [1, [1_000_001, 1_000_002]],
  [2, [1_000_001, 1_000_005, 8_000_001]],
  [3, Array.from({ length: 40 }, (_, i) => 3_000_000 + i)],
]);
let nextPid = 900;
let qrPolls = 0;

function hasLogin(req) {
  const c = req.headers["x-ne-cookie"];
  return !!c && c.includes("MUSIC_U=") && !behavior.unauthorized;
}

// ---------- HTTP ----------
function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-NE-Cookie");
  res.setHeader("Access-Control-Max-Age", "600");
}

function send(res, status, body, extraHeaders = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...extraHeaders });
  res.end(JSON.stringify(body));
}
const okJson = (res, data) => send(res, 200, { ok: true, data });
const fail = (res, status, code, message, extra) => send(res, status, { ok: false, error: { code, message } }, extra);

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 64 * 1024) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function qrSvg() {
  // 占位二维码：随机方块图案，仅用于界面展示（不可扫描）
  const r = rng(42);
  let cells = "";
  for (let y = 0; y < 21; y += 1) {
    for (let x = 0; x < 21; x += 1) {
      const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
      if (finder ? x % 6 === 0 || y % 6 === 0 || x % 6 === 0 || ((x % 14) > 1 && (x % 14) < 5 && (y % 14) > 1 && (y % 14) < 5) : r() > 0.5) {
        cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 23 23" shape-rendering="crispEdges"><rect x="-1" y="-1" width="23" height="23" fill="#fff"/><g fill="#000">${cells}</g></svg>`;
}

const server = http.createServer(async (req, res) => {
  counters.requests += 1;
  cors(req, res);
  if (behavior.offline) {
    req.socket.destroy();
    return;
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (p === "/__mock/set" && req.method === "POST") {
      const body = await readBody(req);
      if ("latency" in body) LATENCY = Number(body.latency) || 0;
      for (const k of Object.keys(behavior)) if (k in body) behavior[k] = body[k];
      if (body.reset) {
        Object.assign(behavior, { failAdd: false, failAddOnce: 0, unauthorized: false, rateLimitWiki: 0, wikiNullEvery: 0, offline: false, wikiFailBatches: 0 });
        for (const k of Object.keys(counters)) counters[k] = 0;
      }
      return okJson(res, { behavior, latency: LATENCY });
    }
    if (p === "/__mock/state") {
      return okJson(res, { behavior, counters, latency: LATENCY, myPlaylists, tracks: Object.fromEntries(tracksOf) });
    }
    if (!p.startsWith("/v1/")) return fail(res, 404, "NOT_FOUND", "没有这个接口");
    if (LATENCY) await delay(LATENCY);
    const route = p.slice(3);

    if (route === "/ping") return okJson(res, { service: "npo-relay", version: "2.3.0", time: Math.floor(Date.now() / 1000) });

    if (route === "/playlist") {
      const id = Number(url.searchParams.get("id"));
      if (!Number.isInteger(id) || id <= 0) return fail(res, 400, "BAD_REQUEST", "歌单 ID 必须是整数");
      const pl = getPlaylist(id);
      if (!pl) return fail(res, 400, "EMPTY_PLAYLIST", "没找到这个歌单，或者歌单是空的。");
      if (pl.private && !hasLogin(req)) return fail(res, 401, "UNAUTHORIZED", "这是私密歌单，登录后才能读取。");
      const { private: _p, ...rest } = pl;
      return okJson(res, { ...rest, songs: pl.songs.map(({ _g, ...s }) => s) });
    }

    if (route === "/wiki") {
      const ids = [...new Set((url.searchParams.get("ids") || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      if (!ids.length || ids.length > 20) return fail(res, 400, "BAD_REQUEST", "ids 需要 1 到 20 个整数");
      counters.wiki += 1;
      if (behavior.rateLimitWiki > 0) {
        behavior.rateLimitWiki -= 1;
        return fail(res, 429, "RATE_LIMITED", "请求太频繁，稍后再试。", { "Retry-After": "1" });
      }
      if (behavior.wikiFailBatches > 0) {
        behavior.wikiFailBatches -= 1;
        return fail(res, 502, "UPSTREAM_ERROR", "网易云暂时没响应。");
      }
      const items = {};
      ids.forEach((id, i) => {
        items[id] = behavior.wikiNullEvery && i % behavior.wikiNullEvery === behavior.wikiNullEvery - 1 ? null : wikiFor(id);
      });
      return okJson(res, { items });
    }

    // ----- 登录 -----
    if (route === "/auth/qr/create" && req.method === "POST") {
      qrPolls = 0;
      return okJson(res, { unikey: "mockunikey", qr_url: "https://music.163.com/login?codekey=mockunikey", qr_svg: qrSvg() });
    }
    if (route === "/auth/qr/check") {
      qrPolls += 1;
      if (qrPolls <= 2) return okJson(res, { code: 801, message: "等待扫码" });
      if (qrPolls === 3) return okJson(res, { code: 802, message: "已扫码，等待确认" });
      return okJson(res, { code: 803, message: "登录成功", cookie: MOCK_COOKIE, account: ACCOUNT });
    }

    // ----- 需要登录 -----
    if (["/me", "/me/playlists", "/playlist/tracks", "/playlist/create", "/playlist/add", "/playlist/remove"].includes(route)) {
      if (!hasLogin(req)) return fail(res, 401, "UNAUTHORIZED", "登录已失效，请重新登录。");
    }
    if (route === "/me") return okJson(res, { account: ACCOUNT });
    if (route === "/me/playlists") return okJson(res, { playlists: myPlaylists.map((x) => ({ ...x, trackCount: (tracksOf.get(x.id) || []).length || x.trackCount })) });
    if (route === "/playlist/tracks") {
      const id = Number(url.searchParams.get("id"));
      if (!tracksOf.has(id)) return fail(res, 400, "BAD_REQUEST", "没找到这个歌单");
      return okJson(res, { track_ids: tracksOf.get(id) });
    }
    if (route === "/playlist/create" && req.method === "POST") {
      const b = await readBody(req);
      const name = String(b.name || "").trim();
      if (!name) return fail(res, 400, "BAD_REQUEST", "歌单名不能为空");
      counters.create += 1;
      nextPid += 1;
      myPlaylists.push({ id: nextPid, name, trackCount: 0, privacy: b.privacy ? 10 : 0, specialType: 0, is_owner: true, creator_name: ACCOUNT.nickname });
      tracksOf.set(nextPid, []);
      return okJson(res, { id: nextPid, name, privacy: !!b.privacy });
    }
    if ((route === "/playlist/add" || route === "/playlist/remove") && req.method === "POST") {
      const b = await readBody(req);
      const pid = Number(b.pid);
      const list = Array.isArray(b.track_ids) ? b.track_ids.map(Number) : [];
      if (!list.length || list.length > 50 || list.some((n) => !Number.isInteger(n))) return fail(res, 400, "BAD_REQUEST", "track_ids 需要 1 到 50 个整数");
      const target = myPlaylists.find((x) => x.id === pid);
      if (!target) return fail(res, 403, "PROTECTED_PLAYLIST", "只能写入自己的歌单");
      if (target.specialType === 5) return fail(res, 403, "PROTECTED_PLAYLIST", "红心歌单不允许写入。");
      const cur = tracksOf.get(pid) || [];
      if (route === "/playlist/add") {
        counters.add += 1;
        if (behavior.failAdd || behavior.failAddOnce > 0) {
          if (behavior.failAddOnce > 0) behavior.failAddOnce -= 1;
          return fail(res, 502, "UPSTREAM_ERROR", "网易云那边没接住这批歌，稍后重试。");
        }
        const set = new Set(cur);
        let added = 0;
        for (const id of list) if (!set.has(id)) (set.add(id), (added += 1));
        tracksOf.set(pid, [...set]);
        return okJson(res, { added });
      }
      counters.remove += 1;
      const rm = new Set(list);
      const next = cur.filter((id) => !rm.has(id));
      tracksOf.set(pid, next);
      return okJson(res, { removed: cur.length - next.length });
    }
    return fail(res, 404, "NOT_FOUND", "没有这个接口");
  } catch (err) {
    return fail(res, 400, "BAD_REQUEST", "请求内容不对");
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[mock-relay] http://127.0.0.1:${PORT} pid=${process.pid} fixture=${fixture ? "hot200.json" : "内置假数据"}`);
});
