// 写入流程抽屉：支持选择目标音乐平台（网易云 / QQ 音乐 / 酷狗音乐）、自动跨平台搜歌匹配、先加后删安全写入，以及「一键复制纯文本去 App 导入」兜底。
import { h, clear, copyText, toast, progressBar, updateBar } from "./dom.js";
import { openDrawer } from "./drawer.js";
import {
  buildSyncPlan,
  runSync,
  detectConflicts,
  MODE_REPLACE,
  buildAllText,
  buildShareSummary,
} from "../sync-plan.js";
import {
  buildAppImportPlainText,
  inferSongPlatform,
  makeTrackFingerprint,
  normalizeEntityId,
  normalizePlatform,
  platformInfo,
} from "../platforms.js";

function toAddTrackMeta(ref, item) {
  if (!ref) return null;
  const raw = String(ref.raw_id || String(ref.id || "").replace(/^(?:qq|kugou):/i, ""));
  return {
    id: normalizeEntityId(ref.id),
    raw_id: raw,
    hash: raw.toUpperCase(),
    name: ref.name || (item ? `${item.artists || ""} - ${item.name || ""}`.replace(/^\s*-\s*/, "") : ""),
    album_id: Number(ref.kg_album_id || ref.album_id || 0),
    mixsongid: Number(ref.kg_mixsongid || ref.mixsongid || 0),
    qq_mid: ref.qq_mid || ref.mid || "",
    qq_type: Number(ref.qq_type ?? ref.type ?? 0),
  };
}

