// 歌曲卡片行：整理页与筛选页共用。固定行高，配合虚拟列表。
import { h, icon } from "./dom.js";
import { platformInfo } from "../platforms.js";
import { createVirtualList } from "./virtual-list.js";

export const ROW_HEIGHT = 68;

export function createSongList(ctx, { onOpen, emptyText = "没有符合条件的歌曲" } = {}) {
  function renderRow(item) {
    const sub = [item.artists, item.album, item.year_int ? String(item.year_int) : ""].filter(Boolean).join(" · ");
    const pills = [];
    const multiPlats = ctx.platformsWithCounts ? ctx.platformsWithCounts().length > 1 : false;
    const itemPlats = Array.isArray(item.platforms) && item.platforms.length ? item.platforms : item.platform ? [item.platform] : [];
    if ((multiPlats && itemPlats.length) || (itemPlats.length === 1 && itemPlats[0] !== "netease") || itemPlats.length > 1) {
      const badgeLabel = itemPlats.map((p) => platformInfo(p).badge).join("+");
      pills.push(h("span.pill.pill-plat", badgeLabel));
    }
    const firstSub = item.subgenres && item.subgenres[0];
    pills.push(h("span.pill", firstSub || item.genre));
    if (item.playable === "unavailable") pills.push(h("span.pill.pill-warn", "变灰"));
    else if (item.playable === "vip") pills.push(h("span.pill.pill-info", "VIP"));
    const lock = item.locked ? h("span.row-lock", { title: "已锁定", "aria-label": "已锁定" }, icon("lock", 14)) : null;
    return h(
      "div.song-row",
      { tabindex: "0" },
      h(
        "div.song-main",
        h("div.song-name", item.name || "未命名"),
        h("div.song-sub", sub),
      ),
      h("div.song-side", h("div.song-tags", pills), h("div.song-bucket", lock, ctx.bucketName(item.bucket_id))),
    );
  }
  return createVirtualList({ rowHeight: ROW_HEIGHT, renderRow, onOpen: (item) => onOpen && onOpen(item), emptyText });
}
