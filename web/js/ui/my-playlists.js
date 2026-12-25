// 「我的歌单」多平台选择器：支持在网易云、QQ 音乐、酷狗音乐之间切换勾选，支持单平台整理或跨平台多选合并去重。
import { h, clear, toast } from "./dom.js";
import { openDrawer } from "./drawer.js";
import { isProtectedPlaylist } from "../sync-plan.js";
import { PLATFORM_ORDER, platformInfo, normalizePlatform } from "../platforms.js";
import { createImportForm } from "./import-form.js";
import { createLoginPanels } from "./login-panels.js";

export function createMyPlaylistsPicker(
  ctx,
  { importer, allowReplace = false, defaultReplace = true, defaultPickLiked = false, footerSlot = null, onDone } = {},
) {
  const root = h("div.my-playlists-picker");
  const platBarSlot = h("div.picker-plat-slot");
  const body = h("div.my-playlists-body");
  root.append(platBarSlot, body);

  let currentPlat = normalizePlatform(ctx.activePlatform || "netease");
  // 跨平台持久保留用户在各个 Tab 勾选的歌单：Map<stringId, { platform, id, name }>
  const pickedMap = new Map();
  let replaceMode = allowReplace ? Boolean(defaultReplace) : false;
  let reqToken = 0;
  let inlineLogin = null;

  function stopInlineLogin() {
    if (inlineLogin) {
      inlineLogin.stop();
      inlineLogin = null;
    }
  }

  function renderPlatTabs() {
    clear(platBarSlot);
    platBarSlot.append(
      h(
        "div.seg.seg-wide",
        { role: "tablist", "aria-label": "切换音乐平台歌单" },
        PLATFORM_ORDER.map((p) => {
          const info = platformInfo(p);
          const sess = ctx.getSession ? ctx.getSession(p) : p === "netease" ? ctx.session : null;
          const pickedInPlat = [...pickedMap.values()].filter((x) => x.platform === p).length;
          const suffix = pickedInPlat ? ` (${pickedInPlat})` : sess ? " · 已登" : "";
          return h(
            "button",
            {
              type: "button",
              role: "tab",
              "aria-selected": String(p === currentPlat),
              class: p === currentPlat ? "is-on" : "",
              onclick: () => {
                if (currentPlat === p) return;
                currentPlat = p;
                if (ctx.setActivePlatform) ctx.setActivePlatform(p);
                load({ force: false });
              },
            },
            `${info.short}${suffix}`,
          );
        }),
      ),
    );
  }

  async function load({ force = false } = {}) {
    stopInlineLogin();
    renderPlatTabs();
    const token = ++reqToken;
    const myPlat = currentPlat;
    const sess = ctx.getSession ? ctx.getSession(myPlat) : myPlat === "netease" ? ctx.session : null;

    clear(body);
    if (footerSlot) footerSlot(null);

    if (!sess || !sess.cookie) {
      inlineLogin = createLoginPanels(ctx, {
        initialPlatform: myPlat,
        onLoggedIn: (loggedPlat) => {
          currentPlat = normalizePlatform(loggedPlat || myPlat);
          load({ force: true });
        },
      });
      body.append(
        h("p.hint", `还没有登录${platformInfo(myPlat).short}。扫码登录后即可直接勾选你的${platformInfo(myPlat).short}歌单合并整理：`),
        inlineLogin.el,
      );
      if (pickedMap.size && footerSlot) {
        const quickBtn = buildImportBtn();
        footerSlot(quickBtn);
      }
      return;
    }

    const uid = sess.account ? String(sess.account.user_id || "") : "";
    const cacheMap = ctx.myPlaylistsByPlatform || (ctx.myPlaylistsByPlatform = {});
    const cachedEntry = cacheMap[myPlat];

    let playlists = null;
    if (!force && cachedEntry && cachedEntry.uid === uid && Array.isArray(cachedEntry.items)) {
      playlists = cachedEntry.items;
    } else {
      body.append(h("div.loading.loading-compact", h("div.spinner"), h("p", `正在读取你的${platformInfo(myPlat).short}歌单……`)));
      try {
        const reqOpts = myPlat !== "netease" ? { platform: myPlat } : undefined;
        const data = await ctx.client.getMyPlaylists(false, reqOpts);
        if (token !== reqToken) return;
        playlists = data.playlists || [];
        cacheMap[myPlat] = { uid, items: playlists };
        if (myPlat === ctx.activePlatform) ctx.myPlaylistsCache = playlists;
      } catch (err) {
        if (token !== reqToken) return;
        clear(body);
        body.append(
          h("div.notice.notice-error", err.message || "读取歌单失败了"),
          h("button.btn.btn-block", { type: "button", onclick: () => load({ force: true }) }, "重新读取"),
        );
        return;
      }
    }

    if (token !== reqToken) return;
    clear(body);

    if (!playlists.length) {
      body.append(
        h("p.hint", `没有读到你在${platformInfo(myPlat).short}创建的歌单。`),
        h("button.btn.btn-block", { type: "button", onclick: () => load({ force: true }) }, "重新读取"),
      );
      return;
    }

    if (defaultPickLiked && pickedMap.size === 0) {
      const liked = playlists.find((p) => isProtectedPlaylist(p) && (p.trackCount || 0) > 0)
        || playlists.find((p) => isProtectedPlaylist(p));
      if (liked) {
        pickedMap.set(`${myPlat}::${liked.id}`, { platform: myPlat, id: liked.id, name: liked.name });
        renderPlatTabs();
      }
    }

    const modeHint = h("p.hint.mode-hint");
    const importBtn = buildImportBtn(modeHint);

    if (allowReplace) {
      const btnSwitch = h(
        "button",
        {
          type: "button",
          id: "mp-mode-replace",
          class: replaceMode ? "is-on" : "",
          "aria-pressed": String(replaceMode),
          onclick: () => {
            replaceMode = true;
            btnSwitch.classList.add("is-on");
            btnSwitch.setAttribute("aria-pressed", "true");
            btnMerge.classList.remove("is-on");
            btnMerge.setAttribute("aria-pressed", "false");
            importBtn._refresh();
          },
        },
        "切换歌单（单独整理）",
      );
      const btnMerge = h(
        "button",
        {
          type: "button",
          id: "mp-mode-merge",
          class: !replaceMode ? "is-on" : "",
          "aria-pressed": String(!replaceMode),
          onclick: () => {
            replaceMode = false;
            btnMerge.classList.add("is-on");
            btnMerge.setAttribute("aria-pressed", "true");
            btnSwitch.classList.remove("is-on");
            btnSwitch.setAttribute("aria-pressed", "false");
            importBtn._refresh();
          },
        },
        "合并到当前曲库",
      );
      body.append(
        h("div.mode-switch-box", h("div.seg.seg-wide", { role: "group", "aria-label": "导入方式" }, btnSwitch, btnMerge), modeHint),
      );
    }

    importBtn._refresh();

    const curSourceIds = new Set((ctx.ws.sources || []).map((s) => String(s.id)));
    const listEl = h(
      "div.pick-list",
      { class: allowReplace ? "" : "pick-list-inline" },
      playlists.map((p) => {
        const isLiked = isProtectedPlaylist(p);
        const mapKey = `${myPlat}::${p.id}`;
        const normSourceId = myPlat !== "netease" && !String(p.id).startsWith(`${myPlat}:`) ? `${myPlat}:${p.id}` : String(p.id);
        const inWorkspace = allowReplace && (curSourceIds.has(String(p.id)) || curSourceIds.has(normSourceId));
        const checked = pickedMap.has(mapKey);
        return h(
          "label.pick-row",
          h("input", {
            type: "checkbox",
            checked,
            onchange: (e) => {
              if (e.target.checked) pickedMap.set(mapKey, { platform: myPlat, id: p.id, name: p.name });
              else pickedMap.delete(mapKey);
              renderPlatTabs();
              importBtn._refresh();
            },
          }),
          h(
            "span.pick-main",
            h(
              "span.pick-name-row",
              h("span.pick-name", p.name),
              inWorkspace ? h("span.pill", "当前已导入") : null,
            ),
            h("span.muted", `${p.trackCount ?? 0} 首${isLiked ? ` · ${platformInfo(myPlat).likedLabel}` : ""}`),
          ),
        );
      }),
    );

    body.append(listEl);

    if (footerSlot) {
      footerSlot(importBtn);
    } else {
      body.append(h("div.picker-actions", importBtn));
    }
  }

  function buildImportBtn(modeHintEl = null) {
    const importBtn = h("button.btn.btn-block.btn-primary", { type: "button", id: "my-playlists-import-btn" }, "开始整理");
    const refreshBtnText = () => {
      const count = pickedMap.size;
      const platSet = new Set([...pickedMap.values()].map((x) => x.platform));
      const crossNote = platSet.size > 1 ? ` · 跨 ${platSet.size} 平台` : "";
      importBtn.disabled = count === 0;
      if (allowReplace) {
        if (replaceMode) {
          if (modeHintEl) modeHintEl.textContent = "替换当前曲库，只整理下面勾选的歌单（可跨平台勾选多个自动去重）。";
          importBtn.textContent = !count
            ? "请先勾选歌单"
            : count === 1
              ? "切换整理该歌单"
              : `单独整理这 ${count} 个歌单（合并去重${crossNote}）`;
        } else {
          if (modeHintEl) modeHintEl.textContent = "保留当前曲库，把新勾选的歌单跨平台合并进来并自动去重。";
          importBtn.textContent = count ? `合并到当前曲库（已选 ${count} 个${crossNote}）` : "请先勾选要合并的歌单";
        }
      } else {
        importBtn.textContent = count ? `开始整理（已选 ${count} 个${crossNote}）` : "请先勾选歌单";
      }
    };
    importBtn._refresh = refreshBtnText;
    refreshBtnText();

    importBtn.addEventListener("click", async () => {
      if (!pickedMap.size) return;
      importBtn.disabled = true;
      importBtn.textContent = "正在读取歌曲……";
      try {
        const specs = [...pickedMap.values()].map((x) => ({ platform: x.platform, id: x.id }));
        const res = await importer.addPlaylists(specs, { replace: replaceMode, defaultPlatform: currentPlat });
        if (res.errors.length) toast(`有 ${res.errors.length} 个没读到：${res.errors[0].message}`, { kind: "warn", ms: 4500 });
        if (res.added || replaceMode || !res.errors.length) {
          importer.startEnrich();
          if (onDone) onDone(res);
        } else {
          refreshBtnText();
        }
      } catch (err) {
        toast((err && err.message) || "导入失败了，稍后再试。", { kind: "error", ms: 4000 });
        refreshBtnText();
      }
    });
    return importBtn;
  }

  load();
  return {
    el: root,
    stop: stopInlineLogin,
    reload: () => load({ force: true }),
  };
}

