// 离线壳：只缓存应用自身的静态文件，不碰 /v1/ 接口和任何跨域请求。
// 更新应用时改 VERSION，激活时会清掉旧版本的缓存。
const VERSION = "2.4.0-r2";
const CACHE = `npo-shell-${VERSION}`;

const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/app.css",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./js/app.js",
  "./js/config.js",
  "./js/platforms.js",
  "./js/store.js",
  "./js/relay-client.js",
  "./js/sync-plan.js",
  "./js/engine.js",
  "./js/filters.js",
  "./js/enrich.js",
  "./js/insights.js",
  "./js/knowledge.generated.js",
  "./js/ui/context.js",
  "./js/ui/dom.js",
  "./js/ui/drawer.js",
  "./js/ui/virtual-list.js",
  "./js/ui/link-parse.js",
  "./js/ui/importer.js",
  "./js/ui/import-form.js",
  "./js/ui/my-playlists.js",
  "./js/ui/bucket-editor.js",
  "./js/ui/ai-refine.js",
  "./js/ui/song-list.js",
  "./js/ui/song-sheet.js",
  "./js/ui/tab-organize.js",
  "./js/ui/tab-filter.js",
  "./js/ui/filter-drawer.js",
  "./js/ui/tab-insights.js",
  "./js/ui/tab-generate.js",
  "./js/ui/sync-ui.js",
  "./js/ui/tab-me.js",
  "./js/ui/login-panels.js",
  "./js/ui/privacy.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // 单个文件失败（例如 config.js 还没部署）不应让整个安装失败
      await Promise.allSettled(SHELL.map((url) => cache.add(new Request(url, { cache: "reload" }))));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("npo-shell-") && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 中转等跨域请求一律不拦
  if (url.pathname.includes("/v1/") || url.pathname.includes("/__mock/")) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const isNav = req.mode === "navigate";
      const cached = await cache.match(req, { ignoreSearch: true });
      // 先给缓存，同时后台更新；没缓存就走网络；离线时导航回落到首页
      const network = fetch(req)
        .then((resp) => {
          if (resp && resp.ok && resp.type === "basic") cache.put(req, resp.clone());
          return resp;
        })
        .catch(() => null);
      if (cached) {
        network.catch(() => {});
        return cached;
      }
      const resp = await network;
      if (resp) return resp;
      if (isNav) {
        const shell = (await cache.match("./index.html")) || (await cache.match("./"));
        if (shell) return shell;
      }
      return new Response("离线中，这个文件还没缓存。", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    })(),
  );
});
