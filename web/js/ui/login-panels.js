// 多平台二维码登录面板：支持网易云、QQ 音乐（QQ / 微信扫码）、酷狗音乐。
import { h, clear, toast, sleep } from "./dom.js";
import { PLATFORM_ORDER, platformInfo, normalizePlatform } from "../platforms.js";

/** 把 SVG 或任意二维码 dataURL 统一转成 720px PNG 位图，方便手机长按或调用系统分享存相册。 */
function toSaveablePng(qr, size = 720) {
  let srcUrl = "";
  if (qr && qr.qr_image) {
    srcUrl = qr.qr_image;
  } else if (qr && qr.qr_svg) {
    const svgText = qr.qr_svg;
    const sized = /<svg[^>]*\swidth=/.test(svgText) ? svgText : svgText.replace("<svg ", `<svg width="${size}" height="${size}" `);
    srcUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
  }
  if (!srcUrl) return Promise.resolve({ url: "", isPng: false });
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const g = canvas.getContext("2d");
        g.fillStyle = "#fff";
        g.fillRect(0, 0, size, size);
        g.imageSmoothingEnabled = false;
        g.drawImage(img, 0, 0, size, size);
        resolve({ url: canvas.toDataURL("image/png"), isPng: true });
      } catch (_) {
        resolve({ url: srcUrl, isPng: srcUrl.startsWith("data:image/png") });
      }
    };
    img.onerror = () => resolve({ url: srcUrl, isPng: srcUrl.startsWith("data:image/png") });
    img.src = srcUrl;
  });
}

