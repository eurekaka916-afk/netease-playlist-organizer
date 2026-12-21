// 入口：打开存储、加载分类引擎、组装四个标签、注册离线壳。
import { openStore } from "./store.js";
import { createContext } from "./ui/context.js";
import { createImporter } from "./ui/importer.js";
import { mountOrganize } from "./ui/tab-organize.js";
import { mountFilter } from "./ui/tab-filter.js";
import { mountInsights } from "./ui/tab-insights.js";
import { mountGenerate } from "./ui/tab-generate.js";
import { mountMe } from "./ui/tab-me.js";
import { openPrivacyIntro } from "./ui/privacy.js";
import { h, icon, toast } from "./ui/dom.js";

const FALLBACK_RELAY = "http://127.0.0.1:8787";
const TABS = [
  ["organize", "整理"],
  ["filter", "筛选"],
  ["insights", "画像体检"],
  ["generate", "生成歌单"],
  ["me", "我的"],
];

async function loadDefaultRelay() {
  try {
    const mod = await import("./config.js");
    return mod.DEFAULT_RELAY_URL || FALLBACK_RELAY;
  } catch (_) {
    return FALLBACK_RELAY;
  }
}

async function loadEngine() {
  const [engine, filters, enrich] = await Promise.all([import("./engine.js"), import("./filters.js"), import("./enrich.js")]);
  return { engine, filters, enrich };
}

function renderTabbar() {
  const icons = { organize: "organize", filter: "filter", insights: "insights", generate: "generate", me: "me" };
  for (const [key, label] of TABS) {
    const btn = document.getElementById(`nav-${key}`);
    btn.replaceChildren(icon(icons[key]), h("span", label));
  }
}

function showFatal(message) {
  const panel = document.getElementById("panel-organize");
  panel.replaceChildren(
    h("div.empty-state", h("h2", "没能启动"), h("p", message), h("button.btn.btn-primary", { type: "button", onclick: () => location.reload() }, "刷新重试")),
  );
}

async function boot() {
  renderTabbar();
  let tab = "organize";
  const goTab = (name) => {
    tab = name;
    for (const [key] of TABS) {
      const on = key === name;
      document.getElementById(`panel-${key}`).hidden = !on;
      document.getElementById(`nav-${key}`).setAttribute("aria-selected", String(on));
    }
  };
  document.querySelector(".tabbar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tab]");
    if (btn) goTab(btn.dataset.tab);
  });
  goTab(tab);

  const [store, relayUrl] = await Promise.all([openStore(), loadDefaultRelay()]);
  let E;
  try {
    E = await loadEngine();
  } catch (err) {
    console.error("分类模块加载失败", err);
    showFatal("分类模块没加载出来，可能是网络问题或页面缓存过旧。");
    return;
  }

  const ctx = await createContext({ store, E, defaultRelayUrl: relayUrl });
  window.__npo = ctx; // 方便真机排查和自动化测试读取状态
  const importer = createImporter(ctx);

  const panels = Object.fromEntries(TABS.map(([k]) => [k, document.getElementById(`panel-${k}`)]));
  mountOrganize(ctx, panels.organize, { importer });
  mountFilter(ctx, panels.filter, { goTab });
  mountInsights(ctx, panels.insights, { goTab });
  mountGenerate(ctx, panels.generate, { goTab });
  mountMe(ctx, panels.me, { importer, goTab });

  const syncFixed = () => panels.organize.classList.toggle("panel-fixed", ctx.ws.songs.length > 0);
  ctx.bus.on("items", syncFixed);
  ctx.bus.on("template", syncFixed);
  syncFixed();

  if (store.mode === "memory") toast(store.warning, { kind: "warn", ms: 6000 });
  if (!ctx.settings.privacyAck) openPrivacyIntro(ctx);

  const banner = document.getElementById("offline-banner");
  const updateOnline = () => (banner.hidden = navigator.onLine !== false);
  window.addEventListener("online", updateOnline);
  window.addEventListener("offline", updateOnline);
  updateOnline();

  importer.resumeIfNeeded();
  registerWorker();
}

function registerWorker() {
  if (!("serviceWorker" in navigator)) return;
  const secure = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (!secure) return;
  navigator.serviceWorker.register("sw.js").catch((err) => console.warn("离线壳注册失败", err));
}

boot().catch((err) => {
  console.error("启动失败", err);
  showFatal("启动时出错了，刷新一下试试。");
});
