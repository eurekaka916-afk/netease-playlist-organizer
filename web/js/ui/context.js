// 应用上下文：集中放状态、持久化与事件，界面模块只读写它。
import { createRelayClient } from "../relay-client.js";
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

export const DEFAULT_SYNC_OPTIONS = { privacy: true, mode: "copy", shuffle: false, skipGrey: true };

export async function createContext({ store, E, defaultRelayUrl }) {
  const bus = createBus();
  const [wsRaw, cls, wiki, settingsAll, sessionRaw] = await Promise.all([
    store.get("workspace", "current"),
    store.getAll("classifications"),
    store.getAll("wiki"),
    store.getAll("settings"),
    store.get("session", "current"),
  ]);

  const ctx = {
    store,
    E,
    bus,
    defaultRelayUrl,
    ws: wsRaw || { sources: [], songs: [], fromPlaylists: {}, importStatus: "idle", updatedAt: 0 },
    cls: cls || {},
    wiki: wiki || {},
    settings: settingsAll || {},
    session: sessionRaw && sessionRaw.cookie ? sessionRaw : null,
    items: [],
    itemById: new Map(),
    songById: new Map(),
    templateId: (settingsAll && settingsAll.templateId) || "balanced_zh",
    filter: EMPTY_FILTER(),
    importState: { phase: "idle", running: false, paused: false, total: 0, done: 0, failed: 0, error: "", detail: "" },
    activeBucket: "all",
    myPlaylistsCache: null,
  };

  ctx.templates = Array.isArray(E.engine.TEMPLATES) ? E.engine.TEMPLATES : E.engine.TEMPLATES.templates || [];
  if (!ctx.templates.find((t) => t.id === ctx.templateId)) ctx.templateId = ctx.templates[0].id;

  ctx.bucketsConfig = () => {
    const tpl = ctx.templates.find((t) => t.id === ctx.templateId) || ctx.templates[0];
    return { ...E.engine.DEFAULT_BUCKETS, scheme_name: tpl.name, buckets: tpl.buckets };
  };
  ctx.buckets = () => ctx.bucketsConfig().buckets;
  ctx.bucketName = (id) => {
    const b = ctx.buckets().find((x) => x.id === id);
    return b ? b.short_name || b.name : id === "unclassified" ? "未分类" : id;
  };
  ctx.template = () => ctx.templates.find((t) => t.id === ctx.templateId) || ctx.templates[0];

  ctx.relayUrl = () => ((ctx.settings.relayUrl || "").trim() || defaultRelayUrl).replace(/\/+$/, "");

  ctx.client = createRelayClient({
    getBaseUrl: () => ctx.relayUrl(),
    getCookie: () => (ctx.session && ctx.session.cookie) || "",
    onAuthExpired: () => {
      if (!ctx.session) return;
      ctx.clearSession();
      toast("登录已失效，请到「我的」重新登录。", { kind: "error", ms: 5000 });
    },
  });

  ctx.rebuildItems = () => {
    const wikiMap = ctx.wiki;
    ctx.items = E.enrich.buildEnrichedSongs({
      songs: ctx.ws.songs,
      classifications: ctx.cls,
      wikiCache: wikiMap,
      fromPlaylistsBySongId: ctx.ws.fromPlaylists || {},
    });
    ctx.itemById = new Map(ctx.items.map((it) => [it.id, it]));
    ctx.songById = new Map(ctx.ws.songs.map((s) => [Number(s.id), s]));
    bus.emit("items");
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
    for (const id of ids) if (ctx.cls[id]) part[id] = ctx.cls[id];
    return store.putMany("classifications", part);
  };

  ctx.setSetting = async (key, value) => {
    ctx.settings[key] = value;
    await store.put("settings", key, value);
    bus.emit("settings", key);
  };

  ctx.setSession = async (session) => {
    ctx.session = session;
    ctx.myPlaylistsCache = null;
    await store.put("session", "current", session);
    bus.emit("session");
  };

  ctx.clearSession = async () => {
    ctx.session = null;
    ctx.myPlaylistsCache = null;
    await store.clearSession();
    bus.emit("session");
  };

  ctx.setTemplate = async (id) => {
    ctx.templateId = id;
    await ctx.setSetting("templateId", id);
    ctx.cls = E.engine.remapToBuckets(ctx.ws.songs, ctx.cls, ctx.wiki, ctx.bucketsConfig());
    await ctx.saveClassifications(null);
    ctx.activeBucket = "all";
    ctx.rebuildItems();
    bus.emit("template");
  };

  ctx.clearAllLocal = async () => {
    await store.clearAll();
    ctx.ws = { sources: [], songs: [], fromPlaylists: {}, importStatus: "idle", updatedAt: 0 };
    ctx.cls = {};
    ctx.wiki = {};
    ctx.settings = {};
    ctx.session = null;
    ctx.templateId = ctx.templates[0].id;
    ctx.filter = EMPTY_FILTER();
    ctx.activeBucket = "all";
    // 导入器持有 importState 的引用，必须原地重置
    Object.assign(ctx.importState, { phase: "idle", running: false, paused: false, total: 0, done: 0, failed: 0, error: "", detail: "" });
    ctx.rebuildItems();
    bus.emit("session");
    bus.emit("settings", "*");
    bus.emit("template");
  };

  ctx.subgenreCoverage = () => {
    const total = ctx.items.length;
    const done = ctx.items.filter((it) => it.subgenres && it.subgenres.length).length;
    return { done, total };
  };

  /**
   * 统一首页与「AI 复核」的细分/复核统计口径，避免 has_wiki（含仅有语种/BPM 的歌）与 subgenres 数量不一致。
   */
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
