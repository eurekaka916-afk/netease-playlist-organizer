// 粘贴链接导入表单：首页副界面与「切换或合并歌单」抽屉共用。
import { h, toast } from "./dom.js";
import { parsePlaylistInput, SHORT_LINK_HINT } from "./link-parse.js";

/**
 * createImportForm(ctx, { importer, allowReplace, defaultReplace, onDone })
 * 返回表单根节点。
 */
export function createImportForm(ctx, { importer, allowReplace = false, defaultReplace = true, onDone } = {}) {
  const input = h("textarea.field.field-area", {
    rows: "4",
    placeholder: "粘贴歌单链接或分享文案，一次可以贴好几个",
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
    const modeHint = h("p.hint.mode-hint", replaceMode ? "替换当前曲库，只整理粘贴的歌单。" : "保留当前曲库，把粘贴的歌单合并进来去重。");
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
          modeHint.textContent = "保留当前曲库，把粘贴的歌单合并进来去重。";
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
    const parsed = parsePlaylistInput(input.value);
    if (!parsed.ids.length) {
      if (parsed.shortLinks.length) showNotice(SHORT_LINK_HINT, "warn");
      else if (parsed.unsupported) showNotice("这个链接不是歌单。目前只支持歌单链接，不支持专辑和单曲。", "warn");
      else showNotice("没认出歌单。可以粘贴 music.163.com 或 y.music.163.com 开头的歌单链接，或者直接贴歌单的数字 ID。", "warn");
      return;
    }
    goBtn.disabled = true;
    input.disabled = true;
    const hint = parsed.shortLinks.length ? `另有 ${parsed.shortLinks.length} 个短链接没法识别，已跳过。` : "";
    try {
      const res = await importer.addPlaylists(parsed.ids, {
        replace: replaceMode,
        onStep: ({ index, count }) => showNotice(`正在读取歌单 ${index} / ${count}……`),
      });
      if (!res.added && !replaceMode && res.errors.length === parsed.ids.length) {
        const first = res.errors[0];
        showNotice(`${first.message}${hint ? ` ${hint}` : ""}`, "error");
        return;
      }
      if (!res.added && replaceMode && res.errors.length) {
        showNotice(`${res.errors[0].message}${hint ? ` ${hint}` : ""}`, "error");
        return;
      }
      const errText = res.errors.length ? `有 ${res.errors.length} 个歌单没读到：${res.errors.map((e) => e.message).join("；")}。` : "";
      toast(`${replaceMode ? "已切换并载入" : "已加入"} ${res.added} 首歌。${errText}${hint}`, { kind: res.errors.length ? "warn" : "info", ms: 4500 });
      input.value = "";
      showNotice("");
      importer.startEnrich();
      if (onDone) onDone(res);
    } catch (err) {
      showNotice((err && err.message) || "导入失败了，稍后再试。", "error");
    } finally {
      goBtn.disabled = false;
      input.disabled = false;
    }
  }
  goBtn.addEventListener("click", submit);

  return h(
    "div.import-form",
    ...extra,
    input,
    notice,
    goBtn,
    h("p.hint", "歌单数据只存在你的手机里。读取歌曲要经过中转服务，中转不会保存任何内容。"),
  );
}
