// 多平台写接口保护：目标歌单必须属于当前登录用户，且不是红心/默认收藏歌单（specialType == 5）。
// 缓存键按 `${platform}:${credentialHash}` 隔离，只存内存凭证哈希前缀与歌单元数据，不存明文凭证。

import { protectedPlaylist } from "../errors.js";

async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function credentialIdentity(platform, cookie) {
  if (platform === "qq") return `${cookie.str_musicid}:${cookie.musickey}`;
  if (platform === "kugou") return `${cookie.str_userid}:${cookie.token}`;
  return String(cookie.MUSIC_U || "");
}

function isProtectedPlaylistMeta(platform, pidKey, meta) {
  if (meta && meta.specialType === 5) return true;
  if (platform === "qq") {
    if (pidKey === "qq:dir_201" || (meta && Number(meta.dirid) === 201)) return true;
  }
  if (platform === "kugou") {
    if (pidKey === "kugou:list_1" || pidKey === "kugou:list_2") return true;
    if (meta && (meta.listid === 1 || meta.listid === 2 || meta.name === "我喜欢" || meta.name === "默认收藏")) {
      return true;
    }
  }
  return false;
}

function normalizePidKey(platform, pid) {
  if (platform === "netease") return String(Number(pid));
  const s = String(pid).trim();
  if (platform === "qq") {
    const body = s.replace(/^qq:/i, "");
    return /^dir_/i.test(body) ? `qq:${body.toLowerCase()}` : `qq:${body}`;
  }
  if (platform === "kugou") {
    const body = s.replace(/^kugou:/i, "");
    return /^\d+$/.test(body) ? `kugou:list_${body}` : `kugou:${body.toLowerCase()}`;
  }
  return s;
}

function indexOwnedPlaylist(lists, platform, p) {
  if (platform === "netease") {
    lists.set(String(Number(p.id)), { specialType: p.specialType || 0, id: Number(p.id) });
    return;
  }
  if (platform === "qq") {
    const dirid = Number(p.dirid || 0);
    const tid = Number(p.tid || 0);
    const specialType = p.specialType === 5 || p.is_liked || dirid === 201 ? 5 : 0;
    const meta = { specialType, dirid, tid, name: p.name || "" };
    if (p.id) lists.set(normalizePidKey("qq", p.id), meta);
    if (tid > 0) lists.set(`qq:${tid}`, meta);
    if (dirid > 0) lists.set(`qq:dir_${dirid}`, meta);
    return;
  }
  if (platform === "kugou") {
    const listid = Number(p.listid || String(p.id || "").replace(/^(?:kugou:)?list_/i, "") || 0);
    const isLiked =
      p.specialType === 5 ||
      p.is_liked ||
      listid === 1 ||
      listid === 2 ||
      p.name === "我喜欢" ||
      p.name === "默认收藏";
    const meta = { specialType: isLiked ? 5 : 0, listid, name: p.name || "" };
    if (listid > 0) lists.set(`kugou:list_${listid}`, meta);
    if (p.id) lists.set(normalizePidKey("kugou", p.id), meta);
  }
}

export function createOwnerGuard({ ne, qq, kg, ttlSec, now, maxEntries = 500 }) {
  /** @type {Map<string,{uid:string|number, lists:Map<string,object>, at:number}>} */
  const entries = new Map();
  const REFRESH_MIN_MS = 10 * 1000;

  async function fetchOwnedPlaylists(platform, cookie) {
    if (platform === "qq") return qq.getMyPlaylists(cookie, { includeSubscribed: false });
    if (platform === "kugou") return kg.getMyPlaylists(cookie, { includeSubscribed: false });
    return ne.listUserPlaylists(cookie, { includeSubscribed: false });
  }

  async function load(platform, cookie, key) {
    const { account, playlists } = await fetchOwnedPlaylists(platform, cookie);
    const lists = new Map();
    for (const p of playlists) {
      if (p.is_owner === false || p.subscribed === true) continue;
      indexOwnedPlaylist(lists, platform, p);
    }
    const entry = { uid: account.user_id, lists, at: now() };
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    return entry;
  }

  async function keyOf(platform, cookie) {
    const hash = (await sha256Hex(credentialIdentity(platform, cookie))).slice(0, 32);
    return `${platform}:${hash}`;
  }

  /** 校验通过则返回歌单元数据（含 dirid/tid/listid），否则抛 403 PROTECTED_PLAYLIST。 */
  async function assertWritable(cookie, pid, platform = "netease") {
    const pidKey = normalizePidKey(platform, pid);
    if (isProtectedPlaylistMeta(platform, pidKey, null)) {
      throw protectedPlaylist("「我喜欢的音乐」或默认收藏是受保护的歌单，不能修改");
    }
    const key = await keyOf(platform, cookie);
    let entry = entries.get(key);
    const fresh = entry && now() - entry.at < ttlSec * 1000;
    if (!fresh) entry = await load(platform, cookie, key);
    if (!entry.lists.has(pidKey) && now() - entry.at >= REFRESH_MIN_MS) {
      entry = await load(platform, cookie, key);
    }
    const meta = entry.lists.get(pidKey);
    if (!meta) {
      throw protectedPlaylist("只能修改你自己创建的歌单，这个歌单不属于当前账号");
    }
    if (isProtectedPlaylistMeta(platform, pidKey, meta)) {
      throw protectedPlaylist("「我喜欢的音乐」是受保护的歌单，不能修改");
    }
    return meta;
  }

  /** 新建歌单成功后立即登记进缓存，避免紧接着的写入被误判。 */
  async function noteCreated(cookie, createdOrPid, platform = "netease") {
    const key = await keyOf(platform, cookie);
    const entry = entries.get(key);
    if (!entry) return;
    if (typeof createdOrPid === "object" && createdOrPid !== null) {
      indexOwnedPlaylist(entry.lists, platform, { ...createdOrPid, specialType: 0, is_liked: false, is_owner: true });
    } else {
      indexOwnedPlaylist(entry.lists, platform, { id: createdOrPid, specialType: 0, is_liked: false, is_owner: true });
    }
  }

  async function prime(cookie, uid, playlists, platform = "netease") {
    const key = await keyOf(platform, cookie);
    const lists = new Map();
    for (const p of playlists) {
      if (p.is_owner === false || p.subscribed === true) continue;
      indexOwnedPlaylist(lists, platform, p);
    }
    entries.delete(key);
    entries.set(key, { uid, lists, at: now() });
  }

  return { assertWritable, noteCreated, prime };
}
