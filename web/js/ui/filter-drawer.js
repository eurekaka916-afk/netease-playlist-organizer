// 筛选抽屉：语种、情绪、曲风、细分曲风、场景的多选与排除，带数量；另有年代、播放状态、歌手。
import { h, clear, debounce } from "./dom.js";
import { openDrawer } from "./drawer.js";
import { EMPTY_FILTER } from "./context.js";

const DIMS = [
  { key: "bucket", title: "大类", inc: "buckets", exc: null, facet: null },
  { key: "language", title: "语种", inc: "languages", exc: "exclude_languages", facet: "language" },
  { key: "mood", title: "情绪", inc: "moods", exc: "exclude_moods", facet: "mood" },
  { key: "genre", title: "曲风", inc: "genres", exc: "exclude_genres", facet: "genre" },
  { key: "subgenre", title: "细分曲风", inc: "subgenres", exc: "exclude_subgenres", facet: "subgenre" },
  { key: "tag", title: "场景", inc: "tags", exc: "exclude_tags", facet: "tag" },
];

const YEAR_PRESETS = [
  { label: "不限", min: null, max: null },
  { label: "2020 年后", min: 2020, max: null },
  { label: "2010 到 2019", min: 2010, max: 2019 },
  { label: "2000 到 2009", min: 2000, max: 2009 },
  { label: "90 年代", min: 1990, max: 1999 },
  { label: "80 年代及更早", min: null, max: 1989 },
];

const PLAYABLE_OPTS = [
  ["all", "全部"],
  ["playable", "仅可播"],
  ["grey", "变灰"],
  ["vip", "VIP"],
];

const COLLAPSE_AT = 12;

/** 把当前筛选条件转成可移除的小标签。 */
export function describeFilter(ctx) {
  const f = ctx.filter;
  const tags = [];
  for (const d of DIMS) {
    for (const v of f[d.inc]) {
      const label = d.key === "bucket" ? ctx.bucketName(v) : v;
      tags.push({ label: `${d.title}：${label}`, remove: () => (f[d.inc] = f[d.inc].filter((x) => x !== v)) });
    }
    if (d.exc) {
      for (const v of f[d.exc]) tags.push({ label: `排除${d.title}：${v}`, exclude: true, remove: () => (f[d.exc] = f[d.exc].filter((x) => x !== v)) });
    }
  }
  if (f.year_min !== null || f.year_max !== null) {
    const p = YEAR_PRESETS.find((x) => x.min === f.year_min && x.max === f.year_max);
    tags.push({
      label: `年代：${p ? p.label : `${f.year_min ?? ""}-${f.year_max ?? ""}`}`,
      remove: () => ((f.year_min = null), (f.year_max = null)),
    });
  }
  if (f.playable && f.playable !== "all") {
    tags.push({ label: `播放：${(PLAYABLE_OPTS.find((x) => x[0] === f.playable) || [])[1] || f.playable}`, remove: () => (f.playable = "all") });
  }
  if (f.artist) tags.push({ label: `歌手：${f.artist}`, remove: () => (f.artist = "") });
  if (f.q) tags.push({ label: `关键词：${f.q}`, remove: () => (f.q = "") });
  return tags;
}

