// 「整理」标签：导入、百科补全进度、模板切换、大类胶囊与歌曲列表。
import { h, clear, progressBar, updateBar, toast, pct } from "./dom.js";
import { openDrawer } from "./drawer.js";
import { createSongList } from "./song-list.js";
import { openSongSheet } from "./song-sheet.js";
import { createLoginPanels } from "./login-panels.js";
import { createMyPlaylistsPicker, openLinkImportDrawer, openMyPlaylistsDrawer } from "./my-playlists.js";
import { openAiRefineDrawer, getPendingAiItems } from "./ai-refine.js";
import { avatar } from "./tab-me.js";

export function mountOrganize(ctx, root, { importer }) {
  const head = h("header.page-head", h("h1", "整理"), h("button.btn.btn-ghost", { type: "button", id: "add-playlist-btn" }, "添加歌单"));
  const accountSlot = h("div.account-slot");
  const hero = h("section.hero");
  const templateSlot = h("div.slot");
  const progressSlot = h("div.slot");
  const capsuleSlot = h("div.capsules", { role: "tablist", "aria-label": "大类" });
  const list = createSongList(ctx, { onOpen: (item) => openSongSheet(ctx, item.id), emptyText: "这个大类里还没有歌" });
  const listWrap = h("div.list-wrap", list.el);
  const body = h("div.organize-body", templateSlot, progressSlot, capsuleSlot, listWrap);
  root.append(head, accountSlot, hero, body);

  head.querySelector("#add-playlist-btn").addEventListener("click", openAddDrawer);

  // ---------- 登录与账号（首页顶部） ----------
  let accountKey = "";
  let inlineLogin = null;

  function openLoginDrawer() {
    let lp = null;
    const d = openDrawer({ title: "扫码登录", tall: true, onClose: () => lp && lp.stop() });
    lp = createLoginPanels(ctx, { onLoggedIn: () => d.close() });
    d.body.append(h("p.hint", "登录后，分好类的歌单可以直接写进你的账号，也能读取私密歌单。"), lp.el);
  }

  function renderAccount() {
    const has = ctx.ws.songs.length > 0;
    const key = `${ctx.session ? "in" : "out"}:${has ? "list" : "empty"}`;
    if (key === accountKey) return; // 避免二维码流程进行中被重绘
    accountKey = key;
    if (inlineLogin) {
      inlineLogin.stop();
      inlineLogin = null;
    }
    clear(accountSlot);
    if (ctx.session) {
      const acc = ctx.session.account || {};
      accountSlot.append(
        h(
          "div.account-strip",
          avatar(acc),
          h("div.account-strip-main", h("div.account-name", acc.nickname || "已登录"), h("div.muted", has ? "已登录，可以直接把歌单写进你的账号" : "已登录，在下方勾选歌单就能开始整理")),
          has
            ? h(
                "button.btn.btn-small",
                { type: "button", id: "home-my-playlists-btn", onclick: () => openMyPlaylistsDrawer(ctx, { importer, allowReplace: true }) },
                "我的歌单",
              )
            : null,
        ),
      );
    } else if (!has) {
      inlineLogin = createLoginPanels(ctx, { onLoggedIn: () => {} });
      accountSlot.append(
        h(
          "section.card.login-card",
          h("h2.login-title", "登录网易云"),
          h("p.hint", "扫码登录后可以直接勾选自己的歌单整理，并把分好类的歌单写进账号。"),
          inlineLogin.el,
        ),
      );
    } else {
      accountSlot.append(
        h(
          "div.account-strip",
          h("div.account-strip-main", h("div.account-name", "还没登录"), h("div.muted", "登录后可以把歌单直接写进账号")),
          h("button.btn.btn-small.btn-primary", { type: "button", id: "home-login-btn", onclick: openLoginDrawer }, "扫码登录"),
        ),
      );
    }
  }

  function openAddDrawer() {
    if (ctx.session) {
      openMyPlaylistsDrawer(ctx, { importer, allowReplace: true });
    } else {
      openLinkImportDrawer(ctx, { importer, allowReplace: true });
    }
  }

  let heroState = null;
  function renderHero() {
    const has = ctx.ws.songs.length > 0;
    const stateKey = `${ctx.session ? "in" : "out"}:${has ? "list" : "empty"}`;
    if (heroState === stateKey) return; // 避免进行中的操作被重绘
    heroState = stateKey;
    clear(hero);
    hero.hidden = has;
    head.querySelector("#add-playlist-btn").hidden = !has;
    body.hidden = !has;
    if (has) return;

    if (ctx.session) {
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
          h("p.hero-text", "勾选想整理的歌单，支持多选合并去重。"),
          picker.el,
        ),
        h(
          "div.card.card-flat.sub-entry",
          h("div.sub-entry-main", h("div.sub-entry-title", "粘贴歌单链接导入"), h("div.muted", "整理其他公开歌单，或手动贴链接")),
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
          h("div.sub-entry-main", h("div.sub-entry-title", "暂不登录，粘贴公开歌单链接"), h("div.muted", "不登录也能体验自动分类和筛选")),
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
      progressSlot.append(
        h("div.wiki-mini", h("span.wiki-mini-text", `官方百科已补全 · 已细分 ${cov.subgenreDone} / ${cov.total} 首${extra}`)),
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

  function renderTemplate() {
    clear(templateSlot);
    if (!ctx.ws.songs.length) return;
    const tpl = ctx.template();
    const rec = ctx.items.length >= 5 ? ctx.E.engine.recommendTemplate(ctx.items) : null;
    const recDiff = rec && rec.id !== ctx.templateId;
    const pendingAi = getPendingAiItems(ctx).length;
    const bucketPreview = tpl.buckets.map((b) => b.short_name || b.name).join(" · ");
    templateSlot.append(
      h(
        "div.template-hero-card",
        h(
          "div.template-hero-top",
          h("span.template-hero-kicker", "分类模板"),
          recDiff ? h("span.pill.pill-brand", "有更合适的推荐") : null,
        ),
        h("div.template-hero-name", tpl.name),
        h("div.template-hero-desc", bucketPreview),
        h(
          "div.template-hero-actions",
          h(
            "button.btn.btn-small.btn-primary.btn-block",
            { type: "button", id: "change-template-btn", onclick: openTemplateDrawer },
            "更换模板",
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
    const d = openDrawer({ title: "选择分类模板", tall: true });
    const rec = ctx.items.length >= 5 ? ctx.E.engine.recommendTemplate(ctx.items) : null;
    if (rec) {
      d.body.append(h("div.notice.notice-info", h("strong", "系统推荐："), ctx.templates.find((t) => t.id === rec.id)?.name || rec.id, h("div", rec.reason)));
    }
    const cards = ctx.templates.map((t) => {
      const current = t.id === ctx.templateId;
      return h(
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
        h("div.template-card-top", h("span.template-card-name", t.name), rec && rec.id === t.id ? h("span.pill.pill-brand", "推荐") : null, current ? h("span.pill", "当前") : null),
        h("div.template-card-sum", t.summary || ""),
        h("div.template-card-buckets", t.buckets.map((b) => b.short_name || b.name).join(" · ")),
      );
    });
    d.body.append(h("div.stack", cards), h("p.hint", "切换模板不会丢掉你手动改过、已锁定的歌。"));
  }

  function renderCapsules() {
    clear(capsuleSlot);
    if (!ctx.ws.songs.length) return;
    const counts = new Map();
    for (const it of ctx.items) counts.set(it.bucket_id, (counts.get(it.bucket_id) || 0) + 1);
    const defs = [{ id: "all", name: "全部", n: ctx.items.length }];
    for (const b of ctx.buckets()) defs.push({ id: b.id, name: b.short_name || b.name, n: counts.get(b.id) || 0, color: b.color });
    if (counts.get("unclassified")) defs.push({ id: "unclassified", name: "未分类", n: counts.get("unclassified") });
    if (!defs.some((d) => d.id === ctx.activeBucket)) ctx.activeBucket = "all";
    for (const d of defs) {
      const active = d.id === ctx.activeBucket;
      capsuleSlot.append(
        h(
          "button.capsule-hit",
          { type: "button", role: "tab", "aria-selected": active ? "true" : "false", dataset: { bucket: d.id }, onclick: () => selectBucket(d.id) },
          h("span.capsule", { class: active ? "is-active" : "" }, h("span.capsule-name", d.name), h("span.capsule-count", String(d.n))),
        ),
      );
    }
  }

  function selectBucket(id) {
    ctx.activeBucket = id;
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
    renderProgress();
    renderTemplate();
    renderCapsules();
    renderList();
  }

  ctx.bus.on("items", () => {
    renderAccount();
    renderHero();
    // 列表本体保持滚动位置，只刷新数据
    const rows = ctx.activeBucket === "all" ? ctx.items : ctx.items.filter((it) => it.bucket_id === ctx.activeBucket);
    list.setItems(rows, { keepScroll: true });
    renderCapsules();
    renderTemplate();
    renderProgress();
  });
  ctx.bus.on("import", () => {
    renderHero();
    renderProgress();
  });
  ctx.bus.on("template", () => {
    heroState = null;
    renderAll();
  });
  ctx.bus.on("session", () => {
    renderAccount();
    renderHero();
  });

  renderAll();
  return { refresh: renderAll };
}
