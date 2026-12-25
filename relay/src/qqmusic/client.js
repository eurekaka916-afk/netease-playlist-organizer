// QQ 音乐上游客户端：固定访问官方登录与曲库主机，统一签名、超时、错误映射与曲目结构转换。

import { RelayError, badRequest, unauthorized, upstreamError, upstreamTimeout } from "../errors.js";
import { bytesToBase64, parsePublishDateMs, pickBestTrackMatch, stripHtmlTags } from "../hash.js";
import { collectSetCookies, serializeCookie } from "../netease/cookies.js";
import { hash33, parseQqCookie, serializeQqCookie, zzcSign } from "./sign.js";

const MUSICS_URL = "https://u.y.qq.com/cgi-bin/musics.fcg";
const PROFILE_URL = "https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg";
const SMARTBOX_URL = "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg";
const UA_WEB =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const AUTH_EXPIRED_CODES = new Set([1000, 104400, 104401]);

const QQ_LANG_MAP = {
  0: "国语",
  1: "国语",
  2: "粤语",
  3: "英语",
  4: "日语",
  5: "韩语",
  6: "法语",
  9: "纯音乐",
};

const QQ_GENRE_MAP = {
  1: "流行",
  2: "摇滚",
  3: "民谣",
  4: "电子",
  5: "爵士",
  6: "嘻哈",
  7: "轻音乐",
  8: "R&B",
  9: "古典",
  10: "乡村",
  11: "蓝调",
  14: "古风",
  21: "原声",
};

const OST_HINT_RE = /(?:电影|电视剧|网剧|动画|动漫|游戏|纪录片|综艺|主题曲|片头曲|片尾曲|插曲|推广曲|OST)/i;

function toSonglistWriteType(songType) {
  const t = Number(songType || 0);
  if (t === 0 || t === 1) return 0;
  if (t === 5 || t === 111 || t === 112 || t === 113) return t;
  return 1;
}

function classifyQqPlayable(song) {
  if (Number(song.status) === 1) return "unavailable";
  const action = song.action;
  if (action && typeof action.switch === "number" && (action.switch <= 0 || action.switch === 65536)) {
    return "unavailable";
  }
  const pay = song.pay || {};
  if (pay.pay_play === 1 || pay.pay_month === 1 || Number(pay.price_track) > 0) {
    return "vip";
  }
  return "ok";
}

function extractQqNativeWiki(song) {
  const genres = [];
  if (typeof song.genre === "string" && song.genre.trim()) {
    genres.push(song.genre.trim());
  } else if (typeof song.genre === "number" && QQ_GENRE_MAP[song.genre]) {
    genres.push(QQ_GENRE_MAP[song.genre]);
  }
  const language =
    typeof song.language === "string"
      ? song.language.trim()
      : typeof song.language === "number"
        ? QQ_LANG_MAP[song.language] || ""
        : "";
  const bpm = typeof song.bpm === "number" && song.bpm > 0 ? Math.round(song.bpm) : null;
  const ost = [];
  if (typeof song.subtitle === "string" && OST_HINT_RE.test(song.subtitle)) {
    ost.push(song.subtitle.trim());
  }
  const empty = !(genres.length || language || bpm || ost.length);
  return { genres, tags: [], language, bpm, ost, empty };
}

function mapQqSong(s) {
  const rawNumId = s.id ?? s.songid;
  const rawId = String(rawNumId);
  const mid = String(s.mid || s.songmid || "");
  const qqType = Number(s.type ?? s.songtype ?? 0);
  const name = stripHtmlTags(s.title || s.name || s.songname || "");
  const singers = Array.isArray(s.singer) ? s.singer : [];
  const artists = singers.map((a) => stripHtmlTags(a.name || a.title || "")).filter(Boolean);
  const albumObj = s.album && typeof s.album === "object" ? s.album : null;
  const album = stripHtmlTags((albumObj && (albumObj.name || albumObj.title)) || s.albumname || "");
  const pubStr = s.time_public || (albumObj && albumObj.time_public) || "";
  const publishTime = parsePublishDateMs(pubStr);
  const dt = typeof s.interval === "number" && s.interval > 0 ? s.interval * 1000 : null;
  return {
    id: `qq:${rawId}`,
    raw_id: rawId,
    qq_mid: mid,
    qq_type: qqType,
    platform: "qq",
    name,
    artists,
    album,
    publishTime,
    dt,
    playable: classifyQqPlayable(s),
    native_wiki: extractQqNativeWiki(s),
  };
}