export function openLinkImportDrawer(ctx, { importer, allowReplace = false, defaultReplace = true, onDone } = {}) {
  const d = openDrawer({ title: allowReplace ? "粘贴链接切换或合并" : "粘贴歌单链接导入", tall: true });
  d.body.append(
    h("p.hint", "粘贴一个或多个网易云、QQ 音乐、酷狗音乐歌单链接，不用登录也能直接分类和筛选。"),
    createImportForm(ctx, {
      importer,
      allowReplace,
      defaultReplace,
      onDone: (res) => {
        d.close();
        if (onDone) onDone(res);
      },
    }),
    h(
      "div.card.card-flat.tips",
      h("h3.section-title", "怎么拿到歌单链接"),
      h(
        "ol.steps",
        h("li", "打开网易云 / QQ 音乐 / 酷狗音乐 App，进入想整理的歌单"),
        h("li", "点右上角的分享，选「复制链接」"),
        h("li", "回到这里粘贴，整段分享文案或多平台混贴都可以"),
      ),
    ),
  );
  return d;
}

export function openMyPlaylistsDrawer(ctx, { importer, allowReplace = true, defaultReplace = true, onDone } = {}) {
  let picker = null;
  const d = openDrawer({
    title: allowReplace ? "切换或合并歌单" : "我的歌单",
    tall: true,
    onClose: () => picker && picker.stop && picker.stop(),
  });
  picker = createMyPlaylistsPicker(ctx, {
    importer,
    allowReplace,
    defaultReplace,
    defaultPickLiked: false,
    footerSlot: (btn) => d.setFooter(btn),
    onDone: (res) => {
      d.close();
      if (onDone) onDone(res);
    },
  });
  const topBar = h(
    "div.picker-drawer-head",
    h("span.muted", "上方可切换平台，支持单选独立整理或跨平台多选合并去重。"),
    h("button.link-btn", { type: "button", onclick: () => picker.reload() }, "刷新"),
  );
  const linkEntry = h(
    "div.sub-entry.sub-entry-inline",
    h("span.sub-entry-text", "想导入公开歌单分享链接？"),
    h(
      "button.btn.btn-small",
      {
        type: "button",
        onclick: () => {
          d.close();
          openLinkImportDrawer(ctx, { importer, allowReplace, defaultReplace, onDone });
        },
      },
      "粘贴链接",
    ),
  );
  d.body.append(topBar, picker.el, linkEntry);
  return d;
}
