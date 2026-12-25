// 歌单写入规划与执行：差量计算、先加后删、分批限速、失败中止删除、可取消可重试。
// 纯逻辑，不碰界面；网络访问通过传入的 relay 客户端完成，便于测试。

export const BATCH_SIZE = 50;
export const MIN_INTERVAL_MS = 800;
export const MAX_NAME_LEN = 40;
export const SPECIAL_TYPE_LIKED = 5;

export const MODE_COPY = "copy"; // 复制增量：只加不删
export const MODE_REPLACE = "replace"; // 替换更新：加完再删多余的

/** 红心/我喜欢默认歌单（specialType 5 或 is_liked 或 QQ dirid=201 / 酷狗 listid=1,2）。 */
export function isProtectedPlaylist(pl) {
  if (!pl) return false;
  if (Number(pl.specialType) === SPECIAL_TYPE_LIKED || pl.is_liked === true) return true;
  if (Number(pl.dirid) === 201) return true;
  if ((pl.platform === "kugou" || String(pl.id || "").startsWith("kugou:")) && (Number(pl.listid) === 1 || Number(pl.listid) === 2)) {
    return true;
  }
  return false;
}

/** 目标名是否撞上各平台的「我喜欢的音乐 / 我喜欢 / 默认收藏」。 */
export function isLikedMusicName(name, account) {
  const n = String(name || "").trim();
  if (!n) return false;
  if (/喜欢的音乐$/.test(n) || n === "我喜欢" || n === "默认收藏") return true;
  const nick = account && account.nickname ? String(account.nickname).trim() : "";
  return !!nick && n === `${nick}喜欢的音乐`;
}

export function chunk(list, size = BATCH_SIZE) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function normTrackOrPid(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^\d{1,16}$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return s;
}

