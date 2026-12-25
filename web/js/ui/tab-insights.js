// 「画像体检」标签：顶部白底红线三段切换 —— 听歌画像 / 歌单体检（带变灰数角标） / 沉底考古。
import { h, clear, copyText, toast } from "./dom.js";
import { EMPTY_FILTER } from "./context.js";
import { openSongSheet } from "./song-sheet.js";
import { openSyncFlow } from "./sync-ui.js";
import { MODE_COPY, MODE_REPLACE } from "../sync-plan.js";
import { computeAnalyticsReport, computeHealthReport, drawArchaeology } from "../insights.js";

const MOOD_SHORT = {
  温暖抒情: "温暖",
  深情伤感: "伤感",
  轻快日常: "轻快",
  燃向动感: "燃向",
  慵懒放松: "慵懒",
  暗黑氛围: "暗黑",
};

export function mountInsights(ctx, root, { goTab }) {
  let subTab = "analytics"; // analytics | health | archaeology
  let healthSub = "grey"; // grey | dup | vip
  let healthExpanded = false;
  let scanningPlayable = false;

  // 沉底考古状态
  const archOpts = () => ({
    dustPercent: 50,
    count: 30,
    excludeGrey: true,
    excludeRecent: true,
    artistSpread: true,
    ...(ctx.settings.archOptions || {}),
  });
  const saveArchOpts = (patch) => ctx.setSetting("archOptions", { ...archOpts(), ...patch });
  const drawnMap = () => ctx.settings.archaeologyDrawn || {};
  let currentDraw = null;

  // 顶部二级导航（对标桌面版：听歌画像 | 歌单体检 215 | 沉底考古）
  const greyBadge = h("span.subnav-badge", "0");
  greyBadge.hidden = true;

  const navBtns = {
    analytics: h("button.subnav-btn", { type: "button", dataset: { sub: "analytics" }, onclick: () => switchSub("analytics") }, "听歌画像"),
    health: h("button.subnav-btn", { type: "button", dataset: { sub: "health" }, onclick: () => switchSub("health") }, h("span", "歌单体检"), greyBadge),
    archaeology: h("button.subnav-btn", { type: "button", dataset: { sub: "archaeology" }, onclick: () => switchSub("archaeology") }, "沉底考古"),
  };
  const subnav = h("nav.subnav", { role: "tablist", "aria-label": "画像与体检导航" }, navBtns.analytics, navBtns.health, navBtns.archaeology);
  const body = h("div.insights-body");
  root.append(subnav, body);

  function jumpToFilter(patchFn) {
    const f = EMPTY_FILTER();
    patchFn(f);
    ctx.filter = f;
    ctx.bus.emit("filter");
    goTab("filter");
  }

  function switchSub(next) {
    subTab = next;
    healthExpanded = false;
    render();
    root.scrollTop = 0;
  }

  function updateNavState() {
    for (const [k, btn] of Object.entries(navBtns)) {
      const on = k === subTab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", String(on));
    }
    const greyN = ctx.items.filter((it) => it.playable === "unavailable").length;
    greyBadge.textContent = String(greyN);
    greyBadge.hidden = greyN === 0;
  }

  function renderEmpty() {
    body.append(
      h(
        "div.empty-state",
        h("h2", "还没有歌单数据"),
        h("p", "先去「整理」导入你的歌单，就能自动生成听歌画像、体检报告和沉底盲盒。"),
        h("button.btn.btn-primary", { type: "button", onclick: () => goTab("organize") }, "去导入歌单"),
      ),
    );
  }

  // ==================== 1. 听歌画像 ====================
  function renderAnalytics() {
    const { VALID } = ctx.E.engine;
    const report = computeAnalyticsReport(ctx.items, { buckets: ctx.buckets(), moodOrder: VALID.moods });
    if (!report.has_data) return renderEmpty();
    const k = report.kpis;

    // 4 张 KPI 卡片（2x2）
    const kpiGrid = h(
      "div.kpi-grid",
      h("div.kpi-card", h("div.kpi-label", "曲库总量"), h("div.kpi-val", `${k.total_songs}`), h("div.kpi-sub", `覆盖 ${k.unique_artists} 位歌手`)),
      h(
        "div.kpi-card",
        h("div.kpi-label", "主力年代"),
        h("div.kpi-val.is-brand", k.peak_decade),
        h("div.kpi-sub", k.min_year && k.max_year ? `${k.min_year}–${k.max_year}（跨 ${k.year_span} 年）` : "暂无年份信息"),
      ),
      h("div.kpi-card", h("div.kpi-label", "本命歌手集中度"), h("div.kpi-val", `${k.top10_artist_share}%`), h("div.kpi-sub", "前 10 位常听歌手占比")),
      h("div.kpi-card", h("div.kpi-label", "沉底与原声"), h("div.kpi-val", `${k.dusty_count} 首`), h("div.kpi-sub", `沉底老歌 · 影视原声 ${k.ost_percent}%`)),
    );

    // 发行年代竖柱图
    const maxDecade = Math.max(1, ...report.decades.map((d) => d.count));
    const decadeChart = h(
      "section.card",
      h("div.card-head-row", h("h3.section-title", "发行年代分布"), h("span.muted.tiny", "点柱条可筛选")),
      h(
        "div.decade-bars",
        report.decades.map((d) => {
          const hPct = d.count ? Math.max(8, Math.round((d.count / maxDecade) * 100)) : 2;
          return h(
            "button.decade-col",
            {
              type: "button",
              disabled: d.count === 0,
              onclick: () =>
                jumpToFilter((f) => {
                  f.year_min = d.min;
                  f.year_max = d.max;
                }),
            },
            h("span.decade-num", String(d.count)),
            h("div.decade-track", h("div.decade-fill", { style: { height: `${hPct}%` } })),
            h("span.decade-label", d.short),
          );
        }),
      ),
    );

    // 曲风占比横条图 + 二级细分风格
    const maxGenre = Math.max(1, ...report.genres.map((g) => g.count));
    const genreCard = h(
      "section.card",
      h("div.card-head-row", h("h3.section-title", "曲风构成"), h("span.muted.tiny", "点击直跳筛选")),
      h(
        "div.hbar-list",
        report.genres.map((g) =>
          h(
            "button.hbar-row",
            { type: "button", onclick: () => jumpToFilter((f) => (f.genres = [g.label])) },
            h("span.hbar-name", g.label),
            h("div.hbar-track", h("div.hbar-fill", { style: { width: `${Math.max(3, Math.round((g.count / maxGenre) * 100))}%` } })),
            h("span.hbar-val", `${g.count} (${g.percent}%)`),
          ),
        ),
      ),
      report.subgenres.length
        ? h(
            "div.subgenre-top",
            h("div.subgenre-top-title", "高频官方细分风格"),
            h(
              "div.chip-line",
              report.subgenres.map((sg) =>
                h(
                  "button.chip-btn",
                  { type: "button", onclick: () => jumpToFilter((f) => (f.subgenres = [sg.label])) },
                  `${sg.label} ${sg.count}`,
                ),
              ),
            ),
          )
        : null,
    );

    // 语种 × 情绪热力矩阵
    const mx = report.lang_mood_matrix;
    const cellStyle = (count) => {
      if (!count || !mx.max_count) return { background: "#f7f8fa", color: "#c0c6cf" };
      const ratio = Math.min(1, count / mx.max_count);
      const alpha = (0.12 + ratio * 0.78).toFixed(2);
      return {
        background: `rgba(236, 65, 65, ${alpha})`,
        color: ratio > 0.52 ? "#ffffff" : "#7a1c1c",
        fontWeight: ratio > 0.25 ? "600" : "400",
      };
    };

    const matrixCard = h(
      "section.card",
      h("div.card-head-row", h("h3.section-title", "语种 × 情绪矩阵"), h("span.muted.tiny", "点色块筛组合")),
      h(
        "div.matrix-wrap",
        h(
          "table.matrix-table",
          h(
            "thead",
            h(
              "tr",
              h("th.matrix-lang-head", "语种"),
              mx.moods.map((m) => h("th", MOOD_SHORT[m] || m.slice(0, 2))),
            ),
          ),
          h(
            "tbody",
            mx.rows.map((row) =>
              h(
                "tr",
                h(
                  "td.matrix-lang",
                  h(
                    "button.matrix-lang-btn",
                    { type: "button", onclick: () => jumpToFilter((f) => (f.languages = [row.language])) },
                    row.language,
                  ),
                ),
                row.cells.map((c) =>
                  h(
                    "td",
                    h(
                      "button.matrix-cell",
                      {
                        type: "button",
                        disabled: c.count === 0,
                        style: cellStyle(c.count),
                        "aria-label": `${row.language} · ${c.mood}：${c.count} 首`,
                        onclick: () =>
                          jumpToFilter((f) => {
                            f.languages = [row.language];
                            f.moods = [c.mood];
                          }),
                      },
                      String(c.count),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );

    // 5 阶段收藏口味变迁时间轴
    const timelineCard = h(
      "section.card",
      h("h3.section-title", "收藏口味变迁"),
      h("p.hint.card-lead", "按歌单从早到近自动切成 5 个阶段，看看你的听歌偏好是怎么变的。"),
      h(
        "div.timeline",
        report.taste_timeline.map((st, idx) =>
          h(
            "div.tl-item",
            h("div.tl-dot", String(idx + 1)),
            h(
              "div.tl-main",
              h("div.tl-head", h("span.tl-stage", st.stage), h("span.muted.tiny", `${st.range_label} · ${st.count} 首`)),
              h("div.tl-desc", `主打 ${st.top_language} · ${st.top_mood}，常听 ${st.signature_artist}`),
              h(
                "div.chip-line",
                st.language_mix.map((m) => h("span.pill", `${m.label} ${m.percent}%`)),
              ),
            ),
          ),
        ),
      ),
    );

    // 常听歌手 Top 20
    const maxArt = Math.max(1, ...(report.top_artists.map((a) => a.count)));
    const artistCard = h(
      "section.card",
      h("div.card-head-row", h("h3.section-title", "常听歌手 Top 20"), h("span.muted.tiny", "点歌手看全部歌")),
      h(
        "div.artist-list",
        report.top_artists.map((a, i) =>
          h(
            "button.artist-row",
            { type: "button", onclick: () => jumpToFilter((f) => (f.artist = a.name)) },
            h("span.artist-rank", { class: i < 3 ? "is-top" : "" }, String(i + 1)),
            h(
              "div.artist-info",
              h("div.artist-top", h("span.artist-name", a.name), h("span.artist-count", `${a.count} 首 (${a.percent}%)`)),
              h("div.hbar-track.artist-bar", h("div.hbar-fill", { style: { width: `${Math.max(4, Math.round((a.count / maxArt) * 100))}%` } })),
              h("div.artist-tags", `${a.main_language} · ${a.main_mood}`),
            ),
          ),
        ),
      ),
    );

    body.append(kpiGrid, decadeChart, genreCard, matrixCard, timelineCard, artistCard);
  }

  // ==================== 2. 歌单体检 ====================
  async function refreshPlayableStatus() {
    if (scanningPlayable) return;
    const sources = ctx.ws.sources || [];
    if (!sources.length) {
      toast("当前没有源歌单记录，无法重新扫描。", { kind: "warn" });
      return;
    }
    scanningPlayable = true;
    render();
    try {
      const freshMap = new Map();
      for (const src of sources) {
        const plat = src.platform || (String(src.id).startsWith("qq:") ? "qq" : String(src.id).startsWith("kugou:") ? "kugou" : "netease");
        const data = await ctx.client.getPlaylist(src.id, plat !== "netease" ? { platform: plat } : undefined);
        for (const s of (data && data.songs) || []) {
          freshMap.set(String(s.id), { fee: s.fee, playable: s.playable });
        }
      }
      let updated = 0;
      for (const song of ctx.ws.songs) {
        let info = freshMap.get(String(song.id));
        if (!info && song.platform_refs && typeof song.platform_refs === "object") {
          for (const ref of Object.values(song.platform_refs)) {
            if (ref && ref.id !== undefined && freshMap.has(String(ref.id))) {
              info = freshMap.get(String(ref.id));
              if (info && info.playable === "ok") break;
            }
          }
        }
        if (info) {
          song.fee = info.fee;
          song.playable = info.playable;
          updated += 1;
        }
      }
      await ctx.saveWorkspace();
      ctx.rebuildItems();
      const rep = computeHealthReport(ctx.items, ctx.ws);
      toast(`已刷新 ${updated} 首歌：变灰 ${rep.grey_count} 首，VIP ${rep.vip_count} 首`);
    } catch (err) {
      toast(`刷新版权状态失败：${(err && err.message) || "稍后再试"}`, { kind: "error" });
    } finally {
      scanningPlayable = false;
      render();
    }
  }

  function songQuickRow(item, badgeText = "", badgeKind = "") {
    return h(
      "button.health-song-row",
      { type: "button", onclick: () => openSongSheet(ctx, item.id) },
      h(
        "div.song-main",
        h("div.song-name", item.name),
        h("div.song-sub", [item.artists, item.album, item.year_int ? String(item.year_int) : ""].filter(Boolean).join(" · ")),
      ),
      badgeText ? h("span.pill", { class: badgeKind ? `pill-${badgeKind}` : "" }, badgeText) : null,
    );
  }

  function renderHealth() {
    if (!ctx.items.length) return renderEmpty();
    const rep = computeHealthReport(ctx.items, ctx.ws);

    const kpiGrid = h(
      "div.kpi-grid",
      h("div.kpi-card", h("div.kpi-label", "变灰无版权"), h("div.kpi-val.is-brand", `${rep.grey_count}`), h("div.kpi-sub", "暂时无法播放")),
      h("div.kpi-card", h("div.kpi-label", "VIP 曲目"), h("div.kpi-val", `${rep.vip_count}`), h("div.kpi-sub", "需平台会员完整听")),
      h("div.kpi-card", h("div.kpi-label", "同曲多版本"), h("div.kpi-val", `${rep.dup_group_count} 组`), h("div.kpi-sub", `约多出 ${rep.dup_extra_count} 首`)),
      h("div.kpi-card", h("div.kpi-label", "多歌单去重"), h("div.kpi-val", `${rep.dedup_removed_count}`), h("div.kpi-sub", "合并导入时已剔除")),
    );

    const greyActionCard = h(
      "section.card",
      h("h3.section-title", "灰歌待复活与版权刷新"),
      h("p.hint.card-lead", "把无版权变灰的歌单独收进一个隐私歌单，以后版权回归上架就能第一时间看到。"),
      h(
        "div.btn-row",
        h(
          "button.btn.btn-primary.btn-block",
          {
            type: "button",
            id: "sync-grey-btn",
            disabled: rep.grey_count === 0,
            onclick: () =>
              openSyncFlow(ctx, {
                targets: [{ key: "grey_revive", name: "灰歌待复活", ids: rep.grey_songs.map((s) => s.id), items: rep.grey_songs }],
                options: { privacy: true, mode: MODE_COPY, shuffle: false, skipGrey: false },
                goTab,
              }),
          },
          rep.grey_count ? `建「灰歌待复活」歌单 (${rep.grey_count})` : "当前没有变灰歌曲",
        ),
      ),
      h(
        "div.btn-row",
        h(
          "button.btn.btn-small.btn-block",
          {
            type: "button",
            disabled: rep.grey_count === 0,
            onclick: async () => {
              const lines = rep.grey_songs.map((s) => `${s.name} - ${s.artists}`).join("\n");
              const ok = await copyText(lines);
              toast(ok ? `已复制 ${rep.grey_count} 首灰歌清单` : "复制失败");
            },
          },
          "复制灰歌文本",
        ),
        h(
          "button.btn.btn-small.btn-block",
          { type: "button", disabled: scanningPlayable || !(ctx.ws.sources || []).length, onclick: refreshPlayableStatus },
          scanningPlayable ? "正在刷新……" : "刷新最新版权状态",
        ),
      ),
    );

    // 体检列表切换
    const subTabs = h(
      "div.seg.seg-wide.health-seg",
      [
        ["grey", `变灰 (${rep.grey_count})`],
        ["dup", `多版本 (${rep.dup_group_count})`],
        ["vip", `VIP (${rep.vip_count})`],
      ].map(([k, label]) =>
        h(
          "button",
          {
            type: "button",
            class: healthSub === k ? "is-on" : "",
            onclick: () => {
              healthSub = k;
              healthExpanded = false;
              render();
            },
          },
          label,
        ),
      ),
    );

    const listCard = h("section.card", subTabs);
    const LIMIT = 80;

    if (healthSub === "grey") {
      if (!rep.grey_songs.length) {
        listCard.append(h("p.hint", "很棒，当前歌单里没有检测到变灰无版权的歌。"));
      } else {
        const shown = healthExpanded ? rep.grey_songs : rep.grey_songs.slice(0, LIMIT);
        listCard.append(h("div.health-list", shown.map((it) => songQuickRow(it, "变灰", "warn"))));
        if (rep.grey_songs.length > LIMIT && !healthExpanded) {
          listCard.append(
            h("button.btn.btn-small.btn-block.more-btn", { type: "button", onclick: () => ((healthExpanded = true), render()) }, `展开全部 ${rep.grey_songs.length} 首`),
          );
        }
      }
    } else if (healthSub === "vip") {
      if (!rep.vip_songs.length) {
        listCard.append(h("p.hint", "当前歌单里没有 VIP 曲目。"));
      } else {
        const shown = healthExpanded ? rep.vip_songs : rep.vip_songs.slice(0, LIMIT);
        listCard.append(h("div.health-list", shown.map((it) => songQuickRow(it, "VIP", "info"))));
        if (rep.vip_songs.length > LIMIT && !healthExpanded) {
          listCard.append(
            h("button.btn.btn-small.btn-block.more-btn", { type: "button", onclick: () => ((healthExpanded = true), render()) }, `展开全部 ${rep.vip_songs.length} 首`),
          );
        }
      }
    } else {
      if (!rep.duplicate_groups.length) {
        listCard.append(h("p.hint", "没有发现同一歌手的同曲多版本（如录音室版 / 现场版 / Remix）重复。"));
      } else {
        const shown = healthExpanded ? rep.duplicate_groups : rep.duplicate_groups.slice(0, 40);
        listCard.append(
          h(
            "div.dup-groups",
            shown.map((g) =>
              h(
                "div.dup-group",
                h("div.dup-head", h("span.dup-title", `${g.title} · ${g.artist}`), h("span.pill.pill-brand", `${g.count} 个版本`)),
                h(
                  "div.health-list",
                  g.songs.map((s) =>
                    songQuickRow(
                      s,
                      s.playable === "unavailable" ? "变灰" : s.playable === "vip" ? "VIP" : ctx.bucketName(s.bucket_id),
                      s.playable === "unavailable" ? "warn" : s.playable === "vip" ? "info" : "",
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
        if (rep.duplicate_groups.length > 40 && !healthExpanded) {
          listCard.append(
            h("button.btn.btn-small.btn-block.more-btn", { type: "button", onclick: () => ((healthExpanded = true), render()) }, `展开全部 ${rep.duplicate_groups.length} 组`),
          );
        }
      }
    }

    body.append(kpiGrid, greyActionCard, listCard);
  }

  // ==================== 3. 沉底考古 ====================
  function doDraw() {
    currentDraw = drawArchaeology(ctx.items, archOpts(), drawnMap(), ctx.E.filters.smartShuffle);
  }

  function switchRow(id, label, help, checked, onChange) {
    return h(
      "label.switch-row",
      { for: id },
      h("span.switch-text", h("span.switch-label", label), help ? h("span.switch-help", help) : null),
      h("input.switch", { type: "checkbox", id, checked, onchange: (e) => onChange(e.target.checked) }),
    );
  }

  function renderArchaeology() {
    if (!ctx.items.length) return renderEmpty();
    const opt = archOpts();
    if (!currentDraw) doDraw();
    const res = currentDraw || { pool_total: 0, fresh_remaining: 0, used_fallback: false, items: [] };
    const seenCount = Object.keys(drawnMap()).length;

    const configCard = h(
      "section.card",
      h("h3.section-title", "沉底考古盲盒"),
      h("p.hint.card-lead", "从你最早收藏、平时很难随机到的老歌里打捞一盒盲盒，一键刷进「每日考古」歌单重温。"),
      h(
        "div.ai-batch-row",
        h("span.muted", "打捞范围"),
        h(
          "div.seg",
          [
            [30, "最早 30%"],
            [50, "最早 50%"],
            [70, "最早 70%"],
          ].map(([pctVal, label]) =>
            h(
              "button",
              {
                type: "button",
                class: opt.dustPercent === pctVal ? "is-on" : "",
                onclick: async () => {
                  await saveArchOpts({ dustPercent: pctVal });
                  doDraw();
                  render();
                },
              },
              label,
            ),
          ),
        ),
      ),
      h(
        "div.ai-batch-row",
        h("span.muted", "每次首数"),
        h(
          "div.seg",
          [15, 30, 50].map((n) =>
            h(
              "button",
              {
                type: "button",
                class: opt.count === n ? "is-on" : "",
                onclick: async () => {
                  await saveArchOpts({ count: n });
                  doDraw();
                  render();
                },
              },
              `${n} 首`,
            ),
          ),
        ),
      ),
      switchRow("arch-grey", "跳过变灰的歌", "只抽现在能正常播放的歌", opt.excludeGrey, async (v) => {
        await saveArchOpts({ excludeGrey: v });
        doDraw();
        render();
      }),
      switchRow("arch-recent", "避开抽过的歌", `已累计记录 ${seenCount} 首推过的考古歌`, opt.excludeRecent, async (v) => {
        await saveArchOpts({ excludeRecent: v });
        doDraw();
        render();
      }),
      switchRow("arch-spread", "打散同歌手", "避免连续抽到同一个歌手", opt.artistSpread, async (v) => {
        await saveArchOpts({ artistSpread: v });
        doDraw();
        render();
      }),
      h(
        "div.arch-meta",
        h("span.muted", `沉底候选池 ${res.pool_total} 首 · 未抽过 ${res.fresh_remaining} 首`),
        seenCount
          ? h(
              "button.link-btn",
              {
                type: "button",
                onclick: async () => {
                  await ctx.setSetting("archaeologyDrawn", {});
                  doDraw();
                  toast("已清空考古抽取记录");
                  render();
                },
              },
              "重置记录",
            )
          : null,
      ),
      h(
        "div.btn-row",
        h(
          "button.btn.btn-primary.btn-block",
          {
            type: "button",
            id: "arch-draw-btn",
            onclick: () => {
              doDraw();
              render();
              toast(`已重新抽取 ${currentDraw.items.length} 首沉底老歌`);
            },
          },
          "换一盒盲盒",
        ),
      ),
    );

    const resultCard = h(
      "section.card",
      h("div.card-head-row", h("h3.section-title", `本盒抽中 (${res.items.length} 首)`), res.used_fallback ? h("span.pill.pill-info", "新一轮循环") : null),
      res.items.length
        ? h(
            "div.btn-row.arch-top-actions",
            h(
              "button.btn.btn-primary.btn-block",
              {
                type: "button",
                id: "arch-sync-btn",
                onclick: async () => {
                  const nextSeen = { ...drawnMap() };
                  const now = Math.floor(Date.now() / 1000);
                  for (const it of res.items) nextSeen[String(it.id)] = now;
                  await ctx.setSetting("archaeologyDrawn", nextSeen);
                  openSyncFlow(ctx, {
                    targets: [{ key: "daily_arch", name: "每日考古", ids: res.items.map((x) => x.id), items: res.items }],
                    options: { privacy: true, mode: MODE_REPLACE, shuffle: false, skipGrey: false },
                    goTab,
                  });
                },
              },
              "刷进「每日考古」歌单",
            ),
            h(
              "button.btn",
              {
                type: "button",
                onclick: async () => {
                  const text = res.items.map((s) => `${s.name} - ${s.artists}`).join("\n");
                  const ok = await copyText(text);
                  toast(ok ? `已复制 ${res.items.length} 首考古歌单` : "复制失败");
                },
              },
              "复制文本",
            ),
          )
        : null,
      res.items.length
        ? h(
            "div.health-list",
            res.items.map((it) => songQuickRow(it, `#${it.order}`, "")),
          )
        : h("p.hint", "当前范围内没有可抽取的歌曲，可以放宽打捞比例试试。"),
    );

    body.append(configCard, resultCard);
  }

  function render() {
    updateNavState();
    clear(body);
    if (subTab === "analytics") renderAnalytics();
    else if (subTab === "health") renderHealth();
    else renderArchaeology();
  }

  ctx.openInsightsTab = (targetSub = "analytics") => {
    subTab = targetSub;
    goTab("insights");
    render();
  };

  ctx.bus.on("items", () => {
    currentDraw = null;
    render();
  });
  ctx.bus.on("template", render);

  render();
  return { refresh: render, switchSub };
}
