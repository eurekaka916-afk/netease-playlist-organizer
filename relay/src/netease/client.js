// 网易云上游客户端：固定主机 music.163.com，统一请求头、超时、错误映射与业务码校验。
// 所有错误信息都只包含业务码，不回显上游响应体，更不含 Cookie。

import { RelayError, unauthorized, upstreamError, upstreamTimeout } from "../errors.js";
import { pickBestTrackMatch } from "../hash.js";
import { weapiEncrypt } from "./weapi.js";
import { collectSetCookies, serializeCookie, DEFAULT_COOKIES } from "./cookies.js";
import { classifyTrackPlayable, pyGet } from "./playable.js";
import { parseWikiResponse } from "./wiki.js";

const ORIGIN = "https://music.163.com";
const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Referer: "https://music.163.com/",
  Origin: "https://music.163.com",
};

/** 需要额外验证（风控）的业务码。 */
export const VERIFY_CODES = new Set([8821, -462]);

export function createNeteaseClient({ fetchImpl, sleep, timeoutMs = 15000 }) {
  /** 底层请求：返回 Response，网络/超时统一转换为 RelayError。 */
  async function send(path, { method = "GET", cookie, body, contentType, timeout = timeoutMs } = {}) {
    const headers = { ...DEFAULT_HEADERS };
    if (cookie && Object.keys(cookie).length) headers.Cookie = serializeCookie(cookie);
    if (contentType) headers["Content-Type"] = contentType;
    let res;
    try {
      res = await fetchImpl(`${ORIGIN}${path}`, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      if (e && (e.name === "TimeoutError" || e.name === "AbortError")) throw upstreamTimeout();
      throw upstreamError("连不上网易云，请检查网络后重试");
    }
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略 */
      }
      if (res.status === 403 || res.status === 460 || res.status === 429) {
        throw upstreamError("网易云拒绝了请求（可能触发风控），请过一会儿再试");
      }
      throw upstreamError(`网易云返回了异常状态（HTTP ${res.status}），请稍后再试`);
    }
    return res;
  }

  async function readJson(res) {
    try {
      return await res.json();
    } catch {
      throw upstreamError("网易云返回的内容无法识别，请稍后再试");
    }
  }

  async function getJson(path, { cookie } = {}) {
    const res = await send(path, { cookie });
    return readJson(res);
  }

  async function postFormJson(path, form, { cookie } = {}) {
    const res = await send(path, {
      method: "POST",
      cookie,
      body: new URLSearchParams(form).toString(),
      contentType: "application/x-www-form-urlencoded",
    });
    return readJson(res);
  }

  /**
   * weapi 调用。与桌面版一致：自动补 csrf_token 字段，并在已有 __csrf 时追加到 URL。
   * @returns {Promise<{data:any, setCookies:Record<string,string>}>}
   */
  async function weapi(path, payload, { cookie, timeout } = {}) {
    const csrf = (cookie && cookie.__csrf) || "";
    const body = { ...payload };
    if (!("csrf_token" in body)) body.csrf_token = csrf;
    const url = csrf ? `${path}?csrf_token=${encodeURIComponent(csrf)}` : path;
    const enc = await weapiEncrypt(body);
    const res = await send(url, {
      method: "POST",
      cookie,
      body: new URLSearchParams(enc).toString(),
      contentType: "application/x-www-form-urlencoded",
      timeout,
    });
    const setCookies = collectSetCookies(res.headers);
    const data = await readJson(res);
    return { data, setCookies };
  }

  /** 把已知的未登录/风控业务码转换成统一错误；其它码交给调用方。 */
  function throwIfAuthOrVerify(data) {
    const code = data && data.code;
    if (code === 301 || code === 401) throw unauthorized();
    if (VERIFY_CODES.has(code)) {
      throw new RelayError(
        403,
        "NEED_VERIFY",
        "网易云要求额外验证，这里无法完成，请稍后再试",
      );
    }
  }

  // ---------- 账号 ----------

  /** 返回账号信息；未登录返回 null；网络类错误向上抛。 */
  async function getAccount(cookie) {
    if (!cookie || !cookie.MUSIC_U) return null;
    const { data } = await weapi("/weapi/w/nuser/account/get", {}, { cookie });
    const profile = data && data.profile;
    const account = data && data.account;
    if (profile && account) {
      return {
        user_id: profile.userId || account.id,
        nickname: profile.nickname ?? null,
        avatar_url: profile.avatarUrl ?? null,
      };
    }
    return null;
  }

  // ---------- 歌单读取 ----------

  function mapSong(s, priv) {
    const ar = s.ar || [];
    return {
      id: s.id,
      name: s.name ?? null,
      artists: ar.filter((a) => a.name).map((a) => a.name),
      artist_ids: ar.filter((a) => a.id).map((a) => a.id),
      album: (s.al || {}).name ?? null,
      publishTime: s.publishTime ?? null,
      dt: s.dt ?? null,
      pop: s.pop ?? null,
      alia: s.alia || [],
      tns: s.tns || [],
      originCoverType: pyGet(s, "originCoverType", 0),
      fee: pyGet(s, "fee", 0),
      playable: classifyTrackPlayable(s, priv),
    };
  }

  /** 移植自 fetch_playlist_tracks。 */
  async function fetchPlaylistTracks(pid, cookie) {
    let detail = await getJson(`/api/v6/playlist/detail?id=${pid}`, { cookie });
    let code = detail.code;
    let pl = detail.playlist || {};
    let trackIds = (pl.trackIds || []).map((x) => x.id);

    if ((code !== 200 || trackIds.length === 0) && cookie && cookie.MUSIC_U) {
      const r = await weapi("/weapi/v6/playlist/detail", { id: pid, n: 1000, s: 8 }, { cookie });
      detail = r.data;
      code = detail.code;
      pl = detail.playlist || {};
      trackIds = (pl.trackIds || []).map((x) => x.id);
    }

    if (code === 404) {
      throw new RelayError(404, "PLAYLIST_NOT_FOUND", "没有找到这个歌单，请检查歌单 ID 是否正确");
    }
    if (code === 301 || code === 401) {
      throw unauthorized("这个歌单需要登录后才能读取，请先登录");
    }
    if (code !== 200) {
      throw upstreamError(`读取歌单失败（网易云返回 ${code}），请稍后再试`);
    }
    if (trackIds.length === 0) {
      throw new RelayError(
        404,
        "PLAYLIST_EMPTY",
        "这个歌单里没有歌曲，或者是私密歌单（私密歌单需要先登录）",
      );
    }

    const songs = [];
    const batchSize = 300;
    for (let i = 0; i < trackIds.length; i += batchSize) {
      const batch = trackIds.slice(i, i + batchSize);
      const bj = await postFormJson(
        "/api/v3/song/detail",
        { c: JSON.stringify(batch.map((id) => ({ id }))) },
        { cookie },
      );
      if (bj.code !== 200) {
        throw upstreamError(`读取歌曲详情失败（第 ${Math.floor(i / batchSize) + 1} 批，网易云返回 ${bj.code}）`);
      }
      const privById = new Map();
      for (const p of bj.privileges || []) {
        if (p.id !== null && p.id !== undefined) privById.set(p.id, p);
      }
      for (const s of bj.songs || []) {
        songs.push(mapSong(s, privById.get(s.id) || {}));
      }
      if (i + batchSize < trackIds.length) await sleep(250);
    }
    if (songs.length === 0) {
      throw upstreamError("歌曲详情拉取为空，请稍后重试");
    }
    return {
      playlist_id: pid,
      name: pl.name || `歌单_${pid}`,
      trackCount: pl.trackCount || songs.length,
      fetched_trackIds_count: trackIds.length,
      fetched_songs_count: songs.length,
      updated_at: Math.floor(Date.now() / 1000),
      songs,
    };
  }

  // ---------- 百科 ----------

  /** 移植自 fetch_song_wiki：免登录，不带任何 Cookie。失败抛错，由调用方转为 null。 */
  async function fetchSongWiki(songId) {
    const { data } = await weapi(
      "/weapi/song/play/about/block/page",
      { songId, csrf_token: "" },
      { cookie: null, timeout: 12000 },
    );
    if (data.code !== 200) throw new Error(`wiki code=${data.code}`);
    return parseWikiResponse(data, Math.floor(Date.now() / 1000));
  }

  // ---------- 登录 ----------

  async function qrCreate() {
    const { data } = await weapi("/weapi/login/qrcode/unikey", { type: 3 }, { cookie: { ...DEFAULT_COOKIES } });
    if (data.code !== 200 || !data.unikey) {
      throwIfAuthOrVerify(data);
      throw upstreamError("获取登录二维码失败，请稍后再试");
    }
    return data.unikey;
  }

  async function qrCheck(unikey) {
    return weapi(
      "/weapi/login/qrcode/client/login",
      { type: 3, key: unikey, noCheckToken: true },
      { cookie: { ...DEFAULT_COOKIES } },
    );
  }

  /** 访问首页，尽量拿到 __csrf（移植自 login_with_cookie，失败不影响流程）。 */
  async function fetchCsrfCookies(cookie) {
    try {
      const res = await send("/", { cookie, timeout: 10000 });
      const got = collectSetCookies(res.headers);
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略 */
      }
      return got;
    } catch {
      return {};
    }
  }

  // ---------- 歌单列表 / 写入 ----------

  /** 移植自 list_user_playlists：分页拉全。 */
  async function listUserPlaylists(cookie, { includeSubscribed = false } = {}) {
    const account = await getAccount(cookie);
    if (!account) throw unauthorized();
    const uid = account.user_id;
    const result = [];
    const seen = new Set();
    const limit = 100;
    let offset = 0;
    for (let page = 0; page < 50; page++) {
      const { data: res } = await weapi(
        "/weapi/user/playlist",
        { uid, limit, offset, includeVideo: false },
        { cookie },
      );
      if (res.code !== 200) {
        throwIfAuthOrVerify(res);
        throw upstreamError(`获取歌单列表失败（网易云返回 ${res.code}）`);
      }
      const items = res.playlist || [];
      if (items.length === 0) break;
      let fresh = 0;
      for (const pl of items) {
        if (seen.has(pl.id)) continue;
        seen.add(pl.id);
        fresh++;
        const creator = pl.creator || {};
        const isOwner = creator.userId === uid;
        if (isOwner || includeSubscribed) {
          result.push({
            id: pl.id,
            name: pl.name ?? null,
            trackCount: pyGet(pl, "trackCount", 0),
            privacy: pyGet(pl, "privacy", 0),
            specialType: pyGet(pl, "specialType", 0),
            is_owner: isOwner,
            creator_name: creator.nickname || "",
          });
        }
      }
      if (res.more === false || items.length < limit || fresh === 0) break;
      offset += items.length;
      await sleep(200);
    }
    return { account, playlists: result };
  }

  async function getPlaylistTrackIds(pid, cookie) {
    const { data: res } = await weapi("/weapi/v6/playlist/detail", { id: pid, n: 1000, s: 0 }, { cookie });
    if (res.code !== 200) {
      throwIfAuthOrVerify(res);
      if (res.code === 404) throw new RelayError(404, "PLAYLIST_NOT_FOUND", "没有找到这个歌单");
      throw upstreamError(`读取目标歌单失败（网易云返回 ${res.code}）`);
    }
    return ((res.playlist || {}).trackIds || []).map((x) => x.id);
  }

  async function createPlaylist(name, privacy, cookie) {
    const { data: res } = await weapi(
      "/weapi/playlist/create",
      { name, privacy: privacy ? "10" : "0", type: "NORMAL" },
      { cookie },
    );
    if (res.code !== 200) {
      throwIfAuthOrVerify(res);
      throw upstreamError(`创建歌单失败（网易云返回 ${res.code}）`);
    }
    const pl = res.playlist || {};
    return { id: res.id || pl.id, name: pl.name || name, privacy: !!privacy };
  }

  /** 单批加/删曲目，op 为 "add" 或 "del"，返回上游业务码。 */
  async function manipulateTracks(op, pid, trackIds, cookie) {
    const { data: res } = await weapi(
      "/weapi/playlist/manipulate/tracks",
      { op, pid, trackIds: JSON.stringify(trackIds), imme: "true" },
      { cookie, timeout: 20000 },
    );
    throwIfAuthOrVerify(res);
    return res.code;
  }

  /** 按歌名与歌手搜索单曲并评分挑选最佳匹配（优先带凭证 weapi，匿名或 50000005 风控自动回退 /api/cloudsearch/pc）。 */
  async function searchTrack({ title, artist = "", album = "" }, cookie = null) {
    const query = `${title} ${artist}`.trim();
    const reqCookie = cookie && Object.keys(cookie).length ? cookie : DEFAULT_COOKIES;
    let data = null;
    try {
      const res = await weapi(
        "/weapi/cloudsearch/get/web",
        { s: query, type: 1, limit: 10, offset: 0, total: true },
        { cookie: reqCookie },
      );
      data = res.data;
    } catch {
      data = null;
    }
    if (!data || data.code !== 200 || !Array.isArray(data.result?.songs)) {
      data = await postFormJson(
        "/api/cloudsearch/pc",
        { s: query, type: "1", limit: "10", offset: "0" },
        { cookie: reqCookie },
      );
    }
    if (!data || data.code !== 200) {
      throwIfAuthOrVerify(data);
      throw upstreamError(`搜索歌曲失败（网易云返回 ${data?.code ?? "未知"}）`);
    }
    const rawSongs = Array.isArray(data.result?.songs) ? data.result.songs : [];
    const candidates = rawSongs
      .filter((s) => s && s.id)
      .map((s) => ({
        ...mapSong(s, s.privilege || {}),
        raw_id: String(s.id),
        platform: "netease",
      }));
    const hit = pickBestTrackMatch(candidates, { title, artist, album });
    return { matched: Boolean(hit), track: hit || null };
  }

  return {
    weapi,
    getAccount,
    fetchPlaylistTracks,
    fetchSongWiki,
    qrCreate,
    qrCheck,
    fetchCsrfCookies,
    listUserPlaylists,
    getPlaylistTrackIds,
    createPlaylist,
    manipulateTracks,
    searchTrack,
    throwIfAuthOrVerify,
  };
}