function uniqueTrackIds(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const v = normTrackOrPid(raw);
    if (v === null) continue;
    const key = String(v);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

/** 差量：desired 里有而 existing 没有的要加；替换模式下 existing 里多余的要删。 */
export function diffIds(desired, existing, mode = MODE_COPY) {
  const want = uniqueTrackIds(desired);
  const have = uniqueTrackIds(existing);
  const haveSet = new Set(have.map(String));
  const wantSet = new Set(want.map(String));
  const add = want.filter((id) => !haveSet.has(String(id)));
  const remove = mode === MODE_REPLACE ? have.filter((id) => !wantSet.has(String(id))) : [];
  return { add, remove, keep: want.length - add.length };
}

/** 校验每个目标歌单名，返回 {key: 错误说明}；没错误的 key 不出现。 */
export function validateTargetNames(targets, { account } = {}) {
  const errors = {};
  const seen = new Map();
  for (const t of targets) {
    const name = String(t.name || "").trim();
    if (!name) {
      errors[t.key] = "歌单名不能为空";
    } else if ([...name].length > MAX_NAME_LEN) {
      errors[t.key] = `歌单名太长了，最多 ${MAX_NAME_LEN} 个字`;
    } else if (isLikedMusicName(name, account)) {
      errors[t.key] = "不能用「喜欢的音乐」这类名字，这是网易云的红心歌单，不会写入";
    } else if (seen.has(name)) {
      errors[t.key] = "和另一个歌单重名了，换个名字";
      if (!errors[seen.get(name)]) errors[seen.get(name)] = "和另一个歌单重名了，换个名字";
    } else {
      seen.set(name, t.key);
    }
  }
  return errors;
}

/** 找出和「我的歌单」同名的目标。只考虑自己创建、且不是红心歌单的歌单。 */
export function detectConflicts(targets, myPlaylists) {
  const writable = (myPlaylists || []).filter((p) => p.is_owner !== false && !isProtectedPlaylist(p));
  const out = [];
  for (const t of targets) {
    const name = String(t.name || "").trim();
    const hit = writable.find((p) => String(p.name || "").trim() === name);
    if (hit) out.push({ key: t.key, name, existing: hit });
  }
  return out;
}

function makeBatches(ids, size) {
  return chunk(ids, size).map((part) => ({ ids: part, status: "pending", attempts: 0, error: "" }));
}

/**
 * 生成写入计划。
 * targets: [{key, name, ids}]；resolutions: {key: "create" | "append"}（只对同名冲突有意义）
 * 追加到已有歌单时会读取现有曲目来做差量。
 */
export async function buildSyncPlan({
  client,
  targets,
  myPlaylists = [],
  mode = MODE_COPY,
  privacy = true,
  resolutions = {},
  account = null,
  platform = "",
  signal,
  batchSize = BATCH_SIZE,
}) {
  const nameErrors = validateTargetNames(targets, { account });
  const firstErr = Object.values(nameErrors)[0];
  if (firstErr) throw new Error(firstErr);

  const reqOpts = platform && platform !== "netease" ? { platform, signal } : { signal };
  const conflicts = new Map(detectConflicts(targets, myPlaylists).map((c) => [c.key, c]));
  const planTargets = [];
  for (const t of targets) {
    const name = String(t.name).trim();
    const desired = uniqueTrackIds(t.ids);
    const conflict = conflicts.get(t.key);
    const choice = conflict ? resolutions[t.key] : "create";
    if (conflict && choice !== "create" && choice !== "append") {
      throw new Error(`「${name}」已经有同名歌单，需要先选择新建同名还是追加到已有`);
    }
    let pid = null;
    let existingIds = [];
    const existingMeta = {};
    if (conflict && choice === "append") {
      if (isProtectedPlaylist(conflict.existing)) throw new Error("不能写入红心或我喜欢原歌单");
      pid = normTrackOrPid(conflict.existing.id);
      const res = await client.getPlaylistTracks(pid, reqOpts);
      existingIds = (res && res.track_ids) || [];
      if (res && Array.isArray(res.tracks)) {
        for (const tr of res.tracks) {
          if (tr && tr.id !== undefined) existingMeta[String(tr.id)] = tr;
        }
      }
    }
    const d = diffIds(desired, existingIds, pid ? mode : MODE_COPY);
    planTargets.push({
      key: t.key,
      name,
      pid,
      create: !pid,
      existingCount: existingIds.length,
      keepCount: d.keep,
      addCount: d.add.length,
      removeCount: d.remove.length,
      addBatches: makeBatches(d.add, batchSize),
      removeBatches: makeBatches(d.remove, batchSize),
      trackMetaMap: t.trackMetaMap || null,
      existingMetaMap: Object.keys(existingMeta).length ? existingMeta : null,
      status: "pending", // pending | running | done | failed | skipped
      error: "",
    });
  }
  const totals = planTargets.reduce(
    (acc, t) => ({ add: acc.add + t.addCount, remove: acc.remove + t.removeCount }),
    { add: 0, remove: 0 },
  );
  return { mode, privacy: !!privacy, platform: platform || "netease", targets: planTargets, totals, createdAt: Date.now() };
}

function isFatalForTarget(err) {
  const code = err && err.code;
  return code === "PROTECTED_PLAYLIST" || (err && (err.status === 400 || err.status === 403));
}

function isFatalForRun(err) {
  return !!(err && (err.authExpired || err.status === 401 || err.network));
}

const realSleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error("已取消"));
    const timer = setTimeout(resolve, ms);
    if (signal) signal.addEventListener("abort", () => (clearTimeout(timer), reject(new Error("已取消"))), { once: true });
  });

/**
 * 执行计划：先建歌单并分批添加，全部成功后才进入删除阶段。
 * 计划里每个批次有状态，失败后再次调用 runSync 会从未完成的批次继续（已建好的歌单不会重复创建）。
 * 返回 {status: "done" | "canceled" | "failed", removeSkipped, errors, added, removed}
 */