export function openFilterDrawer(ctx, { onlyKey = null } = {}) {
  const { filters } = ctx.E;
  const dimTitles = {
    language: "筛选语种",
    mood: "筛选情绪",
    genre: "筛选曲风",
    subgenre: "筛选细分曲风",
    tag: "筛选场景",
    bucket: "筛选大类",
    year: "筛选年代",
    playable: "筛选播放状态",
    artist: "按歌手筛选",
  };
  const d = openDrawer({ title: (onlyKey && dimTitles[onlyKey]) || "筛选条件", tall: !onlyKey || onlyKey === "subgenre" });
  const modes = {};
  const expanded = new Set();
  if (onlyKey) expanded.add(onlyKey);
  const facetBox = h("div.facet-box");
  const artistInput = h("input.field", {
    type: "text",
    placeholder: "输入歌手名",
    "aria-label": "歌手",
    value: ctx.filter.artist || "",
    autocomplete: "off",
    oninput: debounce((e) => {
      ctx.filter.artist = e.target.value.trim();
      refresh();
    }, 250),
  });
  d.body.append(facetBox);
  const viewBtn = h("button.btn.btn-primary.btn-block", { type: "button", onclick: () => d.close() }, "查看结果");
  const clearBtn = h(
    "button.btn.btn-block",
    {
      type: "button",
      onclick: () => {
        if (onlyKey) {
          const dim = DIMS.find((x) => x.key === onlyKey);
          if (dim) {
            ctx.filter[dim.inc] = [];
            if (dim.exc) ctx.filter[dim.exc] = [];
          } else if (onlyKey === "year") {
            ctx.filter.year_min = null;
            ctx.filter.year_max = null;
          } else if (onlyKey === "playable") {
            ctx.filter.playable = "all";
          } else if (onlyKey === "artist") {
            ctx.filter.artist = "";
            artistInput.value = "";
          }
        } else {
          const q = ctx.filter.q;
          ctx.filter = EMPTY_FILTER();
          ctx.filter.q = q;
          artistInput.value = "";
        }
        refresh();
      },
    },
    onlyKey ? "清空这一项" : "清空条件",
  );
  d.setFooter(clearBtn, viewBtn);

  function toggle(dim, value) {
    const f = ctx.filter;
    const mode = dim.exc ? modes[dim.key] || "include" : "include";
    const inc = f[dim.inc];
    const exc = dim.exc ? f[dim.exc] : [];
    if (mode === "include") {
      f[dim.inc] = inc.includes(value) ? inc.filter((x) => x !== value) : [...inc, value];
      if (dim.exc) f[dim.exc] = exc.filter((x) => x !== value);
    } else {
      f[dim.exc] = exc.includes(value) ? exc.filter((x) => x !== value) : [...exc, value];
      f[dim.inc] = inc.filter((x) => x !== value);
    }
    refresh();
  }

  function facetOptions(dim, spec, facets) {
    if (dim.key === "bucket") {
      const counts = new Map();
      for (const it of ctx.items) if (filters.matchesFilters(it, spec, { ignoreDim: "bucket" })) counts.set(it.bucket_id, (counts.get(it.bucket_id) || 0) + 1);
      const order = ctx.buckets().map((b) => b.id);
      const idx = (id) => (order.indexOf(id) < 0 ? 999 : order.indexOf(id));
      return [...counts.entries()].sort((a, b) => idx(a[0]) - idx(b[0])).map(([id, n]) => ({ value: id, label: ctx.bucketName(id), count: n }));
    }
    return ((facets[dim.facet] && facets[dim.facet].options) || []).map((o) => ({ value: o.value, label: o.value, count: o.count }));
  }

  function section(dim, spec, facets) {
    const f = ctx.filter;
    let opts = facetOptions(dim, spec, facets);
    for (const v of [...f[dim.inc], ...(dim.exc ? f[dim.exc] : [])]) {
      if (!opts.some((o) => o.value === v)) opts.push({ value: v, label: dim.key === "bucket" ? ctx.bucketName(v) : v, count: 0 });
    }
    const selectedN = f[dim.inc].length + (dim.exc ? f[dim.exc].length : 0);
    const head = h("div.facet-head", h("h3.facet-title", dim.title, selectedN ? h("span.facet-n", `已选 ${selectedN}`) : null));
    if (dim.exc) {
      const mode = modes[dim.key] || "include";
      head.append(
        h(
          "div.seg",
          { role: "group", "aria-label": `${dim.title}选中或排除` },
          h("button", { type: "button", class: mode === "include" ? "is-on" : "", "aria-pressed": String(mode === "include"), onclick: () => ((modes[dim.key] = "include"), refresh()) }, "选中"),
          h("button", { type: "button", class: mode === "exclude" ? "is-on" : "", "aria-pressed": String(mode === "exclude"), onclick: () => ((modes[dim.key] = "exclude"), refresh()) }, "排除"),
        ),
      );
    }
    const box = h("section.facet", head);
    if (dim.key === "subgenre") {
      const { done, total } = ctx.subgenreCoverage();
      box.append(h("p.facet-note", `已细分 ${done} / ${total} 首，没覆盖到的归在「未细分」`));
    }
    const showAll = expanded.has(dim.key);
    const shown = showAll || opts.length <= COLLAPSE_AT ? opts : opts.filter((o, i) => i < COLLAPSE_AT || f[dim.inc].includes(o.value) || (dim.exc && f[dim.exc].includes(o.value)));
    const wrap = h("div.facet-opts");
    for (const o of shown) {
      const on = f[dim.inc].includes(o.value);
      const off = dim.exc && f[dim.exc].includes(o.value);
      wrap.append(
        h(
          "button.opt",
          {
            type: "button",
            class: `${on ? "is-on" : ""} ${off ? "is-off" : ""} ${o.count === 0 ? "is-zero" : ""}`,
            "aria-pressed": String(on || !!off),
            onclick: () => toggle(dim, o.value),
          },
          h("span.opt-name", off ? `不要 ${o.label}` : o.label),
          h("span.opt-count", String(o.count)),
        ),
      );
    }
    box.append(wrap);
    if (opts.length > shown.length || (showAll && opts.length > COLLAPSE_AT)) {
      box.append(
        h(
          "button.link-btn",
          { type: "button", onclick: () => (showAll ? expanded.delete(dim.key) : expanded.add(dim.key), refresh()) },
          showAll ? "收起" : `展开全部（${opts.length}）`,
        ),
      );
    }
    return box;
  }

  function yearSection() {
    const f = ctx.filter;
    const wrap = h("div.facet-opts");
    for (const p of YEAR_PRESETS) {
      const on = f.year_min === p.min && f.year_max === p.max;
      wrap.append(
        h("button.opt", { type: "button", class: on ? "is-on" : "", "aria-pressed": String(on), onclick: () => ((f.year_min = p.min), (f.year_max = p.max), refresh()) }, h("span.opt-name", p.label)),
      );
    }
    return h("section.facet", h("div.facet-head", h("h3.facet-title", "年代")), wrap);
  }

  function playableSection() {
    const f = ctx.filter;
    const wrap = h("div.facet-opts");
    for (const [v, label] of PLAYABLE_OPTS) {
      const on = (f.playable || "all") === v;
      wrap.append(h("button.opt", { type: "button", class: on ? "is-on" : "", "aria-pressed": String(on), onclick: () => ((f.playable = v), refresh()) }, h("span.opt-name", label)));
    }
    return h("section.facet", h("div.facet-head", h("h3.facet-title", "播放状态")), wrap);
  }

  function refresh() {
    const scroll = d.body.scrollTop;
    const spec = filters.normalizeFilterSpec(ctx.filter);
    const facets = filters.computeFacets(ctx.items, spec);
    clear(facetBox);
    if (onlyKey) {
      const dim = DIMS.find((x) => x.key === onlyKey);
      if (dim) facetBox.append(section(dim, spec, facets));
      else if (onlyKey === "year") facetBox.append(yearSection());
      else if (onlyKey === "playable") facetBox.append(playableSection());
      else if (onlyKey === "artist") facetBox.append(h("section.facet", h("div.facet-head", h("h3.facet-title", "歌手")), artistInput));
    } else {
      for (const dim of DIMS) facetBox.append(section(dim, spec, facets));
      facetBox.append(yearSection(), playableSection(), h("section.facet", h("div.facet-head", h("h3.facet-title", "歌手")), artistInput));
    }
    const n = ctx.items.filter((it) => filters.matchesFilters(it, spec)).length;
    viewBtn.textContent = `查看 ${n} 首`;
    d.body.scrollTop = scroll;
    ctx.bus.emit("filter");
  }

  refresh();
  return d;
}
