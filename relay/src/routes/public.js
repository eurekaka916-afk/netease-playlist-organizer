// 公开接口：ping、公开歌单、百科、分享短链解析（防 SSRF）、跨平台搜歌。
import { SERVICE_NAME, VERSION } from "../config.js";
import { RelayError, badRequest, upstreamError, upstreamTimeout } from "../errors.js";
import { parseId, parsePlatformPlaylistId } from "../validate.js";

const RESOLVE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** 短链与分享页解析封闭域名白名单（逐跳严格精确匹配主机名，防止 SSRF）。 */
export const RESOLVE_ALLOW_HOSTS = new Set([
  "163cn.tv",
  "music.163.com",
  "y.music.163.com",
  "y.qq.com",
  "c.y.qq.com",
  "c6.y.qq.com",
  "i.y.qq.com",
  "t1.kugou.com",
  "t.service.kugou.com",
  "m.kugou.com",
  "www.kugou.com",
  "activity.kugou.com",
]);

const RESOLVE_MAX_HOPS = 4;

export function ping(ctx) {
  return {
    service: SERVICE_NAME,
    version: VERSION,
    time: Math.floor(ctx.now() / 1000),
    platforms: ["netease", "qq", "kugou"],
  };
}

export async function getPlaylist(ctx) {
  if (ctx.platform === "qq") {
    const pid = parsePlatformPlaylistId(ctx.query.get("id"), "qq");
    return ctx.qq.getPlaylist(pid, ctx.cookie || null);
  }
  if (ctx.platform === "kugou") {
    const pid = parsePlatformPlaylistId(ctx.query.get("id"), "kugou");
    return ctx.kg.getPlaylist(pid, ctx.cookie || null);
  }
  const pid = parseId(ctx.query.get("id"), "歌单 ID");
  return ctx.ne.fetchPlaylistTracks(pid, ctx.cookie || null);
}

const WIKI_MAX_IDS = 20;
const WIKI_CONCURRENCY = 4;
const DAY = 86400;

function parseWikiIds(raw) {
  if (!raw) throw badRequest("请提供要查询的歌曲 ID，用英文逗号分隔");
  const parts = raw.split(",").map((s) => s.trim());
  if (parts.some((s) => s === "")) throw badRequest("歌曲 ID 列表里有空项，请检查逗号");
  const ids = [];
  const seen = new Set();
  for (const p of parts) {
    const id = parseId(p, "歌曲 ID");
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  if (ids.length === 0) throw badRequest("请提供要查询的歌曲 ID，用英文逗号分隔");
  if (ids.length > WIKI_MAX_IDS) throw badRequest(`一次最多查询 ${WIKI_MAX_IDS} 首歌的百科`);
  return ids;
}

/** 失败或未缓存的 ID 以 null 返回，由客户端重试，不让整体报错。 */
export async function getWiki(ctx) {
  if (ctx.platform !== "netease") {
    const raw = ctx.query.get("ids");
    if (!raw) throw badRequest("请提供要查询的歌曲 ID，用英文逗号分隔");
    const parts = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0 || parts.length > WIKI_MAX_IDS) {
      throw badRequest(`一次最多查询 ${WIKI_MAX_IDS} 首歌的百科`);
    }
    const items = {};
    for (const id of parts) items[id] = null;
    return { items };
  }

  const ids = parseWikiIds(ctx.query.get("ids"));
  const results = new Map();
  const missing = [];
  for (const id of ids) {
    const cached = await ctx.cache.get(`wiki:v1:${id}`);
    if (cached) results.set(id, cached);
    else missing.push(id);
  }

  const emptyTtl = Math.min(3, ctx.cfg.wikiTtlDays) * DAY;
  const okTtl = ctx.cfg.wikiTtlDays * DAY;
  let cursor = 0;
  async function worker() {
    while (cursor < missing.length) {
      const id = missing[cursor++];
      await ctx.sleep(60 + Math.floor(ctx.random() * 81));
      try {
        const wiki = await ctx.ne.fetchSongWiki(id);
        results.set(id, wiki);
        await ctx.cache.put(`wiki:v1:${id}`, wiki, wiki.empty ? emptyTtl : okTtl);
      } catch {
        results.set(id, null);
      }
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(WIKI_CONCURRENCY, missing.length); i++) workers.push(worker());
  await Promise.all(workers);

  const items = {};
  for (const id of ids) items[String(id)] = results.get(id) ?? null;
  return { items };
}

// ---------- /v1/resolve 分享短链安全解析 ----------

function extractCandidateUrl(raw) {
  if (typeof raw !== "string") throw badRequest("请提供要解析的分享链接 url");
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) throw badRequest("请提供合法的分享链接 url");
  const m = /https?:\/\/[^\s"'<>），。！；]+/i.exec(trimmed);
  const target = m ? m[0] : trimmed;
  let u;
  try {
    u = new URL(target);
  } catch {
    throw badRequest("分享链接格式不正确");
  }
  return u;
}

function assertAllowedResolveUrl(u) {
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw badRequest("仅支持 http 或 https 分享链接", "BAD_URL");
  }
  if (u.username || u.password) {
    throw badRequest("分享链接不能包含认证信息", "BAD_URL");
  }
  const host = u.hostname.toLowerCase();
  if (!RESOLVE_ALLOW_HOSTS.has(host)) {
    throw new RelayError(400, "HOST_NOT_ALLOWED", "该链接域名不在安全解析白名单内");
  }
}