export async function runSync({
  client,
  plan,
  myPlaylists = [],
  platform = "",
  signal,
  onProgress = () => {},
  sleep = realSleep,
  now = () => Date.now(),
  minIntervalMs = MIN_INTERVAL_MS,
  maxAttempts = 2,
}) {
  const plat = platform || (plan && plan.platform) || "";
  const baseOpts = plat && plat !== "netease" ? { platform: plat, signal } : { signal };
  const protectedIds = new Set(myPlaylists.filter(isProtectedPlaylist).map((p) => String(normTrackOrPid(p.id))));
  const errors = [];
  let lastAt = -Infinity;
  let canceled = false;
  let runAborted = false;

  const totalItems = plan.targets.reduce((n, t) => n + t.addCount + t.removeCount, 0);
  const doneItems = () =>
    plan.targets.reduce(
      (n, t) =>
        n +
        t.addBatches.filter((b) => b.status === "done").reduce((s, b) => s + b.ids.length, 0) +
        t.removeBatches.filter((b) => b.status === "done").reduce((s, b) => s + b.ids.length, 0),
      0,
    );

  const emit = (phase, target, batchIndex, batchCount, message = "") =>
    onProgress({
      phase,
      targetName: target ? target.name : "",
      targetIndex: target ? plan.targets.indexOf(target) : -1,
      targetCount: plan.targets.length,
      batchIndex,
      batchCount,
      doneItems: doneItems(),
      totalItems,
      message,
      plan,
    });

  async function pace() {
    if (signal && signal.aborted) throw new Error("已取消");
    const wait = lastAt + minIntervalMs - now();
    if (wait > 0) await sleep(wait, signal);
    if (signal && signal.aborted) throw new Error("已取消");
  }

  // 统一的限速调用：每次请求前保证和上一次请求结束至少间隔 minIntervalMs
  async function call(fn) {
    await pace();
    try {
      return await fn();
    } finally {
      lastAt = now();
    }
  }

  async function runBatches(target, batches, phase, send) {
    for (let i = 0; i < batches.length; i += 1) {
      const batch = batches[i];
      if (batch.status === "done") continue;
      let ok = false;
      for (let attempt = 1; attempt <= maxAttempts && !ok; attempt += 1) {
        if (signal && signal.aborted) {
          canceled = true;
          return false;
        }
        batch.attempts += 1;
        batch.status = "running";
        emit(phase, target, i + 1, batches.length);
        try {
          await call(() => send(batch.ids));
          batch.status = "done";
          batch.error = "";
          ok = true;
        } catch (err) {
          if (signal && signal.aborted) {
            batch.status = "pending";
            canceled = true;
            return false;
          }
          batch.status = "failed";
          batch.error = (err && err.message) || "写入失败";
          if (isFatalForTarget(err) || isFatalForRun(err) || attempt >= maxAttempts) {
            target.error = batch.error;
            errors.push({ target: target.name, message: batch.error, code: err && err.code });
            if (isFatalForRun(err)) runAborted = true;
            emit(phase, target, i + 1, batches.length, batch.error);
            return false;
          }
        }
      }
      emit(phase, target, i + 1, batches.length);
    }
    return true;
  }

  // 阶段一：建歌单并新增
  for (const target of plan.targets) {
    if (canceled || runAborted) break;
    if (target.status === "done") continue;
    target.status = "running";
    target.error = "";
    try {
      if (!target.pid) {
        emit("create", target, 0, target.addBatches.length);
        const created = await call(() => client.createPlaylist(target.name, plan.privacy, baseOpts));
        target.pid = normTrackOrPid(created.id);
      }
    } catch (err) {
      if (signal && signal.aborted) {
        canceled = true;
        target.status = "pending";
        break;
      }
      target.status = "failed";
      target.error = (err && err.message) || "创建歌单失败";
      errors.push({ target: target.name, message: target.error, code: err && err.code });
      if (isFatalForRun(err)) runAborted = true;
      emit("create", target, 0, 0, target.error);
      continue;
    }
    if (protectedIds.has(String(normTrackOrPid(target.pid)))) {
      target.status = "failed";
      target.error = "不能写入红心或我喜欢原歌单";
      errors.push({ target: target.name, message: target.error, code: "PROTECTED_PLAYLIST" });
      continue;
    }
    const lookupMeta = (mapLike, id) => {
      if (!mapLike) return null;
      if (mapLike instanceof Map) return mapLike.get(String(id)) || mapLike.get(id) || null;
      return mapLike[String(id)] || null;
    };
    const metaForIds = (mapLike, ids) =>
      mapLike ? ids.map((id) => lookupMeta(mapLike, id)).filter(Boolean) : undefined;
    const ok = await runBatches(target, target.addBatches, "add", (ids) => {
      const tracks = metaForIds(target.trackMetaMap, ids);
      return client.addTracks(target.pid, ids, tracks && tracks.length ? { ...baseOpts, tracks } : baseOpts);
    });
    target.status = ok ? (target.removeBatches.length ? "added" : "done") : canceled ? "pending" : "failed";
  }

  const addFailed = plan.targets.some((t) => t.status === "failed");
  let removeSkipped = false;

  // 阶段二：删除。任何新增失败、取消、断网都不进入删除，避免把用户歌单删空
  if (!canceled && !runAborted && !addFailed) {
    for (const target of plan.targets) {
      if (canceled || runAborted) break;
      if (target.status === "done" || !target.removeBatches.length) continue;
      const lookupRemove = (id) =>
        (target.existingMetaMap && target.existingMetaMap[String(id)]) ||
        (target.trackMetaMap instanceof Map ? target.trackMetaMap.get(String(id)) : target.trackMetaMap && target.trackMetaMap[String(id)]) ||
        null;
      const ok = await runBatches(target, target.removeBatches, "remove", (ids) => {
        const tracks = ids.map(lookupRemove).filter(Boolean);
        return client.removeTracks(target.pid, ids, tracks.length ? { ...baseOpts, tracks } : baseOpts);
      });
      target.status = ok ? "done" : canceled ? "added" : "failed";
    }
  } else if (plan.targets.some((t) => t.removeBatches.some((b) => b.status !== "done"))) {
    removeSkipped = true;
  }

  const finalFailed = plan.targets.some((t) => t.status === "failed");
  const allDone = plan.targets.every((t) => t.status === "done");
  let status = "done";
  if (canceled) status = "canceled";
  else if (finalFailed || runAborted || !allDone) status = "failed";

  const sum = (key) =>
    plan.targets.reduce((n, t) => n + t[key].filter((b) => b.status === "done").reduce((s, b) => s + b.ids.length, 0), 0);
  const result = { status, removeSkipped, errors, added: sum("addBatches"), removed: sum("removeBatches") };
  emit("finish", null, 0, 0, status);
  return result;
}

/** 复制为纯文本：每个歌单一段，歌名 - 歌手。 */
export function buildPlaylistText(name, items) {
  const lines = [`${name}（共 ${items.length} 首）`];
  items.forEach((it, i) => {
    const artists = it.artists || (it.artist_list || []).join(" / ") || "未知歌手";
    lines.push(`${i + 1}. ${it.name} - ${artists}`);
  });
  return lines.join("\n");
}

export function buildAllText(groups) {
  return groups.map((g) => buildPlaylistText(g.name, g.items)).join("\n\n");
}

/** 分享用的短文本：只带歌单名和前几首，避免太长发不出去。 */
export function buildShareSummary(groups, perPlaylist = 5) {
  const parts = groups.map((g) => {
    const head = g.items.slice(0, perPlaylist).map((it) => `${it.name} - ${it.artists || "未知歌手"}`);
    const more = g.items.length > perPlaylist ? `\n……共 ${g.items.length} 首` : "";
    return `【${g.name}】\n${head.join("\n")}${more}`;
  });
  return parts.join("\n\n");
}
