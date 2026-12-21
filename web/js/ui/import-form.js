// 粘贴链接导入表单：首页大卡片与「添加歌单」抽屉共用。
import { h, toast } from "./dom.js";
import { parsePlaylistInput, SHORT_LINK_HINT } from "./link-parse.js";

/**
 * createImportForm(ctx, { importer, allowReplace, onDone })
 * 返回表单根节点。
 */
export function createImportForm(ctx, { importer, allowReplace = false, onDone } = {}) {
  const input = h("textarea.field.field-area", {
    rows: "4",
    placeholder: "粘贴歌单链接或分享文案，一次可以贴好几个",
    "aria-label": "歌单链接或分享文案",
    autocapitalize: "off",
    spellcheck: "false",
  });
  const notice = h("div.notice", { role: "status" });
  notice.hidden = true;
  const goBtn = h("button.btn.btn-primary.btn-block", { type: "button" }, "开始整理");
  let replaceBox = null;
  const extra = [];
  if (allowReplace) {
    replaceBox = h("input", { type: "checkbox", id: "import-replace" });
    extra.push(
      h(
        "label.check-row",
        { for: "import-replace" },
        replaceBox,
        h("span", "清掉现有的，重新开始（不勾选就是合并进来）"),
      ),
    );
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
        replace: replaceBox ? replaceBox.checked : false,
        onStep: ({ index, count }) => showNotice(`正在读取歌单 ${index} / ${count}……`),
      });
      if (!res.added && res.errors.length === parsed.ids.length) {
        const first = res.errors[0];
        showNotice(`${first.message}${hint ? ` ${hint}` : ""}`, "error");
        return;
      }
      const errText = res.errors.length ? `有 ${res.errors.length} 个歌单没读到：${res.errors.map((e) => e.message).join("；")}。` : "";
      toast(`已加入 ${res.added} 首歌。${errText}${hint}`, { kind: res.errors.length ? "warn" : "info", ms: 4500 });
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
    input,
    ...extra,
    notice,
    goBtn,
    h("p.hint", "歌单数据只存在你的手机里。读取歌曲要经过中转服务，中转不会保存任何内容。"),
  );
}
