// 从粘贴的文本里找歌单 ID：支持长链接、分享文案、纯数字 ID。短链在浏览器里受跨域限制，不解析，只识别出来给提示。

const URL_RE = /https?:\/\/[^\s<>"'，。！？、）)]+/gi;
const SHORT_HOST_RE = /^(?:https?:\/\/)?163cn\.tv\//i;

function idFromUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch (_) {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (!(host === "music.163.com" || host.endsWith(".music.163.com"))) return null;
  // 形如 https://music.163.com/#/playlist?id=123，参数在 hash 里
  const candidates = [u.search, u.hash.includes("?") ? u.hash.slice(u.hash.indexOf("?")) : ""];
  const pathText = `${u.pathname}${u.hash}`;
  const isPlaylistPath = /playlist|toplist|djradio|album/.test(pathText);
  if (!/playlist|toplist/.test(pathText)) return isPlaylistPath ? { unsupported: true } : null;
  for (const q of candidates) {
    if (!q) continue;
    const id = new URLSearchParams(q).get("id");
    if (id && /^\d{3,}$/.test(id)) return { id };
  }
  const m = /\/playlist\/(\d{3,})/.exec(u.pathname);
  return m ? { id: m[1] } : null;
}

/**
 * 解析输入文本，返回 {ids, shortLinks, bareLinks, unsupported}。
 * ids 已去重并保持出现顺序。
 */
export function parsePlaylistInput(text) {
  const ids = [];
  const shortLinks = [];
  let unsupported = false;
  const push = (id) => {
    if (!ids.includes(String(id))) ids.push(String(id));
  };
  const src = String(text || "");
  const urls = src.match(URL_RE) || [];
  for (const raw of urls) {
    if (SHORT_HOST_RE.test(raw)) {
      shortLinks.push(raw);
      continue;
    }
    const hit = idFromUrl(raw);
    if (hit && hit.id) push(hit.id);
    else if (hit && hit.unsupported) unsupported = true;
  }
  // 没有协议头的写法，例如 music.163.com/playlist?id=123 或 163cn.tv/abc
  const rest = src.replace(URL_RE, " ");
  for (const m of rest.matchAll(/(?:^|[^\w.])((?:y\.)?music\.163\.com\/[^\s<>"'，。！？、）)]+)/gi)) {
    const hit = idFromUrl(`https://${m[1]}`);
    if (hit && hit.id) push(hit.id);
  }
  for (const m of rest.matchAll(/(?:^|[^\w.])(163cn\.tv\/[^\s<>"'，。！？、）)]+)/gi)) {
    shortLinks.push(`https://${m[1]}`);
  }
  // 纯数字 ID：只认单独成词的 5 到 12 位数字（避免把文案里的零碎数字当成歌单）
  const stripped = rest.replace(/(?:y\.)?music\.163\.com\/\S+/gi, " ").replace(/163cn\.tv\/\S+/gi, " ");
  for (const m of stripped.matchAll(/(?:^|[\s,，、;；])(\d{5,12})(?=$|[\s,，、;；])/g)) push(m[1]);
  return { ids, shortLinks, unsupported };
}

export const SHORT_LINK_HINT =
  "短链接（163cn.tv）受浏览器限制没法直接识别。请在网易云 App 里打开歌单，点分享，选「复制链接」，再用浏览器打开，把地址栏里 music.163.com 开头的长链接贴过来；或者直接贴歌单的数字 ID。";
