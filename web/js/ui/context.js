// 应用上下文：集中放多平台状态、持久化与事件，界面模块只读写它。
import { createRelayClient } from "../relay-client.js";
import { PLATFORM_ORDER, normalizePlatform, normalizeEntityId, inferSongPlatform, platformInfo } from "../platforms.js";
import { toast } from "./dom.js";

function createBus() {
  const handlers = new Map();
  return {
    on(evt, fn) {
      if (!handlers.has(evt)) handlers.set(evt, new Set());
      handlers.get(evt).add(fn);
      return () => handlers.get(evt).delete(fn);
    },
    emit(evt, data) {
      for (const fn of handlers.get(evt) || []) {
        try {
          fn(data);
        } catch (err) {
          console.error(`事件 ${evt} 的处理出错`, err);
        }
      }
    },
  };
}

export const EMPTY_FILTER = () => ({
  buckets: [],
  languages: [],
  exclude_languages: [],
  moods: [],
  exclude_moods: [],
  genres: [],
  exclude_genres: [],
  subgenres: [],
  exclude_subgenres: [],
  tags: [],
  exclude_tags: [],
  year_min: null,
  year_max: null,
  playable: "all",
  artist: "",
  q: "",
});

export const DEFAULT_SYNC_OPTIONS = { privacy: true, mode: "copy", shuffle: false, skipGrey: true, targetPlatform: "" };

const SOFT_PALETTE = ["#ec4141", "#f59e0b", "#0ea5e9", "#10b981", "#6366f1", "#ec4899", "#8b5cf6", "#f97316"];

/**
 * 规范化用户自定义的分类桶列表：
 * - 至少保留 1 个有效分类；
 * - 确保 ID 唯一、名称非空；
 * - 确保最多且恰好有 1 个「默认归类（fallback）」桶。
 */