async function savePng(dataUrl, fileName) {
  const blob = await (await fetch(dataUrl)).blob();
  const file = new File([blob], fileName, { type: "image/png" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }
  const a = h("a", { href: URL.createObjectURL(blob), download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  toast("如果没有保存下来，请长按二维码选「保存图片」，或者直接截图。", { ms: 5000 });
}

export function createLoginPanels(ctx, { initialPlatform, onLoggedIn } = {}) {
  let qrToken = 0;
  let platform = normalizePlatform(initialPlatform || ctx.activePlatform || "netease");
  let qqQrType = "qq"; // "qq" | "wx"
  const root = h("div.login");

  function stopQr() {
    qrToken += 1;
  }

  async function finishLogin(plat, res) {
    stopQr();
    await ctx.setPlatformSession(plat, {
      cookie: res.cookie,
      account: { ...(res.account || {}), platform: plat },
      savedAt: Date.now(),
    });
    const nick = res.account && res.account.nickname ? res.account.nickname : "";
    toast(`${platformInfo(plat).short}登录成功${nick ? `，欢迎 ${nick}` : ""}`);
    if (onLoggedIn) onLoggedIn(plat);
  }

  function notice(slot, text, kind = "error") {
    slot.hidden = !text;
    slot.className = `notice notice-${kind}`;
    slot.textContent = text || "";
  }

  function render() {
    stopQr();
    clear(root);
    const info = platformInfo(platform);
    const existingSess = ctx.getSession ? ctx.getSession(platform) : null;

    const platTabs = h(
      "div.seg.seg-wide",
      { role: "tablist", "aria-label": "选择音乐平台" },
      PLATFORM_ORDER.map((p) => {
        const pInfo = platformInfo(p);
        const logged = Boolean(ctx.getSession && ctx.getSession(p));
        return h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(p === platform),
            class: p === platform ? "is-on" : "",
            onclick: () => {
              if (platform === p) return;
              platform = p;
              render();
            },
          },
          logged ? `${pInfo.short} · 已登` : pInfo.short,
        );
      }),
    );

    const qqSubSwitch =
      platform === "qq"
        ? h(
            "div.seg.seg-wide",
            { role: "group", "aria-label": "QQ音乐扫码方式" },
            h(
              "button",
              {
                type: "button",
                class: qqQrType === "qq" ? "is-on" : "",
                onclick: () => {
                  qqQrType = "qq";
                  render();
                },
              },
              "QQ 扫码（手机推荐）",
            ),
            h(
              "button",
              {
                type: "button",
                class: qqQrType === "wx" ? "is-on" : "",
                onclick: () => {
                  qqQrType = "wx";
                  render();
                },
              },
              "微信扫码（需另一台设备）",
            ),
          )
        : null;

    const stepsList =
      platform === "qq"
        ? qqQrType === "wx"
          ? info.scanStepsWx
          : info.scanStepsQq
        : info.scanSteps;

    const msg = h("div.notice", { role: "status" });
    msg.hidden = true;
    const imgBox = h("div.qr-box");
    imgBox.hidden = true;
    const saveSlot = h("div.qr-actions");
    saveSlot.hidden = true;
    const btn = h(
      "button.btn.btn-primary.btn-block",
      { type: "button", id: "qr-create-btn" },
      existingSess ? `重新扫码切换${info.short}账号` : `生成${info.short}登录二维码`,
    );

    const reqOpts = platform !== "netease" ? { platform } : {};

    async function poll(unikey, myToken, myPlat) {
      const started = Date.now();
      while (myToken === qrToken && Date.now() - started < 180000) {
        await sleep(2000);
        if (myToken !== qrToken) return;
        try {
          const r = await ctx.client.qrCheck(unikey, myPlat !== "netease" ? { platform: myPlat } : undefined);
          if (myToken !== qrToken) return;
          if (r.code === 803) return finishLogin(myPlat, r);
          if (r.code === 800) {
            btn.textContent = "重新生成二维码";
            return notice(msg, "二维码过期了，点上面的按钮重新生成一个。", "warn");
          }
          if (r.code === 8821) {
            return notice(msg, `${platformInfo(myPlat).short}要求额外安全验证，过一会儿或换个网络再试。`, "warn");
          }
          notice(
            msg,
            r.code === 802
              ? `已扫码，请在${platformInfo(myPlat).appName}里点确认登录。`
              : `等待扫码……存好图片后，去${platformInfo(myPlat).appName}里扫一扫识别。`,
            "info",
          );
        } catch (err) {
          if (myToken !== qrToken) return;
          notice(msg, `${err.message}（还会继续尝试）`, "warn");
        }
      }
      if (myToken === qrToken) notice(msg, "等得有点久了，点上面的按钮重新生成二维码。", "warn");
    }

    btn.addEventListener("click", async () => {
      stopQr();
      const myToken = qrToken;
      const myPlat = platform;
      btn.disabled = true;
      notice(msg, "正在生成……", "info");
      try {
        const qr = await ctx.client.qrCreate({
          ...reqOpts,
          ...(myPlat === "qq" ? { qrType: qqQrType } : {}),
        });
        if (myToken !== qrToken) return;
        const png = await toSaveablePng(qr);
        if (!png.url) throw new Error("未拿到有效的二维码图片，请稍后重试。");
        clear(imgBox);
        imgBox.hidden = false;
        imgBox.append(
          h("img", {
            src: png.url,
            alt: `${info.short}登录二维码，请长按保存后用${info.appName}扫一扫识别`,
            width: "220",
            height: "220",
          }),
        );
        clear(saveSlot);
        if (png.isPng) {
          saveSlot.hidden = false;
          const fileName = `${info.short}登录二维码.png`;
          saveSlot.append(
            h(
              "button.btn.btn-block",
              {
                type: "button",
                id: "qr-save-btn",
                onclick: () => savePng(png.url, fileName).catch(() => toast("没能保存，请长按二维码保存，或直接截图。", { kind: "warn" })),
              },
              "保存二维码到相册",
            ),
          );
        }
        btn.textContent = "重新生成二维码";
        notice(msg, `二维码好了。先保存到相册（或截图），再去${info.appName}里扫。`, "info");
        poll(qr.unikey, myToken, myPlat);
      } catch (err) {
        notice(msg, err.message);
      } finally {
        btn.disabled = false;
      }
    });

    const alreadyBar =
      existingSess && existingSess.account
        ? h(
            "div.notice.notice-ok",
            `当前已登录${info.short}账号：${existingSess.account.nickname || existingSess.account.user_id || "已连接"}。`,
          )
        : null;

    root.append(
      h(
        "div.panel-stack",
        platTabs,
        alreadyBar,
        qqSubSwitch,
        h("ol.steps", stepsList.map((s) => h("li", s))),
        h("p.hint", `如果你是在电脑上打开这个页面，直接用手机里的${info.appName}扫屏幕上的二维码就行。`),
        btn,
        imgBox,
        saveSlot,
        msg,
      ),
    );
  }

  render();
  return { el: root, stop: stopQr, rerender: render };
}
