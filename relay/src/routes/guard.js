// 写接口保护：目标歌单必须属于当前登录用户，且不是红心歌单（specialType == 5）。
// 校验结果按“登录凭证哈希”做短时内存缓存，避免每一批都重新拉歌单列表。
// 缓存只存在于当前实例内存里，键是 MUSIC_U 的 SHA-256 前缀，不存明文凭证。

import { protectedPlaylist } from "../errors.js";

async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function createOwnerGuard({ ne, ttlSec, now, maxEntries = 500 }) {
  /** @type {Map<string,{uid:number, lists:Map<number,number>, at:number}>} */
  const entries = new Map();
  const REFRESH_MIN_MS = 10 * 1000; // 目标歌单不在缓存里时，距上次拉取至少隔这么久才允许强刷

  async function load(cookie, key) {
    const { account, playlists } = await ne.listUserPlaylists(cookie, { includeSubscribed: false });
    const lists = new Map();
    for (const p of playlists) lists.set(Number(p.id), p.specialType);
    const entry = { uid: account.user_id, lists, at: now() };
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    return entry;
  }

  async function keyOf(cookie) {
    return (await sha256Hex(cookie.MUSIC_U)).slice(0, 32);
  }

  /** 校验通过则返回，否则抛 403 PROTECTED_PLAYLIST。 */
  async function assertWritable(cookie, pid) {
    const key = await keyOf(cookie);
    let entry = entries.get(key);
    const fresh = entry && now() - entry.at < ttlSec * 1000;
    if (!fresh) entry = await load(cookie, key);
    if (!entry.lists.has(pid) && now() - entry.at >= REFRESH_MIN_MS) {
      entry = await load(cookie, key);
    }
    if (!entry.lists.has(pid)) {
      throw protectedPlaylist("只能修改你自己创建的歌单，这个歌单不属于当前账号");
    }
    if (entry.lists.get(pid) === 5) {
      throw protectedPlaylist("「我喜欢的音乐」是受保护的歌单，不能修改");
    }
  }

  /** 新建歌单成功后，把它登记进缓存，避免紧接着的写入被误判。 */
  async function noteCreated(cookie, pid) {
    const key = await keyOf(cookie);
    const entry = entries.get(key);
    if (entry) entry.lists.set(Number(pid), 0);
  }

  return { assertWritable, noteCreated, prime: async (cookie, uid, playlists) => {
    const key = await keyOf(cookie);
    const lists = new Map();
    for (const p of playlists) if (p.is_owner) lists.set(Number(p.id), p.specialType);
    entries.delete(key);
    entries.set(key, { uid, lists, at: now() });
  } };
}
