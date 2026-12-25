// 粘贴链接导入表单：支持网易云、QQ 音乐、酷狗音乐链接混合粘贴，并自动通过中转展开 App 分享短链。
import { h } from "./dom.js";
import { PLATFORM_ORDER, platformInfo, normalizePlatform } from "../platforms.js";
import { parsePlaylistInput, SHORT_LINK_HINT } from "./link-parse.js";

export function createImportForm(ctx, { importer, allowReplace = false, defaultReplace = true, onDone } = {}) {
  let defaultPlatform = normalizePlatform(ctx.activePlatform || "netease");

  const platBar = h(
    "div.seg.seg-wide",
    { role: "group", "aria-label": "纯数字 ID 默认平台" },
    PLATFORM_ORDER.map((p) =>
      h(
        "button",
        {
          type: "button",
          dataset: { plat: p },
          class: p === defaultPlatform ? "is-on" : "",
          "aria-pressed": String(p === defaultPlatform),
          onclick: () => {
            defaultPlatform = p;
            for (const b of platBar.querySelectorAll("button")) {
              const on = b.dataset.plat === p;
              b.classList.toggle("is-on", on);
              b.setAttribute("aria-pressed", String(on));
            }
          },
        },
        platformInfo(p).short,
      ),
    ),
  );

  const input = h("textarea.field.field-area", {
    rows: "4",
    placeholder: "粘贴网易云 / QQ 音乐 / 酷狗歌单链接或分享文案（支持多平台混贴，一次可贴多个）",
    "aria-label": "歌单链接或分享文案",
    autocapitalize: "off",
    spellcheck: "false",
  });
  const notice = h("div.notice", { role: "status" });
  notice.hidden = true;
  let replaceMode = allowReplace ? Boolean(defaultReplace) : false;
  const goBtn = h(
    "button.btn.btn-primary.btn-block",
    { type: "button" },
    allowReplace ? (replaceMode ? "切换整理该链接歌单" : "合并到当前曲库") : "开始整理",
  );
  const extra = [];
  if (allowReplace) {
    const modeHint = h("p.hint.mode-hint", replaceMode ? "替换当前曲库，只整理粘贴的歌单。" : "保留当前曲库，把粘贴的歌单跨平台合并进来并自动去重。");
    const btnSwitch = h(
      "button",
      {
        type: "button",
        class: replaceMode ? "is-on" : "",
        "aria-pressed": String(replaceMode),
        onclick: () => {
          replaceMode = true;
          btnSwitch.classList.add("is-on");
          btnSwitch.setAttribute("aria-pressed", "true");
          btnMerge.classList.remove("is-on");
          btnMerge.setAttribute("aria-pressed", "false");
          modeHint.textContent = "替换当前曲库，只整理粘贴的歌单。";
          goBtn.textContent = "切换整理该链接歌单";
        },
      },
      "切换歌单（单独整理）",
    );
    const btnMerge = h(
      "button",
      {
        type: "button",
        class: !replaceMode ? "is-on" : "",
        "aria-pressed": String(!replaceMode),
        onclick: () => {
          replaceMode = false;
          btnMerge.classList.add("is-on");
          btnMerge.setAttribute("aria-pressed", "true");
          btnSwitch.classList.remove("is-on");
          btnSwitch.setAttribute("aria-pressed", "false");
          modeHint.textContent = "保留当前曲库，把粘贴的歌单跨平台合并进来并自动去重。";
          goBtn.textContent = "合并到当前曲库";
        },
      },
      "合并到当前曲库",
    );
    extra.push(h("div.mode-switch-box", h("div.seg.seg-wide", { role: "group", "aria-label": "导入方式" }, btnSwitch, btnMerge), modeHint));
  }

  const showNotice = (text, kind = "info") => {
    notice.hidden = !text;
    notice.className = `notice notice-${kind}`;
    notice.textContent = text || "";
  };

  async function submit() {
    const parsed = parsePlaylistInput(input.value, { defaultPlatform });
    const entries = [...(parsed.entries || [])];
    const unresolvedShorts = [];

    if (parsed.shortLinks && parsed.shortLinks.length) {
      goBtn.disabled = true;
      input.disabled = true;
      showNotice("正在解析分享短链接……");
      for (const sUrl of parsed.shortLinks) {
        try {
          if (typeof ctx.client.resolveLink === "function") {
            const r = await ctx.client.resolveLink(sUrl);
            if (r && r.id) {
              const plat = normalizePlatform(r.platform || defaultPlatform);
              const eid = plat === "qq" && !String(r.id).startsWith("qq:")
                ? `qq:${r.id}`
                : plat === "kugou" && !String(r.id).startsWith("kugou:")
                  ? `kugou:${r.id}`
                  : String(r.id);
              if (!entries.some((x) => x.id === eid)) entries.push({ platform: plat, id: eid });
              continue;
            }
          }
          unresolvedShorts.push(sUrl);
        } catch (_) {
          unresolvedShorts.push(sUrl);
        }
      }
      goBtn.disabled = false;
      input.disabled = false;
    }

    if (!entries.length) {
      if (unresolvedShorts.length) showNotice(SHORT_LINK_HINT, "warn");
      else if (parsed.unsupported) showNotice("这个链接不是歌单。目前只支持歌单链接，不支持专辑和单曲。", "warn");
      else showNotice("没认出歌单。支持粘贴网易云、QQ 音乐、酷狗音乐的歌单分享链接，或直接输入歌单 ID。", "warn");
      return;
    }
    goBtn.disabled = true;
    input.disabled = true;
    const hint = unresolvedShorts.length ? `另有 ${unresolvedShorts.length} 个短链接没能展开，已跳过。` : "";
    try {
      const res = await importer.addPlaylists(entries, {
        replace: replaceMode,
        defaultPlatform,
        onStep: ({ index, count, platform }) => showNotice(`正在读取${platformInfo(platform).short}歌单 ${index} / ${count}……`),
      });
      if (!res.added && !replaceMode && res.errors.length === entries.length) {
        const first = res.errors[0];
        showNotice(`${first.message}${hint ? ` ${hint}` : ""}`, "error");
        return;
      }
      if (!res.added && replaceMode && res.errors.length) {
        showNotice(`${res.errors[0].message}${hint ? ` ${hint}` : ""}`, "error");
        return;
      }
      input.value = "";
      showNotice("");
      importer.startEnrich();
      if (onDone) onDone(res);
    } catch (err) {
      showNotice((err && err.message) || "导入失败，稍后再试。", "error");
    } finally {
      goBtn.disabled = false;
      input.disabled = false;
    }
  }

  goBtn.addEventListener("click", submit);

  return h(
    "div.import-form.stack",
    ...extra,
    h("div.stack-tight", h("span.muted.tiny", "完整链接会自动识别平台；只填纯数字 ID 时按下方平台处理："), platBar),
    input,
    notice,
    goBtn,
    h("p.hint", "歌单数据只存在你的手机里。读取歌曲要经过无状态中转服务转发，中转不保存任何内容。"),
  );
}
