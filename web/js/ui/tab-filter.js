// 「筛选」标签：保留胶囊下拉模式（语种、情绪、曲风、细分曲风、年代、场景、播放状态、大类），点胶囊弹出该维度多选/排除。
import { h, clear } from "./dom.js";
import { openFilterDrawer, describeFilter } from "./filter-drawer.js";
import { createSongList } from "./song-list.js";
import { openSongSheet } from "./song-sheet.js";
import { EMPTY_FILTER } from "./context.js";

const CAPSULE_DIMS = [
  { key: "language", label: "语种", count: (f) => f.languages.length + f.exclude_languages.length, first: (f) => f.languages[0] || (f.exclude_languages[0] ? `不要${f.exclude_languages[0]}` : "") },
  { key: "mood", label: "情绪", count: (f) => f.moods.length + f.exclude_moods.length, first: (f) => f.moods[0] || (f.exclude_moods[0] ? `不要${f.exclude_moods[0]}` : "") },
  { key: "genre", label: "曲风", count: (f) => f.genres.length + f.exclude_genres.length, first: (f) => f.genres[0] || (f.exclude_genres[0] ? `不要${f.exclude_genres[0]}` : "") },
  { key: "subgenre", label: "细分曲风", count: (f) => f.subgenres.length + f.exclude_subgenres.length, first: (f) => f.subgenres[0] || (f.exclude_subgenres[0] ? `不要${f.exclude_subgenres[0]}` : "") },
  { key: "tag", label: "场景", count: (f) => f.tags.length + f.exclude_tags.length, first: (f) => f.tags[0] || (f.exclude_tags[0] ? `不要${f.exclude_tags[0]}` : "") },
  { key: "year", label: "年代", count: (f) => (f.year_min !== null || f.year_max !== null ? 1 : 0), first: (f) => (f.year_min && f.year_max ? `${f.year_min}-${f.year_max}` : f.year_min ? `${f.year_min}年后` : f.year_max ? `${f.year_max}年前` : "") },
  { key: "playable", label: "播放状态", count: (f) => (f.playable && f.playable !== "all" ? 1 : 0), first: (f) => ({ playable: "仅可播", grey: "变灰", vip: "VIP" }[f.playable] || "") },
  { key: "bucket", label: "大类", count: (f) => f.buckets.length, first: (f, ctx) => (f.buckets[0] ? ctx.bucketName(f.buckets[0]) : "") },
  { key: "artist", label: "歌手", count: (f) => (f.artist ? 1 : 0), first: (f) => f.artist || "" },
];

export function mountFilter(ctx, root) {
  const { filters } = ctx.E;
  const capsuleBar = h("div.filter-capsules", { role: "toolbar", "aria-label": "筛选维度" });
  const sortSel = h(
    "select.field.field-compact",
    { "aria-label": "排序", onchange: (e) => ((ctx.settings.sortKey = e.target.value), (ctx.shuffleSeed = Date.now() % 100000), apply()) },
    [["recent", "歌单顺序"], ["pop", "热度"], ["year_desc", "年份新到旧"], ["year_asc", "年份旧到新"], ["dust", "沉底的在前"], ["shuffle", "随机打散"]].map(([v, t]) => h("option", { value: v }, t)),
  );
  const tagSlot = h("div.tag-line");
  const summary = h("div.result-summary");
  const list = createSongList(ctx, { onOpen: (item) => openSongSheet(ctx, item.id), emptyText: "没有符合条件的歌，放宽一点条件试试" });

  root.append(
    h(
      "header.page-head",
      h("h1", "筛选"),
      h("button.btn.btn-ghost", { type: "button", id: "filter-all-btn", onclick: () => openFilterDrawer(ctx) }, "全部条件"),
    ),
    capsuleBar,
    tagSlot,
    h("div.result-bar", summary, sortSel),
    h("div.list-wrap", list.el),
  );

  let filtered = [];

  function renderCapsules() {
    clear(capsuleBar);
    const f = ctx.filter;
    for (const dim of CAPSULE_DIMS) {
      const n = dim.count(f);
      const active = n > 0;
      const text = active ? (n === 1 ? dim.first(f, ctx) || dim.label : `${dim.label} (${n})`) : dim.label;
      capsuleBar.append(
        h(
          "button.capsule-hit",
          {
            type: "button",
            dataset: { dim: dim.key },
            "aria-pressed": active ? "true" : "false",
            onclick: () => openFilterDrawer(ctx, { onlyKey: dim.key }),
          },
          h(
            "span.capsule.filter-capsule",
            { class: active ? "is-active" : "" },
            h("span.capsule-name", text),
            h("span.capsule-caret", { "aria-hidden": "true" }, "▾"),
          ),
        ),
      );
    }
  }

  function apply(keepScroll = false) {
    const spec = filters.normalizeFilterSpec(ctx.filter);
    const matched = ctx.items.filter((it) => filters.matchesFilters(it, spec));
    filtered = filters.sortSongItems(matched, ctx.settings.sortKey || "recent", ctx.shuffleSeed);
    ctx.filteredItems = filtered;
    list.setItems(filtered, { keepScroll });
    const activeSrc =
      ctx.activeSourceId && ctx.activeSourceId !== "all" && (ctx.ws.sources || []).length > 1
        ? (ctx.ws.sources || []).find((s) => String(s.id) === String(ctx.activeSourceId))
        : null;
    const prefix = activeSrc ? `「${activeSrc.name}」` : "";
    summary.textContent = ctx.items.length
      ? filtered.length === ctx.items.length
        ? `${prefix}共 ${filtered.length} 首`
        : `${prefix}命中 ${filtered.length} / ${ctx.items.length} 首`
      : "还没有歌曲，先去「整理」导入歌单";
    renderCapsules();
    renderTags(describeFilter(ctx));
  }

  function renderTags(tags) {
    clear(tagSlot);
    if (!tags.length) {
      tagSlot.hidden = true;
      return;
    }
    tagSlot.hidden = false;
    for (const t of tags) {
      tagSlot.append(
        h(
          "button.tag-hit",
          { type: "button", "aria-label": `移除条件：${t.label}`, onclick: () => (t.remove(), ctx.bus.emit("filter")) },
          h("span.tag", { class: t.exclude ? "tag-exclude" : "" }, t.label, h("span.tag-x", { "aria-hidden": "true" }, "×")),
        ),
      );
    }
    tagSlot.append(
      h(
        "button.tag-hit",
        { type: "button", onclick: () => ((ctx.filter = EMPTY_FILTER()), ctx.bus.emit("filter")) },
        h("span.tag.tag-clear", "清空条件"),
      ),
    );
  }

  ctx.bus.on("filter", () => apply());
  ctx.bus.on("items", () => {
    const keep = ctx.settings.sortKey || "recent";
    sortSel.value = keep;
    apply(true);
  });
  ctx.bus.on("template", () => {
    ctx.filter.buckets = [];
    apply();
  });
  apply();
  return { refresh: apply };
}
