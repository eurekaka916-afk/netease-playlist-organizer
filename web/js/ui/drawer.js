// 底部抽屉：所有弹层都走这里。支持返回键关闭、焦点管理、进行中不可关闭。
import { h, clear } from "./dom.js";

const stack = [];
let historyBound = false;

function bindHistory() {
  if (historyBound) return;
  historyBound = true;
  window.addEventListener("popstate", () => {
    const top = stack[stack.length - 1];
    if (top && top.usedHistory) top.finish();
  });
}

/**
 * 打开抽屉。
 * options: { title, tall, dismissible=true, onClose }
 * 返回 { el, body, foot, close, setTitle, setDismissible }
 */
export function openDrawer({ title = "", tall = false, dismissible = true, onClose } = {}) {
  bindHistory();
  const previousFocus = document.activeElement;
  let closed = false;
  let canDismiss = dismissible;

  const titleEl = h("h2.drawer-title", { id: `drawer-title-${stack.length + 1}` }, title);
  const closeBtn = h("button.drawer-close", { type: "button", "aria-label": "关闭" }, "关闭");
  const body = h("div.drawer-body");
  const foot = h("div.drawer-foot");
  foot.hidden = true;
  const sheet = h(
    "section.drawer",
    { role: "dialog", "aria-modal": "true", "aria-labelledby": titleEl.id, class: tall ? "drawer-tall" : "" },
    h("div.drawer-grip", { "aria-hidden": "true" }),
    h("header.drawer-head", titleEl, closeBtn),
    body,
    foot,
  );
  const backdrop = h("div.drawer-backdrop");
  const layer = h("div.drawer-layer", backdrop, sheet);
  document.body.append(layer);
  document.body.classList.add("has-drawer");
  requestAnimationFrame(() => layer.classList.add("open"));

  const api = {
    el: sheet,
    body,
    foot,
    usedHistory: false,
    setTitle(t) {
      titleEl.textContent = t;
    },
    setDismissible(v) {
      canDismiss = v;
      closeBtn.hidden = !v;
    },
    setFooter(...nodes) {
      clear(foot);
      foot.hidden = nodes.length === 0;
      for (const n of nodes) if (n) foot.append(n);
    },
    close() {
      if (closed) return;
      if (api.usedHistory && stack[stack.length - 1] === api) {
        try {
          history.back();
          return;
        } catch (_) {
          /* 退回直接关闭 */
        }
      }
      api.finish();
    },
    finish() {
      if (closed) return;
      closed = true;
      const idx = stack.indexOf(api);
      if (idx >= 0) stack.splice(idx, 1);
      layer.classList.remove("open");
      layer.classList.add("closing");
      setTimeout(() => layer.remove(), 220);
      if (!stack.length) document.body.classList.remove("has-drawer");
      if (previousFocus && typeof previousFocus.focus === "function") {
        try {
          previousFocus.focus({ preventScroll: true });
        } catch (_) {
          /* 忽略 */
        }
      }
      if (onClose) onClose();
    },
    get closed() {
      return closed;
    },
  };

  const tryClose = () => {
    if (canDismiss) api.close();
  };
  closeBtn.addEventListener("click", tryClose);
  backdrop.addEventListener("click", tryClose);
  sheet.addEventListener("keydown", (e) => {
    if (e.key === "Escape") tryClose();
  });
  api.setDismissible(dismissible);

  stack.push(api);
  try {
    history.pushState({ npoDrawer: stack.length }, "");
    api.usedHistory = true;
  } catch (_) {
    api.usedHistory = false;
  }
  setTimeout(() => {
    if (!closed) sheet.focus?.();
  }, 0);
  sheet.setAttribute("tabindex", "-1");
  return api;
}

/** 确认抽屉，返回 Promise<boolean>。 */
export function confirmDrawer({ title, message, okText = "确定", cancelText = "取消", danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const d = openDrawer({
      title,
      onClose: () => {
        if (!answered) resolve(false);
      },
    });
    const done = (v) => {
      answered = true;
      resolve(v);
      d.close();
    };
    d.body.append(h("p.drawer-text", message));
    d.setFooter(
      h("button.btn.btn-block", { type: "button", onclick: () => done(false) }, cancelText),
      h("button.btn.btn-block", { type: "button", class: danger ? "btn-danger" : "btn-primary", onclick: () => done(true) }, okText),
    );
  });
}