function getParamFromUrlOrHash(u, key) {
  const direct = u.searchParams.get(key);
  if (direct) return direct;
  if (u.hash && u.hash.includes("?")) {
    const idx = u.hash.indexOf("?");
    const sp = new URLSearchParams(u.hash.slice(idx + 1));
    return sp.get(key);
  }
  return null;
}

function extractPlaylistFromUrl(u) {
  const host = u.hostname.toLowerCase();
  const fullPath = `${u.pathname}${u.hash || ""}`;

  // 网易云
  if (host === "music.163.com" || host === "y.music.163.com") {
    const idParam = getParamFromUrlOrHash(u, "id");
    if (idParam && /^[1-9]\d{0,15}$/.test(idParam) && /playlist/i.test(fullPath)) {
      return { platform: "netease", id: idParam };
    }
    const pathMatch = /\/playlist\/([1-9]\d{0,15})(?:\/|$|\?)/.exec(fullPath);
    if (pathMatch) return { platform: "netease", id: pathMatch[1] };
    return null;
  }

  // QQ 音乐
  if (host === "y.qq.com" || host === "i.y.qq.com" || host === "c.y.qq.com" || host === "c6.y.qq.com") {
    const pathMatch = /\/(?:playlist|playsquare)\/([1-9]\d{4,19})(?:\.html)?(?:\/|$|\?)/.exec(fullPath);
    if (pathMatch) return { platform: "qq", id: `qq:${pathMatch[1]}` };
    const dissParam =
      getParamFromUrlOrHash(u, "disstid") ||
      getParamFromUrlOrHash(u, "tid") ||
      (/(?:taoge|playlist|playsquare)/i.test(fullPath) ? getParamFromUrlOrHash(u, "id") : null);
    if (dissParam && /^[1-9]\d{4,19}$/.test(dissParam)) {
      return { platform: "qq", id: `qq:${dissParam}` };
    }
    return null;
  }

  // 酷狗音乐
  if (
    host === "www.kugou.com" ||
    host === "m.kugou.com" ||
    host === "activity.kugou.com" ||
    host === "t1.kugou.com" ||
    host === "t.service.kugou.com"
  ) {
    const gid =
      getParamFromUrlOrHash(u, "global_specialid") ||
      getParamFromUrlOrHash(u, "global_collection_id") ||
      getParamFromUrlOrHash(u, "gid");
    if (gid && /^(?:collection|gcid)_[A-Za-z0-9_]{3,120}$/.test(gid)) {
      return { platform: "kugou", id: `kugou:${gid}` };
    }
    const spPath =
      /\/yy\/special\/single\/([1-9]\d{0,15})\.html/i.exec(fullPath) ||
      /\/plist\/list\/([1-9]\d{0,15})(?:\/|$|\?)/i.exec(fullPath);
    if (spPath) return { platform: "kugou", id: `kugou:sp_${spPath[1]}` };
    const spParam = getParamFromUrlOrHash(u, "specialid");
    if (spParam && /^[1-9]\d{0,15}$/.test(spParam)) {
      return { platform: "kugou", id: `kugou:sp_${spParam}` };
    }
    return null;
  }

  return null;
}