export function openSyncFlow(ctx, { targets, options, goTab }) {
  const targetPlat = normalizePlatform((options && options.targetPlatform) || ctx.activePlatform || "netease");
  const pInfo = platformInfo(targetPlat);
  const platSess = ctx.getSession ? ctx.getSession(targetPlat) : targetPlat === "netease" ? ctx.session : null;

  let abort = null;
  const d = openDrawer({
    title: `生成歌单到${pInfo.short}`,
    tall: true,
    onClose: () => abort && abort.abort(),
  });
  const groups = targets.map((t) => ({ name: t.name, items: t.items || [] }));
  const body = d.body;

  function setView(...nodes) {
    clear(body);
    body.append(...nodes.filter(Boolean));
    body.scrollTop = 0;
  }

  function copyAppImportBtn(label = `复制纯歌名（去${pInfo.short}文字导入）`) {
    return h(
      "button.btn.btn-block",
      {
        type: "button",
        onclick: async () => {
          const plain = buildAppImportPlainText(groups);
          const ok = await copyText(plain);
          toast(ok ? `已复制 ${plain.split("\n").filter(Boolean).length} 首，${pInfo.textImportTip}` : "复制失败，请检查剪贴板权限", {
            kind: ok ? "info" : "error",
            ms: 5500,
          });
        },
      },
      label,
    );
  }

  // ---------- 未登录目标平台：复制纯文本导入 & 分享 ----------
  function renderOffline() {
    d.setTitle(`复制文本或登录${pInfo.short}`);
    const text = buildAllText(groups);
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    setView(
      h("div.notice.notice-info", `当前还没登录${pInfo.short}，没法直接写入账号。你可以去首页扫码登录，或直接复制下方纯文本到 ${pInfo.appName} 内置的「文字导入歌单」粘贴生成。`),
      h("p.hint", pInfo.textImportTip),
      h(
        "ul.plain-list",
        groups.map((g) => h("li", h("span.plain-name", g.name), h("span.muted", `${g.items.length} 首`))),
      ),
      h("p.hint", `共 ${groups.length} 个歌单，${total} 首歌。`),
    );
    d.setFooter(
      h(
        "button.btn.btn-block",
        {
          type: "button",
          onclick: async () => {
            if (ctx.setActivePlatform) await ctx.setActivePlatform(targetPlat);
            d.close();
            goTab("organize");
          },
        },
        `去扫码登录${pInfo.short}`,
      ),
      copyAppImportBtn(`一键复制纯文本（App 文字导入）`),
      h(
        "button.btn.btn-block.btn-primary",
        {
          type: "button",
          onclick: async () => {
            const ok = await copyText(text);
            if (navigator.share) {
              try {
                await navigator.share({ title: "我的歌单整理结果", text: buildShareSummary(groups) });
                return;
              } catch (err) {
                if (err && err.name === "AbortError") return;
              }
            }
            toast(ok ? "带分类标题的完整歌单已复制" : "复制失败，请长按选择文字复制", { kind: ok ? "info" : "error" });
          },
        },
        "复制带分类完整清单",
      ),
    );
  }

  // ---------- 已登录目标平台 ----------
  let myPlaylists = [];
  let resolvedTargets = targets;
  let matchSummary = { crossTotal: 0, crossMatched: 0, unmatchedCount: 0 };
  const resolutions = {};
  let plan = null;

  function renderLoading(text) {
    d.setFooter();
    setView(h("div.loading", h("div.spinner", { "aria-hidden": "true" }), h("p", text)));
  }

  function renderError(message, { retry, authExpired } = {}) {
    d.setTitle("出错了");
    setView(
      h("div.notice.notice-error", message),
      h("p.hint", `如果接口受风控限制，也可以直接点下方按钮复制文本到 ${pInfo.appName} 文字导入：`),
    );
    d.setFooter(
      authExpired
        ? h(
            "button.btn.btn-block",
            {
              type: "button",
              onclick: async () => {
                if (ctx.setActivePlatform) await ctx.setActivePlatform(targetPlat);
                d.close();
                goTab("organize");
              },
            },
            `去重新登录${pInfo.short}`,
          )
        : null,
      copyAppImportBtn(),
      retry ? h("button.btn.btn-block", { type: "button", onclick: retry }, "重试") : null,
      h("button.btn.btn-block.btn-primary", { type: "button", onclick: () => d.close() }, "关闭"),
    );
  }

  /** 将所有目标分类里的异构平台曲目自动匹配为 targetPlat 的曲目 ID + 元数据。 */
  async function preparePlatformTargets() {
    abort = new AbortController();
    const signal = abort.signal;
    const needSearch = [];
    const seenSearchFp = new Set();

    for (const t of targets) {
      for (const it of t.items || []) {
        const song = (ctx.songById && ctx.songById.get(String(it.id))) || it;
        const nativePlat = inferSongPlatform(song);
        if (nativePlat === targetPlat) continue;
        if (song.platform_refs && song.platform_refs[targetPlat]) continue;
        const fp = makeTrackFingerprint(it.name, it.artist_list || it.artists);
        const cacheKey = `${targetPlat}::${fp}`;
        if (fp && ctx.trackMatches && ctx.trackMatches[cacheKey] !== undefined) continue;
        if (fp && !seenSearchFp.has(fp)) {
          seenSearchFp.add(fp);
          needSearch.push({ fp, cacheKey, title: it.name, artist: it.primary_artist || (it.artist_list && it.artist_list[0]) || it.artists || "", album: it.album || "" });
        }
      }
    }

    if (needSearch.length && typeof ctx.client.searchTrack === "function") {
      const bar = progressBar(0, needSearch.length, { label: "跨平台曲目匹配进度" });
      const txt = h("p.hint", `正在${pInfo.short}曲库自动匹配跨平台同名歌曲 0 / ${needSearch.length}……`);
      d.setFooter(h("button.btn.btn-block", { type: "button", onclick: () => (abort && abort.abort(), d.close()) }, "取消"));
      setView(h("div.stack", txt, bar));

      const patch = {};
      let done = 0;
      const concurrency = 3;
      const queue = [...needSearch];
      const worker = async () => {
        while (queue.length && !signal.aborted) {
          const job = queue.shift();
          if (!job) break;
          try {
            const res = await ctx.client.searchTrack(
              { platform: targetPlat, title: job.title, artist: job.artist, album: job.album },
              { signal },
            );
            patch[job.cacheKey] = res && res.matched && res.track ? res.track : null;
          } catch (err) {
            if (signal.aborted || (err && err.code === "ABORTED")) return;
          }
          done += 1;
          updateBar(bar, done, needSearch.length);
          txt.textContent = `正在${pInfo.short}曲库自动匹配跨平台同名歌曲 ${done} / ${needSearch.length}……`;
        }
      };
      await Promise.all(Array.from({ length: concurrency }, worker));
      if (signal.aborted) return false;
      if (Object.keys(patch).length && ctx.saveTrackMatches) {
        await ctx.saveTrackMatches(patch);
      }
    }

    let crossTotal = 0;
    let crossMatched = 0;
    let unmatchedCount = 0;

    resolvedTargets = targets.map((t) => {
      const ids = [];
      const trackMetaMap = {};
      for (const it of t.items || []) {
        const song = (ctx.songById && ctx.songById.get(String(it.id))) || it;
        const nativePlat = inferSongPlatform(song);
        if (nativePlat === targetPlat) {
          const nid = normalizeEntityId(song.id);
          ids.push(nid);
          trackMetaMap[String(nid)] = toAddTrackMeta(song, it);
          continue;
        }
        crossTotal += 1;
        let ref = song.platform_refs && song.platform_refs[targetPlat];
        if (!ref) {
          const fp = makeTrackFingerprint(it.name, it.artist_list || it.artists);
          const cached = fp && ctx.trackMatches ? ctx.trackMatches[`${targetPlat}::${fp}`] : null;
          if (cached) ref = cached;
        }
        if (ref && ref.id !== undefined && ref.id !== null && ref.id !== "") {
          const nid = normalizeEntityId(ref.id);
          ids.push(nid);
          trackMetaMap[String(nid)] = toAddTrackMeta(ref, it);
          crossMatched += 1;
        } else {
          unmatchedCount += 1;
        }
      }
      return { ...t, ids, trackMetaMap };
    });

    matchSummary = { crossTotal, crossMatched, unmatchedCount };
    return true;
  }

  async function loadMine() {
    const ok = await preparePlatformTargets();
    if (!ok) return;
    if (resolvedTargets.every((t) => !t.ids.length)) {
      renderError(`这些歌曲在${pInfo.short}没有匹配到可写入的版权曲目，建议直接点下方复制文本去 App 内导入。`);
      return;
    }
    renderLoading(`正在读取你的${pInfo.short}歌单……`);
    try {
      const reqOpts = targetPlat !== "netease" ? { platform: targetPlat } : undefined;
      const data = await ctx.client.getMyPlaylists(false, reqOpts);
      myPlaylists = data.playlists || [];
      if (ctx.myPlaylistsByPlatform) {
        const uid = platSess && platSess.account ? String(platSess.account.user_id || "") : "";
        ctx.myPlaylistsByPlatform[targetPlat] = { uid, items: myPlaylists };
      }
      const conflicts = detectConflicts(resolvedTargets, myPlaylists);
      if (conflicts.length) renderConflicts(conflicts);
      else await makePlan();
    } catch (err) {
      renderError(err.message || "读取歌单失败", { retry: loadMine, authExpired: err.authExpired });
    }
  }

  function renderConflicts(conflicts) {
    d.setTitle("有同名歌单");
    const nextBtn = h("button.btn.btn-block.btn-primary", { type: "button", disabled: true, onclick: makePlan }, "下一步，看预览");
    const refreshNext = () => (nextBtn.disabled = !conflicts.every((c) => resolutions[c.key]));
    const cards = conflicts.map((c) => {
      const group = `conf-${c.key}`;
      const radio = (value, label, help) =>
        h(
          "label.radio-row",
          h("input", {
            type: "radio",
            name: group,
            value,
            checked: resolutions[c.key] === value,
            onchange: () => ((resolutions[c.key] = value), refreshNext()),
          }),
          h("span.radio-text", h("span.radio-label", label), h("span.radio-help", help)),
        );
      return h(
        "div.card.card-flat",
        h("h3.section-title", `「${c.name}」`),
        h("p.hint", `你的${pInfo.short}账号里已经有同名歌单（${c.existing.trackCount ?? "?"} 首）。`),
        radio("append", "追加到已有", options.mode === MODE_REPLACE ? "按「完全同步」处理：补上新歌，多出来的旧歌会移出" : "只加新歌，原来的歌保留不动"),
        radio("create", "新建同名", "另外建一个同名歌单，原来的不动"),
      );
    });
    setView(h("p.hint", "这几个歌单名和你已有的重名了，选一下怎么处理。"), ...cards);
    d.setFooter(h("button.btn.btn-block", { type: "button", onclick: () => d.close() }, "取消"), nextBtn);
  }

  async function makePlan() {
    renderLoading("正在对比现有的歌……");
    try {
      plan = await buildSyncPlan({
        client: ctx.client,
        targets: resolvedTargets.filter((t) => t.ids.length > 0),
        myPlaylists,
        mode: options.mode,
        privacy: options.privacy,
        resolutions,
        account: platSess && platSess.account,
        platform: targetPlat,
      });
      renderPreview();
    } catch (err) {
      renderError(err.message || "生成预览失败", { retry: makePlan, authExpired: err.authExpired });
    }
  }

  function renderPreview() {
    d.setTitle(`写入${pInfo.short}预览`);
    const { add, remove } = plan.totals;
    const batches = plan.targets.reduce((n, t) => n + t.addBatches.length + t.removeBatches.length + (t.create ? 1 : 0), 0);
    const crossNotice =
      matchSummary.crossTotal > 0
        ? h(
            "div.notice.notice-info",
            `含跨平台歌曲 ${matchSummary.crossTotal} 首：已在${pInfo.short}自动匹配 ${matchSummary.crossMatched} 首${matchSummary.unmatchedCount ? `，${matchSummary.unmatchedCount} 首未找到同曲已跳过` : ""}。`,
          )
        : null;
    const cards = plan.targets.map((t) =>
      h(
        "div.preview-row",
        h("div.preview-top", h("span.preview-name", t.name), h("span.pill", t.create ? (options.privacy ? "新建，隐私" : "新建") : "追加到已有")),
        h(
          "div.preview-nums",
          h("span.num-add", `新增 ${t.addCount} 首`),
          h("span", { class: t.removeCount ? "num-remove" : "muted" }, `移出 ${t.removeCount} 首`),
          t.existingCount ? h("span.muted", `已有 ${t.existingCount} 首`) : null,
        ),
      ),
    );
    setView(
      crossNotice,
      add === 0 && remove === 0 ? h("div.notice.notice-info", "这些歌单已经是最新的，没有需要写入的内容。") : null,
      h("div.stack", cards),
      h("p.hint", `共新增 ${add} 首，移出 ${remove} 首。写入会分 ${batches} 步进行，大约要 ${Math.max(1, Math.ceil(batches * 1.1))} 秒。先加后删，中途出错不会删歌。`),
    );
    d.setFooter(
      h("button.btn.btn-block", { type: "button", onclick: () => d.close() }, "取消"),
      copyAppImportBtn("复制文本兜底"),
      add === 0 && remove === 0 ? null : h("button.btn.btn-block.btn-primary", { type: "button", id: "sync-start-btn", onclick: run }, "开始写入"),
    );
  }

  const phaseText = { create: "创建歌单", add: "添加", remove: "移出", finish: "" };

  function renderRunning() {
    d.setTitle(`正在写入${pInfo.short}`);
    d.setDismissible(false);
    const overall = progressBar(0, plan.totals.add + plan.totals.remove, { label: "总进度" });
    const current = h("div.run-current", "准备中……");
    const rows = plan.targets.map((t) => {
      const bar = progressBar(0, t.addCount + t.removeCount, { label: `${t.name} 进度` });
      const status = h("span.run-status", "等待");
      const row = h("div.run-row", h("div.run-top", h("span.run-name", t.name), status), bar);
      return { t, bar, status, row };
    });
    const cancelBtn = h("button.btn.btn-block", { type: "button", onclick: () => ((cancelBtn.disabled = true), (cancelBtn.textContent = "正在取消……"), abort && abort.abort()) }, "取消");
    setView(h("div.run-overall", current, overall), h("div.stack", rows.map((r) => r.row)));
    d.setFooter(cancelBtn);

    return (e) => {
      const total = e.totalItems || 1;
      updateBar(overall, e.doneItems, total);
      if (e.phase !== "finish") {
        const verb = phaseText[e.phase];
        current.textContent =
          e.phase === "create" ? `正在创建「${e.targetName}」……` : `正在${verb}「${e.targetName}」第 ${e.batchIndex} / ${e.batchCount} 批，总进度 ${e.doneItems} / ${e.totalItems}`;
      }
      for (const r of rows) {
        const t = r.t;
        const done = t.addBatches.filter((b) => b.status === "done").reduce((s, b) => s + b.ids.length, 0) + t.removeBatches.filter((b) => b.status === "done").reduce((s, b) => s + b.ids.length, 0);
        updateBar(r.bar, done, t.addCount + t.removeCount);
        const addDone = t.addBatches.filter((b) => b.status === "done").length;
        const rmDone = t.removeBatches.filter((b) => b.status === "done").length;
        let text = "等待";
        if (t.status === "done") text = "完成";
        else if (t.status === "failed") text = "失败";
        else if (t.status === "running" || t.status === "added") {
          text = t.addBatches.length && addDone < t.addBatches.length ? `添加 ${addDone} / ${t.addBatches.length} 批` : t.removeBatches.length ? `移出 ${rmDone} / ${t.removeBatches.length} 批` : "处理中";
        } else if (addDone) text = `添加 ${addDone} / ${t.addBatches.length} 批`;
        r.status.textContent = text;
        r.row.classList.toggle("is-failed", t.status === "failed");
        r.row.classList.toggle("is-done", t.status === "done");
      }
    };
  }

  async function run() {
    abort = new AbortController();
    const onProgress = renderRunning();
    let result;
    try {
      result = await runSync({ client: ctx.client, plan, myPlaylists, platform: targetPlat, signal: abort.signal, onProgress });
    } catch (err) {
      result = { status: "failed", errors: [{ message: err.message }], removeSkipped: false, added: 0, removed: 0 };
    }
    if (ctx.myPlaylistsByPlatform) delete ctx.myPlaylistsByPlatform[targetPlat];
    ctx.myPlaylistsCache = null;
    d.setDismissible(true);
    renderResult(result);
  }

  function renderResult(result) {
    if (result.status === "done") {
      d.setTitle("写好了");
      const created = plan.targets.filter((t) => t.create).length;
      setView(
        h("div.notice.notice-ok", `已写入${pInfo.short} ${plan.targets.length} 个歌单，新增 ${result.added} 首${result.removed ? `，移出 ${result.removed} 首` : ""}。`),
        h("p.hint", `${created ? `新建了 ${created} 个歌单。` : ""}打开${pInfo.appName}，下拉刷新「我的」里的歌单就能看到。`),
      );
      d.setFooter(h("button.btn.btn-block.btn-primary", { type: "button", onclick: () => d.close() }, "完成"));
      return;
    }
    const curSess = ctx.getSession ? ctx.getSession(targetPlat) : ctx.session;
    const authExpired = result.errors.some((e) => e.code === "UNAUTHORIZED") || !curSess;
    d.setTitle(result.status === "canceled" ? "已取消" : "没写完");
    const lines = [];
    if (result.status === "canceled") lines.push("已经取消。已经写进去的歌不会撤销，再点一次继续就会接着写剩下的。");
    for (const e of result.errors) lines.push(`「${e.target}」：${e.message}`);
    if (result.removeSkipped) lines.push("为了安全，没写完的情况下不会移出任何歌。");
    if (!curSess) lines.push(`${pInfo.short}登录已经失效了，重新登录后再来继续。`);
    setView(
      h("div.notice", { class: result.status === "canceled" ? "notice notice-warn" : "notice notice-error" }, lines.map((l) => h("p", l))),
      h("p.hint", `这次已经新增 ${result.added} 首。如果平台写接口受风控，也可以点下方「复制纯歌名」去 App 内粘贴导入。`),
    );
    d.setFooter(
      !curSess || authExpired
        ? h(
            "button.btn.btn-block",
            {
              type: "button",
              onclick: async () => {
                if (ctx.setActivePlatform) await ctx.setActivePlatform(targetPlat);
                d.close();
                goTab("organize");
              },
            },
            `去登录${pInfo.short}`,
          )
        : null,
      copyAppImportBtn(),
      h("button.btn.btn-block.btn-primary", { type: "button", id: "sync-retry-btn", onclick: run }, "继续写入"),
      h("button.btn.btn-block", { type: "button", onclick: () => d.close() }, "关闭"),
    );
  }

  if (!platSess || !platSess.cookie) renderOffline();
  else loadMine();
}
