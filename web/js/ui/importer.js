// 导入流程：支持网易云 / QQ 音乐 / 酷狗音乐多平台拉取、跨平台同名曲目自动去重、官方百科补全与持续重算分类。
import { chunk } from "../sync-plan.js";
import { inferPlatformFromId, inferSongPlatform, makeTrackFingerprint, normalizeEntityId, normalizePlatform, platformInfo } from "../platforms.js";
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

function buildSongRef(song, plat) {
  const ref = { id: normalizeEntityId(song.id), raw_id: String(song.raw_id || song.id) };
  if (song.qq_mid) ref.qq_mid = song.qq_mid;
  if (song.qq_type !== undefined) ref.qq_type = song.qq_type;
  if (song.kg_album_id !== undefined) ref.kg_album_id = song.kg_album_id;
  if (song.kg_mixsongid !== undefined) ref.kg_mixsongid = song.kg_mixsongid;
  if (song.kg_fileid !== undefined) ref.kg_fileid = song.kg_fileid;
  if (song.name) ref.name = song.name;
  ref.platform = plat;
  return ref;
}

export function createImporter(ctx) {
  const { E, store, client, bus } = ctx;
  const st = ctx.importState;
  let abort = null;
  let runToken = 0;

  const emit = () => bus.emit("import", st);

  /** 仅网易云原生曲目（或已关联到网易云 ID 的曲目）走 /v1/wiki 官方音乐百科接口。 */
  function pendingIds() {
    const out = [];
    for (const s of ctx.ws.songs) {
      const key = String(s.id);
      if (key in ctx.wiki) continue;
      if (inferSongPlatform(s) === "netease" && /^\d+$/.test(key)) {
        out.push(Number(key));
      }
    }
    return out;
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
  const scheduleReclassify = throttle(() => reclassify(takeQueue()), 700);

  /**
   * 添加一个或多个歌单（支持传入 ID 数组或 `[{ platform, id }]` 混合平台条目）。
   * replace=true 时先清空当前歌单与分类（百科缓存保留）。
   */
  async function addPlaylists(entriesOrIds, { replace = false, defaultPlatform = "", onStep = () => {} } = {}) {
    if (st.running) pause();
    const fallbackPlat = normalizePlatform(defaultPlatform || ctx.activePlatform || "netease");
    const specs = (entriesOrIds || []).map((item) => {
      if (item && typeof item === "object" && item.id !== undefined) {
        return { platform: normalizePlatform(item.platform || inferPlatformFromId(item.id, fallbackPlat)), id: item.id };
      }
      const plat = inferPlatformFromId(item, fallbackPlat);
      return { platform: plat, id: item };
    });

    const fetched = [];
    const errors = [];
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i];
      onStep({ index: i + 1, count: specs.length, id: spec.id, platform: spec.platform });
      try {
        const reqOpts = spec.platform !== "netease" ? { platform: spec.platform } : undefined;
        const data = await client.getPlaylist(spec.id, reqOpts);
        if (!data || !Array.isArray(data.songs) || !data.songs.length) throw new Error("歌单里没有歌曲");
        const canonicalPlId = String(data.playlist_id ?? spec.id);
        const sourceId = spec.platform !== "netease" && !canonicalPlId.startsWith(`${spec.platform}:`)
          ? `${spec.platform}:${canonicalPlId}`
          : canonicalPlId;
        fetched.push({
          id: sourceId,
          platform: spec.platform,
          name: data.name || `${platformInfo(spec.platform).short}歌单`,
          songs: data.songs,
        });
      } catch (err) {
        errors.push({ id: spec.id, platform: spec.platform, message: (err && err.message) || "读取失败", code: err && err.code });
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

    const byId = new Map();
    const byFp = new Map();
    for (const existing of ctx.ws.songs) {
      const key = String(existing.id);
      byId.set(key, existing);
      const fp = makeTrackFingerprint(existing.name, existing.artists);
      if (fp && !byFp.has(fp)) byFp.set(fp, existing);
    }

    let added = 0;
    let dedupSkipped = Number(ctx.ws.dedupRemovedCount || 0);
    const seededWikis = {};

    for (const pl of fetched) {
      ctx.ws.sources = ctx.ws.sources.filter((s) => String(s.id) !== String(pl.id));
      ctx.ws.sources.push({
        id: String(pl.id),
        platform: pl.platform,
        name: pl.name,
        trackCount: pl.songs.length,
        addedAt: Date.now(),
      });
      const plSongIds = [];
      const seenInPl = new Set();

      for (const rawSong of pl.songs) {
        const songPlat = normalizePlatform(rawSong.platform || pl.platform);
        const normSid = normalizeEntityId(rawSong.id);
        const key = String(normSid);
        const fp = makeTrackFingerprint(rawSong.name, rawSong.artists);

        // 1) 同平台同 ID 命中，或跨平台同名+同主歌手指纹命中
        let targetSong = byId.get(key);
        if (!targetSong && fp && byFp.has(fp)) {
          const cand = byFp.get(fp);
          if (inferSongPlatform(cand) !== songPlat) {
            targetSong = cand;
          }
        }

        if (targetSong) {
          const targetId = normalizeEntityId(targetSong.id);
          const targetKey = String(targetId);
          if (!seenInPl.has(targetKey)) {
            seenInPl.add(targetKey);
            plSongIds.push(targetId);
          }
          // 合并跨平台引用
          const prevPlats = Array.isArray(targetSong.platforms) && targetSong.platforms.length
            ? targetSong.platforms
            : [inferSongPlatform(targetSong)];
          if (!prevPlats.includes(songPlat)) {
            targetSong.platforms = [...prevPlats, songPlat];
          }
          if (!targetSong.platform_refs || typeof targetSong.platform_refs !== "object") {
            targetSong.platform_refs = { [inferSongPlatform(targetSong)]: buildSongRef(targetSong, inferSongPlatform(targetSong)) };
          }
          if (!targetSong.platform_refs[songPlat]) {
            targetSong.platform_refs[songPlat] = buildSongRef(rawSong, songPlat);
          }

          const from = ctx.ws.fromPlaylists[targetKey] || (ctx.ws.fromPlaylists[targetKey] = []);
          const existedInOther = !from.includes(pl.name);
          if (existedInOther) {
            from.push(pl.name);
            dedupSkipped += 1;
          }
          continue;
        }

        // 2) 全新曲目入库
        const song = {
          ...rawSong,
          id: normSid,
          platform: songPlat,
          platforms: [songPlat],
          platform_refs: { [songPlat]: buildSongRef(rawSong, songPlat) },
        };
        if (song.native_wiki && typeof song.native_wiki === "object" && !(key in ctx.wiki)) {
          ctx.wiki[key] = song.native_wiki;
          seededWikis[key] = song.native_wiki;
        } else if (songPlat !== "netease" && !(key in ctx.wiki)) {
          // 非网易云且无原生百科时写入空标记，避免百科进度条永远卡在未完成
          ctx.wiki[key] = { empty: true };
          seededWikis[key] = { empty: true };
        }

        if (!seenInPl.has(key)) {
          seenInPl.add(key);
          plSongIds.push(normSid);
        }
        ctx.ws.fromPlaylists[key] = [pl.name];
        byId.set(key, song);
        if (fp && !byFp.has(fp)) byFp.set(fp, song);
        ctx.ws.songs.push(song);
        added += 1;
      }
      ctx.ws.sourceSongIds[String(pl.id)] = plSongIds;
    }

    if (Object.keys(seededWikis).length) {
      await store.putMany("wiki", seededWikis);
    }

    ctx.ws.dedupRemovedCount = dedupSkipped;
    ctx.ws.importStatus = "running";
    ctx.activeSourceId = "all";
    await ctx.setSetting("activeSourceId", "all");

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

  async function startEnrich() {
    if (st.running) return;
    const pending = pendingIds();
    refreshCounts();
    st.error = "";
    st.failed = 0;
    if (!pending.length) {
      st.phase = "done";
      ctx.ws.importStatus = "done";
      await ctx.saveWorkspace();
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
        if (!ctx.ws.songs.length) return;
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
          reclassifyQueue.push(...Object.keys(got));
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
