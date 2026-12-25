// 隐私说明：首次进入、登录页与「我的」页共用同一段话。
import { h } from "./dom.js";
import { openDrawer } from "./drawer.js";

export const PRIVACY_POINTS = [
  "登录凭证只保存在你这台手机的浏览器里，不会上传到别处保存。",
  "登录、读取私密歌单、写入歌单时，凭证会随请求经过「中转服务」转发给对应音乐平台（网易云 / QQ 音乐 / 酷狗）。中转只负责转发，不保存、不记录。",
  "歌单和分类结果也只存在本机。清除浏览器数据，或在「我的」里点「清除本地数据」，就都没了。",
  "不放心的话，可以自己部署一份中转，把地址填到「我的」里的中转地址。",
];

export function privacyCard({ compact = false } = {}) {
  return h(
    "section.card.card-privacy",
    h("h3.section-title", "隐私说明"),
    h("ul.bullets", PRIVACY_POINTS.slice(0, compact ? 2 : PRIVACY_POINTS.length).map((t) => h("li", t))),
  );
}

export function openPrivacyIntro(ctx) {
  const d = openDrawer({ title: "先说清楚", dismissible: false });
  d.body.append(
    h("p.drawer-text", "这是个在手机浏览器里直接用的歌单整理工具。使用前请知道："),
    h("ul.bullets", PRIVACY_POINTS.map((t) => h("li", t))),
    h("p.hint", "不登录也能用：粘贴公开歌单就能分类、筛选，结果可以复制成文本。"),
  );
  d.setFooter(
    h(
      "button.btn.btn-block.btn-primary",
      {
        type: "button",
        id: "privacy-ack-btn",
        onclick: async () => {
          await ctx.setSetting("privacyAck", true);
          d.setDismissible(true);
          d.close();
        },
      },
      "知道了",
    ),
  );
  return d;
}
