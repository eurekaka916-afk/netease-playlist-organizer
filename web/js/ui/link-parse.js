// 从粘贴的文本里识别多平台歌单：支持网易云、QQ 音乐、酷狗音乐的长链接、短链、分享文案、酷狗 collection_id 与纯数字 ID。
import { normalizePlatform } from "../platforms.js";

const URL_RE = /https?:\/\/[^\s<>"'，。！？、）)]+/gi;
const SHORT_HOST_RE = /^(?:https?:\/\/)?(?:163cn\.tv|(?:c|c6)\.y\.qq\.com\/base\/fcgi-bin\/u|t1\.kugou\.com|t\.service\.kugou\.com)\//i;

function parseNeteaseUrl(u) {
  const candidates = [u.search, u.hash.includes("?") ? u.hash.slice(u.hash.indexOf("?")) : ""];
  const pathText = `${u.pathname}${u.hash}`;
  const isKnownPath = /playlist|toplist|djradio|album|song\b/.test(pathText);
  if (!/playlist|toplist/.test(pathText)) return isKnownPath ? { unsupported: true } : null;
  for (const q of candidates) {
    if (!q) continue;
    const id = new URLSearchParams(q).get("id");
    if (id && /^\d{3,}$/.test(id)) return { platform: "netease", id };
  }
  const m = /\/(?:playlist|toplist)\/(\d{3,})/.exec(pathText);
  return m ? { platform: "netease", id: m[1] } : null;
}

function parseQqUrl(u) {
  const pathText = `${u.pathname}${u.hash}`;
  if (/\/base\/fcgi-bin\/u\b/i.test(u.pathname)) {
    return { shortLink: u.href, platform: "qq" };
  }
  if (/songDetail|albumDetail|mv\b/i.test(pathText) && !/playlist|taoge|gedan/i.test(pathText)) {
    return { unsupported: true };
  }
  const mPath = /\/(?:playlist|taoge)\/(\d{5,})/i.exec(pathText);
  if (mPath) return { platform: "qq", id: `qq:${mPath[1]}` };
  const candidates = [u.search, u.hash.includes("?") ? u.hash.slice(u.hash.indexOf("?")) : ""];
  for (const q of candidates) {
    if (!q) continue;
    const sp = new URLSearchParams(q);
    const id = sp.get("id") || sp.get("disstid") || sp.get("tid");
    if (id && /^\d{5,}$/.test(id)) return { platform: "qq", id: `qq:${id}` };
  }
  return null;
}

function parseKugouUrl(u) {
  const host = u.hostname.toLowerCase();
  if (host === "t1.kugou.com" || host === "t.service.kugou.com") {
    return { shortLink: u.href, platform: "kugou" };
  }
  const full = `${u.pathname}${u.search}${u.hash}`;
  const mGid = /(collection_\d+_\d+_\d+_\d+)/i.exec(full);
  if (mGid) return { platform: "kugou", id: `kugou:${mGid[1]}` };

  const candidates = [u.search, u.hash.includes("?") ? u.hash.slice(u.hash.indexOf("?")) : ""];
  for (const q of candidates) {
    if (!q) continue;
    const sp = new URLSearchParams(q);
    const gid = sp.get("global_specialid") || sp.get("global_collection_id") || sp.get("gid");
    if (gid && /^(?:collection_|gcid_)/i.test(gid)) return { platform: "kugou", id: `kugou:${gid}` };
    const spid = sp.get("specialid") || sp.get("listid");
    if (spid && /^\d{4,}$/.test(spid)) return { platform: "kugou", id: `kugou:sp_${spid}` };
  }
  const mSpecial = /\/(?:special\/single|plist\/list|songlist)\/(\d{4,})/i.exec(u.pathname);
  if (mSpecial) return { platform: "kugou", id: `kugou:sp_${mSpecial[1]}` };
  if (/\/song\b/i.test(u.pathname)) return { unsupported: true };
  return null;
}

export function entryFromUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch (_) {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === "163cn.tv") return { shortLink: u.href, platform: "netease" };
  if (host === "music.163.com" || host.endsWith(".music.163.com")) return parseNeteaseUrl(u);
  if (host === "y.qq.com" || host.endsWith(".y.qq.com")) return parseQqUrl(u);
  if (host === "kugou.com" || host.endsWith(".kugou.com") || host.endsWith(".kugou.cn")) return parseKugouUrl(u);
  return null;
}

