// 「我的歌单」选择器（支持首页内联展示与抽屉展示）及「粘贴歌单链接」副界面抽屉。
import { h, clear, toast } from "./dom.js";
import { openDrawer } from "./drawer.js";
import { createImportForm } from "./import-form.js";

/**
 * 在指定容器内渲染用户的网易云歌单勾选列表。
 * 支持首页内联模式（footerSlot 为空）和抽屉模式（主按钮放到抽屉底部）。
 */
export function createMyPlaylistsPicker(
  ctx,
  { importer, allowReplace = false, defaultPickLiked = false, footerSlot = null, onDone } = {},
) {
  const root = h("div.my-playlists-picker");
  const body = h("div.my-playlists-body");
  root.append(body);

  let reqToken = 0;

  async function load({ force = false } = {}) {
    const token = ++reqToken;
    const uid = ctx.session && ctx.session.account ? String(ctx.session.account.user_id || "") : "";
    clear(body);
    if (footerSlot) footerSlot(null);

    let playlists = null;
    if (!force && Array.isArray(ctx.myPlaylistsCache) && ctx.myPlaylistsCacheUid === uid) {
      playlists = ctx.myPlaylistsCache;
    } else {
      body.append(h("div.loading.loading-compact", h("div.spinner"), h("p", "正在读取你的歌单……")));
      try {
        const data = await ctx.client.getMyPlaylists(false);
        if (token !== reqToken) return;
        playlists = data.playlists || [];
        ctx.myPlaylistsCache = playlists;
        ctx.myPlaylistsCacheUid = uid;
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
        h("p.hint", "没有读到你创建的歌单。"),
        h("button.btn.btn-block", { type: "button", onclick: () => load({ force: true }) }, "重新读取"),
      );
      return;
    }

    const picked = new Set();
    if (defaultPickLiked) {
      const liked = playlists.find((p) => Number(p.specialType) === 5);
      if (liked) picked.add(liked.id);
    }

    const importBtn = h("button.btn.btn-block.btn-primary", { type: "button", id: "my-playlists-import-btn" }, "开始整理");
    let replaceBox = null;

    const refreshBtnText = () => {
      importBtn.disabled = picked.size === 0;
      if (allowReplace) {
        importBtn.textContent = picked.size ? `导入所选（${picked.size} 个，合并去重）` : "导入所选";
      } else {
        importBtn.textContent = picked.size ? `开始整理（已选 ${picked.size} 个）` : "请先勾选歌单";
      }
    };
    refreshBtnText();

    const listEl = h(
      "div.pick-list",
      { class: allowReplace ? "" : "pick-list-inline" },
      playlists.map((p) => {
        const isLiked = Number(p.specialType) === 5;
        const checked = picked.has(p.id);
        return h(
          "label.pick-row",
          h("input", {
            type: "checkbox",
            checked,
            onchange: (e) => {
              if (e.target.checked) picked.add(p.id);
              else picked.delete(p.id);
              refreshBtnText();
            },
          }),
          h(
            "span.pick-main",
            h("span.pick-name", p.name),
            h("span.muted", `${p.trackCount ?? 0} 首${isLiked ? " · 红心歌单" : ""}`),
          ),
        );
      }),
    );

    body.append(listEl);

    if (allowReplace) {
      replaceBox = h("input", { type: "checkbox", id: "mp-replace" });
      body.append(h("label.check-row", { for: "mp-replace" }, replaceBox, h("span", "清掉现有的，重新开始")));
    }

    if (footerSlot) {
      footerSlot(importBtn);
    } else {
      body.append(h("div.picker-actions", importBtn));
    }

    importBtn.addEventListener("click", async () => {
      if (!picked.size) return;
      importBtn.disabled = true;
      importBtn.textContent = "正在读取歌曲……";
      try {
        const res = await importer.addPlaylists([...picked], { replace: replaceBox ? replaceBox.checked : false });
        if (res.errors.length) toast(`有 ${res.errors.length} 个没读到：${res.errors[0].message}`, { kind: "warn", ms: 4500 });
        if (res.added || !res.errors.length) {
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
  }

  load();
  return { el: root, reload: () => load({ force: true }) };
}

/**
 * 以抽屉方式打开「粘贴歌单链接」副界面。
 */
export function openLinkImportDrawer(ctx, { importer, allowReplace = false, onDone } = {}) {
  const d = openDrawer({ title: "粘贴歌单链接导入", tall: true });
  d.body.append(
    h("p.hint", "粘贴一个或多个网易云歌单链接，不用登录也能直接分类和筛选。"),
    createImportForm(ctx, {
      importer,
      allowReplace,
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
        h("li", "打开网易云音乐 App，进入想整理的歌单"),
        h("li", "点右上角的分享，选「复制链接」"),
        h("li", "回到这里粘贴，整段分享文案也可以"),
      ),
    ),
  );
  return d;
}

/**
 * 以抽屉方式打开「我的歌单」列表（底部带「粘贴歌单链接」次级入口）。
 */
export function openMyPlaylistsDrawer(ctx, { importer, allowReplace = true, onDone } = {}) {
  const d = openDrawer({ title: "我的歌单", tall: true });
  const picker = createMyPlaylistsPicker(ctx, {
    importer,
    allowReplace,
    defaultPickLiked: false,
    footerSlot: (btn) => d.setFooter(btn),
    onDone: (res) => {
      d.close();
      if (onDone) onDone(res);
    },
  });
  const topBar = h(
    "div.picker-drawer-head",
    h("span.muted", "可以多选，会合并成一份并去掉重复的歌。"),
    h("button.link-btn", { type: "button", onclick: () => picker.reload() }, "刷新"),
  );
  const linkEntry = h(
    "div.sub-entry.sub-entry-inline",
    h("span.sub-entry-text", "想导入别人的公开歌单？"),
    h(
      "button.btn.btn-small",
      {
        type: "button",
        onclick: () => {
          d.close();
          openLinkImportDrawer(ctx, { importer, allowReplace, onDone });
        },
      },
      "粘贴链接",
    ),
  );
  d.body.append(topBar, picker.el, linkEntry);
  return d;
}
