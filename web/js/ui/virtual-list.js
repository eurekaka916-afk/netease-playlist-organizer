// 定宽行虚拟列表：只渲染可视区域加缓冲，1000 首以上也不卡。
import { h } from "./dom.js";

/**
 * createVirtualList({ rowHeight, renderRow(item, index) => HTMLElement, onOpen(item, index), overscan })
 * 返回 { el, setItems, scrollToTop, count }
 * 容器自己滚动，需要外层给它一个确定高度（flex: 1; min-height: 0）。
 */
export function createVirtualList({ rowHeight = 64, renderRow, onOpen, overscan = 8, emptyText = "" }) {
  const spacer = h("div.vl-spacer");
  const empty = h("div.vl-empty", emptyText);
  empty.hidden = true;
  const el = h("div.vl", { role: "list", tabindex: "0" }, empty, spacer);
  let items = [];
  const live = new Map();
  let ticking = false;

  function render() {
    ticking = false;
    const viewH = el.clientHeight || 600;
    const top = el.scrollTop;
    const first = Math.max(0, Math.floor(top / rowHeight) - overscan);
    const last = Math.min(items.length - 1, Math.ceil((top + viewH) / rowHeight) + overscan);
    for (const [idx, node] of live) {
      if (idx < first || idx > last) {
        node.remove();
        live.delete(idx);
      }
    }
    for (let i = first; i <= last; i += 1) {
      if (live.has(i)) continue;
      const node = renderRow(items[i], i);
      node.style.position = "absolute";
      node.style.top = `${i * rowHeight}px`;
      node.style.height = `${rowHeight}px`;
      node.style.left = "0";
      node.style.right = "0";
      node.setAttribute("role", "listitem");
      node.dataset.index = String(i);
      spacer.append(node);
      live.set(i, node);
    }
  }

  function schedule() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(render);
  }

  el.addEventListener("scroll", schedule, { passive: true });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(schedule).observe(el);

  el.addEventListener("click", (e) => {
    const row = e.target.closest("[data-index]");
    if (!row || !el.contains(row)) return;
    const idx = Number(row.dataset.index);
    if (items[idx] && onOpen) onOpen(items[idx], idx);
  });
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const row = e.target.closest && e.target.closest("[data-index]");
    if (!row) return;
    e.preventDefault();
    const idx = Number(row.dataset.index);
    if (items[idx] && onOpen) onOpen(items[idx], idx);
  });

  return {
    el,
    setItems(next, { keepScroll = false } = {}) {
      items = next;
      for (const node of live.values()) node.remove();
      live.clear();
      spacer.style.height = `${items.length * rowHeight}px`;
      empty.hidden = items.length > 0;
      if (!keepScroll) el.scrollTop = 0;
      render();
    },
    refresh() {
      for (const node of live.values()) node.remove();
      live.clear();
      render();
    },
    scrollToTop() {
      el.scrollTop = 0;
    },
    get count() {
      return items.length;
    },
    get renderedCount() {
      return live.size;
    },
  };
}
