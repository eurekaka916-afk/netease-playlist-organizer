// 酷狗音乐上游客户端：所有 API 请求统一经 https://gateway.kugou.com 并通过 x-router 路由。

import { RelayError, badRequest, unauthorized, upstreamError, upstreamTimeout } from "../errors.js";
import { parsePublishDateMs, pickBestTrackMatch, stripHtmlTags } from "../hash.js";
import {
  KG_APPID,
  KG_CLIENTVER,
  KG_QR_APPID,
  KG_SRCAPPID,
  kugouRsaEncrypt,
  md5Hex,
  parseKugouCookie,
  serializeKugouCookie,
  signatureAndroidParams,
  signatureWebParams,
} from "./crypto.js";

const GATEWAY_ORIGIN = "https://gateway.kugou.com";
const LOGIN_USER_ORIGIN = "https://login-user.kugou.com";
const UA_WEB =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const UA_ANDROID = "Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi";

const AUTH_ERR_CODES = new Set([20017, 20018, 20019, 20020, 30001, 401]);
const OST_HINT_RE = /(?:电影|电视剧|网剧|动画|动漫|游戏|纪录片|综艺|主题曲|片头曲|片尾曲|插曲|推广曲|OST)/i;

function splitKugouFilename(rawName) {
  const cleaned = stripHtmlTags(rawName || "").replace(/\.(?:mp3|flac|ape|wav|ogg|m4a)$/i, "").trim();
  const sep = cleaned.indexOf(" - ");
  if (sep > 0) {
    return {
      artistText: cleaned.slice(0, sep).trim(),
      songTitle: cleaned.slice(sep + 3).trim() || cleaned,
    };
  }
  return { artistText: "", songTitle: cleaned };
}