function randomHex(len, random) {
  let out = "";
  const chars = "0123456789abcdef";
  for (let i = 0; i < len; i++) out += chars[Math.floor(random() * 16) % 16];
  return out;
}

function randomUuid(random) {
  return `${randomHex(8, random)}-${randomHex(4, random)}-4${randomHex(3, random)}-a${randomHex(3, random)}-${randomHex(12, random)}`;
}

function buildQqUpstreamCookieHeader(cookie) {
  if (!cookie) return "";
  return serializeCookie({
    uin: cookie.str_musicid,
    p_uin: cookie.str_musicid,
    qqmusic_uin: cookie.str_musicid,
    qm_keyst: cookie.musickey,
    qqmusic_key: cookie.musickey,
  });
}

function parsePtuiCb(text) {
  const m = /ptuiCB\(([\s\S]*?)\)\s*;?\s*$/.exec(String(text || "").trim());
  if (!m) return null;
  const args = [];
  const re = /'((?:\\.|[^'])*)'/g;
  let item;
  while ((item = re.exec(m[1])) !== null) {
    args.push(item[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\"));
  }
  return args.length ? args : null;
}

export function createQqMusicClient({
  fetchImpl,
  sleep = async () => {},
  now = () => Date.now(),
  random = Math.random,
  timeoutMs = 15000,
}) {
  async function sendHttp(
    url,
    { method = "GET", headers = {}, body, redirect = "follow", timeout = timeoutMs, allowTimeout = false } = {},
  ) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { "User-Agent": UA_WEB, ...headers },
        body,
        redirect,
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      if (e && (e.name === "TimeoutError" || e.name === "AbortError")) {
        if (allowTimeout) return null;
        throw upstreamTimeout("QQ 音乐响应超时，请稍后再试");
      }
      throw upstreamError("连不上 QQ 音乐，请检查网络后重试");
    }
    const okStatus = redirect === "manual" ? res.status >= 200 && res.status < 400 : res.ok;
    if (!okStatus) {
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略 */
      }
      if (res.status === 403 || res.status === 429) {
        throw upstreamError("QQ 音乐拒绝了请求（可能触发风控），请稍后再试");
      }
      throw upstreamError(`QQ 音乐返回了异常状态（HTTP ${res.status}），请稍后再试`);
    }
    return res;
  }

  async function readJson(res) {
    try {
      return await res.json();
    } catch {
      throw upstreamError("QQ 音乐返回的内容无法识别，请稍后再试");
    }
  }

  async function sendCgi(module, method, param, { cookie = null, commOverride = null, timeout = timeoutMs } = {}) {
    const gTk = cookie && cookie.musickey ? hash33(cookie.musickey, 5381) : 5381;
    const comm = {
      ct: "24",
      cv: "4747474",
      platform: "yqq.json",
      format: "json",
      inCharset: "utf-8",
      outCharset: "utf-8",
      g_tk: String(gTk),
      g_tk_new_20200303: String(gTk),
      uin: cookie ? cookie.str_musicid : "0",
    };
    if (cookie && cookie.musickey) {
      comm.qq = cookie.str_musicid;
      comm.authst = cookie.musickey;
      comm.tmeAppID = "qqmusic";
      comm.tmeLoginType = String(cookie.login_type || (cookie.musickey.startsWith("W_X_") ? 1 : 2));
    }
    if (commOverride) Object.assign(comm, commOverride);

    const payload = JSON.stringify({
      comm,
      req_0: { module, method, param },
    });
    const sign = zzcSign(payload);
    const headers = {
      Referer: "https://y.qq.com/",
      Origin: "https://y.qq.com",
      "Content-Type": "application/json;charset=utf-8",
    };
    if (cookie) headers.Cookie = buildQqUpstreamCookieHeader(cookie);

    const res = await sendHttp(`${MUSICS_URL}?format=json&_=${now()}&sign=${sign}`, {
      method: "POST",
      headers,
      body: payload,
      timeout,
    });
    const data = await readJson(res);
    if (AUTH_EXPIRED_CODES.has(Number(data?.code))) {
      throw unauthorized("QQ 音乐登录已失效，请重新登录");
    }
    const req0 = data && data.req_0;
    if (!req0 || typeof req0 !== "object") {
      throw upstreamError("QQ 音乐返回的数据结构异常，请稍后再试");
    }
    if (AUTH_EXPIRED_CODES.has(Number(req0.code))) {
      throw unauthorized("QQ 音乐登录已失效，请重新登录");
    }
    return req0;
  }

  // ---------- 扫码与 Cookie 登录 ----------

  async function qrCreate({ qrType = "qq" } = {}) {
    const type = String(qrType || "qq").trim().toLowerCase();
    if (type !== "qq" && type !== "wx") {
      throw badRequest("QQ 音乐扫码类型仅支持 qq 或 wx");
    }
    if (type === "wx") {
      const qs = new URLSearchParams({
        appid: "wx48db31d50e334801",
        redirect_uri: "https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=https://y.qq.com/",
        response_type: "code",
        scope: "snsapi_login",
        state: "STATE",
        href: "https://y.qq.com/mediastyle/music_v17/src/css/popup_wechat.css#wechat_redirect",
      });
      const pageRes = await sendHttp(`https://open.weixin.qq.com/connect/qrconnect?${qs.toString()}`);
      const html = await pageRes.text();
      const m = /uuid=([A-Za-z0-9_-]+)"/.exec(html) || /\/connect\/qrcode\/([A-Za-z0-9_-]+)/.exec(html);
      if (!m || !m[1]) throw upstreamError("获取微信登录二维码标识失败，请稍后再试");
      const uuid = m[1];
      const imgRes = await sendHttp(`https://open.weixin.qq.com/connect/qrcode/${uuid}`, {
        headers: { Referer: "https://open.weixin.qq.com/connect/qrconnect" },
      });
      const bytes = new Uint8Array(await imgRes.arrayBuffer());
      return {
        unikey: `wx:${uuid}`,
        qr_image: `data:image/jpeg;base64,${bytesToBase64(bytes)}`,
        qr_type: "wx",
        platform: "qq",
      };
    }

    const qs = new URLSearchParams({
      appid: "716027609",
      e: "2",
      l: "M",
      s: "3",
      d: "72",
      v: "4",
      t: String(random()),
      daid: "383",
      pt_3rd_aid: "100497308",
    });
    const res = await sendHttp(`https://ssl.ptlogin2.qq.com/ptqrshow?${qs.toString()}`, {
      headers: { Referer: "https://xui.ptlogin2.qq.com/" },
    });
    const cookies = collectSetCookies(res.headers);
    if (!cookies.qrsig) {
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略 */
      }
      throw upstreamError("获取 QQ 登录二维码失败（缺少 qrsig），请稍后再试");
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      unikey: `qq:${cookies.qrsig}`,
      qr_image: `data:image/png;base64,${bytesToBase64(bytes)}`,
      qr_type: "qq",
      platform: "qq",
    };
  }

  async function completeQqOAuth(uin, sigx, fallbackNick) {
    const checkQs = new URLSearchParams({
      uin,
      pttype: "1",
      service: "ptqrlogin",
      nodirect: "0",
      ptsigx: sigx,
      s_url: "https://graph.qq.com/oauth2.0/login_jump",
      ptlang: "2052",
      ptredirect: "100",
      aid: "716027609",
      daid: "383",
      j_later: "0",
      low_login_hour: "0",
      regmaster: "0",
      pt_login_type: "3",
      pt_aid: "0",
      pt_aaid: "16",
      pt_light: "0",
      pt_3rd_aid: "100497308",
    });
    const sigRes = await sendHttp(`https://ssl.ptlogin2.graph.qq.com/check_sig?${checkQs.toString()}`, {
      headers: { Referer: "https://xui.ptlogin2.qq.com/" },
      redirect: "manual",
    });
    const sigCookies = collectSetCookies(sigRes.headers);
    try {
      await sigRes.body?.cancel();
    } catch {
      /* 忽略 */
    }
    const pSkey = sigCookies.p_skey;
    if (!pSkey) throw upstreamError("QQ 扫码授权换票失败（未获取到 p_skey），请重新扫码");

    const authForm = new URLSearchParams({
      response_type: "code",
      client_id: "100497308",
      redirect_uri: "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/",
      scope: "get_user_info,get_app_friends",
      state: "state",
      switch: "",
      from_ptlogin: "1",
      src: "1",
      update_auth: "1",
      openapi: "1010_1030",
      g_tk: String(hash33(pSkey, 5381)),
      auth_time: String(now()),
      ui: randomUuid(random),
    });
    const authRes = await sendHttp("https://graph.qq.com/oauth2.0/authorize", {
      method: "POST",
      headers: {
        Referer: "https://graph.qq.com/oauth2.0/show",
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: serializeCookie(sigCookies),
      },
      body: authForm.toString(),
      redirect: "manual",
    });
    const location = authRes.headers.get("location") || "";
    try {
      await authRes.body?.cancel();
    } catch {
      /* 忽略 */
    }
    const codeMatch = /[?&]code=([^&#]+)/.exec(location);
    if (!codeMatch || !codeMatch[1]) {
      throw upstreamError("QQ 互联授权未返回 code，请重新扫码");
    }

    const req0 = await sendCgi(
      "QQConnectLogin.LoginServer",
      "QQLogin",
      { code: decodeURIComponent(codeMatch[1]) },
      { commOverride: { ct: "24", cv: "0", tmeAppID: "qqmusic", tmeLoginType: "2" } },
    );
    if (req0.code !== 0) {
      throw upstreamError(`QQ 音乐登录换票失败（返回码 ${req0.code}），请稍后再试`);
    }
    const d = req0.data || {};
    const strMusicid = String(d.str_musicid || d.musicid || uin).replace(/^[oO]0*/, "");
    const musickey = String(d.musickey || "");
    if (!strMusicid || !musickey) {
      throw upstreamError("QQ 音乐登录未返回有效凭证，请重新扫码");
    }
    const euin = String(d.encryptUin || "");
    const cred = { str_musicid: strMusicid, musickey, euin, login_type: 2 };
    return {
      code: 803,
      message: "登录成功",
      cookie: serializeQqCookie(cred),
      account: {
        user_id: strMusicid,
        nickname: d.nick || fallbackNick || null,
        avatar_url: d.logo || d.headpic || null,
        platform: "qq",
      },
    };
  }

  async function completeWxOAuth(wxCode) {
    const req0 = await sendCgi(
      "music.login.LoginServer",
      "Login",
      { code: wxCode, strAppid: "wx48db31d50e334801" },
      { commOverride: { ct: "24", cv: "0", tmeAppID: "qqmusic", tmeLoginType: "1" } },
    );
    if (req0.code !== 0) {
      throw upstreamError(`微信登录 QQ 音乐换票失败（返回码 ${req0.code}），请稍后再试`);
    }
    const d = req0.data || {};
    const strMusicid = String(d.str_musicid || d.musicid || "");
    const musickey = String(d.musickey || "");
    if (!strMusicid || !musickey) {
      throw upstreamError("微信登录未返回有效 QQ 音乐凭证，请重新扫码");
    }
    const euin = String(d.encryptUin || "");
    const cred = { str_musicid: strMusicid, musickey, euin, login_type: 1 };
    return {
      code: 803,
      message: "登录成功",
      cookie: serializeQqCookie(cred),
      account: {
        user_id: strMusicid,
        nickname: d.nick || null,
        avatar_url: d.logo || d.headpic || null,
        platform: "qq",
      },
    };
  }

  async function qrCheck(unikey) {
    if (unikey.startsWith("wx:")) {
      const uuid = unikey.slice(3);
      const qs = new URLSearchParams({ uuid, _: String(now()) });
      const res = await sendHttp(`https://lp.open.weixin.qq.com/connect/l/qrconnect?${qs.toString()}`, {
        headers: { Referer: "https://open.weixin.qq.com/" },
        timeout: Math.min(8000, timeoutMs),
        allowTimeout: true,
      });
      if (!res) return { code: 801, message: "等待扫码" };
      const text = await res.text();
      const m = /window\.wx_errcode\s*=\s*(\d+)\s*;\s*window\.wx_code\s*=\s*'([^']*)'/.exec(text);
      if (!m) throw upstreamError("微信扫码状态响应无法识别，请重新获取二维码");
      const errCode = Number(m[1]);
      const wxCode = m[2];
      if (errCode === 408) return { code: 801, message: "等待扫码" };
      if (errCode === 404) return { code: 802, message: "已扫码，请在手机上点击确认登录" };
      if (errCode === 402 || errCode === 403 || errCode === 500) {
        return { code: 800, message: "二维码已过期，请重新获取" };
      }
      if (errCode === 405 && wxCode) return completeWxOAuth(wxCode);
      throw upstreamError(`微信扫码状态异常（状态码 ${errCode}），请重新获取二维码`);
    }

    const qrsig = unikey.startsWith("qq:") ? unikey.slice(3) : unikey;
    const qs = new URLSearchParams({
      u1: "https://graph.qq.com/oauth2.0/login_jump",
      ptqrtoken: String(hash33(qrsig, 0)),
      ptredirect: "0",
      h: "1",
      t: "1",
      g: "1",
      from_ui: "1",
      ptlang: "2052",
      action: `0-0-${now()}`,
      js_ver: "20102616",
      js_type: "1",
      pt_uistyle: "40",
      aid: "716027609",
      daid: "383",
      pt_3rd_aid: "100497308",
      has_onekey: "1",
    });
    const res = await sendHttp(`https://ssl.ptlogin2.qq.com/ptqrlogin?${qs.toString()}`, {
      headers: {
        Referer: "https://xui.ptlogin2.qq.com/",
        Cookie: `qrsig=${qrsig}`,
      },
    });
    const text = await res.text();
    const args = parsePtuiCb(text);
    if (!args || !/^\d+$/.test(args[0])) {
      throw upstreamError("QQ 扫码状态响应无法识别，请重新获取二维码");
    }
    const ptCode = Number(args[0]);
    if (ptCode === 66) return { code: 801, message: "等待扫码" };
    if (ptCode === 67) {
      return { code: 802, message: "已扫码，请在手机上点击确认登录", nickname: args[5] || "" };
    }
    if (ptCode === 65 || ptCode === 68) {
      return {
        code: 800,
        message: ptCode === 68 ? "已取消登录，请重新获取二维码" : "二维码已过期，请重新获取",
      };
    }
    if (ptCode === 0) {
      const jumpUrl = args[2] || "";
      let sigx = "";
      let uin = "";
      try {
        const u = new URL(jumpUrl);
        sigx = u.searchParams.get("ptsigx") || "";
        uin = u.searchParams.get("uin") || "";
      } catch {
        const sm = /[?&]ptsigx=([^&]+)/.exec(jumpUrl);
        const um = /[?&]uin=([^&]+)/.exec(jumpUrl);
        sigx = sm ? sm[1] : "";
        uin = um ? um[1] : "";
      }
      if (!sigx || !uin) throw upstreamError("QQ 扫码成功但缺少跳转参数，请重新获取二维码");
      return completeQqOAuth(uin, sigx, args[5] || "");
    }
    throw upstreamError(`QQ 扫码状态异常（返回码 ${ptCode}），请重新获取二维码`);
  }

  async function getMe(cookie) {
    if (!cookie || !cookie.str_musicid || !cookie.musickey) throw unauthorized("请先登录 QQ 音乐账号");
    const qs = new URLSearchParams({
      g_tk: String(hash33(cookie.musickey, 5381)),
      format: "json",
      inCharset: "utf-8",
      outCharset: "utf-8",
      notice: "0",
      cid: "205360838",
      needNewCode: "0",
      loginUin: cookie.str_musicid,
      hostUin: "0",
      userid: cookie.str_musicid,
      reqfrom: "1",
    });
    const res = await sendHttp(`${PROFILE_URL}?${qs.toString()}`, {
      headers: {
        Referer: "https://y.qq.com/n/ryqq/profile",
        Cookie: buildQqUpstreamCookieHeader(cookie),
      },
    });
    const data = await readJson(res);
    if (data && data.code === 0) {
      const creator = (data.data && data.data.creator) || {};
      if (creator.encrypt_uin && !cookie.euin) cookie.euin = String(creator.encrypt_uin);
      return {
        user_id: cookie.str_musicid,
        nickname: creator.nick || `QQ用户_${cookie.str_musicid}`,
        avatar_url: creator.headpic || null,
        platform: "qq",
      };
    }
    if (AUTH_EXPIRED_CODES.has(Number(data?.code))) {
      throw unauthorized("QQ 音乐登录已失效，请重新登录");
    }

    const req0 = await sendCgi("music.UserInfo.userInfoServer", "GetLoginUserInfo", {}, { cookie });
    if (req0.code !== 0) throw unauthorized("QQ 音乐登录已失效，请重新登录");
    const info = (req0.data && (req0.data.userinfo || req0.data)) || {};
    if (info.encrypt_uin && !cookie.euin) cookie.euin = String(info.encrypt_uin);
    return {
      user_id: cookie.str_musicid,
      nickname: info.nick || info.nickname || `QQ用户_${cookie.str_musicid}`,
      avatar_url: info.headpic || info.logo || null,
      platform: "qq",
    };
  }

  async function cookieLogin(raw) {
    const parsed = parseQqCookie(raw);
    if (!parsed) {
      throw badRequest("没有找到有效的 QQ 音乐凭证，请确保 Cookie 含 uin 与 qm_keyst（或 qqmusic_key）");
    }
    const account = await getMe(parsed);
    return { cookie: serializeQqCookie(parsed), account };
  }

  // ---------- 歌单列表与详情 ----------

  async function getMyPlaylists(cookie, { includeSubscribed = false } = {}) {
    const account = await getMe(cookie);
    const req0 = await sendCgi(
      "music.musicasset.PlaylistBaseRead",
      "GetPlaylistByUin",
      { uin: cookie.str_musicid },
      { cookie },
    );
    if (req0.code !== 0) {
      throw upstreamError(`获取 QQ 音乐歌单列表失败（返回码 ${req0.code}）`);
    }
    const rawList = (req0.data && req0.data.v_playlist) || [];
    const existing201 = rawList.find((p) => Number(p.dirId ?? p.dirid) === 201);
    const likedTid = Number(existing201?.tid ?? existing201?.id ?? 0);
    const likedCount = Number(existing201?.songNum ?? existing201?.songnum ?? existing201?.song_cnt ?? 0);

    const playlists = [
      {
        id: "qq:dir_201",
        dirid: 201,
        tid: likedTid,
        name: "我喜欢",
        trackCount: likedCount,
        privacy: 0,
        specialType: 5,
        is_liked: true,
        is_owner: true,
        subscribed: false,
        creator_name: account.nickname || "",
        platform: "qq",
      },
    ];

    for (const p of rawList) {
      const dirid = Number(p.dirId ?? p.dirid ?? 0);
      if (dirid === 201) continue;
      const tid = Number(p.tid ?? p.id ?? 0);
      const name = p.dirName || p.title || p.dissname || `歌单_${tid || dirid}`;
      const trackCount = Number(p.songNum ?? p.songnum ?? p.song_cnt ?? 0);
      const dirShow = Number(p.dirShow ?? p.dir_show ?? 1);
      playlists.push({
        id: tid ? `qq:${tid}` : `qq:dir_${dirid}`,
        dirid,
        tid,
        name,
        trackCount,
        privacy: dirShow === 2 ? 10 : 0,
        specialType: 0,
        is_liked: false,
        is_owner: true,
        subscribed: false,
        creator_name: p.nick || account.nickname || "",
        platform: "qq",
      });
    }

    if (includeSubscribed) {
      try {
        const favReq = await sendCgi(
          "music.musicasset.PlaylistFavRead",
          "CgiGetPlaylistFavInfo",
          { uin: cookie.euin || cookie.str_musicid, offset: 0, size: 100 },
          { cookie },
        );
        if (favReq.code === 0) {
          const favList = (favReq.data && favReq.data.v_list) || [];
          for (const f of favList) {
            const tid = Number(f.tid ?? f.id ?? f.dissid ?? 0);
            if (!tid) continue;
            playlists.push({
              id: `qq:${tid}`,
              dirid: Number(f.dirId ?? f.dirid ?? 0),
              tid,
              name: f.title || f.dissname || f.name || `歌单_${tid}`,
              trackCount: Number(f.songnum ?? f.songNum ?? f.song_cnt ?? 0),
              privacy: 0,
              specialType: 0,
              is_liked: false,
              is_owner: false,
              subscribed: true,
              creator_name: f.nickname || f.nick || "",
              platform: "qq",
            });
          }
        }
      } catch {
        /* 收藏歌单拉取失败不影响自建歌单返回 */
      }
    }

    return { account, playlists };
  }

  function parseQqTarget(pid) {
    const body = String(pid).trim().replace(/^qq:/i, "");
    const dirMatch = /^dir_(\d+)$/i.exec(body);
    if (dirMatch) return { disstid: 0, dirid: Number(dirMatch[1]) };
    return { disstid: Number(body), dirid: 0 };
  }

  async function fetchDissAll(pid, cookie, { allowEmpty = false } = {}) {
    const { disstid, dirid } = parseQqTarget(pid);
    if (dirid > 0 && disstid === 0 && !cookie) {
      throw unauthorized("读取 QQ 音乐私密或我喜欢歌单需要先登录");
    }

    const pageSize = 300;
    const songs = [];
    let offset = 0;
    let total = 0;
    let title = "";

    for (let page = 0; page < 50; page++) {
      const param = {
        disstid,
        dirid,
        tag: 1,
        song_begin: offset,
        song_num: pageSize,
        userinfo: 1,
        orderlist: 1,
        onlysonglist: page === 0 ? 0 : 1,
      };
      if (dirid > 0 && cookie && cookie.euin) param.enc_host_uin = cookie.euin;

      const req0 = await sendCgi("music.srfDissInfo.DissInfo", "CgiGetDiss", param, { cookie });
      if (req0.code !== 0) {
        if (req0.code === 404 || req0.code === -1 || req0.code === 1002) {
          throw new RelayError(404, "PLAYLIST_NOT_FOUND", "没有找到这个 QQ 音乐歌单，请检查链接或 ID");
        }
        throw upstreamError(`读取 QQ 音乐歌单失败（返回码 ${req0.code}）`);
      }
      const d = req0.data || {};
      if (d.code && d.code !== 0) {
        if (AUTH_EXPIRED_CODES.has(Number(d.code))) throw unauthorized("这个歌单需要登录 QQ 音乐后才能读取");
        throw new RelayError(404, "PLAYLIST_NOT_FOUND", "没有找到这个 QQ 音乐歌单，或该歌单为私密歌单");
      }
      if (page === 0) {
        const info = d.dirinfo || {};
        title = info.title || info.dissname || (dirid === 201 ? "我喜欢" : `QQ歌单_${disstid || dirid}`);
        total = Number(d.total_song_num ?? info.songnum ?? 0);
      }
      const batch = Array.isArray(d.songlist) ? d.songlist : [];
      for (const s of batch) {
        if (s && (s.id || s.songid)) songs.push(mapQqSong(s));
      }
      const hasMore = Boolean(d.hasmore) || (total > 0 && offset + batch.length < total);
      if (!hasMore || batch.length === 0) break;
      offset += batch.length;
      await sleep(200);
    }

    if (!allowEmpty && songs.length === 0) {
      throw new RelayError(
        404,
        "PLAYLIST_EMPTY",
        "这个 QQ 音乐歌单里没有歌曲，或者是私密歌单（私密歌单需要先登录）",
      );
    }

    return {
      platform: "qq",
      playlist_id: pid,
      name: title || `QQ歌单_${disstid || dirid}`,
      trackCount: total || songs.length,
      fetched_trackIds_count: songs.length,
      fetched_songs_count: songs.length,
      updated_at: Math.floor(now() / 1000),
      songs,
    };
  }

  async function getPlaylist(pid, cookie) {
    return fetchDissAll(pid, cookie, { allowEmpty: false });
  }

  async function getPlaylistTrackIds(pid, cookie) {
    const data = await fetchDissAll(pid, cookie, { allowEmpty: true });
    return data.songs.map((s) => s.id);
  }

  // ---------- 歌单写入 ----------

  async function createPlaylist(cookie, { name, privacy = true }) {
    const req0 = await sendCgi(
      "music.musicasset.PlaylistBaseWrite",
      "AddPlaylist",
      {
        dirName: name,
        dirDesc: "",
        dirPicUrl: "",
        dirShow: privacy ? 2 : 1,
        bFmtUtf8: 1,
      },
      { cookie },
    );
    const d = req0.data || {};
    const retCode = d.retCode ?? req0.code;
    if (req0.code !== 0 || (retCode !== undefined && retCode !== 0)) {
      throw upstreamError(`创建 QQ 音乐歌单失败（返回码 ${retCode ?? req0.code}）`);
    }
    const resObj = d.result || d;
    const tid = Number(resObj.tid ?? resObj.id ?? 0);
    const dirid = Number(resObj.dirId ?? resObj.dirid ?? 0);
    if (!tid && !dirid) {
      throw upstreamError("创建 QQ 音乐歌单未返回有效歌单 ID");
    }
    return {
      id: tid ? `qq:${tid}` : `qq:dir_${dirid}`,
      dirid,
      tid,
      name: resObj.dirName || name,
      privacy: Boolean(privacy),
      platform: "qq",
    };
  }

  function resolveSongTypeFromMeta(songId, tracksMeta) {
    if (!tracksMeta || typeof tracksMeta !== "object") return 0;
    const keyPrefixed = `qq:${songId}`;
    const keyRaw = String(songId);
    if (Array.isArray(tracksMeta)) {
      const hit = tracksMeta.find((m) => m && (m.id === keyPrefixed || String(m.raw_id ?? m.id) === keyRaw));
      return hit ? toSonglistWriteType(hit.qq_type) : 0;
    }
    const hit = tracksMeta[keyPrefixed] || tracksMeta[keyRaw];
    return hit ? toSonglistWriteType(hit.qq_type) : 0;
  }

  async function resolveDirAndTid(cookie, pid, ownerMeta) {
    if (ownerMeta && Number(ownerMeta.dirid) > 0) {
      return { dirid: Number(ownerMeta.dirid), tid: Number(ownerMeta.tid || 0) };
    }
    const parsed = parseQqTarget(pid);
    if (parsed.dirid > 0) return { dirid: parsed.dirid, tid: 0 };
    const { playlists } = await getMyPlaylists(cookie, { includeSubscribed: false });
    const found = playlists.find((p) => Number(p.tid) === parsed.disstid);
    if (!found || !found.dirid) {
      throw upstreamError("未找到目标 QQ 音乐歌单的目录编号，请刷新歌单列表后重试");
    }
    return { dirid: Number(found.dirid), tid: Number(found.tid || parsed.disstid) };
  }

  async function addTracks(cookie, pid, trackIds, tracksMeta = null, ownerMeta = null) {
    const { dirid, tid } = await resolveDirAndTid(cookie, pid, ownerMeta);
    const vSongInfo = trackIds.map((id) => ({
      songId: Number(id),
      songType: resolveSongTypeFromMeta(id, tracksMeta),
    }));
    const req0 = await sendCgi(
      "music.musicasset.PlaylistDetailWrite",
      "AddSonglist",
      { dirId: dirid, tid, bFmtUtf8: 1, v_songInfo: vSongInfo },
      { cookie },
    );
    const d = req0.data || {};
    const retCode = d.retCode ?? req0.code;
    if (req0.code !== 0 || (retCode !== undefined && retCode !== 0)) {
      throw upstreamError(`添加歌曲到 QQ 音乐歌单失败（返回码 ${retCode ?? req0.code}）`);
    }
    return { added: trackIds.length };
  }

  async function removeTracks(cookie, pid, trackIds, tracksMeta = null, ownerMeta = null) {
    const { dirid, tid } = await resolveDirAndTid(cookie, pid, ownerMeta);
    const vSongInfo = trackIds.map((id) => ({
      songId: Number(id),
      songType: resolveSongTypeFromMeta(id, tracksMeta),
    }));
    const req0 = await sendCgi(
      "music.musicasset.PlaylistDetailWrite",
      "DelSonglist",
      { dirId: dirid, tid, bFmtUtf8: 1, v_songInfo: vSongInfo },
      { cookie },
    );
    const d = req0.data || {};
    const retCode = d.retCode ?? req0.code;
    if (req0.code !== 0 || (retCode !== undefined && retCode !== 0)) {
      throw upstreamError(`从 QQ 音乐歌单移除歌曲失败（返回码 ${retCode ?? req0.code}）`);
    }
    return { removed: trackIds.length };
  }

  // ---------- 搜歌 ----------

  async function searchTrack({ title, artist = "", album = "" }) {
    const key = `${title} ${artist}`.trim();
    const qs = new URLSearchParams({
      format: "json",
      inCharset: "utf-8",
      outCharset: "utf-8",
      key,
    });
    const res = await sendHttp(`${SMARTBOX_URL}?${qs.toString()}`, {
      headers: { Referer: "https://y.qq.com/" },
    });
    const json = await readJson(res);
    const songBox = (json && json.data && json.data.song) || {};
    const items = Array.isArray(songBox.itemlist)
      ? songBox.itemlist
      : Array.isArray(songBox.list)
        ? songBox.list
        : [];

    const candidates = items
      .filter((it) => it && it.id)
      .map((it) => {
        const rawId = String(it.id);
        const artists = Array.isArray(it.singer)
          ? it.singer.map((a) => stripHtmlTags(a.name || a)).filter(Boolean)
          : String(it.singer || "")
              .split(/\s*[/、,&]\s*/)
              .map((s) => stripHtmlTags(s))
              .filter(Boolean);
        return {
          id: `qq:${rawId}`,
          raw_id: rawId,
          qq_mid: String(it.mid || ""),
          qq_type: 0,
          platform: "qq",
          name: stripHtmlTags(it.name || it.title || ""),
          artists,
          album: stripHtmlTags((it.album && it.album.name) || it.album || ""),
          publishTime: null,
          dt: null,
          playable: "ok",
        };
      });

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
