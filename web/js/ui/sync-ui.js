// 写入流程抽屉：未登录给文本，已登录依次是 读取我的歌单 → 处理同名 → 预览 → 写入进度 → 结果。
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

export function openSyncFlow(ctx, { targets, options, goTab }) {
  const d = openDrawer({ title: "生成歌单", tall: true });
  const groups = targets.map((t) => ({ name: t.name, items: t.items }));
  const body = d.body;

  function setView(...nodes) {
    clear(body);
    body.append(...nodes.filter(Boolean));
    body.scrollTop = 0;
  }

  // ---------- 未登录：复制与分享 ----------
  function renderOffline() {
    d.setTitle("复制或分享");
    const text = buildAllText(groups);
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    setView(
      h("div.notice.notice-info", "还没登录，没法直接写进网易云。登录后可以一键生成歌单；现在可以先把结果复制出来。"),
      h(
        "ul.plain-list",
        groups.map((g) => h("li", h("span.plain-name", g.name), h("span.muted", `${g.items.length} 首`))),
      ),
      h("p.hint", `共 ${groups.length} 个歌单，${total} 首歌。`),
    );
    d.setFooter(
      h("button.btn.btn-block", { type: "button", onclick: () => (d.close(), goTab("me")) }, "去登录"),
      h(
        "button.btn.btn-block",
        {
          type: "button",
          onclick: async () => {
            const ok = await copyText(buildShareSummary(groups));
            if (navigator.share) {
              try {
                await navigator.share({ title: "我的歌单整理结果", text: buildShareSummary(groups) });
                return;
              } catch (err) {
                if (err && err.name === "AbortError") return;
              }
            }
            toast(ok ? "分享文本已复制，可以直接粘贴发给朋友" : "复制失败，请长按选择文字复制", { kind: ok ? "info" : "error" });
          },
        },
        "分享文本",
      ),
      h(
        "button.btn.btn-block.btn-primary",
        {
          type: "button",
          onclick: async () => {
            const ok = await copyText(text);
            toast(ok ? "已复制为文本" : "复制失败，请长按选择文字复制", { kind: ok ? "info" : "error" });
          },
        },
        "复制为文本",
      ),
    );
  }

  // ---------- 已登录 ----------
  let myPlaylists = [];
  const resolutions = {};
  let plan = null;
  let abort = null;

  function renderLoading(text) {
    d.setFooter();
    setView(h("div.loading", h("div.spinner", { "aria-hidden": "true" }), h("p", text)));
  }

  function renderError(message, { retry, authExpired } = {}) {
    d.setTitle("出错了");
    setView(h("div.notice.notice-error", message));
    d.setFooter(
      authExpired ? h("button.btn.btn-block", { type: "button", onclick: () => (d.close(), goTab("me")) }, "去登录") : null,
      retry ? h("button.btn.btn-block", { type: "button", onclick: retry }, "重试") : null,
      h("button.btn.btn-block.btn-primary", { type: "button", onclick: () => d.close() }, "关闭"),
    );
  }

  async function loadMine() {
    renderLoading("正在读取你的歌单……");
    try {
      const data = await ctx.client.getMyPlaylists(false);
      myPlaylists = data.playlists || [];
      ctx.myPlaylistsCache = myPlaylists;
      const conflicts = detectConflicts(targets, myPlaylists);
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
        h("p.hint", `你的账号里已经有同名歌单（${c.existing.trackCount ?? "?"} 首）。`),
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
        targets,
        myPlaylists,
        mode: options.mode,
        privacy: options.privacy,
        resolutions,
        account: ctx.session && ctx.session.account,
      });
      renderPreview();
    } catch (err) {
      renderError(err.message || "生成预览失败", { retry: makePlan, authExpired: err.authExpired });
    }
  }

  function renderPreview() {
    d.setTitle("写入预览");
    const { add, remove } = plan.totals;
    const batches = plan.targets.reduce((n, t) => n + t.addBatches.length + t.removeBatches.length + (t.create ? 1 : 0), 0);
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
      add === 0 && remove === 0 ? h("div.notice.notice-info", "这些歌单已经是最新的，没有需要写入的内容。") : null,
      h("div.stack", cards),
      h("p.hint", `共新增 ${add} 首，移出 ${remove} 首。写入会分 ${batches} 步进行，每步之间会停一会儿，避免被网易云限制，大约要 ${Math.max(1, Math.ceil((batches * 1.1) / 1))} 秒。先加后删，中途出错不会删歌。`),
    );
    d.setFooter(
      h("button.btn.btn-block", { type: "button", onclick: () => d.close() }, "取消"),
      add === 0 && remove === 0 ? null : h("button.btn.btn-block.btn-primary", { type: "button", id: "sync-start-btn", onclick: run }, "开始写入"),
    );
  }

  // ---------- 写入进度 ----------
  const phaseText = { create: "创建歌单", add: "添加", remove: "移出", finish: "" };

  function renderRunning() {
    d.setTitle("正在写入");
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
      result = await runSync({ client: ctx.client, plan, myPlaylists, signal: abort.signal, onProgress });
    } catch (err) {
      result = { status: "failed", errors: [{ message: err.message }], removeSkipped: false, added: 0, removed: 0 };
    }
    ctx.myPlaylistsCache = null;
    d.setDismissible(true);
    renderResult(result);
  }

  function renderResult(result) {
    if (result.status === "done") {
      d.setTitle("写好了");
      const created = plan.targets.filter((t) => t.create).length;
      setView(
        h("div.notice.notice-ok", `已处理 ${plan.targets.length} 个歌单，新增 ${result.added} 首${result.removed ? `，移出 ${result.removed} 首` : ""}。`),
        h("p.hint", `${created ? `新建了 ${created} 个歌单。` : ""}打开网易云 App，下拉刷新「我的」里的歌单就能看到。`),
      );
      d.setFooter(h("button.btn.btn-block.btn-primary", { type: "button", onclick: () => d.close() }, "完成"));
      return;
    }
    const authExpired = result.errors.some((e) => e.code === "UNAUTHORIZED") || !ctx.session;
    d.setTitle(result.status === "canceled" ? "已取消" : "没写完");
    const lines = [];
    if (result.status === "canceled") lines.push("已经取消。已经写进去的歌不会撤销，再点一次继续就会接着写剩下的。");
    for (const e of result.errors) lines.push(`「${e.target}」：${e.message}`);
    if (result.removeSkipped) lines.push("为了安全，没写完的情况下不会移出任何歌。");
    if (!ctx.session) lines.push("登录已经失效了，重新登录后再来继续。");
    setView(
      h("div.notice", { class: result.status === "canceled" ? "notice notice-warn" : "notice notice-error" }, lines.map((l) => h("p", l))),
      h("p.hint", `这次已经新增 ${result.added} 首。重试只会补上没写完的部分，不会重复建歌单。`),
    );
    d.setFooter(
      !ctx.session || authExpired ? h("button.btn.btn-block", { type: "button", onclick: () => (d.close(), goTab("me")) }, "去登录") : null,
      h("button.btn.btn-block.btn-primary", { type: "button", id: "sync-retry-btn", onclick: run }, "继续写入"),
      h("button.btn.btn-block", { type: "button", onclick: () => d.close() }, "关闭"),
    );
  }

  if (!ctx.session) renderOffline();
  else loadMine();
}