function splitArtistString(text) {
  const s = stripHtmlTags(text || "").trim();
  if (!s) return [];
  return s
    .split(/\s*[/、,&]\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function classifyKgPlayable(t) {
  const priv = Number(t.privilege ?? t.Privilege ?? 0);
  const payType = Number(t.pay_type ?? t.PayType ?? 0);
  const failProcess = Number(t.fail_process ?? 0);
  if (priv === 5 || failProcess === 4) return "unavailable";
  if (payType === 3 || payType === 2 || priv === 10 || priv === 8) return "vip";
  return "ok";
}

function extractKgNativeWiki(t) {
  const ost = [];
  const remark = stripHtmlTags(t.remark || t.Auxiliary || "");
  if (remark && OST_HINT_RE.test(remark)) ost.push(remark);
  return { genres: [], tags: [], language: "", bpm: null, ost, empty: ost.length === 0 };
}

function mapKugouSong(t) {
  const hash = String(t.hash || t.FileHash || t.audio_info?.hash || "").trim().toUpperCase();
  const hasExplicitSongName = typeof t.SongName === "string" && t.SongName.trim() !== "";
  const parsedName = splitKugouFilename(t.name || t.filename || "");
  const name = hasExplicitSongName ? stripHtmlTags(t.SongName) : parsedName.songTitle;

  let artists = [];
  if (Array.isArray(t.singerinfo) && t.singerinfo.length > 0) {
    artists = t.singerinfo.map((a) => stripHtmlTags(a.name || a.author_name || "")).filter(Boolean);
  } else if (Array.isArray(t.Singers) && t.Singers.length > 0) {
    artists = t.Singers.map((a) => stripHtmlTags(a.name || "")).filter(Boolean);
  } else if (t.SingerName || t.singername || t.author_name) {
    artists = splitArtistString(t.SingerName || t.singername || t.author_name);
  } else if (parsedName.artistText) {
    artists = splitArtistString(parsedName.artistText);
  }

  const albumObj = t.albuminfo && typeof t.albuminfo === "object" ? t.albuminfo : null;
  const album = stripHtmlTags((albumObj && albumObj.name) || t.album_name || t.AlbumName || "");
  const kgAlbumId = String(t.album_id ?? (albumObj && albumObj.id) ?? t.AlbumID ?? "");
  const kgMixsongid = Number(t.mixsongid ?? t.album_audio_id ?? t.MixSongID ?? 0);
  const kgFileid = Number(t.fileid ?? 0);

  let dt = null;
  if (typeof t.timelen === "number" && t.timelen > 0) {
    dt = t.timelen < 2000 ? t.timelen * 1000 : t.timelen;
  } else if (typeof t.Duration === "number" && t.Duration > 0) {
    dt = t.Duration * 1000;
  } else if (typeof t.duration === "number" && t.duration > 0) {
    dt = t.duration * 1000;
  }

  const publishTime = parsePublishDateMs(t.publish_date || t.PublishDate || "");

  return {
    id: `kugou:${hash}`,
    raw_id: hash,
    kg_album_id: kgAlbumId,
    kg_mixsongid: kgMixsongid,
    kg_fileid: kgFileid,
    platform: "kugou",
    name,
    artists,
    album,
    publishTime,
    dt,
    playable: classifyKgPlayable(t),
    native_wiki: extractKgNativeWiki(t),
  };
}

export function createKugouClient({
  fetchImpl,
  sleep = async () => {},
  now = () => Date.now(),
  random = Math.random,
  timeoutMs = 15000,
}) {
  const defaultMid = md5Hex(`npo-kg-${now()}-${random()}`);

  function resolveMid(cookie) {
    if (cookie && cookie.mid) return cookie.mid;
    if (cookie && cookie.str_userid) return md5Hex(`npo-kg-uid-${cookie.str_userid}`);
    return defaultMid;
  }

  async function sendRaw(url, { method = "GET", headers = {}, body, timeout = timeoutMs } = {}) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      if (e && (e.name === "TimeoutError" || e.name === "AbortError")) {
        throw upstreamTimeout("酷狗音乐响应超时，请稍后再试");
      }
      throw upstreamError("连不上酷狗音乐，请检查网络后重试");
    }
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略 */
      }
      if (res.status === 403 || res.status === 429) {
        throw upstreamError("酷狗音乐拒绝了请求（可能触发风控），请稍后再试");
      }
      throw upstreamError(`酷狗音乐返回了异常状态（HTTP ${res.status}），请稍后再试`);
    }
    return res;
  }

  async function readJson(res) {
    try {
      return await res.json();
    } catch {
      throw upstreamError("酷狗音乐返回的内容无法识别，请稍后再试");
    }
  }

  async function gatewayRequest(
    path,
    { method = "GET", params = {}, data = null, xRouter = "", sigMode = "android", cookie = null, timeout = timeoutMs } = {},
  ) {
    const ct = Math.floor(now() / 1000);
    const mid = resolveMid(cookie);
    const dfid = (cookie && cookie.dfid) || "-";

    const mergedParams = {
      dfid,
      mid,
      uuid: "-",
      appid: KG_APPID,
      clientver: KG_CLIENTVER,
      clienttime: ct,
    };
    if (cookie && cookie.token) mergedParams.token = cookie.token;
    if (cookie && cookie.userid) mergedParams.userid = cookie.userid;
    Object.assign(mergedParams, params);

    const bodyStr = data !== null && data !== undefined ? JSON.stringify(data) : "";
    mergedParams.signature =
      sigMode === "web"
        ? signatureWebParams(mergedParams, bodyStr)
        : signatureAndroidParams(mergedParams, bodyStr);

    const headers = {
      "User-Agent": sigMode === "web" ? UA_WEB : UA_ANDROID,
      dfid,
      mid,
      clienttime: String(mergedParams.clienttime),
      "kg-rc": "1",
      "kg-thash": "5d816a0",
      "kg-rec": "1",
      "kg-rf": "B9EDA08A64250DEFFBCADDEE00F8F25F",
    };
    if (xRouter) headers["x-router"] = xRouter;
    if (bodyStr) headers["Content-Type"] = "application/json;charset=utf-8";

    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(mergedParams)) {
      if (v !== undefined && v !== null) sp.set(k, String(v));
    }

    const res = await sendRaw(`${GATEWAY_ORIGIN}${path}?${sp.toString()}`, {
      method,
      headers,
      body: bodyStr || undefined,
      timeout,
    });
    const json = await readJson(res);
    const errCode = Number(json?.error_code ?? json?.errcode ?? 0);
    if (AUTH_ERR_CODES.has(errCode)) {
      throw unauthorized("酷狗音乐登录已失效，请重新登录");
    }
    return json;
  }

  // ---------- 扫码与 Cookie 登录 ----------

  async function loginQrRequest(path, params) {
    const ct = Math.floor(now() / 1000);
    const mid = resolveMid(null);
    const mergedParams = {
      dfid: "-",
      mid,
      uuid: "-",
      appid: KG_APPID,
      clientver: KG_CLIENTVER,
      clienttime: ct,
      ...params,
    };
    mergedParams.signature = signatureWebParams(mergedParams, "");
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(mergedParams)) {
      if (v !== undefined && v !== null) sp.set(k, String(v));
    }
    try {
      const res = await sendRaw(`${LOGIN_USER_ORIGIN}${path}?${sp.toString()}`, {
        method: "GET",
        headers: { "User-Agent": UA_WEB, Referer: "https://www.kugou.com/" },
        timeout: Math.min(timeoutMs, 6500),
      });
      return await readJson(res);
    } catch {
      return gatewayRequest(path, {
        method: "GET",
        params,
        xRouter: "login-user.kugou.com",
        sigMode: "web",
      });
    }
  }

  async function qrCreate() {
    const json = await loginQrRequest("/v2/qrcode", {
      appid: KG_QR_APPID,
      type: 1,
      plat: 4,
      srcappid: KG_SRCAPPID,
      qrcode_txt: `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=${KG_APPID}&`,
    });
    const d = (json && json.data) || {};
    if (json.status !== 1 || !d.qrcode) {
      throw upstreamError("获取酷狗登录二维码失败，请稍后再试");
    }
    let qrImage = String(d.qrcode_img || "");
    if (qrImage && !qrImage.startsWith("data:image/")) {
      qrImage = `data:image/png;base64,${qrImage}`;
    }
    return {
      unikey: String(d.qrcode),
      qr_image: qrImage,
      qr_url: `https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=${encodeURIComponent(d.qrcode)}`,
      platform: "kugou",
    };
  }

  async function qrCheck(unikey) {
    const json = await loginQrRequest("/v2/get_userinfo_qrcode", {
      appid: KG_APPID,
      plat: 4,
      srcappid: KG_SRCAPPID,
      qrcode: unikey,
    });
    const d = (json && json.data) || {};
    const st = Number(d.status);
    if (st === 0 || st === 3) {
      return {
        code: 800,
        message: st === 3 ? "已取消登录，请重新获取二维码" : "二维码已过期，请重新获取",
      };
    }
    if (st === 1) return { code: 801, message: "等待扫码" };
    if (st === 2) {
      return {
        code: 802,
        message: "已扫码，请在手机上点击确认登录",
        nickname: d.nickname || "",
        avatar: d.pic || "",
      };
    }
    if (st === 4) {
      const uid = String(d.userid || "");
      const token = String(d.token || "");
      if (!uid || !token) {
        throw upstreamError("酷狗扫码成功但未返回登录凭证，请重新获取二维码");
      }
      return {
        code: 803,
        message: "登录成功",
        cookie: serializeKugouCookie({ str_userid: uid, token }),
        account: {
          user_id: uid,
          nickname: d.nickname || null,
          avatar_url: d.pic || null,
          platform: "kugou",
        },
      };
    }
    throw upstreamError(`酷狗扫码状态异常（状态码 ${d.status}），请重新获取二维码`);
  }

  async function fetchMyProfileOptional(cookie) {
    try {
      const ct = Math.floor(now() / 1000);
      const pk = kugouRsaEncrypt({ token: cookie.token, clienttime: ct }).toUpperCase();
      const json = await gatewayRequest("/v3/get_my_info", {
        method: "POST",
        params: { plat: 1 },
        data: {
          visit_time: ct,
          usertype: 1,
          p: pk,
          userid: Number(cookie.userid),
        },
        xRouter: "usercenter.kugou.com",
        sigMode: "android",
        cookie,
      });
      if (json && json.status === 1 && json.data) {
        return {
          nickname: json.data.nickname || null,
          avatar_url: json.data.pic || json.data.user_pic || null,
        };
      }
    } catch {
      /* 用户资料补充接口不可用时降级到歌单创建者昵称 */
    }
    return null;
  }

  async function fetchAllUserListsRaw(cookie) {
    if (!cookie || !cookie.str_userid || !cookie.token) {
      throw unauthorized("请先登录酷狗音乐账号");
    }
    const all = [];
    const seen = new Set();
    const pagesize = 100;
    let creatorNick = "";

    for (let page = 1; page <= 20; page++) {
      const json = await gatewayRequest("/v7/get_all_list", {
        method: "POST",
        params: { plat: 1, userid: cookie.userid, token: cookie.token },
        data: {
          userid: cookie.userid,
          token: cookie.token,
          total_ver: 979,
          type: 2,
          page,
          pagesize,
        },
        xRouter: "cloudlist.service.kugou.com",
        sigMode: "android",
        cookie,
      });
      if (!json || json.status === 0 || (json.error_code && json.error_code !== 0)) {
        const code = json?.error_code ?? json?.errcode ?? "未知";
        if (code === 20018 || code === 20019 || String(json?.error || "").includes("token")) {
          throw unauthorized("酷狗音乐登录已失效，请重新登录");
        }
        throw upstreamError(`获取酷狗歌单列表失败（错误码 ${code}）`);
      }
      const d = json.data || {};
      if (!creatorNick && d.nickname) creatorNick = String(d.nickname);
      const items = Array.isArray(d.info) ? d.info : [];
      if (items.length === 0) break;

      let fresh = 0;
      for (const pl of items) {
        const lid = Number(pl.listid);
        if (!lid || seen.has(lid)) continue;
        seen.add(lid);
        fresh++;
        if (
          !creatorNick &&
          pl.list_create_username &&
          (!pl.list_create_userid || String(pl.list_create_userid) === cookie.str_userid)
        ) {
          creatorNick = String(pl.list_create_username);
        }
        all.push(pl);
      }
      if (items.length < pagesize || fresh === 0) break;
      await sleep(150);
    }

    return { items: all, creatorNick };
  }

  async function getMe(cookie) {
    const { creatorNick } = await fetchAllUserListsRaw(cookie);
    let nick = creatorNick || null;
    let avatar = null;
    if (!nick) {
      const extra = await fetchMyProfileOptional(cookie);
      if (extra) {
        nick = extra.nickname || nick;
        avatar = extra.avatar_url || null;
      }
    }
    return {
      user_id: cookie.str_userid,
      nickname: nick || `酷狗用户_${cookie.str_userid}`,
      avatar_url: avatar,
      platform: "kugou",
    };
  }

  async function cookieLogin(raw) {
    const parsed = parseKugouCookie(raw);
    if (!parsed) {
      throw badRequest("没有找到有效的酷狗音乐凭证，请确保 Cookie 含 userid（或 KugooID）与 token（或 t）");
    }
    const account = await getMe(parsed);
    return { cookie: serializeKugouCookie(parsed), account };
  }

  async function getMyPlaylists(cookie, { includeSubscribed = false } = {}) {
    const { items, creatorNick } = await fetchAllUserListsRaw(cookie);
    const account = {
      user_id: cookie.str_userid,
      nickname: creatorNick || `酷狗用户_${cookie.str_userid}`,
      avatar_url: null,
      platform: "kugou",
    };

    const playlists = [];
    for (const pl of items) {
      const listid = Number(pl.listid);
      const name = String(pl.name || `歌单_${listid}`);
      const isLiked = listid === 1 || listid === 2 || name === "我喜欢" || name === "默认收藏";
      const createUid = pl.list_create_userid ? String(pl.list_create_userid) : "";
      const isSubscribed =
        !isLiked &&
        (Number(pl.source) === 2 || (createUid !== "" && createUid !== "0" && createUid !== cookie.str_userid));
      const isOwner = !isSubscribed;
      if (!isOwner && !includeSubscribed) continue;

      let gid = String(pl.global_collection_id || pl.list_create_gid || "");
      if (!gid && isOwner && cookie.str_userid) {
        gid = `collection_3_${cookie.str_userid}_${listid}_0`;
      }
      playlists.push({
        id: `kugou:list_${listid}`,
        listid,
        global_collection_id: gid,
        name,
        trackCount: Number(pl.count ?? 0),
        privacy: pl.is_pri ? 10 : 0,
        specialType: isLiked ? 5 : 0,
        is_liked: isLiked,
        is_owner: isOwner,
        subscribed: !isOwner,
        creator_name: pl.list_create_username || (isOwner ? account.nickname : ""),
        platform: "kugou",
      });
    }

    // 优先将有歌曲的「我喜欢」排在最前，避免 0 首空「默认收藏」占首位
    playlists.sort((a, b) => {
      const rank = (x) =>
        x.is_liked && x.trackCount > 0 && x.name === "我喜欢"
          ? 0
          : x.is_liked && x.trackCount > 0
            ? 1
            : !x.is_liked
              ? 2
              : 3;
      return rank(a) - rank(b);
    });

    return { account, playlists };
  }

  // ---------- 歌单读取 ----------

  async function resolveSpecialIdToCollection(specialid) {
    const res = await sendRaw(`https://www.kugou.com/yy/special/single/${encodeURIComponent(specialid)}.html`, {
      headers: { "User-Agent": UA_WEB, Referer: "https://www.kugou.com/" },
    });
    const html = await res.text();
    const gidMatch =
      /(collection_\d+_\d+_\d+_\d+)/.exec(html) ||
      /global_collection_id["'\s:=]+((?:collection|gcid)_[A-Za-z0-9_]+)/.exec(html);
    const titleMatch = /<title>([^<]+)<\/title>/i.exec(html);
    const rawTitle = titleMatch
      ? titleMatch[1].replace(/_(?:歌单|精选集|乐库频道|酷狗).*|[-_]\s*酷狗(?:音乐|网).*/g, "").trim()
      : "";
    if (!gidMatch || !gidMatch[1]) {
      throw new RelayError(404, "PLAYLIST_NOT_FOUND", "没有找到这个酷狗歌单，请检查歌单链接或 ID");
    }
    return { gid: gidMatch[1], title: rawTitle };
  }

  async function fetchCollectionTitleOptional(gid, cookie) {
    if (!cookie || !cookie.token) return "";
    try {
      const json = await gatewayRequest("/pubsongs/v3/get_list_info", {
        method: "POST",
        data: {
          data: [{ global_collection_id: gid }],
          userid: cookie.userid,
          token: cookie.token,
        },
        sigMode: "android",
        cookie,
      });
      const arr = json && Array.isArray(json.data) ? json.data : [];
      if (arr[0] && arr[0].name) return String(arr[0].name);
    } catch {
      /* 标题补充失败不阻断曲目拉取 */
    }
    return "";
  }

  async function fetchUserCloudListRawFiles(listid, cookie, gidHint = "") {
    if (!cookie || !cookie.token) {
      throw unauthorized("读取酷狗账号自建歌单需要先登录");
    }
    const gid = String(gidHint || (cookie.str_userid ? `collection_3_${cookie.str_userid}_${Number(listid)}_0` : ""));
    if (gid) {
      try {
        const pub = await fetchPublicCollectionFiles(gid, cookie);
        if (pub.files.length > 0) {
          const title = (await fetchCollectionTitleOptional(gid, cookie)) || (Number(listid) === 2 ? "我喜欢" : `酷狗歌单_${listid}`);
          return { files: pub.files, total: pub.total || pub.files.length, title };
        }
      } catch {
        /* collection_3 读取不可用时回退 cloudlist v4 */
      }
    }

    const pagesize = 300;
    const files = [];
    let total = 0;
    let listName = "";

    for (let page = 1; page <= 50; page++) {
      const json = await gatewayRequest("/v4/get_list_all_file_v3", {
        method: "POST",
        data: {
          listid: Number(listid),
          userid: cookie.str_userid,
          type: 0,
          page,
          pagesize,
          area_code: 1,
          allplatform: 1,
          show_cover: 1,
          token: cookie.token,
        },
        xRouter: "cloudlist.service.kugou.com",
        sigMode: "android",
        cookie,
      });
      if (!json || json.status === 0 || (json.error_code && json.error_code !== 0)) {
        const errCode = Number(json?.error_code ?? 0);
        if (errCode === 20028) {
          throw upstreamError("酷狗云歌单触发平台安全校验（20028），请稍后再试或粘贴该歌单的分享链接导入");
        }
        throw upstreamError(`读取酷狗歌单失败（错误码 ${json?.error_code ?? "未知"}）`);
      }
      const d = json.data || {};
      if (page === 1) {
        total = Number(d.count ?? 0);
        listName = String(d.name || d.list_name || "");
      }
      const batch = Array.isArray(d.info) ? d.info : Array.isArray(d.songs) ? d.songs : [];
      for (const item of batch) files.push(item);
      if (batch.length < pagesize || (total > 0 && files.length >= total)) break;
      await sleep(150);
    }
    return { files, total, title: listName };
  }

  async function fetchPublicCollectionFiles(gid, cookie) {
    const pagesize = 200;
    const files = [];
    let total = 0;
    let beginIdx = 0;

    for (let page = 0; page < 60; page++) {
      const json = await gatewayRequest("/pubsongs/v2/get_other_list_file_nofilt", {
        method: "GET",
        params: {
          area_code: 1,
          begin_idx: beginIdx,
          plat: 1,
          type: 1,
          mode: 1,
          personal_switch: 1,
          extend_fields: "abtags,hot_cmt,popularization",
          pagesize,
          global_collection_id: gid,
        },
        sigMode: "android",
        cookie,
      });
      if (!json || json.status === 0 || (json.error_code && json.error_code !== 0)) {
        throw new RelayError(404, "PLAYLIST_NOT_FOUND", "没有找到这个酷狗公开歌单，请检查歌单 ID");
      }
      const d = json.data || {};
      if (page === 0) total = Number(d.count ?? 0);
      const batch = Array.isArray(d.info) ? d.info : Array.isArray(d.songs) ? d.songs : [];
      for (const item of batch) files.push(item);
      if (batch.length < pagesize || (total > 0 && beginIdx + batch.length >= total)) break;
      beginIdx += batch.length;
      await sleep(150);
    }
    return { files, total };
  }

  async function fetchPlaylistInternal(pid, cookie, { allowEmpty = false } = {}) {
    const body = String(pid).trim().replace(/^kugou:/i, "");
    const listMatch = /^list_(\d+)$/i.exec(body);

    let files = [];
    let total = 0;
    let title = "";

    if (listMatch) {
      const listid = Number(listMatch[1]);
      const res = await fetchUserCloudListRawFiles(listid, cookie);
      files = res.files;
      total = res.total;
      title = res.title || `酷狗歌单_${listid}`;
    } else {
      let gid = body;
      const spMatch = /^sp_(\d+)$/i.exec(body);
      if (spMatch || /^\d+$/.test(body)) {
        const spId = spMatch ? spMatch[1] : body;
        const resolved = await resolveSpecialIdToCollection(spId);
        gid = resolved.gid;
        title = resolved.title;
      }
      const pub = await fetchPublicCollectionFiles(gid, cookie);
      files = pub.files;
      total = pub.total;
      if (!title) title = (await fetchCollectionTitleOptional(gid, cookie)) || "酷狗分享歌单";
    }

    const songs = [];
    for (const f of files) {
      const mapped = mapKugouSong(f);
      if (mapped.raw_id) songs.push(mapped);
    }

    if (!allowEmpty && songs.length === 0) {
      throw new RelayError(
        404,
        "PLAYLIST_EMPTY",
        "这个酷狗歌单里没有歌曲，或者是私密歌单（私密歌单需要先登录）",
      );
    }

    return {
      platform: "kugou",
      playlist_id: pid,
      name: title,
      trackCount: total || songs.length,
      fetched_trackIds_count: songs.length,
      fetched_songs_count: songs.length,
      updated_at: Math.floor(now() / 1000),
      songs,
    };
  }

  async function getPlaylist(pid, cookie) {
    return fetchPlaylistInternal(pid, cookie, { allowEmpty: false });
  }

  async function getPlaylistTrackIds(pid, cookie) {
    const data = await fetchPlaylistInternal(pid, cookie, { allowEmpty: true });
    return data.songs.map((s) => s.id);
  }

  // ---------- 歌单写入 ----------

  function extractListId(pid, ownerMeta) {
    if (ownerMeta && Number(ownerMeta.listid) > 0) return Number(ownerMeta.listid);
    const m = /^(?:kugou:)?list_(\d+)$/i.exec(String(pid).trim());
    if (m) return Number(m[1]);
    throw badRequest("酷狗写操作目标必须是账号自建歌单（kugou:list_...）");
  }

  function lookupKgMeta(hashUpper, tracksMeta) {
    if (!tracksMeta || typeof tracksMeta !== "object") return null;
    const keyPrefixed = `kugou:${hashUpper}`;
    if (Array.isArray(tracksMeta)) {
      return (
        tracksMeta.find(
          (m) =>
            m &&
            (String(m.id || "").toUpperCase() === keyPrefixed.toUpperCase() ||
              String(m.raw_id || m.hash || "").toUpperCase() === hashUpper),
        ) || null
      );
    }
    return tracksMeta[keyPrefixed] || tracksMeta[`kugou:${hashUpper.toLowerCase()}`] || tracksMeta[hashUpper] || null;
  }

  async function createPlaylist(cookie, { name, privacy = true }) {
    const ct = Math.floor(now() / 1000);
    const json = await gatewayRequest("/cloudlist.service/v5/add_list", {
      method: "POST",
      params: {
        last_time: ct,
        last_area: "gztx",
        userid: cookie.userid,
        token: cookie.token,
      },
      data: {
        userid: cookie.userid,
        token: cookie.token,
        total_ver: 0,
        name,
        type: 0,
        source: 1,
        is_pri: privacy ? 1 : 0,
        from_shupinmv: 0,
      },
      sigMode: "android",
      cookie,
    });
    if (!json || json.status === 0 || (json.error_code && json.error_code !== 0)) {
      throw upstreamError(`创建酷狗歌单失败（错误码 ${json?.error_code ?? "未知"}）`);
    }
    const d = json.data || {};
    const info = d.info || d;
    const listid = Number(info.listid ?? d.listid ?? 0);
    if (!listid) throw upstreamError("创建酷狗歌单未返回有效的 listid");
    return {
      id: `kugou:list_${listid}`,
      listid,
      name: info.name || name,
      privacy: Boolean(privacy),
      platform: "kugou",
    };
  }

  async function addTracks(cookie, pid, trackHashes, tracksMeta = null, ownerMeta = null) {
    const listid = extractListId(pid, ownerMeta);
    const ct = Math.floor(now() / 1000);
    const resource = trackHashes.map((hash) => {
      const h = String(hash).toUpperCase();
      const meta = lookupKgMeta(h, tracksMeta);
      let displayName = h;
      if (meta && meta.name) {
        const artistPrefix =
          Array.isArray(meta.artists) && meta.artists.length && !String(meta.name).includes(" - ")
            ? `${meta.artists.join("、")} - `
            : "";
        displayName = `${artistPrefix}${meta.name}`;
      }
      return {
        number: 1,
        name: displayName,
        hash: h,
        size: 0,
        sort: 0,
        timelen: 0,
        bitrate: 0,
        album_id: Number(meta?.kg_album_id || meta?.album_id || 0),
        mixsongid: Number(meta?.kg_mixsongid || meta?.mixsongid || 0),
      };
    });

    const json = await gatewayRequest("/cloudlist.service/v6/add_song", {
      method: "POST",
      params: {
        last_time: ct,
        last_area: "gztx",
        userid: cookie.userid,
        token: cookie.token,
      },
      data: {
        userid: cookie.userid,
        token: cookie.token,
        listid,
        list_ver: 0,
        type: 0,
        slow_upload: 1,
        scene: "false;null",
        data: resource,
      },
      sigMode: "android",
      cookie,
    });
    if (!json || json.status === 0 || (json.error_code && json.error_code !== 0)) {
      throw upstreamError(`添加歌曲到酷狗歌单失败（错误码 ${json?.error_code ?? "未知"}）`);
    }
    return { added: trackHashes.length };
  }

  async function removeTracks(cookie, pid, trackHashes, tracksMeta = null, ownerMeta = null) {
    const listid = extractListId(pid, ownerMeta);
    const normalizedHashes = trackHashes.map((h) => String(h).toUpperCase());

    const fileIds = [];
    const missingHashes = [];
    for (const h of normalizedHashes) {
      const meta = lookupKgMeta(h, tracksMeta);
      const fid = Number(meta?.kg_fileid ?? meta?.fileid ?? 0);
      if (fid > 0) fileIds.push(fid);
      else missingHashes.push(h);
    }

    if (missingHashes.length > 0) {
      const { files } = await fetchUserCloudListRawFiles(listid, cookie);
      const byHash = new Map();
      for (const f of files) {
        const fh = String(f.hash || "").toUpperCase();
        const fid = Number(f.fileid || 0);
        if (fh && fid > 0 && !byHash.has(fh)) byHash.set(fh, fid);
      }
      for (const h of missingHashes) {
        const fid = byHash.get(h);
        if (fid) fileIds.push(fid);
      }
    }

    if (fileIds.length === 0) return { removed: 0 };

    const uniqueFileIds = [...new Set(fileIds)];
    const json = await gatewayRequest("/v4/delete_songs", {
      method: "POST",
      data: {
        listid,
        userid: cookie.userid,
        data: uniqueFileIds.map((fileid) => ({ fileid })),
        type: 0,
        token: cookie.token,
        list_ver: 0,
      },
      xRouter: "cloudlist.service.kugou.com",
      sigMode: "android",
      cookie,
    });
    if (!json || json.status === 0 || (json.error_code && json.error_code !== 0)) {
      throw upstreamError(`从酷狗歌单移除歌曲失败（错误码 ${json?.error_code ?? "未知"}）`);
    }
    return { removed: uniqueFileIds.length };
  }

  // ---------- 搜歌 ----------

  async function searchTrack({ title, artist = "", album = "" }) {
    const keyword = `${title} ${artist}`.trim();
    const json = await gatewayRequest("/v2/search/song", {
      method: "GET",
      params: {
        keyword,
        page: 1,
        pagesize: 10,
        platform: "AndroidFilter",
        iscorrection: 1,
        privilegefilter: 0,
        area_code: 1,
        dopicfull: 1,
      },
      xRouter: "complexsearch.kugou.com",
      sigMode: "android",
    });
    const lists = (json && json.data && Array.isArray(json.data.lists) && json.data.lists) || [];
    const candidates = lists
      .map((item) => mapKugouSong(item))
      .filter((item) => item.raw_id && item.name);

    const hit = pickBestTrackMatch(candidates, { title, artist, album });
    return { matched: Boolean(hit), track: hit || null };
  }

  return {
    qrCreate,
    qrCheck,
    cookieLogin,
    getMe,
    getMyPlaylists,
    getPlaylist,
    getPlaylistTrackIds,
    createPlaylist,
    addTracks,
    removeTracks,
    searchTrack,
  };
}
