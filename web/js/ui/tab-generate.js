// 「生成歌单」标签：勾选大类、自定义命名、写入选项，点「预览并生成」进入写入流程。
import { h, clear, copyText, toast } from "./dom.js";
import { validateTargetNames, MODE_COPY, MODE_REPLACE } from "../sync-plan.js";
import { PLATFORM_ORDER, buildAppImportPlainText, normalizePlatform, platformInfo } from "../platforms.js";
import { DEFAULT_SYNC_OPTIONS } from "./context.js";
import { openSyncFlow } from "./sync-ui.js";

export function mountGenerate(ctx, root, { goTab }) {
  const bar = h("div.action-bar");
  const content = h("div.gen-content");
  root.append(h("header.page-head", h("h1", "生成歌单")), content, bar);

  let selected = null; // Set<bucketId>，首次渲染时默认全选
  const nameInputs = new Map();
  let errors = {};

  const options = () => ({ ...DEFAULT_SYNC_OPTIONS, ...(ctx.settings.syncOptions || {}) });
  const saveOptions = (patch) => ctx.setSetting("syncOptions", { ...options(), ...patch });
  const drafts = () => ctx.settings.nameDrafts || {};

  function bucketsWithCounts() {
    const counts = new Map();
    for (const it of ctx.items) counts.set(it.bucket_id, (counts.get(it.bucket_id) || 0) + 1);
    const list = ctx.buckets().map((b) => ({ id: b.id, name: b.short_name || b.name, count: counts.get(b.id) || 0 }));
    if (counts.get("unclassified")) list.push({ id: "unclassified", name: "未分类", count: counts.get("unclassified") });
    return list;
  }

  function toggleRow(id, label, help, checked, onChange) {
    return h(
      "label.switch-row",
      { for: id },
      h("span.switch-text", h("span.switch-label", label), help ? h("span.switch-help", help) : null),
      h("input.switch", { type: "checkbox", id, checked, onchange: (e) => onChange(e.target.checked) }),
    );
  }

  function render() {
    clear(content);
    clear(bar);
    nameInputs.clear();
    if (!ctx.items.length) {
      content.append(
        h("div.empty-state", h("h2", "还没有可生成的内容"), h("p", "先到「整理」导入一个歌单，分好类再回来。"), h("button.btn.btn-primary", { type: "button", onclick: () => goTab("organize") }, "去整理")),
      );
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const list = bucketsWithCounts();
    if (!selected) selected = new Set(list.filter((b) => b.count > 0).map((b) => b.id));
    const opt = options();
    const targetPlat = normalizePlatform(opt.targetPlatform || ctx.activePlatform || "netease");
    const targetSess = ctx.getSession ? ctx.getSession(targetPlat) : ctx.session;

    const activeSrc =
      ctx.activeSourceId && ctx.activeSourceId !== "all"
        ? String(ctx.activeSourceId).startsWith("plat:")
          ? { name: `${platformInfo(String(ctx.activeSourceId).slice(5)).short}全部曲目` }
          : (ctx.ws.sources || []).length > 1
            ? (ctx.ws.sources || []).find((s) => String(s.id) === String(ctx.activeSourceId))
            : null
        : null;

    if (activeSrc) {
      content.append(
        h(
          "div.notice.notice-info.gen-scope-notice",
          `当前仅针对「${activeSrc.name}」（共 ${ctx.items.length} 首）生成分类歌单；如需合并全部已导入歌单，可在「整理」页切回「全部合并」。`,
        ),
      );
    }

    content.append(
      h(
        "section.card",
        h("h3.section-title", "写入到哪个音乐平台"),
        h(
          "div.seg.seg-wide",
          { role: "group", "aria-label": "目标音乐平台" },
          PLATFORM_ORDER.map((p) => {
            const pInf = platformInfo(p);
            const logged = Boolean(ctx.getSession && ctx.getSession(p));
            return h(
              "button",
              {
                type: "button",
                class: targetPlat === p ? "is-on" : "",
                "aria-pressed": String(targetPlat === p),
                onclick: () => {
                  saveOptions({ targetPlatform: p });
                  render();
                },
              },
              logged ? `${pInf.short} · 已登` : pInf.short,
            );
          }),
        ),
        h(
          "p.hint",
          targetSess
            ? `已连接${platformInfo(targetPlat).short}（${(targetSess.account && targetSess.account.nickname) || "已登录"}）。如果列表里混有其他平台的歌，写入前会自动在${platformInfo(targetPlat).short}匹配同名曲目。`
            : `当前还没登录${platformInfo(targetPlat).short}，点下方「预览并生成」可以直接一键复制纯文本去 ${platformInfo(targetPlat).appName} 文字导入，或去首页扫码登录。`,
        ),
        h("h3.section-title", "更新方式"),
        h(
          "div.seg.seg-wide",
          { role: "group", "aria-label": "更新方式" },
          h("button", { type: "button", class: opt.mode === MODE_COPY ? "is-on" : "", "aria-pressed": String(opt.mode === MODE_COPY), onclick: () => (saveOptions({ mode: MODE_COPY }), render()) }, "只加新歌"),
          h("button", { type: "button", class: opt.mode === MODE_REPLACE ? "is-on" : "", "aria-pressed": String(opt.mode === MODE_REPLACE), onclick: () => (saveOptions({ mode: MODE_REPLACE }), render()) }, "完全同步"),
        ),
        h(
          "p.hint",
          opt.mode === MODE_COPY ? "只往歌单里加新歌，原来的歌保留不动。" : "让歌单和现在的分类保持一致，多出来的旧歌会被移出（新建歌单不受影响）。",
        ),
        toggleRow("opt-privacy", "设为隐私歌单", "新建的歌单只有你自己能看到", opt.privacy, (v) => saveOptions({ privacy: v })),
        toggleRow("opt-shuffle", "打散同歌手", "同一个歌手的歌尽量不挨在一起", opt.shuffle, (v) => saveOptions({ shuffle: v })),
        toggleRow("opt-grey", "跳过变灰的歌", "变灰的歌加进去也播不了", opt.skipGrey, (v) => saveOptions({ skipGrey: v })),
      ),
      h("h3.section-title.pad-x", "选择要生成的歌单"),
    );
    const rows = h("div.gen-list");
    for (const b of list) {
      const id = `gen-${b.id}`;
      const input = h("input.field", {
        type: "text",
        placeholder: b.name,
        value: drafts()[b.id] ?? "",
        maxlength: "60",
        "aria-label": `${b.name} 的歌单名`,
        oninput: (e) => {
          const next = { ...drafts(), [b.id]: e.target.value };
          ctx.setSetting("nameDrafts", next);
          if (errors[b.id]) {
            delete errors[b.id];
            err.textContent = "";
          }
        },
      });
      const err = h("div.row-error", { role: "alert" });
      err.textContent = errors[b.id] || "";
      nameInputs.set(b.id, input);
      rows.append(
        h(
          "div.gen-row",
          { class: b.count === 0 ? "is-empty" : "" },
          h(
            "label.check-hit",
            { for: id, "aria-label": `选择 ${b.name}` },
            h("input", {
              type: "checkbox",
              id,
              checked: selected.has(b.id),
              disabled: b.count === 0,
              onchange: (e) => (e.target.checked ? selected.add(b.id) : selected.delete(b.id), updateBar()),
            }),
          ),
          h("div.gen-main", input, err),
          h("div.gen-count", `${b.count} 首`),
        ),
      );
    }
    content.append(rows, h("p.hint.pad-x", "歌单名留空就用大类名。"));

    const copyPlainBtn = h(
      "button.btn.btn-small",
      {
        type: "button",
        id: "gen-copy-text",
        onclick: async () => {
          const targets = collectTargets().filter((t) => t.items.length);
          if (!targets.length) {
            toast("请先勾选至少一个有歌的分类。", { kind: "warn" });
            return;
          }
          const plain = buildAppImportPlainText(targets);
          const ok = await copyText(plain);
          const tp = normalizePlatform(options().targetPlatform || ctx.activePlatform || "netease");
          toast(ok ? `已复制 ${plain.split("\n").filter(Boolean).length} 首，${platformInfo(tp).textImportTip}` : "复制失败", {
            kind: ok ? "info" : "error",
            ms: 5000,
          });
        },
      },
      "复制文本",
    );
    const countText = h("span.bar-count");
    const goBtn = h("button.btn.btn-primary", { type: "button", id: "gen-preview-btn", onclick: start }, "预览并生成");
    bar.append(
      h(
        "div.bar-left",
        h("button.btn.btn-small", { type: "button", id: "gen-all", onclick: () => (list.forEach((b) => b.count && selected.add(b.id)), render()) }, "全选"),
        h("button.btn.btn-small", { type: "button", id: "gen-none", onclick: () => (selected.clear(), render()) }, "全不选"),
        copyPlainBtn,
      ),
      countText,
      goBtn,
    );
    updateBar();

    function updateBar() {
      const n = [...selected].length;
      const songs = list.filter((b) => selected.has(b.id)).reduce((s, b) => s + b.count, 0);
      countText.textContent = n ? `${n} 个，${songs} 首` : "未选择";
      goBtn.disabled = n === 0;
    }
  }

  function collectTargets() {
    const { filters } = ctx.E;
    const opt = options();
    const list = bucketsWithCounts().filter((b) => selected.has(b.id) && b.count > 0);
    return list.map((b) => {
      let items = ctx.items.filter((it) => it.bucket_id === b.id);
      if (opt.skipGrey) items = items.filter((it) => it.playable !== "unavailable");
      if (opt.shuffle) items = filters.smartShuffle(items);
      const typed = (drafts()[b.id] || "").trim();
      return { key: b.id, name: typed || b.name, ids: items.map((it) => it.id), items };
    });
  }

  function start() {
    const opt = options();
    const targetPlat = normalizePlatform(opt.targetPlatform || ctx.activePlatform || "netease");
    const targetSess = ctx.getSession ? ctx.getSession(targetPlat) : ctx.session;
    const targets = collectTargets();
    errors = validateTargetNames(targets, { account: targetSess && targetSess.account });
    if (Object.keys(errors).length) {
      for (const [k, msg] of Object.entries(errors)) {
        const input = nameInputs.get(k);
        const slot = input && input.parentElement.querySelector(".row-error");
        if (slot) slot.textContent = msg;
      }
      toast(Object.values(errors)[0], { kind: "error" });
      return;
    }
    const empty = targets.filter((t) => !t.ids.length);
    if (empty.length === targets.length) {
      toast("选中的歌单里没有可写入的歌。", { kind: "error" });
      return;
    }
    openSyncFlow(ctx, { targets: targets.filter((t) => t.ids.length), options: { ...opt, targetPlatform: targetPlat }, goTab });
  }

  ctx.bus.on("template", () => {
    selected = null;
    errors = {};
    render();
  });
  ctx.bus.on("items", () => {
    // 导入过程中大类数量会变，已打开的页面只在不聚焦输入框时刷新
    if (root.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
    render();
  });
  ctx.bus.on("session", render);
  ctx.bus.on("platform", render);
  render();
  return { refresh: render };
}
