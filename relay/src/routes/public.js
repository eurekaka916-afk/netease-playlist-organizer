// 公开接口：ping、公开歌单、百科。
import { SERVICE_NAME, VERSION } from "../config.js";
import { badRequest } from "../errors.js";
import { parseId } from "../validate.js";

export function ping(ctx) {
  return { service: SERVICE_NAME, version: VERSION, time: Math.floor(ctx.now() / 1000) };
}

export async function getPlaylist(ctx) {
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
      await ctx.sleep(60 + Math.floor(ctx.random() * 81)); // 60 到 140 毫秒的随机间隔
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
