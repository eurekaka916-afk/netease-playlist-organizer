// 导入流程：拉歌单、分类、分批补全官方百科并持续重算分类。
// 支持暂停、继续、断点续做（进度来自「哪些歌还没有百科」，天然可恢复）。
import { chunk } from "../sync-plan.js";
import { sleep, throttle } from "./dom.js";

export const WIKI_BATCH = 20;
export const WIKI_CONCURRENCY = 3;
export const WIKI_RETRIES = 2;

/** 受保护的分类结果：不被百科重算覆盖。 */
export function isProtectedEntry(entry) {
  if (!entry) return false;
  const src = String(entry.source || "");
  return !!entry.locked || ["agent", "unlocked", "manual_draft", "manual"].includes(src) || src.startsWith("llm:");
}

export function createImporter(ctx) {
  const { E, store, client, bus } = ctx;
  const st = ctx.importState;
  let abort = null;
  let runToken = 0;

  const emit = () => bus.emit("import", st);

  function pendingIds() {
    return ctx.ws.songs.map((s) => Number(s.id)).filter((id) => !(String(id) in ctx.wiki));
  }

  function refreshCounts() {
    const total = ctx.ws.songs.length;
    const pending = pendingIds().length;
    st.total = total;
    st.done = total - pending;
  }

  /** 把新拿到百科的歌重算分类（受保护的跳过）。 */
  async function reclassify(ids) {
    const targets = ids.filter((id) => !isProtectedEntry(ctx.cls[String(id)]));
    if (targets.length) {
      const merged = E.engine.classifyAll(ctx.ws.songs, ctx.cls, ctx.wiki, ctx.bucketsConfig(), {
        onlyUnclassified: false,
        targetIds: new Set(targets.map(String)),
      });
      const changed = [];
      for (const id of targets) {
        const key = String(id);
        if (merged[key] !== ctx.cls[key]) changed.push(key);
      }
      ctx.cls = merged;
      await ctx.saveClassifications(changed);
    }
    ctx.rebuildItems();
  }
  let reclassifyQueue = [];
  function takeQueue() {
    const out = reclassifyQueue;
    reclassifyQueue = [];
    return out;
  }
  // 节流函数只保留最后一次参数，所以待重算的歌曲 ID 放在队列里，触发时一次取走
  const scheduleReclassify = throttle(() => reclassify(takeQueue()), 700);

  /**
   * 添加一个或多个歌单。replace=true 时先清空当前歌单与分类（百科缓存保留，它和用户无关）。
   * 返回 { added, errors:[{id, message}] }
   */
  async function addPlaylists(ids, { replace = false, onStep = () => {} } = {}) {
    if (st.running) pause();
    const fetched = [];
    const errors = [];
    for (let i = 0; i < ids.length; i += 1) {
      onStep({ index: i + 1, count: ids.length, id: ids[i] });
      try {
        const data = await client.getPlaylist(ids[i]);
        if (!data || !Array.isArray(data.songs) || !data.songs.length) throw new Error("歌单里没有歌曲");
        fetched.push({ id: String(ids[i]), name: data.name || `歌单 ${ids[i]}`, songs: data.songs });
      } catch (err) {
        errors.push({ id: ids[i], message: (err && err.message) || "读取失败", code: err && err.code });
      }
    }
    if (!fetched.length) return { added: 0, errors };

    if (replace) {
      ctx.ws = { sources: [], songs: [], fromPlaylists: {}, sourceSongIds: {}, dedupRemovedCount: 0, importStatus: "idle", updatedAt: 0 };
      ctx.cls = {};
      await store.clear("classifications");
    }
    if (!ctx.ws.sourceSongIds || typeof ctx.ws.sourceSongIds !== "object") {
      ctx.ws.sourceSongIds = {};
    }
    const known = new Set(ctx.ws.songs.map((s) => Number(s.id)));
    let added = 0;
    let dedupSkipped = Number(ctx.ws.dedupRemovedCount || 0);
    for (const pl of fetched) {
      ctx.ws.sources = ctx.ws.sources.filter((s) => s.id !== pl.id);
      ctx.ws.sources.push({ id: pl.id, name: pl.name, trackCount: pl.songs.length, addedAt: Date.now() });
      const plSongIds = [];
      const seenInPl = new Set();
      for (const song of pl.songs) {
        const sid = Number(song.id);
        if (!seenInPl.has(sid)) {
          seenInPl.add(sid);
          plSongIds.push(sid);
        }
        const key = String(sid);
        const from = ctx.ws.fromPlaylists[key] || (ctx.ws.fromPlaylists[key] = []);
        const existedInOther = known.has(sid) && !from.includes(pl.name);
        if (!from.includes(pl.name)) from.push(pl.name);
        if (known.has(sid)) {
          if (existedInOther) dedupSkipped += 1;
          continue;
        }
        known.add(sid);
        ctx.ws.songs.push(song);
        added += 1;
      }
      ctx.ws.sourceSongIds[String(pl.id)] = plSongIds;
    }
    ctx.ws.dedupRemovedCount = dedupSkipped;
    ctx.ws.importStatus = "running";
    // 切换或合并后重置回查看本次全量曲库，用户可在顶部随时点单个源歌单独立查看
    ctx.activeSourceId = "all";
    await ctx.setSetting("activeSourceId", "all");
    // 先用规则分类让界面立刻有结果，随后百科补全会持续修正
    const merged = E.engine.classifyAll(ctx.ws.songs, ctx.cls, ctx.wiki, ctx.bucketsConfig());
    const changed = Object.keys(merged).filter((k) => merged[k] !== ctx.cls[k]);
    ctx.cls = merged;
    await ctx.saveWorkspace();
    await ctx.saveClassifications(changed);
    ctx.activeBucket = "all";
    ctx.rebuildItems();
    refreshCounts();
    emit();
    return { added, errors };
  }

  function pause(reason = "") {
    if (!st.running) return;
    st.paused = true;
    st.detail = reason;
    if (abort) abort.abort();
  }

  /** 开始或继续补全百科。返回在本轮结束（完成、暂停或出错）时 resolve 的 Promise。 */
  async function startEnrich() {
    if (st.running) return;
    const pending = pendingIds();
    refreshCounts();
    st.error = "";
    st.failed = 0;
    if (!pending.length) {
      st.phase = "done";
      emit();
      return;
    }
    const token = (runToken += 1);
    abort = new AbortController();
    st.running = true;
    st.paused = false;
    st.phase = "enrich";
    ctx.ws.importStatus = "running";
    ctx.saveWorkspace();
    emit();

    const queue = chunk(pending, WIKI_BATCH).map((ids) => ({ ids, attempts: 0 }));
    const failedIds = new Set();
    let consecutiveFails = 0;

    async function processBatch(batch) {
      try {
        const data = await client.getWiki(batch.ids, { retries: 0, signal: abort.signal });
        const items = (data && data.items) || {};
        if (!ctx.ws.songs.length) return; // 本地数据已被清除，丢弃迟到的结果
        const got = {};
        const missing = [];
        for (const id of batch.ids) {
          const v = items[id] ?? items[String(id)];
          if (v && typeof v === "object") got[String(id)] = v;
          else missing.push(id);
        }
        if (Object.keys(got).length) {
          Object.assign(ctx.wiki, got);
          await store.putMany("wiki", got);
          reclassifyQueue.push(...Object.keys(got).map(Number));
          consecutiveFails = 0;
        }
        refreshCounts();
        emit();
        scheduleReclassify();
        if (missing.length) await retryOrFail({ ids: missing, attempts: batch.attempts });
      } catch (err) {
        if (err && err.code === "ABORTED") return;
        consecutiveFails += 1;
        st.detail = (err && err.message) || "";
        await retryOrFail(batch);
        if (consecutiveFails >= 3 && !st.paused) {
          st.error = (err && err.message) || "网络不太稳定";
          pause("连续几批失败，已自动暂停。网络恢复后点「继续」。");
        }
      }
    }

    async function retryOrFail(batch) {
      batch.attempts += 1;
      if (batch.attempts <= WIKI_RETRIES) {
        await sleep(700 * batch.attempts);
        if (!st.paused) queue.push({ ids: batch.ids, attempts: batch.attempts });
      } else {
        batch.ids.forEach((id) => failedIds.add(id));
        st.failed = failedIds.size;
        emit();
      }
    }

    const worker = async () => {
      while (!st.paused && token === runToken) {
        const batch = queue.shift();
        if (!batch) {
          // 其他 worker 可能正在重试，稍等一下看有没有新活
          await sleep(120);
          if (!queue.length) return;
          continue;
        }
        await processBatch(batch);
      }
    };
    await Promise.all(Array.from({ length: WIKI_CONCURRENCY }, worker));

    if (token !== runToken) return;
    st.running = false;
    refreshCounts();
    const rest = takeQueue();
    await reclassify(rest);
    if (st.paused) {
      st.phase = "paused";
      ctx.ws.importStatus = "paused";
    } else {
      st.phase = "done";
      st.failed = failedIds.size;
      ctx.ws.importStatus = "done";
    }
    await ctx.saveWorkspace();
    emit();
  }

  return {
    addPlaylists,
    startEnrich,
    pause,
    pendingCount: () => pendingIds().length,
    refreshCounts,
    /** 启动时恢复：上次没做完就接着做。 */
    resumeIfNeeded() {
      refreshCounts();
      if (!ctx.ws.songs.length) return;
      if (pendingIds().length === 0) {
        st.phase = "done";
        emit();
        return;
      }
      st.phase = "paused";
      st.paused = true;
      emit();
      if (ctx.ws.importStatus === "running") {
        st.paused = false;
        startEnrich();
      }
    },
  };
}