/**
 * 解析输入文本，返回 {ids, entries, shortLinks, unsupported}。
 * - ids：保持向下兼容（网易云为纯数字字符串，QQ 为 "qq:..."，酷狗为 "kugou:..."）
 * - entries：[{ platform, id }]
 * - shortLinks：需通过中转 /v1/resolve 展开的短链 URL 数组
 */
export function parsePlaylistInput(text, { defaultPlatform = "netease" } = {}) {
  const defPlat = normalizePlatform(defaultPlatform);
  const ids = [];
  const entries = [];
  const shortLinks = [];
  let unsupported = false;

  const pushEntry = (platform, rawId) => {
    const plat = normalizePlatform(platform);
    let id = String(rawId || "").trim();
    if (!id) return;
    if (plat === "qq" && !id.startsWith("qq:")) id = `qq:${id}`;
    if (plat === "kugou" && !id.startsWith("kugou:")) {
      id = /^collection_/i.test(id) ? `kugou:${id}` : `kugou:sp_${id}`;
    }
    if (!ids.includes(id)) {
      ids.push(id);
      entries.push({ platform: plat, id });
    }
  };
  const pushShort = (url) => {
    const s = String(url || "").trim();
    if (s && !shortLinks.includes(s)) shortLinks.push(s);
  };

  const src = String(text || "");
  const urls = src.match(URL_RE) || [];
  for (const raw of urls) {
    if (SHORT_HOST_RE.test(raw)) {
      pushShort(raw);
      continue;
    }
    const hit = entryFromUrl(raw);
    if (hit && hit.shortLink) pushShort(hit.shortLink);
    else if (hit && hit.id) pushEntry(hit.platform, hit.id);
    else if (hit && hit.unsupported) unsupported = true;
  }

  const rest = src.replace(URL_RE, " ");
  // 无协议头链接
  for (const m of rest.matchAll(/(?:^|[^\w.])((?:(?:y\.)?music\.163\.com|(?:i\.|c6?\.|www\.)?y\.qq\.com|(?:www\.|m\.|t1\.)?kugou\.com)\/[^\s<>"'，。！？、）)]+)/gi)) {
    const full = `https://${m[1]}`;
    if (SHORT_HOST_RE.test(full)) pushShort(full);
    else {
      const hit = entryFromUrl(full);
      if (hit && hit.shortLink) pushShort(hit.shortLink);
      else if (hit && hit.id) pushEntry(hit.platform, hit.id);
    }
  }
  for (const m of rest.matchAll(/(?:^|[^\w.])(163cn\.tv\/[^\s<>"'，。！？、）)]+)/gi)) {
    pushShort(`https://${m[1]}`);
  }
  // 显式前缀 ID（如 qq:7891591354、kugou:collection_3_... 或裸 collection_...）
  for (const m of rest.matchAll(/(?:^|[\s,，、;；])(qq:(?:dir_)?\d{3,16}|kugou:[A-Za-z0-9_]+|collection_\d+_\d+_\d+_\d+)(?=$|[\s,，、;；])/gi)) {
    const tok = m[1];
    if (/^qq:/i.test(tok)) pushEntry("qq", tok.replace(/^qq:/i, "qq:"));
    else if (/^kugou:/i.test(tok)) pushEntry("kugou", tok.replace(/^kugou:/i, "kugou:"));
    else pushEntry("kugou", `kugou:${tok}`);
  }

  // 纯数字 ID：按当前选择的默认平台归属（5 到 14 位数字）
  const stripped = rest
    .replace(/(?:(?:y\.)?music\.163\.com|(?:i\.|c6?\.|www\.)?y\.qq\.com|(?:www\.|m\.|t1\.)?kugou\.com)\/\S+/gi, " ")
    .replace(/163cn\.tv\/\S+/gi, " ")
    .replace(/\b(?:qq|kugou):[A-Za-z0-9_]+/gi, " ")
    .replace(/\bcollection_\d+_\d+_\d+_\d+\b/gi, " ");
  for (const m of stripped.matchAll(/(?:^|[\s,，、;；])(\d{5,14})(?=$|[\s,，、;；])/g)) {
    pushEntry(defPlat, m[1]);
  }
  return { ids, entries, shortLinks, unsupported };
}

export const SHORT_LINK_HINT =
  "短链接暂时没法直接展开。请确认网络畅通（关闭 VPN / 梯子），或在浏览器里打开分享链接后把地址栏里的长链接贴过来。";
