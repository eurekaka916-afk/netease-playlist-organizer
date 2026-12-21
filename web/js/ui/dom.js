// 极简 DOM 工具：创建元素、提示条、剪贴板、格式化。不引入任何第三方库。

/** h("div.card#id", {onclick, dataset:{a:1}}, 子节点...)，选择器只支持 标签.类#id。 */
export function h(selector, props, ...children) {
  const m = /^([a-z0-9-]*)((?:[.#][\w-]+)*)$/i.exec(selector || "");
  const tag = (m && m[1]) || "div";
  const el = document.createElement(tag);
  if (m && m[2]) {
    for (const part of m[2].match(/[.#][\w-]+/g) || []) {
      if (part[0] === ".") el.classList.add(part.slice(1));
      else el.id = part.slice(1);
    }
  }
  if (props && (typeof props !== "object" || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.classList.add(...String(v).split(/\s+/).filter(Boolean));
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "text") el.textContent = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function debounce(fn, ms) {
  let t = null;
  const wrapped = (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

/** 前沿立即执行、尾部补一次，间隔不小于 ms。 */
export function throttle(fn, ms) {
  let last = 0;
  let timer = null;
  const wrapped = (...a) => {
    const wait = last + ms - Date.now();
    if (wait <= 0) {
      last = Date.now();
      fn(...a);
    } else {
      clearTimeout(timer);
      timer = setTimeout(() => {
        last = Date.now();
        fn(...a);
      }, wait);
    }
  };
  wrapped.flush = (...a) => {
    clearTimeout(timer);
    last = Date.now();
    fn(...a);
  };
  return wrapped;
}

let toastTimer = null;
export function toast(message, { kind = "info", ms = 3200 } = {}) {
  const root = document.getElementById("toast-root");
  if (!root) return;
  clear(root);
  const el = h("div.toast", { class: `toast-${kind}`, role: kind === "error" ? "alert" : "status" }, message);
  root.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), ms);
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {
    /* 退回传统方式 */
  }
  const ta = h("textarea", { "aria-hidden": "true", style: { position: "fixed", opacity: "0", left: "-9999px", top: "0" } });
  ta.value = text;
  document.body.append(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (_) {
    ok = false;
  }
  ta.remove();
  return ok;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function formatYear(item) {
  return item.year_int ? String(item.year_int) : "";
}

export function pct(done, total) {
  return total ? Math.min(100, Math.round((done / total) * 100)) : 0;
}

export function progressBar(done, total, { label = "" } = {}) {
  const bar = h("div.bar", { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(done), "aria-label": label });
  bar.append(h("div.bar-fill", { style: { width: `${pct(done, total)}%` } }));
  return bar;
}

export function updateBar(bar, done, total) {
  bar.setAttribute("aria-valuemax", String(total));
  bar.setAttribute("aria-valuenow", String(done));
  bar.firstChild.style.width = `${pct(done, total)}%`;
}

/** 内联线条图标，统一 24x24，不用 emoji。 */
const ICONS = {
  organize: "M4 6h16M4 12h10M4 18h7M17 14l3 2-3 2z",
  filter: "M4 5h16l-6 7v6l-4 2v-8z",
  insights: "M4 19h16M7 16v-5M12 16V7M17 16v-8",
  generate: "M5 7h10M5 12h6M5 17h6M17 13v8M13 17h8",
  me: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z",
  chevron: "M9 6l6 6-6 6",
  check: "M5 12l5 5 9-10",
};

export function icon(name, size = 22) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name] || "");
  svg.append(path);
  return svg;
}
