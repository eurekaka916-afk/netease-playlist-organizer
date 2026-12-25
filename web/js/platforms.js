// 多平台常量、统一曲目 ID 规范化、跨平台同名曲目指纹与纯文本导入格式生成。

export const PLATFORM_ORDER = ["netease", "qq", "kugou"];

export const PLATFORM_META = {
  netease: {
    id: "netease",
    name: "网易云音乐",
    short: "网易云",
    badge: "云",
    appName: "网易云音乐 App",
    likedLabel: "我喜欢的音乐",
    scanSteps: [
      "点下面的「生成登录二维码」",
      "点「保存二维码到相册」，或者长按二维码保存、直接截图",
      "打开网易云音乐 App，点左上角三条线，选「扫一扫」",
      "点右上角「相册」，选刚才保存的图片",
      "在 App 里点确认登录，回到这里稍等几秒",
    ],
    textImportTip: "打开网易云音乐 App → 我的 → 歌单旁「导入外部歌单」→ 文字导入，粘贴即可。",
  },
  qq: {
    id: "qq",
    name: "QQ 音乐",
    short: "QQ音乐",
    badge: "Q音",
    appName: "手机 QQ / 微信",
    likedLabel: "我喜欢",
    scanStepsQq: [
      "点下面的「生成登录二维码」",
      "点「保存二维码到相册」，或者直接截图",
      "打开手机 QQ，点右上角加号选「扫一扫」→ 相册识别刚才的图片",
      "确认授权登录 QQ 音乐，回到这里稍等几秒",
    ],
    scanStepsWx: [
      "点下面的「生成登录二维码」",
      "在电脑或另一台设备上打开页面，用微信「扫一扫」直接扫码确认",
      "（微信限制从本机相册扫登录码，单手机建议切回「QQ 扫码」）",
    ],
    textImportTip: "打开 QQ 音乐 App → 我的 → 自建歌单旁「导入外部歌单」→「文字导入」，粘贴即可自动建歌单。",
  },
  kugou: {
    id: "kugou",
    name: "酷狗音乐",
    short: "酷狗",
    badge: "酷狗",
    appName: "酷狗音乐 App",
    likedLabel: "我喜欢",
    scanSteps: [
      "点下面的「生成登录二维码」",
      "点「保存二维码到相册」，或者长按二维码保存、直接截图",
      "打开酷狗音乐 App，点右上角菜单或搜索框旁「扫一扫」",
      "从「相册」选择刚才保存的二维码并确认登录",
    ],
    textImportTip: "打开酷狗音乐 App → 我的 → 歌单旁「导入歌单」→「文字导入」，粘贴即可。",
  },
};

export function normalizePlatform(p) {
  const s = String(p || "").trim().toLowerCase();
  if (s === "qq" || s === "qqmusic") return "qq";
  if (s === "kugou" || s === "kg") return "kugou";
  return "netease";
}

export function platformInfo(p) {
  return PLATFORM_META[normalizePlatform(p)] || PLATFORM_META.netease;
}

/**
 * 规范化实体 ID：纯正整数字符串保持 Number（100% 兼容网易云既有测试与快照），
 * 带平台前缀或字母下划线的 ID（如 "qq:214920523"、"kugou:4FF6..."）保持 String。
 */
export function normalizeEntityId(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : "";
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (/^\d{1,16}$/.test(s)) {
    const n = Number(s);
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  return s;
}

export function inferPlatformFromId(id, fallback = "netease") {
  const s = String(id ?? "").trim();
  if (s.startsWith("qq:")) return "qq";
  if (s.startsWith("kugou:") || s.startsWith("collection_")) return "kugou";
  if (/^\d+$/.test(s)) return normalizePlatform(fallback);
  return normalizePlatform(fallback);
}

export function inferSongPlatform(song) {
  if (!song) return "netease";
  if (song.platform) return normalizePlatform(song.platform);
  return inferPlatformFromId(song.id, "netease");
}

const VERSION_KEEP_RE = /\b(live|remix|cover|acoustic|inst|instrumental|dj)\b|现场|伴奏|纯音乐|翻唱|粤语版|国语版|日文版|英文版/gi;

function cleanPart(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/\s*(?:feat\.?|ft\.?)\s*[^)\]-]+/gi, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
}

/**
 * 生成跨平台同名曲目去重与缓存匹配指纹：
 * 保留 Live / Remix / 伴奏 / 语种版等版本特征，避免把演唱会版和录音室版误合并。
 */
export function makeTrackFingerprint(name, artists) {
  const rawTitle = String(name || "").trim();
  if (!rawTitle) return "";
  const markers = (rawTitle.match(VERSION_KEEP_RE) || []).map((m) => m.toLowerCase()).sort().join("_");
  const strippedTitle = rawTitle.replace(/\([^)]*\)|\[[^\]]*\]|【[^】]*】/g, " ");
  const baseTitle = cleanPart(strippedTitle) || cleanPart(rawTitle);
  if (!baseTitle) return "";
  const artList = Array.isArray(artists) ? artists : String(artists || "").split(/[\/、,&]+/);
  const primaryArtist = cleanPart(artList[0] || "");
  return `${baseTitle}::${primaryArtist}::${markers}`;
}

/** 生成专供网易云/QQ音乐/酷狗 App 内「文字导入外部歌单」识别的无编号纯净行文本。 */
export function buildAppImportPlainText(groupsOrItems) {
  const lines = [];
  for (const entry of groupsOrItems || []) {
    if (!entry) continue;
    const list = Array.isArray(entry.items) ? entry.items : [entry];
    for (const it of list) {
      if (!it || !it.name) continue;
      const artists = Array.isArray(it.artists)
        ? it.artists.join(" / ")
        : it.artists || (it.artist_list || []).join(" / ") || "";
      lines.push(artists ? `${it.name} - ${artists}` : String(it.name || ""));
    }
  }
  return lines.filter(Boolean).join("\n");
}