export function normalizeCustomBuckets(rawBuckets) {
  const list = Array.isArray(rawBuckets) ? rawBuckets : [];
  const usedIds = new Set();
  const out = list.map((b, idx) => {
    const baseName = String((b && (b.name || b.short_name)) || `分类 ${idx + 1}`).trim().slice(0, 24) || `分类 ${idx + 1}`;
    let id = String((b && b.id) || `custom_${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    if (!id || id === "all" || id === "unclassified" || usedIds.has(id)) {
      id = `custom_${idx + 1}_${Date.now().toString(36).slice(-4)}`;
    }
    usedIds.add(id);
    const r = (b && b.rules) || {};
    const cleanArr = (arr) => (Array.isArray(arr) ? arr.map((x) => String(x).trim()).filter(Boolean) : []);
    const langs = cleanArr(r.languages);
    const moods = cleanArr(r.moods);
    const genres = cleanArr(r.genres);
    const tags = cleanArr(r.tags);
    const keywords = cleanArr(r.keywords);
    const rules = {};
    if (langs.length) rules.languages = langs;
    if (moods.length) rules.moods = moods;
    if (genres.length) rules.genres = genres;
    if (tags.length) rules.tags = tags;
    if (keywords.length) rules.keywords = keywords;
    if (r.fallback) rules.fallback = true;
    return {
      id,
      name: baseName,
      short_name: baseName,
      color: (b && b.color) || SOFT_PALETTE[idx % SOFT_PALETTE.length],
      description: String((b && b.description) || "").trim().slice(0, 60),
      rules,
    };
  });

  if (!out.length) {
    return [
      {
        id: "custom_default",
        name: "默认歌单",
        short_name: "默认歌单",
        color: SOFT_PALETTE[0],
        description: "默认归类全部歌曲",
        rules: { fallback: true },
      },
    ];
  }

  const fbIndices = out.map((b, i) => (b.rules.fallback ? i : -1)).filter((i) => i >= 0);
  const chosenFb = fbIndices.length ? fbIndices[fbIndices.length - 1] : out.length - 1;
  out.forEach((b, i) => {
    if (i === chosenFb) {
      b.rules = { fallback: true };
    } else if (b.rules.fallback) {
      delete b.rules.fallback;
    }
  });
  return out;
}

/** 找出一个分类列表中实际承担「默认归类（兜底）」的桶。 */
export function findFallbackBucket(buckets) {
  const list = Array.isArray(buckets) ? buckets : [];
  if (!list.length) return null;
  return list.find((b) => b && b.rules && b.rules.fallback) || list[list.length - 1];
}

export async function createContext({ store, E, defaultRelayUrl }) {
  const bus = createBus();
  const [wsRaw, cls, wiki, settingsAll, sessionsRaw] = await Promise.all([
    store.get("workspace", "current"),
    store.getAll("classifications"),
    store.getAll("wiki"),
    store.getAll("settings"),
    store.getAll("session"),
  ]);

  const sessions = { netease: null, qq: null, kugou: null };
  if (sessionsRaw && typeof sessionsRaw === "object") {
    for (const p of PLATFORM_ORDER) {
      if (sessionsRaw[p] && sessionsRaw[p].cookie) sessions[p] = sessionsRaw[p];
    }
    // 向下兼容旧版 session.current（默认归属网易云）
    if (!sessions.netease && sessionsRaw.current && sessionsRaw.current.cookie) {
      const plat = normalizePlatform(sessionsRaw.current.platform || (sessionsRaw.current.account && sessionsRaw.current.account.platform) || "netease");
      sessions[plat] = sessionsRaw.current;
    }
  }

  const savedPlat = settingsAll && settingsAll.activePlatform ? normalizePlatform(settingsAll.activePlatform) : "";
  const firstLogged = PLATFORM_ORDER.find((p) => sessions[p]) || "netease";
  const initialPlatform = savedPlat || firstLogged;

  const ctx = {
    store,
    E,
    bus,
    defaultRelayUrl,
    ws: wsRaw || { sources: [], songs: [], fromPlaylists: {}, sourceSongIds: {}, importStatus: "idle", updatedAt: 0 },
    cls: cls || {},
    wiki: wiki || {},
    settings: settingsAll || {},
    sessions,
    activePlatform: initialPlatform,
    session: sessions[initialPlatform] || null,
    allItems: [],
    items: [],
    itemById: new Map(),
    songById: new Map(),
    templateId: (settingsAll && settingsAll.templateId) || "balanced_zh",
    activeSourceId: (settingsAll && settingsAll.activeSourceId) || "all",
    filter: EMPTY_FILTER(),
    importState: { phase: "idle", running: false, paused: false, total: 0, done: 0, failed: 0, error: "", detail: "" },
    activeBucket: "all",
    myPlaylistsCache: null,
    myPlaylistsByPlatform: {},
    trackMatches: (settingsAll && settingsAll.trackMatches && typeof settingsAll.trackMatches === "object") ? { ...settingsAll.trackMatches } : {},
  };

  const syncActiveSessionAlias = () => {
    ctx.session = ctx.sessions[ctx.activePlatform] || null;
    ctx.myPlaylistsCache = ctx.myPlaylistsByPlatform[ctx.activePlatform] || null;
  };

  ctx.getSession = (platform = ctx.activePlatform) => ctx.sessions[normalizePlatform(platform)] || null;
  ctx.getCookie = (platform = ctx.activePlatform) => {
    const s = ctx.getSession(platform);
    return (s && s.cookie) || "";
  };
  ctx.loggedInPlatforms = () => PLATFORM_ORDER.filter((p) => Boolean(ctx.sessions[p] && ctx.sessions[p].cookie));

  ctx.setActivePlatform = async (platform) => {
    const plat = normalizePlatform(platform);
    if (plat === ctx.activePlatform) return;
    ctx.activePlatform = plat;
    syncActiveSessionAlias();
    await ctx.setSetting("activePlatform", plat);
    bus.emit("platform", plat);
    bus.emit("session");
  };

  ctx.setPlatformSession = async (platform, session) => {
    const plat = normalizePlatform(platform);
    const payload = session ? { ...session, platform: plat } : null;
    ctx.sessions[plat] = payload;
    delete ctx.myPlaylistsByPlatform[plat];
    ctx.activePlatform = plat;
    syncActiveSessionAlias();
    await store.put("session", plat, payload);
    if (plat === "netease") await store.put("session", "current", payload);
    await store.put("settings", "activePlatform", plat);
    ctx.settings.activePlatform = plat;
    bus.emit("platform", plat);
    bus.emit("session");
  };

  ctx.clearPlatformSession = async (platform = ctx.activePlatform) => {
    const plat = normalizePlatform(platform);
    ctx.sessions[plat] = null;
    delete ctx.myPlaylistsByPlatform[plat];
    if (typeof store.clearPlatformSession === "function") {
      await store.clearPlatformSession(plat);
    } else {
      await store.del("session", plat);
      if (plat === "netease") await store.del("session", "current");
    }
    syncActiveSessionAlias();
    bus.emit("session");
  };

  ctx.templates = Array.isArray(E.engine.TEMPLATES) ? E.engine.TEMPLATES : E.engine.TEMPLATES.templates || [];
  const hasValidCustom = () =>
    Boolean(ctx.settings.customBuckets && Array.isArray(ctx.settings.customBuckets.buckets) && ctx.settings.customBuckets.buckets.length);

  if (ctx.templateId === "custom") {
    if (!hasValidCustom()) ctx.templateId = ctx.templates[0].id;
  } else if (!ctx.templates.find((t) => t.id === ctx.templateId)) {
    ctx.templateId = ctx.templates[0].id;
  }

  ctx.template = () => {
    if (ctx.templateId === "custom" && hasValidCustom()) {
      const c = ctx.settings.customBuckets;
      return {
        id: "custom",
        name: c.name || `自定义 ${c.buckets.length} 分法`,
        summary: "按你自定义的规则与默认归类拆分歌单",
        buckets: c.buckets,
        baseTemplateId: c.baseTemplateId || ctx.templates[0].id,
        isCustom: true,
      };
    }
    return ctx.templates.find((t) => t.id === ctx.templateId) || ctx.templates[0];
  };

  ctx.bucketsConfig = () => {
    const tpl = ctx.template();
    return { ...E.engine.DEFAULT_BUCKETS, scheme_name: tpl.name, buckets: tpl.buckets };
  };
  ctx.buckets = () => ctx.bucketsConfig().buckets;
  ctx.fallbackBucket = () => findFallbackBucket(ctx.buckets());
  ctx.isFallbackBucket = (id) => {
    const fb = ctx.fallbackBucket();
    return Boolean(fb && fb.id === id);
  };
  ctx.bucketName = (id) => {
    const b = ctx.buckets().find((x) => x.id === id);
    return b ? b.short_name || b.name : id === "unclassified" ? "未分类" : id;
  };

  ctx.relayUrl = () => ((ctx.settings.relayUrl || "").trim() || defaultRelayUrl).replace(/\/+$/, "");

  ctx.client = createRelayClient({
    getBaseUrl: () => ctx.relayUrl(),
    getCookie: (plat) => {
      const s = ctx.getSession(plat || ctx.activePlatform);
      return (s && s.cookie) || "";
    },
    onAuthExpired: (_err, plat) => {
      const p = normalizePlatform(plat || ctx.activePlatform);
      if (!ctx.getSession(p)) return;
      ctx.clearPlatformSession(p);
      toast(`${platformInfo(p).short}登录已失效，请重新扫码登录。`, { kind: "error", ms: 5000 });
    },
  });

  const songHasPlatform = (song, plat) => {
    const p = normalizePlatform(plat);
    if (Array.isArray(song.platforms) && song.platforms.length) {
      return song.platforms.includes(p);
    }
    return inferSongPlatform(song) === p;
  };

  /** 判断某首歌是否属于指定的源范围（支持 "all"、"plat:netease|qq|kugou" 或具体源歌单 ID）。 */
  ctx.songBelongsToSource = (songId, sourceId) => {
    if (!sourceId || sourceId === "all") return true;
    const key = String(songId);
    if (String(sourceId).startsWith("plat:")) {
      const plat = String(sourceId).slice(5);
      const song = ctx.songById.get(key) || ctx.ws.songs.find((s) => String(s.id) === key);
      return song ? songHasPlatform(song, plat) : false;
    }
    const sources = ctx.ws.sources || [];
    const src = sources.find((s) => String(s.id) === String(sourceId));
    if (!src) return true;
    const idMap = ctx.ws.sourceSongIds;
    if (idMap && Array.isArray(idMap[String(src.id)])) {
      return idMap[String(src.id)].some((x) => String(x) === key);
    }
    const names = (ctx.ws.fromPlaylists && ctx.ws.fromPlaylists[key]) || [];
    if (names.length) return names.includes(src.name);
    return sources.length <= 1;
  };

  /** 返回每个已导入源歌单在当前曲库中的歌曲数。 */
  ctx.sourcesWithCounts = () => {
    const sources = ctx.ws.sources || [];
    const known = new Set(ctx.ws.songs.map((s) => String(s.id)));
    return sources.map((src) => {
      const idList = ctx.ws.sourceSongIds && ctx.ws.sourceSongIds[String(src.id)];
      let count = 0;
      if (Array.isArray(idList)) {
        count = idList.filter((id) => known.has(String(id))).length;
      } else if (sources.length === 1) {
        count = ctx.ws.songs.length;
      } else {
        count = ctx.ws.songs.filter((s) => ctx.songBelongsToSource(s.id, src.id)).length;
      }
      const platform = src.platform || (String(src.id).startsWith("qq:") ? "qq" : String(src.id).startsWith("kugou:") ? "kugou" : "netease");
      return { ...src, platform, count };
    });
  };

  /** 返回当前曲库中包含的音乐平台统计（多平台合并时供顶部快捷切换）。 */
  ctx.platformsWithCounts = () => {
    const counts = new Map();
    for (const s of ctx.ws.songs || []) {
      const list = Array.isArray(s.platforms) && s.platforms.length ? s.platforms : [inferSongPlatform(s)];
      for (const p of list) counts.set(p, (counts.get(p) || 0) + 1);
    }
    return PLATFORM_ORDER.filter((p) => (counts.get(p) || 0) > 0).map((p) => ({
      id: p,
      platform: p,
      scopeId: `plat:${p}`,
      name: platformInfo(p).short,
      short: platformInfo(p).short,
      badge: platformInfo(p).badge,
      count: counts.get(p) || 0,
    }));
  };

  const isValidScope = (scopeId) => {
    if (!scopeId || scopeId === "all") return true;
    if (String(scopeId).startsWith("plat:")) {
      const p = String(scopeId).slice(5);
      return ctx.platformsWithCounts().some((x) => x.id === p);
    }
    return (ctx.ws.sources || []).some((s) => String(s.id) === String(scopeId));
  };

  ctx.rebuildItems = () => {
    const sources = ctx.ws.sources || [];
    if (!isValidScope(ctx.activeSourceId)) {
      ctx.activeSourceId = "all";
    }
    let scopedSongs = ctx.ws.songs;
    if (ctx.activeSourceId !== "all") {
      if (String(ctx.activeSourceId).startsWith("plat:")) {
        const plat = String(ctx.activeSourceId).slice(5);
        scopedSongs = ctx.ws.songs.filter((s) => songHasPlatform(s, plat));
      } else if (sources.length > 1) {
        const idMap = ctx.ws.sourceSongIds && ctx.ws.sourceSongIds[String(ctx.activeSourceId)];
        if (Array.isArray(idMap)) {
          const allowed = new Set(idMap.map(String));
          scopedSongs = ctx.ws.songs.filter((s) => allowed.has(String(s.id)));
        } else {
          scopedSongs = ctx.ws.songs.filter((s) => ctx.songBelongsToSource(s.id, ctx.activeSourceId));
        }
      }
    }
    const wikiMap = ctx.wiki;
    ctx.allItems = E.enrich.buildEnrichedSongs({
      songs: ctx.ws.songs,
      classifications: ctx.cls,
      wikiCache: wikiMap,
      fromPlaylistsBySongId: ctx.ws.fromPlaylists || {},
    });
    ctx.items =
      scopedSongs === ctx.ws.songs
        ? ctx.allItems
        : E.enrich.buildEnrichedSongs({
            songs: scopedSongs,
            classifications: ctx.cls,
            wikiCache: wikiMap,
            fromPlaylistsBySongId: ctx.ws.fromPlaylists || {},
          });
    // 同时注册规范化键（数字/字符串）与 String 键，彻底兼容新旧调用方
    ctx.itemById = new Map();
    for (const it of ctx.allItems) {
      ctx.itemById.set(it.id, it);
      ctx.itemById.set(String(it.id), it);
    }
    ctx.songById = new Map();
    for (const s of ctx.ws.songs) {
      const nid = normalizeEntityId(s.id);
      ctx.songById.set(nid, s);
      ctx.songById.set(String(s.id), s);
    }
    bus.emit("items");
  };

  ctx.setActiveSource = async (sourceId) => {
    const next = !sourceId || sourceId === "all" ? "all" : String(sourceId);
    ctx.activeSourceId = isValidScope(next) ? next : "all";
    await ctx.setSetting("activeSourceId", ctx.activeSourceId);
    ctx.rebuildItems();
    bus.emit("source", ctx.activeSourceId);
  };

  ctx.saveWorkspace = async () => {
    ctx.ws.updatedAt = Date.now();
    return store.put("workspace", "current", ctx.ws);
  };

  ctx.saveClassifications = async (ids) => {
    if (!ids) {
      await store.clear("classifications");
      return store.putMany("classifications", ctx.cls);
    }
    const part = {};
    for (const id of ids) {
      const k = String(id);
      if (ctx.cls[k]) part[k] = ctx.cls[k];
    }
    return store.putMany("classifications", part);
  };

  ctx.setSetting = async (key, value) => {
    ctx.settings[key] = value;
    await store.put("settings", key, value);
    bus.emit("settings", key);
  };

  ctx.saveTrackMatches = async (patch) => {
    Object.assign(ctx.trackMatches, patch || {});
    await ctx.setSetting("trackMatches", ctx.trackMatches);
  };

  // 向下兼容旧版单平台 setSession / clearSession
  ctx.setSession = async (session, platform = ctx.activePlatform) => {
    return ctx.setPlatformSession(platform, session);
  };

  ctx.clearSession = async (platform) => {
    if (platform) return ctx.clearPlatformSession(platform);
    return ctx.clearPlatformSession(ctx.activePlatform);
  };

  ctx.setTemplate = async (id) => {
    if (id === "custom" && !hasValidCustom()) return;
    ctx.templateId = id;
    await ctx.setSetting("templateId", id);
    ctx.cls = E.engine.remapToBuckets(ctx.ws.songs, ctx.cls, ctx.wiki, ctx.bucketsConfig());
    await ctx.saveClassifications(null);
    ctx.activeBucket = "all";
    ctx.rebuildItems();
    bus.emit("template");
  };

  ctx.saveCustomBuckets = async ({ name, buckets, baseTemplateId } = {}) => {
    const normalized = normalizeCustomBuckets(buckets);
    const schemeName = String(name || "").trim().slice(0, 32) || `自定义 ${normalized.length} 分法`;
    const payload = {
      name: schemeName,
      baseTemplateId: baseTemplateId || (ctx.templateId !== "custom" ? ctx.templateId : ctx.templates[0].id),
      buckets: normalized,
      updatedAt: Date.now(),
    };
    await ctx.setSetting("customBuckets", payload);
    ctx.templateId = "custom";
    await ctx.setSetting("templateId", "custom");
    ctx.cls = E.engine.remapToBuckets(ctx.ws.songs, ctx.cls, ctx.wiki, ctx.bucketsConfig());
    await ctx.saveClassifications(null);
    ctx.activeBucket = "all";
    ctx.rebuildItems();
    bus.emit("template");
    return payload;
  };

  ctx.clearAllLocal = async () => {
    await store.clearAll();
    ctx.ws = { sources: [], songs: [], fromPlaylists: {}, sourceSongIds: {}, importStatus: "idle", updatedAt: 0 };
    ctx.cls = {};
    ctx.wiki = {};
    ctx.settings = {};
    ctx.sessions = { netease: null, qq: null, kugou: null };
    ctx.activePlatform = "netease";
    ctx.session = null;
    ctx.myPlaylistsCache = null;
    ctx.myPlaylistsByPlatform = {};
    ctx.trackMatches = {};
    ctx.templateId = ctx.templates[0].id;
    ctx.activeSourceId = "all";
    ctx.filter = EMPTY_FILTER();
    ctx.activeBucket = "all";
    Object.assign(ctx.importState, { phase: "idle", running: false, paused: false, total: 0, done: 0, failed: 0, error: "", detail: "" });
    ctx.rebuildItems();
    bus.emit("platform", "netease");
    bus.emit("session");
    bus.emit("settings", "*");
    bus.emit("template");
  };

  ctx.subgenreCoverage = () => {
    const total = ctx.items.length;
    const done = ctx.items.filter((it) => it.subgenres && it.subgenres.length).length;
    return { done, total };
  };

  ctx.refineCoverage = () => {
    const total = ctx.items.length;
    let subgenreDone = 0;
    let aiDone = 0;
    let pending = 0;
    for (const it of ctx.items) {
      const hasSub = Boolean(it.subgenres && it.subgenres.length);
      const src = it.source || "";
      const isAi = src === "agent" || src === "llm" || src.startsWith("llm:");
      const isDraft = src === "unlocked" || src === "manual_draft";
      if (hasSub) subgenreDone += 1;
      if (isAi) aiDone += 1;
      if (!it.locked && !isAi && (!hasSub || isDraft)) pending += 1;
    }
    return { total, subgenreDone, aiDone, pending };
  };

  ctx.rebuildItems();
  return ctx;
}
