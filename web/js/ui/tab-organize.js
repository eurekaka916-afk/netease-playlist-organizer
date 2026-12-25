// 「整理」标签：导入、单歌单/多歌单切换、模板与自定义分类、百科补全进度、大类胶囊与滚动自动折叠头部。
import { h, clear, progressBar, toast } from "./dom.js";
import { openDrawer } from "./drawer.js";
import { createSongList } from "./song-list.js";
import { openSongSheet } from "./song-sheet.js";
import { createLoginPanels } from "./login-panels.js";
import { createMyPlaylistsPicker, openLinkImportDrawer, openMyPlaylistsDrawer } from "./my-playlists.js";
import { openAiRefineDrawer, getPendingAiItems } from "./ai-refine.js";
import { openBucketEditorDrawer } from "./bucket-editor.js";
import { findFallbackBucket } from "./context.js";
import { avatar } from "./tab-me.js";
import { PLATFORM_ORDER, inferSongPlatform, platformInfo } from "../platforms.js";

export function mountOrganize(ctx, root, { importer }) {
  const head = h(
    "header.page-head",
    h("h1", "整理"),
    h("button.btn.btn-ghost", { type: "button", id: "add-playlist-btn" }, "切换/合并歌单"),
  );
  const accountSlot = h("div.account-slot");
  const hero = h("section.hero");
  const sourceSlot = h("div.slot.source-slot");
  const templateSlot = h("div.slot.template-slot");
  const progressSlot = h("div.slot.progress-slot");
  const capsuleSlot = h("div.capsules", { role: "tablist", "aria-label": "大类" });
  const expandTopBtn = h(
    "button.capsule-expand-btn",
    {
      type: "button",
      id: "expand-top-btn",
      "aria-label": "展开顶部面板",
      onclick: () => setCollapsed(false, { manual: true }),
    },
    "展开",
  );
  const stickyBar = h("div.organize-sticky-bar", capsuleSlot, expandTopBtn);
  const list = createSongList(ctx, { onOpen: (item) => openSongSheet(ctx, item.id), emptyText: "这个大类里还没有歌" });
  const listWrap = h("div.list-wrap", list.el);
  const body = h("div.organize-body", sourceSlot, templateSlot, progressSlot, stickyBar, listWrap);
  root.append(head, accountSlot, hero, body);

  head.querySelector("#add-playlist-btn").addEventListener("click", () => openSwitchOrMergeDrawer(true));

  // ---------- 歌曲列表下滑自动折叠上部区域（只保留分类胶囊吸顶） ----------
  let collapsed = false;
  let lastScrollTop = 0;
  let lockUntil = 0;

  function setCollapsed(next, { manual = false } = {}) {
    const val = Boolean(next) && ctx.ws.songs.length > 0;
    if (val === collapsed) return;
    collapsed = val;
    lockUntil = Date.now() + (manual ? 360 : 240);
    root.classList.toggle("is-scrolled", collapsed);
  }

  list.el.addEventListener(
    "scroll",
    () => {
      if (!ctx.ws.songs.length) return;
      const top = list.el.scrollTop;
      const delta = top - lastScrollTop;
      lastScrollTop = top;
      const now = Date.now();
      if (now < lockUntil) return;
      if (!collapsed && top > 36 && delta > 6) {
        // 列表本身有足够多的可滚内容时才折叠，避免临界高度跳动
        if (list.el.scrollHeight - list.el.clientHeight > 72) {
          setCollapsed(true);
        }
      } else if (collapsed && top <= 6) {
        setCollapsed(false);
      }
    },
    { passive: true },
  );

  // ---------- 登录与账号（首页顶部） ----------
  let accountKey = "";
  let inlineLogin = null;

  function openLoginDrawer(initialPlatform = "") {
    let lp = null;
    const d = openDrawer({ title: "扫码登录音乐账号", tall: true, onClose: () => lp && lp.stop() });
    lp = createLoginPanels(ctx, { initialPlatform: initialPlatform || ctx.activePlatform, onLoggedIn: () => d.close() });
    d.body.append(h("p.hint", "支持网易云、QQ 音乐、酷狗音乐扫码登录；登录后可读取本人歌单，也能把整理好的歌单直接写回账号。"), lp.el);
  }

  function getLoggedPlatforms() {
    if (typeof ctx.loggedInPlatforms === "function") return ctx.loggedInPlatforms();
    return ctx.session ? ["netease"] : [];
  }

  function renderAccount() {
    const has = ctx.ws.songs.length > 0;
    const loggedPlats = getLoggedPlatforms();
    const key = `${loggedPlats.join(",")}:${ctx.activePlatform || "netease"}:${has ? "list" : "empty"}`;
    if (key === accountKey) return;
    accountKey = key;
    if (inlineLogin) {
      inlineLogin.stop();
      inlineLogin = null;
    }
    clear(accountSlot);
    if (loggedPlats.length > 0) {
      const displayPlat = loggedPlats.includes(ctx.activePlatform) ? ctx.activePlatform : loggedPlats[0];
      const sess = typeof ctx.getSession === "function" ? ctx.getSession(displayPlat) : ctx.session;
      const acc = (sess && sess.account) || {};
      const connectedNames = loggedPlats.map((p) => platformInfo(p).short).join(" / ");
      const nextUnconnected = PLATFORM_ORDER.find((p) => !loggedPlats.includes(p));
      accountSlot.append(
        h(
          "div.account-strip",
          avatar(acc),
          h(
            "div.account-strip-main",
            h("div.account-name", `${acc.nickname || "已登录"}（${connectedNames}）`),
            h("div.muted", has ? "已连接，分好类的歌单可直接写回对应账号" : "已登录，在下方勾选歌单就能开始整理"),
          ),
          h(
            "div.account-strip-actions",
            nextUnconnected
              ? h(
                  "button.btn.btn-small.btn-ghost",
                  { type: "button", onclick: () => openLoginDrawer(nextUnconnected) },
                  "+其他平台",
                )
              : null,
            has
              ? h(
                  "button.btn.btn-small",
                  { type: "button", id: "home-my-playlists-btn", onclick: () => openSwitchOrMergeDrawer(true) },
                  "切换歌单",
                )
              : null,
          ),
        ),
      );
    } else if (!has) {
      inlineLogin = createLoginPanels(ctx, { onLoggedIn: () => {} });
      accountSlot.append(
        h(
          "section.card.login-card",
          h("h2.login-title", "扫码登录音乐账号"),
          h("p.hint", "支持网易云、QQ 音乐、酷狗音乐扫码登录；登录后可直接勾选自己的歌单整理，也能跨平台合并去重并写回账号。"),
          inlineLogin.el,
        ),
      );
    } else {
      accountSlot.append(
        h(
          "div.account-strip",
          h("div.account-strip-main", h("div.account-name", "还没登录"), h("div.muted", "支持网易云、QQ 音乐、酷狗扫码登录，把歌单直接写回账号")),
          h("button.btn.btn-small.btn-primary", { type: "button", id: "home-login-btn", onclick: () => openLoginDrawer() }, "扫码登录"),
        ),
      );
    }
  }

  function openSwitchOrMergeDrawer(defaultReplace = true) {
    if (getLoggedPlatforms().length > 0) {
      openMyPlaylistsDrawer(ctx, { importer, allowReplace: true, defaultReplace });
    } else {
      openLinkImportDrawer(ctx, { importer, allowReplace: true, defaultReplace });
    }
  }

  // ---------- 当前源歌单展示、按平台筛选与单歌单秒切 ----------
  function renderSources() {
    clear(sourceSlot);
    if (!ctx.ws.songs.length) return;
    const sources = ctx.sourcesWithCounts ? ctx.sourcesWithCounts() : ctx.ws.sources || [];
    if (!sources.length) return;
    const platCounts = ctx.platformsWithCounts ? ctx.platformsWithCounts() : [];

    if (sources.length === 1) {
      const only = sources[0];
      const platMeta = platformInfo(only.platform || "netease");
      sourceSlot.append(
        h(
          "div.source-bar",
          h(
            "div.source-single",
            h("span.source-label", "当前歌单"),
            only.platform && only.platform !== "netease" ? h("span.pill.pill-plat", platMeta.short) : null,
            h("span.source-name", only.name),
            h("span.muted.source-count", `${ctx.ws.songs.length} 首`),
          ),
          h(
            "div.source-actions",
            h("button.link-btn", { type: "button", onclick: () => openSwitchOrMergeDrawer(true) }, "换一个"),
            h("button.link-btn", { type: "button", onclick: () => openSwitchOrMergeDrawer(false) }, "+合并"),
          ),
        ),
      );
      return;
    }

    // 多歌单已合并：支持在「全部合并」「按平台单独看」与「单个源歌单」之间一键秒切
    const pills = [{ id: "all", name: "全部合并", count: ctx.ws.songs.length, isPlat: false }];
    if (platCounts.length > 1) {
      for (const pc of platCounts) {
        pills.push({ id: `plat:${pc.platform}`, name: `仅${pc.short}`, count: pc.count, isPlat: true });
      }
    }
    for (const s of sources) {
      const prefix = platCounts.length > 1 && s.platform ? `${platformInfo(s.platform).short}·` : "";
      pills.push({ id: String(s.id), name: `${prefix}${s.name}`, count: s.count ?? s.trackCount ?? 0, isPlat: false });
    }
    sourceSlot.append(
      h(
        "div.source-switcher",
        h(
          "div.source-switcher-head",
          h("span.source-label", platCounts.length > 1 ? "查看范围（可按平台或单歌单切换）" : "查看范围（点歌单名可单独查看）"),
          h(
            "div.source-actions",
            h("button.link-btn", { type: "button", onclick: () => openSwitchOrMergeDrawer(true) }, "换歌单"),
            h("button.link-btn", { type: "button", onclick: () => openSwitchOrMergeDrawer(false) }, "+合并"),
          ),
        ),
        h(
          "div.source-chips",
          { role: "tablist", "aria-label": "源歌单切换" },
          pills.map((p) => {
            const on = String(ctx.activeSourceId || "all") === String(p.id);
            return h(
              "button.source-chip",
              {
                type: "button",
                role: "tab",
                class: [on ? "is-active" : "", p.isPlat ? "is-plat" : ""].filter(Boolean).join(" "),
                "aria-selected": String(on),
                dataset: { source: p.id },
                onclick: () => ctx.setActiveSource(p.id),
              },
              h("span.source-chip-name", p.name),
              h("span.source-chip-count", String(p.count)),
            );
          }),
        ),
      ),
    );
  }

  let heroState = null;
  function renderHero() {
    const has = ctx.ws.songs.length > 0;
    if (!has && collapsed) setCollapsed(false);
    const loggedPlats = getLoggedPlatforms();
    const stateKey = `${loggedPlats.join(",")}:${has ? "list" : "empty"}`;
    if (heroState === stateKey) return;
    heroState = stateKey;
    clear(hero);
    hero.hidden = has;
    head.querySelector("#add-playlist-btn").hidden = !has;
    body.hidden = !has;
    if (has) return;

    if (loggedPlats.length > 0) {
      const picker = createMyPlaylistsPicker(ctx, {
        importer,
        allowReplace: false,
        defaultPickLiked: true,
      });
      hero.append(
        h(
          "div.hero-card",
          h(
            "div.hero-head",
            h("h2.hero-title", "我的歌单"),
            h("button.link-btn", { type: "button", id: "home-refresh-playlists-btn", onclick: () => picker.reload() }, "刷新"),
          ),
          h("p.hero-text", "支持单选独立整理，也可跨网易云、QQ 音乐、酷狗勾选多个歌单合并去重。"),
          picker.el,
        ),
        h(
          "div.card.card-flat.sub-entry",
          h("div.sub-entry-main", h("div.sub-entry-title", "粘贴歌单链接导入"), h("div.muted", "支持网易云 / QQ 音乐 / 酷狗公开歌单链接")),
          h(
            "button.btn.btn-small",
            { type: "button", id: "open-link-import-btn", onclick: () => openLinkImportDrawer(ctx, { importer, allowReplace: false }) },
            "去粘贴",
          ),
        ),
      );
    } else {
      hero.append(
        h(
          "div.card.card-flat.sub-entry",
          h("div.sub-entry-main", h("div.sub-entry-title", "暂不登录，粘贴公开歌单链接"), h("div.muted", "支持网易云、QQ 音乐、酷狗公开歌单链接，不登录也能自动分类")),
          h(
            "button.btn.btn-small",
            { type: "button", id: "open-link-import-btn", onclick: () => openLinkImportDrawer(ctx, { importer, allowReplace: false }) },
            "粘贴链接",
          ),
        ),
      );
    }
  }

  function renderProgress() {
    clear(progressSlot);
    const st = ctx.importState;
    if (!ctx.ws.songs.length) return;
    const pending = st.total - st.done;
    if (st.phase === "done" && !st.failed && pending === 0) {
      const cov = ctx.refineCoverage();
      const extra = cov.aiDone ? ` · AI 已复核 ${cov.aiDone} 首` : cov.pending ? ` · 待复核 ${cov.pending} 首` : "";
      const hasNetease = ctx.ws.songs.some((s) => inferSongPlatform(s) === "netease");
      const prefix = hasNetease ? "官方百科已补全" : "平台标签已就绪";
      progressSlot.append(
        h("div.wiki-mini", h("span.wiki-mini-text", `${prefix} · 已细分 ${cov.subgenreDone} / ${cov.total} 首${extra}`)),
      );
      return;
    }
    const bar = progressBar(st.done, st.total, { label: "百科补全进度" });
    if (st.running) {
      progressSlot.append(
        h(
          "div.wiki-mini",
          h("span.wiki-mini-text", `百科补全 ${st.done}/${st.total}`),
          h("div.wiki-mini-bar", bar),
          h("button.wiki-mini-btn", { type: "button", onclick: () => importer.pause() }, "暂停"),
        ),
      );
    } else if (st.phase === "done" && pending > 0) {
      progressSlot.append(
        h(
          "div.wiki-mini",
          h("span.wiki-mini-text", `百科未补全 ${pending} 首`),
          h("div.wiki-mini-bar", bar),
          h("button.wiki-mini-btn", { type: "button", onclick: () => importer.startEnrich() }, "重试"),
        ),
      );
    } else if (pending > 0) {
      progressSlot.append(
        h(
          "div.wiki-mini",
          h("span.wiki-mini-text", `百科进度 ${st.done}/${st.total}`),
          h("div.wiki-mini-bar", bar),
          h("button.wiki-mini-btn.is-primary", { type: "button", onclick: () => importer.startEnrich() }, "继续"),
        ),
      );
    }
  }

  function formatBucketsWithFallback(buckets) {
    const fb = findFallbackBucket(buckets);
    return (buckets || [])
      .map((b) => {
        const label = b.short_name || b.name;
        return fb && fb.id === b.id ? `${label}（默认归类）` : label;
      })
      .join(" · ");
  }

  function renderTemplate() {
    clear(templateSlot);
    if (!ctx.ws.songs.length) return;
    const tpl = ctx.template();
    const fb = ctx.fallbackBucket ? ctx.fallbackBucket() : findFallbackBucket(tpl.buckets);
    const rec = ctx.items.length >= 5 ? ctx.E.engine.recommendTemplate(ctx.items) : null;
    const recDiff = rec && !tpl.isCustom && rec.id !== ctx.templateId;
    const pendingAi = getPendingAiItems(ctx).length;
    const bucketPreview = formatBucketsWithFallback(tpl.buckets);
    templateSlot.append(
      h(
        "div.template-hero-card",
        h(
          "div.template-hero-top",
          h("span.template-hero-kicker", tpl.isCustom ? "当前方案（自定义）" : "分类模板"),
          recDiff ? h("span.pill.pill-brand", "有更合适的推荐") : null,
          fb ? h("span.pill", `默认归类：${fb.short_name || fb.name}`) : null,
        ),
        h("div.template-hero-name", tpl.name),
        h("div.template-hero-desc", bucketPreview),
        h(
          "div.template-hero-actions",
          h(
            "button.btn.btn-small.btn-primary.btn-block",
            { type: "button", id: "change-template-btn", onclick: openTemplateDrawer },
            "换模板",
          ),
          h(
            "button.btn.btn-small.btn-block",
            { type: "button", id: "custom-buckets-btn", onclick: () => openBucketEditorDrawer(ctx) },
            "自定义分类",
          ),
          h(
            "button.btn.btn-small.btn-block",
            { type: "button", id: "ai-refine-btn", onclick: () => openAiRefineDrawer(ctx) },
            pendingAi ? `AI 复核 (${pendingAi})` : "AI 复核",
          ),
        ),
      ),
    );
  }

  function openTemplateDrawer() {
    const d = openDrawer({ title: "选择或自定义分类模板", tall: true });
    const rec = ctx.items.length >= 5 ? ctx.E.engine.recommendTemplate(ctx.items) : null;
    if (rec) {
      d.body.append(
        h(
          "div.notice.notice-info",
          h("strong", "系统推荐："),
          ctx.templates.find((t) => t.id === rec.id)?.name || rec.id,
          h("div", rec.reason),
        ),
      );
    }

    const customSaved = ctx.settings && ctx.settings.customBuckets;
    const cards = [];

    if (customSaved && Array.isArray(customSaved.buckets) && customSaved.buckets.length) {
      const current = ctx.templateId === "custom";
      const fb = findFallbackBucket(customSaved.buckets);
      cards.push(
        h(
          "div.template-card.template-card-custom",
          { class: current ? "is-current" : "" },
          h(
            "div.template-card-top",
            h("span.template-card-name", customSaved.name || `自定义 ${customSaved.buckets.length} 分法`),
            h("span.pill.pill-info", "自定义"),
            current ? h("span.pill", "当前") : null,
          ),
          fb ? h("div.template-card-fb", `默认归类（兜底）：${fb.short_name || fb.name}`) : null,
          h("div.template-card-buckets", formatBucketsWithFallback(customSaved.buckets)),
          h(
            "div.btn-row",
            !current
              ? h(
                  "button.btn.btn-small.btn-primary.btn-block",
                  {
                    type: "button",
                    onclick: async () => {
                      await ctx.setTemplate("custom");
                      toast(`已切换到「${customSaved.name || "自定义分类"}」`);
                      d.close();
                    },
                  },
                  "使用此自定义方案",
                )
              : null,
            h(
              "button.btn.btn-small.btn-block",
              {
                type: "button",
                onclick: () => {
                  d.close();
                  openBucketEditorDrawer(ctx);
                },
              },
              "编辑规则与兜底",
            ),
          ),
        ),
      );
    }

    for (const t of ctx.templates) {
      const current = t.id === ctx.templateId;
      const fb = findFallbackBucket(t.buckets);
      cards.push(
        h(
          "button.template-card",
          {
            type: "button",
            class: current ? "is-current" : "",
            "aria-pressed": current ? "true" : "false",
            onclick: async () => {
              if (!current) {
                await ctx.setTemplate(t.id);
                toast(`已切换到「${t.name}」`);
              }
              d.close();
            },
          },
          h(
            "div.template-card-top",
            h("span.template-card-name", t.name),
            rec && rec.id === t.id ? h("span.pill.pill-brand", "推荐") : null,
            current ? h("span.pill", "当前") : null,
          ),
          h("div.template-card-sum", t.summary || ""),
          fb ? h("div.template-card-fb", `默认归类（兜底）：${fb.short_name || fb.name}`) : null,
          h("div.template-card-buckets", formatBucketsWithFallback(t.buckets)),
        ),
      );
    }

    d.body.append(h("div.stack", cards), h("p.hint", "切换模板不会丢掉你手动改过、已锁定的歌。不符合其他分类规则的歌会自动进入标有「默认归类」的歌单。"));
    d.setFooter(
      h(
        "button.btn.btn-primary.btn-block",
        {
          type: "button",
          id: "drawer-open-custom-btn",
          onclick: () => {
            d.close();
            openBucketEditorDrawer(ctx);
          },
        },
        "自定义当前分类与默认归类",
      ),
    );
  }

  function renderCapsules() {
    clear(capsuleSlot);
    if (!ctx.ws.songs.length) return;
    const counts = new Map();
    for (const it of ctx.items) counts.set(it.bucket_id, (counts.get(it.bucket_id) || 0) + 1);
    const fb = ctx.fallbackBucket ? ctx.fallbackBucket() : null;
    const defs = [{ id: "all", name: "全部", n: ctx.items.length, isFb: false }];
    for (const b of ctx.buckets()) {
      defs.push({
        id: b.id,
        name: b.short_name || b.name,
        n: counts.get(b.id) || 0,
        color: b.color,
        isFb: Boolean(fb && fb.id === b.id),
      });
    }
    if (counts.get("unclassified")) defs.push({ id: "unclassified", name: "未分类", n: counts.get("unclassified"), isFb: false });
    if (!defs.some((d) => d.id === ctx.activeBucket)) ctx.activeBucket = "all";
    for (const d of defs) {
      const active = d.id === ctx.activeBucket;
      capsuleSlot.append(
        h(
          "button.capsule-hit",
          {
            type: "button",
            role: "tab",
            "aria-selected": active ? "true" : "false",
            dataset: { bucket: d.id },
            title: d.isFb ? `${d.name}（默认归类：其余未命中歌曲归入此项）` : d.name,
            onclick: () => selectBucket(d.id),
          },
          h(
            "span.capsule",
            { class: active ? "is-active" : "" },
            h("span.capsule-name", d.name),
            d.isFb ? h("span.capsule-fb-tag", "默认") : null,
            h("span.capsule-count", String(d.n)),
          ),
        ),
      );
    }
  }

  function selectBucket(id) {
    ctx.activeBucket = id;
    lastScrollTop = 0;
    lockUntil = Date.now() + 260;
    renderCapsules();
    renderList();
  }

  function renderList() {
    const rows = ctx.activeBucket === "all" ? ctx.items : ctx.items.filter((it) => it.bucket_id === ctx.activeBucket);
    list.setItems(rows, { keepScroll: false });
  }

  function renderAll() {
    renderAccount();
    renderHero();
    renderSources();
    renderProgress();
    renderTemplate();
    renderCapsules();
    renderList();
  }

  ctx.bus.on("items", () => {
    renderAccount();
    renderHero();
    renderSources();
    const rows = ctx.activeBucket === "all" ? ctx.items : ctx.items.filter((it) => it.bucket_id === ctx.activeBucket);
    list.setItems(rows, { keepScroll: true });
    renderCapsules();
    renderTemplate();
    renderProgress();
  });
  ctx.bus.on("import", () => {
    renderHero();
    renderSources();
    renderProgress();
  });
  ctx.bus.on("template", () => {
    heroState = null;
    setCollapsed(false);
    renderAll();
  });
  ctx.bus.on("source", () => {
    lastScrollTop = 0;
    renderSources();
    renderTemplate();
    renderProgress();
    renderCapsules();
    renderList();
  });
  ctx.bus.on("session", () => {
    renderAccount();
    renderHero();
  });
  ctx.bus.on("platform", () => {
    renderAccount();
    renderHero();
  });

  renderAll();
  return { refresh: renderAll };
}
