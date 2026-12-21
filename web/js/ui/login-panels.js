// 登录面板：只保留二维码登录。
// 手机上没法用同一台手机扫自己的屏幕，所以做成「把二维码存进相册，再去网易云 App 里从相册扫」。
import { h, clear, toast, sleep } from "./dom.js";

const QR_FILE_NAME = "网易云登录二维码.png";

/** 把二维码 SVG 转成 PNG 数据地址：手机上长按图片、分享到相册都需要真正的位图。转换失败就退回 SVG。 */
function svgToPng(svgText, size = 720) {
  const sized = /<svg[^>]*\swidth=/.test(svgText) ? svgText : svgText.replace("<svg ", `<svg width="${size}" height="${size}" `);
  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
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
        resolve({ url: svgUrl, isPng: false });
      }
    };
    img.onerror = () => resolve({ url: svgUrl, isPng: false });
    img.src = svgUrl;
  });
}

/** 优先调起系统分享面板（里面有「存储图像」），不支持就走下载。 */
async function savePng(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  const file = new File([blob], QR_FILE_NAME, { type: "image/png" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }
  const a = h("a", { href: URL.createObjectURL(blob), download: QR_FILE_NAME });
  document.body.append(a);
  a.click();
  a.remove();
  toast("如果没有保存下来，请长按二维码选「保存图片」，或者直接截图。", { ms: 5000 });
}

export function createLoginPanels(ctx, { onLoggedIn }) {
  let qrToken = 0;
  const root = h("div.login");

  function stopQr() {
    qrToken += 1;
  }

  async function finishLogin(res) {
    stopQr();
    await ctx.setSession({ cookie: res.cookie, account: res.account, savedAt: Date.now() });
    toast(`登录成功，欢迎 ${res.account && res.account.nickname ? res.account.nickname : ""}`);
    onLoggedIn();
  }

  function notice(slot, text, kind = "error") {
    slot.hidden = !text;
    slot.className = `notice notice-${kind}`;
    slot.textContent = text || "";
  }

  function render() {
    stopQr();
    clear(root);
    const msg = h("div.notice", { role: "status" });
    msg.hidden = true;
    const imgBox = h("div.qr-box");
    imgBox.hidden = true;
    const saveSlot = h("div.qr-actions");
    saveSlot.hidden = true;
    const btn = h("button.btn.btn-primary.btn-block", { type: "button", id: "qr-create-btn" }, "生成登录二维码");

    async function poll(unikey, myToken) {
      const started = Date.now();
      while (myToken === qrToken && Date.now() - started < 180000) {
        await sleep(2000);
        if (myToken !== qrToken) return;
        try {
          const r = await ctx.client.qrCheck(unikey);
          if (myToken !== qrToken) return;
          if (r.code === 803) return finishLogin(r);
          if (r.code === 800) {
            btn.textContent = "重新生成二维码";
            return notice(msg, "二维码过期了，点上面的按钮重新生成一个。", "warn");
          }
          if (r.code === 8821) return notice(msg, "网易云要求额外验证，暂时登录不了，过一会儿或者换个网络再试。", "warn");
          notice(msg, r.code === 802 ? "已扫码，请在网易云 App 里点确认登录。" : "等待扫码……存好图片的话，去 App 里扫一扫相册。", "info");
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
      btn.disabled = true;
      notice(msg, "正在生成……", "info");
      try {
        const qr = await ctx.client.qrCreate();
        if (myToken !== qrToken) return;
        const png = await svgToPng(qr.qr_svg);
        clear(imgBox);
        imgBox.hidden = false;
        imgBox.append(h("img", { src: png.url, alt: "登录二维码，请长按保存后用网易云音乐扫一扫相册识别", width: "220", height: "220" }));
        clear(saveSlot);
        if (png.isPng) {
          saveSlot.hidden = false;
          saveSlot.append(h("button.btn.btn-block", { type: "button", id: "qr-save-btn", onclick: () => savePng(png.url).catch(() => toast("没能保存，请长按二维码保存，或直接截图。", { kind: "warn" })) }, "保存二维码到相册"));
        }
        btn.textContent = "重新生成二维码";
        notice(msg, "二维码好了。先保存到相册（或截图），再去网易云 App 里扫。", "info");
        poll(qr.unikey, myToken);
      } catch (err) {
        notice(msg, err.message);
      } finally {
        btn.disabled = false;
      }
    });

    root.append(
      h(
        "div.panel-stack",
        h(
          "ol.steps",
          h("li", "点下面的「生成登录二维码」"),
          h("li", "点「保存二维码到相册」，或者长按二维码保存、直接截图"),
          h("li", "打开网易云音乐 App，点左上角三条线，选「扫一扫」"),
          h("li", "点右上角「相册」，选刚才保存的图片"),
          h("li", "在 App 里点确认登录，回到这里稍等几秒"),
        ),
        h("p.hint", "如果你是在电脑上打开这个页面，直接用手机里的网易云 App 扫屏幕上的二维码就行。"),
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