function extractPlaylistFromHtml(u, html) {
  if (!html) return null;
  const host = u.hostname.toLowerCase();
  if (host.endsWith("kugou.com")) {
    const gid = /(collection_\d+_\d+_\d+_\d+)/.exec(html);
    if (gid) return { platform: "kugou", id: `kugou:${gid[1]}` };
    const sp = /special\/single\/([1-9]\d{0,15})\.html/.exec(html);
    if (sp) return { platform: "kugou", id: `kugou:sp_${sp[1]}` };
  }
  if (host.endsWith("qq.com")) {
    const diss = /"disstid"\s*:\s*"?([1-9]\d{4,19})"?/.exec(html) || /playlist\/([1-9]\d{4,19})/.exec(html);
    if (diss) return { platform: "qq", id: `qq:${diss[1]}` };
  }
  if (host.endsWith("163.com") || host === "163cn.tv") {
    const ne = /playlist\?id=([1-9]\d{0,15})/.exec(html);
    if (ne) return { platform: "netease", id: ne[1] };
  }
  return null;
}

async function readLimitedText(res, maxBytes = 65536) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const remain = maxBytes - total;
    if (value.byteLength >= remain) {
      chunks.push(value.subarray(0, remain));
      total += remain;
      try {
        await reader.cancel();
      } catch {
        /* 忽略 */
      }
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function resolveShareUrl(ctx) {
  let currentUrl = extractCandidateUrl(ctx.query.get("url") ?? ctx.query.get("input"));
  assertAllowedResolveUrl(currentUrl);

  const direct = extractPlaylistFromUrl(currentUrl);
  if (direct) {
    return { ...direct, resolved_url: currentUrl.href };
  }

  for (let hop = 0; hop < RESOLVE_MAX_HOPS; hop++) {
    assertAllowedResolveUrl(currentUrl);
    let res;
    try {
      res = await ctx.fetchImpl(currentUrl.href, {
        method: "GET",
        redirect: "manual",
        headers: { "User-Agent": RESOLVE_UA },
        signal: AbortSignal.timeout(ctx.cfg.upstreamTimeoutMs),
      });
    } catch (e) {
      if (e && (e.name === "TimeoutError" || e.name === "AbortError")) {
        throw upstreamTimeout("解析分享短链超时，请稍后再试");
      }
      throw upstreamError("无法访问分享短链，请检查网络后重试");
    }

    if (res.status >= 300 && res.status < 400) {
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略 */
      }
      const loc = res.headers.get("location");
      if (!loc) throw upstreamError("分享短链响应缺少跳转地址");
      let nextUrl;
      try {
        nextUrl = new URL(loc, currentUrl);
      } catch {
        throw badRequest("分享短链跳转目标格式无效", "BAD_URL");
      }
      assertAllowedResolveUrl(nextUrl);
      currentUrl = nextUrl;

      const hit = extractPlaylistFromUrl(currentUrl);
      if (hit) {
        return { ...hit, resolved_url: currentUrl.href };
      }
      if (hop === RESOLVE_MAX_HOPS - 1) {
        throw badRequest("分享短链跳转次数超过上限（最多 4 次）", "TOO_MANY_REDIRECTS");
      }
      continue;
    }

    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略 */
      }
      throw upstreamError(`分享短链访问失败（HTTP ${res.status}）`);
    }

    const html = await readLimitedText(res);
    const fromUrl = extractPlaylistFromUrl(currentUrl);
    if (fromUrl) return { ...fromUrl, resolved_url: currentUrl.href };
    const fromHtml = extractPlaylistFromHtml(currentUrl, html);
    if (fromHtml) return { ...fromHtml, resolved_url: currentUrl.href };
    break;
  }

  throw new RelayError(404, "RESOLVE_FAILED", "未能从该分享链接中识别出有效的歌单 ID");
}

// ---------- /v1/search 跨平台搜歌 ----------

export async function searchTrack(ctx) {
  const title = String(ctx.query.get("title") || "").trim();
  if (!title || title.length > 120) {
    throw badRequest("请提供 1 到 120 个字符以内的歌曲名称 title");
  }
  const artist = String(ctx.query.get("artist") || "").trim();
  const album = String(ctx.query.get("album") || "").trim();
  if (artist.length > 120 || album.length > 120) {
    throw badRequest("歌手或专辑参数过长");
  }

  if (ctx.platform === "qq") return ctx.qq.searchTrack({ title, artist, album });
  if (ctx.platform === "kugou") return ctx.kg.searchTrack({ title, artist, album });
  return ctx.ne.searchTrack({ title, artist, album }, ctx.cookie || null);
}
