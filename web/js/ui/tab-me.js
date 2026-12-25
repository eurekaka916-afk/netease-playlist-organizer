// 「我的」标签：多平台账号管理、我的歌单导入、中转设置、本地数据。
import { h, clear, toast } from "./dom.js";
import { confirmDrawer, openDrawer } from "./drawer.js";
import { PLATFORM_ORDER, platformInfo } from "../platforms.js";
import { createLoginPanels } from "./login-panels.js";
import { openMyPlaylistsDrawer } from "./my-playlists.js";
import { privacyCard } from "./privacy.js";

export const APP_VERSION = "2.4.0";

export function avatar(account) {
  const letter = ((account && account.nickname) || "?").slice(0, 1);
  const fallback = h("div.avatar.avatar-fallback", letter);
  if (!account || !account.avatar_url) return fallback;
  const img = h("img.avatar", { src: account.avatar_url, alt: "", referrerpolicy: "no-referrer", width: "48", height: "48" });
  img.addEventListener("error", () => img.replaceWith(fallback), { once: true });
  return img;
}

export function mountMe(ctx, root, { importer, goTab }) {
  const content = h("div.me-content");
  root.append(h("header.page-head", h("h1", "我的")), content);

  function openPlatformLogin(plat) {
    let lp = null;
    const d = openDrawer({ title: `扫码登录${platformInfo(plat).short}`, tall: true, onClose: () => lp && lp.stop() });
    lp = createLoginPanels(ctx, { initialPlatform: plat, onLoggedIn: () => d.close() });
    d.body.append(lp.el);
  }

  function accountSection() {
    const loggedPlats = ctx.loggedInPlatforms ? ctx.loggedInPlatforms() : ctx.session ? ["netease"] : [];
    const rows = PLATFORM_ORDER.map((p) => {
      const pInf = platformInfo(p);
      const sess = ctx.getSession ? ctx.getSession(p) : p === "netease" ? ctx.session : null;
      if (!sess || !sess.cookie) {
        return h(
          "div.plat-account-row",
          h("div.plat-account-main", h("span.plat-name", pInf.name), h("span.muted", "未登录")),
          h("button.btn.btn-small.btn-primary", { type: "button", onclick: () => openPlatformLogin(p) }, "扫码登录"),
        );
      }
      const acc = sess.account || {};
      return h(
        "div.plat-account-row",
        avatar(acc),
        h(
          "div.plat-account-main",
          h("span.plat-name", `${pInf.short} · ${acc.nickname || "已登录"}`),
          h("span.muted", acc.user_id ? `ID ${acc.user_id}` : "已连接"),
        ),
        h(
          "button.btn.btn-small",
          { type: "button", onclick: () => logout(p) },
          "退出",
        ),
      );
    });

    return h(
      "section.card",
      h("h3.section-title", "已连接的音乐平台"),
      h("p.hint", "可以同时登录网易云、QQ 音乐、酷狗音乐，跨平台合并红心歌单或跨平台写回。"),
      h("div.stack-tight", rows),
      loggedPlats.length
        ? h("button.btn.btn-primary.btn-block", { type: "button", id: "my-playlists-btn", onclick: openMyPlaylists }, "选择 / 跨平台合并我的歌单")
        : null,
    );
  }

  async function logout(plat) {
    const pInf = platformInfo(plat);
    const ok = await confirmDrawer({
      title: `退出${pInf.short}`,
      message: `退出后，本机保存的${pInf.short}登录凭证会被清除。已导入的歌单和分类结果不受影响。`,
      okText: "退出登录",
      danger: true,
    });
    if (!ok) return;
    await ctx.clearPlatformSession(plat);
    toast(`已退出${pInf.short}，本机凭证已清除`);
  }

  function openMyPlaylists() {
    openMyPlaylistsDrawer(ctx, {
      importer,
      allowReplace: true,
      onDone: () => goTab("organize"),
    });
  }

  function relaySection() {
    const input = h("input.field", { type: "url", inputmode: "url", value: ctx.settings.relayUrl || "", placeholder: ctx.defaultRelayUrl, "aria-label": "中转地址", autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
    const msg = h("div.notice", { role: "status" });
    msg.hidden = true;
    const show = (t, kind = "info") => {
      msg.hidden = !t;
      msg.className = `notice notice-${kind}`;
      msg.textContent = t;
    };
    const normalized = () => input.value.trim().replace(/\/+$/, "");
    const validate = () => {
      const v = normalized();
      if (!v) return "";
      if (!/^https?:\/\/[^\s]+$/i.test(v)) return "地址要以 http:// 或 https:// 开头。";
      if (location.protocol === "https:" && /^http:\/\//i.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(v)) return "当前页面是 https，中转地址也必须是 https，否则浏览器会拦截。";
      return "";
    };
    return h(
      "section.card",
      h("h3.section-title", "中转地址"),
      h("p.hint", `留空就用默认地址。当前生效：${ctx.relayUrl()}`),
      input,
      msg,
      h(
        "div.btn-row",
        h("button.btn.btn-block", { type: "button", id: "relay-test-btn", onclick: async () => {
          const bad = validate();
          if (bad) return show(bad, "error");
          const old = ctx.settings.relayUrl;
          ctx.settings.relayUrl = normalized();
          show("正在检测……");
          try {
            const r = await ctx.client.ping({ retries: 0, timeoutMs: 8000 });
            show(`连接正常，中转版本 ${r.version}。`, "ok");
          } catch (err) {
            show(`连不上：${err.message}`, "error");
          } finally {
            ctx.settings.relayUrl = old;
          }
        } }, "检测连接"),
        h("button.btn.btn-block.btn-primary", { type: "button", id: "relay-save-btn", onclick: async () => {
          const bad = validate();
          if (bad) return show(bad, "error");
          await ctx.setSetting("relayUrl", normalized());
          show(normalized() ? "已保存。" : "已恢复默认地址。", "ok");
          render();
        } }, "保存"),
      ),
      h("button.link-btn", { type: "button", onclick: async () => { await ctx.setSetting("relayUrl", ""); render(); } }, "恢复默认地址"),
    );
  }

  function deploySection() {
    return h(
      "section.card",
      h("h3.section-title", "自己部署中转"),
      h("p.hint", "想让登录凭证只经过自己的服务，可以自己部署一份中转。代码和步骤在仓库的 relay/README.md，里面写了腾讯云函数、Cloudflare Workers 和 Node 三种部署办法。"),
      h("p.hint", "部署好以后，把拿到的地址填进上面的「中转地址」，保存就行，不用改任何代码。"),
    );
  }

  function dataSection() {
    const songs = ctx.ws.songs.length;
    const wikis = Object.keys(ctx.wiki).length;
    return h(
      "section.card",
      h("h3.section-title", "本地数据"),
      h("p.hint", songs ? `手机里存着 ${songs} 首歌、${wikis} 条百科记录，以及你手动改过的分类。` : "目前没有保存任何歌单。"),
      ctx.store.mode === "memory" ? h("div.notice.notice-warn", ctx.store.warning) : null,
      h(
        "button.btn.btn-block.btn-danger-line",
        {
          type: "button",
          id: "clear-data-btn",
          onclick: async () => {
            const ok = await confirmDrawer({
              title: "清除本地数据",
              message: "会清掉这台手机上保存的歌单、分类结果、百科缓存、设置和所有平台登录凭证，清除后不能恢复。确定吗？",
              okText: "全部清除",
              danger: true,
            });
            if (!ok) return;
            importer.pause();
            await ctx.clearAllLocal();
            toast("本地数据已清除");
            render();
          },
        },
        "清除本地数据",
      ),
      h("p.muted.version", `版本 ${APP_VERSION}`),
    );
  }

  ctx.openMyPlaylists = openMyPlaylists;

  function render() {
    clear(content);
    const anyLogged = (ctx.loggedInPlatforms ? ctx.loggedInPlatforms().length : ctx.session ? 1 : 0) > 0;
    content.append(privacyCard({ compact: anyLogged }), accountSection(), relaySection(), deploySection(), dataSection());
  }

  ctx.bus.on("session", render);
  ctx.bus.on("platform", render);
  ctx.bus.on("settings", (k) => {
    if (k === "*") render();
  });
  render();
  return { refresh: render };
}
