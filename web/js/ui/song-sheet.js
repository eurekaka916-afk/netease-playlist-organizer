// 点歌曲弹出的底部面板：看官方信息、改分类、选择是否锁定、恢复自动分类。
import { h, toast } from "./dom.js";
import { openDrawer } from "./drawer.js";

function option(value, current) {
  return h("option", { value, selected: value === current }, value);
}

function selectField(label, values, current, onChange) {
  const list = values.includes(current) ? values : [current, ...values];
  const sel = h("select.field", { "aria-label": label, onchange: (e) => onChange && onChange(e.target.value) }, list.map((v) => option(v, current)));
  return h("label.form-row", h("span.form-label", label), sel);
}

function infoRow(label, value) {
  return h("div.info-row", h("div.info-label", label), h("div.info-value", value || h("span.muted", "暂无")));
}

export function openSongSheet(ctx, itemId) {
  const item = ctx.itemById.get(itemId);
  const song = ctx.songById.get(itemId);
  if (!item || !song) return;
  const { VALID } = ctx.E.engine;
  const drawer = openDrawer({ title: item.name || "歌曲", tall: true });

  const state = { language: item.language, mood: item.mood, genre: item.genre, bucket: item.bucket_id, lock: true, bucketTouched: false };
  const clf = ctx.E.engine.createClassifier(ctx.bucketsConfig());
  const buckets = ctx.buckets();
  const bucketIds = buckets.map((b) => b.id);
  const bucketLabel = (id) => (ctx.isFallbackBucket && ctx.isFallbackBucket(id) ? `${ctx.bucketName(id)}（默认归类）` : ctx.bucketName(id));

  const bucketSel = h(
    "select.field",
    { "aria-label": "所属大类", onchange: (e) => ((state.bucket = e.target.value), (state.bucketTouched = true)) },
    (bucketIds.includes(state.bucket) ? bucketIds : [state.bucket, ...bucketIds]).map((id) =>
      h("option", { value: id, selected: id === state.bucket }, bucketLabel(id)),
    ),
  );

  // 改了语种、情绪或曲风而没手动选大类时，大类跟着自动变
  function autoBucket() {
    if (state.bucketTouched) return;
    try {
      const entry = ctx.cls[String(itemId)] || {};
      const [bid] = clf.mapToBucket(song, state.language, state.genre, state.mood, entry.tags || item.tags || []);
      if (bid && bucketIds.includes(bid)) {
        state.bucket = bid;
        bucketSel.value = bid;
      }
    } catch (_) {
      /* 自动匹配失败就保持原大类 */
    }
  }

  const subtitle = [item.artists, item.album, item.year_int ? `${item.year_int} 年` : ""].filter(Boolean).join(" · ");
  const playableNote =
    item.playable === "unavailable" ? h("div.notice.notice-warn", "这首歌在当前平台已经变灰，暂时没法播放。") : item.playable === "vip" ? h("div.notice.notice-info", "这首歌需要 VIP。") : null;

  const chips = (list) => (list && list.length ? h("div.chip-line", list.map((t) => h("span.pill", t))) : null);

  const infoCard = h(
    "div.card.card-flat",
    h("h3.section-title", "官方信息"),
    infoRow("官方曲风", chips(item.wiki_genres)),
    infoRow("二级曲风", chips(item.subgenres)),
    infoRow("推荐标签", chips(item.wiki_tags)),
    infoRow("场景标签", chips((item.tags || []).filter((t) => !["变灰不可播", "VIP曲目"].includes(t)))),
    infoRow("节奏", item.bpm ? `${item.bpm} BPM` : null),
    infoRow("影视关联", item.wiki_ost && item.wiki_ost.length ? item.wiki_ost.join("、") : null),
    item.has_wiki ? null : h("p.hint", "这首歌还没有官方百科数据，分类主要靠歌名和歌手判断。"),
  );

  const lockInput = h("input", { type: "checkbox", id: "sheet-lock", checked: true, onchange: (e) => (state.lock = e.target.checked) });
  const lockHelp = h("p.hint", "开启后这首歌不会被自动重算改掉；关闭则只存为草稿。");

  const editCard = h(
    "div.card.card-flat",
    h("h3.section-title", "修改分类"),
    selectField("语种", VALID.languages, state.language, (v) => ((state.language = v), autoBucket())),
    selectField("情绪", VALID.moods, state.mood, (v) => ((state.mood = v), autoBucket())),
    selectField("曲风", VALID.genres, state.genre, (v) => ((state.genre = v), autoBucket())),
    h("label.form-row", h("span.form-label", "所属大类"), bucketSel),
    h("label.check-row", { for: "sheet-lock" }, lockInput, h("span", "保存后锁定")),
    lockHelp,
  );

  drawer.body.append(
    ...[
      h("div.song-head", h("div.song-head-sub", subtitle), item.locked ? h("span.pill.pill-brand", "已锁定") : null),
      playableNote,
      infoCard,
      editCard,
    ].filter(Boolean),
  );

  const saveBtn = h("button.btn.btn-primary.btn-block", { type: "button" }, "保存");
  const resetBtn = h("button.btn.btn-block", { type: "button" }, "恢复自动分类");
  drawer.setFooter(resetBtn, saveBtn);

  saveBtn.addEventListener("click", async () => {
    const key = String(itemId);
    const prev = ctx.cls[key] || {};
    const entry = {
      ...prev,
      bucket_id: state.bucket,
      language: state.language,
      mood: state.mood,
      genre: state.genre,
      locked: state.lock,
      source: state.lock ? "manual" : "manual_draft",
      confidence: state.lock ? "high" : "low",
      reason: `手动修改 · ${state.language} · ${state.mood} · ${state.genre}`,
      updated_at: Math.floor(Date.now() / 1000),
    };
    ctx.cls = { ...ctx.cls, [key]: entry };
    await ctx.saveClassifications([key]);
    ctx.rebuildItems();
    toast(state.lock ? "已保存并锁定" : "已保存为草稿");
    drawer.close();
  });

  resetBtn.addEventListener("click", async () => {
    const key = String(itemId);
    const rest = { ...ctx.cls };
    delete rest[key];
    const merged = ctx.E.engine.classifyAll([song], rest, ctx.wiki, ctx.bucketsConfig(), { onlyUnclassified: false });
    ctx.cls = { ...ctx.cls, [key]: merged[key] };
    await ctx.saveClassifications([key]);
    ctx.rebuildItems();
    toast("已恢复自动分类");
    drawer.close();
  });
}
