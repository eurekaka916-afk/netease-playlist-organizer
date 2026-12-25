# -*- coding: utf-8 -*-
"""QQ 音乐 Provider：zzc_sign 签名、QQ/微信双通道扫码与 Cookie 登录、公开/私密歌单分页拉取与我喜欢写保护。"""
import base64
import hashlib
import html
import json
import random
import re
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple, Union
from urllib.parse import urljoin, urlparse

import requests

from .base import (
    MusicProvider,
    atomic_write_private_json,
    parse_publish_date_ms,
    score_track_candidate,
    should_use_env_proxy,
)

PART_1_INDEXES = [23, 14, 6, 36, 16, 7, 19]
PART_2_INDEXES = [16, 1, 32, 12, 19, 27, 8, 5]
SCRAMBLE_VALUES = [
    89, 39, 179, 150, 218, 82, 58, 252, 177, 52,
    186, 123, 120, 64, 242, 133, 143, 161, 121, 179,
]

UA_WEB = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)
UA_ANDROID = "QQMusic 20090008(android 13)"

ALLOWED_QQ_DOMAINS = ("qq.com",)

_QQ_STATUS_RE = re.compile(r"ptuiCB\((.*?)\)")
_QQ_ARGS_RE = re.compile(r"'((?:\\.|[^'])*)'")
_QQ_SIGX_RE = re.compile(r"(?:\?|&)ptsigx=(.+?)&s_url")
_QQ_UIN_RE = re.compile(r"(?:\?|&)uin=(.+?)&service")
_WX_UUID_RE = re.compile(r'uuid=([A-Za-z0-9_-]+)"')
_WX_STATUS_RE = re.compile(r"window\.wx_errcode=(\d+);window\.wx_code='([^']*)'")

QQ_LANGUAGE_MAP: Dict[int, str] = {
    0: "国语",
    1: "国语",
    2: "粤语",
    3: "英语",
    4: "日语",
    5: "韩语",
    6: "西班牙语",
    7: "法语",
}

QQ_GENRE_MAP: Dict[int, str] = {
    1: "流行",
    2: "摇滚",
    3: "爵士",
    4: "电子",
    6: "民谣",
    7: "R&B",
    8: "说唱",
    9: "轻音乐",
    10: "影视原声",
    14: "古典",
    15: "乡村",
    19: "蓝调",
    20: "古风",
    21: "二次元",
}


def zzc_sign(payload: str) -> str:
    """按 QQ 音乐 Web/Desktop 协议计算 zzc 请求签名。"""
    hash_hex = hashlib.sha1(payload.encode("utf-8")).hexdigest().upper()
    part1 = "".join(hash_hex[i] for i in PART_1_INDEXES)
    part2 = "".join(hash_hex[i] for i in PART_2_INDEXES)
    part3 = bytearray(20)
    for i, v in enumerate(SCRAMBLE_VALUES):
        part3[i] = v ^ int(hash_hex[i * 2 : i * 2 + 2], 16)
    b64_part = re.sub(rb"[\\/+=]", b"", base64.b64encode(part3)).decode("utf-8")
    return f"zzc{part1}{b64_part}{part2}".lower()


def hash33(s: str, h: int = 0) -> int:
    """计算 QQ 音乐 ptqrtoken 与 g_tk 的 Hash33 校验值。"""
    for c in str(s or ""):
        h = (h << 5) + h + ord(c)
    return 2147483647 & h


def to_songlist_write_type(song_type: int) -> int:
    """将曲目读取接口的 type 映射为歌单增删接口要求的 songType。"""
    if song_type in (0, 1):
        return 0
    if song_type in (5, 111, 112, 113):
        return song_type
    return 1


def _is_allowed_qq_host(hostname: Optional[str]) -> bool:
    if not hostname:
        return False
    host = hostname.lower().strip(".")
    for dom in ALLOWED_QQ_DOMAINS:
        if host == dom or host.endswith("." + dom):
            return True
    return False


def _parse_numeric_uin(raw: Any) -> int:
    s = str(raw or "").strip()
    if not s:
        return 0
    s = re.sub(r"^[oO]+", "", s).lstrip("0")
    if s.isdigit():
        return int(s)
    digits = re.sub(r"\D+", "", s)
    return int(digits) if digits else 0


class QQMusicProvider(MusicProvider):
    """QQ 音乐适配器实现。"""

    platform_name = "qq"

    def __init__(self, session_file: Path):
        self.session_file = session_file
        self.guid = uuid.uuid4().hex
        self.auth: Dict[str, Any] = {
            "musicid": 0,
            "str_musicid": "",
            "musickey": "",
            "encrypt_uin": "",
            "login_type": 2,
            "nickname": "",
            "avatar_url": "",
            "cookies": {},
        }
        self.http = self.create_worker_session(copy_cookies=False)
        self._load_session()

    def create_worker_session(self, copy_cookies: bool = True) -> requests.Session:
        sess = requests.Session()
        sess.trust_env = should_use_env_proxy()
        sess.headers.update(
            {
                "User-Agent": UA_WEB,
                "Referer": "https://y.qq.com/",
                "Origin": "https://y.qq.com",
            }
        )
        if copy_cookies:
            self._apply_cookies(sess)
        return sess

    def _apply_cookies(self, sess: requests.Session) -> None:
        cookies = dict(self.auth.get("cookies") or {})
        musicid = int(self.auth.get("musicid") or 0)
        musickey = str(self.auth.get("musickey") or "")
        str_musicid = str(self.auth.get("str_musicid") or (musicid if musicid else ""))
        if str_musicid:
            cookies.setdefault("uin", str_musicid)
            cookies.setdefault("p_uin", str_musicid)
            cookies.setdefault("qqmusic_uin", str_musicid)
        if musickey:
            cookies.setdefault("qm_keyst", musickey)
            cookies.setdefault("qqmusic_key", musickey)
        if self.auth.get("encrypt_uin"):
            cookies.setdefault("euin", str(self.auth["encrypt_uin"]))
        if self.auth.get("login_type"):
            cookies.setdefault("tmeLoginType", str(self.auth["login_type"]))
        for k, v in cookies.items():
            if v is not None and str(v) != "":
                sess.cookies.set(str(k), str(v), domain=".y.qq.com")
                sess.cookies.set(str(k), str(v), domain=".qq.com")

    def _load_session(self) -> None:
        if not self.session_file.exists():
            return
        try:
            saved = json.loads(self.session_file.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                for key in (
                    "musicid",
                    "str_musicid",
                    "musickey",
                    "encrypt_uin",
                    "login_type",
                    "nickname",
                    "avatar_url",
                    "cookies",
                ):
                    if key in saved and saved[key] is not None:
                        self.auth[key] = saved[key]
                if saved.get("guid"):
                    self.guid = str(saved["guid"])
                self._apply_cookies(self.http)
        except Exception:
            pass

    def _save_session(self) -> None:
        cookies_dict = dict(self.auth.get("cookies") or {})
        for c in self.http.cookies:
            cookies_dict[c.name] = c.value
        self.auth["cookies"] = cookies_dict
        payload = {
            "platform": self.platform_name,
            "updated_at": int(time.time()),
            "guid": self.guid,
            "musicid": int(self.auth.get("musicid") or 0),
            "str_musicid": str(self.auth.get("str_musicid") or ""),
            "musickey": str(self.auth.get("musickey") or ""),
            "encrypt_uin": str(self.auth.get("encrypt_uin") or ""),
            "login_type": int(self.auth.get("login_type") or 2),
            "nickname": str(self.auth.get("nickname") or ""),
            "avatar_url": str(self.auth.get("avatar_url") or ""),
            "cookies": cookies_dict,
        }
        atomic_write_private_json(self.session_file, payload)

    def clear_session(self) -> None:
        self.auth = {
            "musicid": 0,
            "str_musicid": "",
            "musickey": "",
            "encrypt_uin": "",
            "login_type": 2,
            "nickname": "",
            "avatar_url": "",
            "cookies": {},
        }
        self.http.cookies.clear()
        if self.session_file.exists():
            self.session_file.unlink()

    def _g_tk(self) -> int:
        mk = str(self.auth.get("musickey") or "")
        return hash33(mk, 5381) if mk else 5381

    def _build_comm(
        self, use_android: bool = False, extra: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        musicid = int(self.auth.get("musicid") or 0)
        musickey = str(self.auth.get("musickey") or "")
        login_type = int(self.auth.get("login_type") or 2)
        if use_android:
            comm: Dict[str, Any] = {
                "ct": "11",
                "cv": "20090008",
                "v": "20090008",
                "chid": "10003505",
                "tmeAppID": "qqmusic",
                "format": "json",
                "OpenUDID": self.guid,
                "udid": self.guid,
                "QIMEI36": self.guid + "0000",
            }
            if musicid:
                comm["qq"] = str(musicid)
            if musickey:
                comm["authst"] = musickey
            if login_type:
                comm["tmeLoginType"] = str(login_type)
        else:
            g_tk = self._g_tk()
            comm = {
                "ct": "24",
                "cv": "4747474",
                "platform": "yqq.json",
                "format": "json",
                "inCharset": "utf-8",
                "outCharset": "utf-8",
                "notice": "0",
                "needNewCode": "1",
                "g_tk": str(g_tk),
                "g_tk_new_20200303": str(g_tk),
                "uin": str(musicid) if musicid else "0",
            }
            if musickey:
                comm["authst"] = musickey
                comm["tmeLoginType"] = str(login_type)
        if extra:
            for k, v in extra.items():
                if v is None:
                    comm.pop(k, None)
                else:
                    comm[k] = str(v) if not isinstance(v, (int, str)) else v
        return comm

    def _post_cgi(
        self,
        module: str,
        method: str,
        param: Dict[str, Any],
        *,
        comm_extra: Optional[Dict[str, Any]] = None,
        use_android: bool = False,
        session: Optional[requests.Session] = None,
        timeout: int = 15,
    ) -> Dict[str, Any]:
        client = session or self.http
        payload = {
            "comm": self._build_comm(use_android=use_android, extra=comm_extra),
            "req_0": {
                "module": module,
                "method": method,
                "param": param,
            },
        }
        body_str = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        url = (
            f"https://u.y.qq.com/cgi-bin/musics.fcg"
            f"?format=json&_={int(time.time() * 1000)}&sign={zzc_sign(body_str)}"
        )
        headers = {
            "Content-Type": "application/json;charset=utf-8",
            "Referer": "https://y.qq.com/",
            "Origin": "https://y.qq.com",
            "User-Agent": UA_ANDROID if use_android else UA_WEB,
        }
        resp = client.post(url, data=body_str.encode("utf-8"), headers=headers, timeout=timeout)
        resp.raise_for_status()
        top = resp.json()
        if top.get("code") not in (0, None):
            raise RuntimeError(f"QQ 音乐网关返回异常 code={top.get('code')}")
        sub = top.get("req_0")
        if not isinstance(sub, dict):
            raise RuntimeError("QQ 音乐网关响应缺少 req_0")
        return sub

    # ---------- 扫码登录（支持 QQ 扫码与微信扫码）及 Cookie 登录 ----------

    def create_login_qr(self, qr_type: str = "qq") -> Dict[str, Any]:
        mode = "wx" if str(qr_type or "qq").lower().strip() == "wx" else "qq"
        sess = self.create_worker_session(copy_cookies=False)
        try:
            if mode == "wx":
                page = sess.get(
                    "https://open.weixin.qq.com/connect/qrconnect",
                    params={
                        "appid": "wx48db31d50e334801",
                        "redirect_uri": "https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=https://y.qq.com/",
                        "response_type": "code",
                        "scope": "snsapi_login",
                        "state": "STATE",
                        "href": "https://y.qq.com/mediastyle/music_v17/src/css/popup_wechat.css#wechat_redirect",
                    },
                    timeout=12,
                )
                page.raise_for_status()
                matches = _WX_UUID_RE.findall(page.text or "")
                if not matches:
                    raise RuntimeError("获取微信登录二维码 uuid 失败")
                wx_uuid = matches[0]
                img_resp = sess.get(
                    f"https://open.weixin.qq.com/connect/qrcode/{wx_uuid}",
                    headers={"Referer": "https://open.weixin.qq.com/connect/qrconnect"},
                    timeout=12,
                )
                img_resp.raise_for_status()
                b64 = base64.b64encode(img_resp.content).decode("ascii")
                return {
                    "unikey": f"wx:{wx_uuid}",
                    "qr_image": f"data:image/jpeg;base64,{b64}",
                    "qr_type": "wx",
                    "platform": self.platform_name,
                }

            qr_resp = sess.get(
                "https://ssl.ptlogin2.qq.com/ptqrshow",
                params={
                    "appid": "716027609",
                    "e": "2",
                    "l": "M",
                    "s": "3",
                    "d": "72",
                    "v": "4",
                    "t": str(random.random()),
                    "daid": "383",
                    "pt_3rd_aid": "100497308",
                },
                headers={"Referer": "https://xui.ptlogin2.qq.com/"},
                timeout=12,
            )
            qr_resp.raise_for_status()
            qrsig = qr_resp.cookies.get("qrsig") or ""
            if not qrsig:
                raise RuntimeError("未获取到 QQ 扫码 qrsig Cookie")
            b64 = base64.b64encode(qr_resp.content).decode("ascii")
            return {
                "unikey": f"qq:{qrsig}",
                "qr_image": f"data:image/png;base64,{b64}",
                "qr_type": "qq",
                "platform": self.platform_name,
            }
        finally:
            sess.close()

    def create_qr_login(self, qr_type: str = "qq") -> Dict[str, Any]:
        return self.create_login_qr(qr_type=qr_type)

    def _apply_login_cgi_data(self, data: Dict[str, Any], default_login_type: int) -> None:
        musicid = _parse_numeric_uin(
            data.get("musicid") or data.get("str_musicid") or data.get("uin")
        )
        musickey = str(data.get("musickey") or "").strip()
        if not musicid or not musickey:
            raise RuntimeError(f"QQ 音乐登录换票未返回有效凭证: {data}")
        str_musicid = str(data.get("str_musicid") or musicid)
        encrypt_uin = str(
            data.get("encryptUin") or data.get("encrypt_uin") or self.auth.get("encrypt_uin") or ""
        ).strip()
        login_type = int(data.get("loginType") or data.get("login_type") or default_login_type)
        nick = str(data.get("nick") or data.get("nickname") or "").strip()
        head = str(data.get("headpic") or data.get("logo") or "").strip()

        self.auth.update(
            {
                "musicid": musicid,
                "str_musicid": str_musicid,
                "musickey": musickey,
                "encrypt_uin": encrypt_uin,
                "login_type": login_type,
                "nickname": nick or self.auth.get("nickname") or f"QQ音乐_{musicid}",
                "avatar_url": head or self.auth.get("avatar_url") or "",
            }
        )
        self.http.cookies.clear()
        self._apply_cookies(self.http)
        self._refresh_profile_quietly()
        self._save_session()

    def _authorize_qq_qr(self, sess: requests.Session, uin: str, sigx: str) -> None:
        chk = sess.get(
            "https://ssl.ptlogin2.graph.qq.com/check_sig",
            params={
                "uin": uin,
                "pttype": "1",
                "service": "ptqrlogin",
                "nodirect": "0",
                "ptsigx": sigx,
                "s_url": "https://graph.qq.com/oauth2.0/login_jump",
                "ptlang": "2052",
                "ptredirect": "100",
                "aid": "716027609",
                "daid": "383",
                "j_later": "0",
                "low_login_hour": "0",
                "regmaster": "0",
                "pt_login_type": "3",
                "pt_aid": "0",
                "pt_aaid": "16",
                "pt_light": "0",
                "pt_3rd_aid": "100497308",
            },
            headers={"Referer": "https://xui.ptlogin2.qq.com/"},
            allow_redirects=False,
            timeout=12,
        )
        p_skey = chk.cookies.get("p_skey") or sess.cookies.get("p_skey") or ""
        if not p_skey:
            raise RuntimeError("QQ 互联授权失败：未获取到 p_skey")

        auth_resp = sess.post(
            "https://graph.qq.com/oauth2.0/authorize",
            data={
                "response_type": "code",
                "client_id": "100497308",
                "redirect_uri": "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/",
                "scope": "get_user_info,get_app_friends",
                "state": "state",
                "switch": "",
                "from_ptlogin": "1",
                "src": "1",
                "update_auth": "1",
                "openapi": "1010_1030",
                "g_tk": str(hash33(p_skey, 5381)),
                "auth_time": str(int(time.time() * 1000)),
                "ui": str(uuid.uuid4()),
            },
            cookies=dict(chk.cookies),
            allow_redirects=False,
            timeout=12,
        )
        loc = auth_resp.headers.get("Location") or auth_resp.headers.get("location") or ""
        m_code = re.search(r"(?:[?&]|^)code=([^&#]+)", loc)
        if not m_code:
            raise RuntimeError("QQ 互联授权失败：未获取到 OAuth code")

        sub = self._post_cgi(
            "QQConnectLogin.LoginServer",
            "QQLogin",
            {"code": m_code.group(1)},
            comm_extra={"tmeLoginType": "2"},
            use_android=True,
            session=sess,
        )
        if sub.get("code") != 0:
            raise RuntimeError(f"QQ 音乐登录服务返回 code={sub.get('code')}")
        self._apply_login_cgi_data(sub.get("data") or {}, default_login_type=2)

    def _authorize_wx_qr(self, sess: requests.Session, wx_code: str) -> None:
        sub = self._post_cgi(
            "music.login.LoginServer",
            "Login",
            {"code": wx_code, "strAppid": "wx48db31d50e334801"},
            comm_extra={"tmeLoginType": "1"},
            use_android=True,
            session=sess,
        )
        if sub.get("code") != 0:
            raise RuntimeError(f"微信授权登录 QQ 音乐失败 code={sub.get('code')}")
        self._apply_login_cgi_data(sub.get("data") or {}, default_login_type=1)

    def check_login_qr(self, unikey: str) -> Dict[str, Any]:
        key = str(unikey or "").strip()
        if not key:
            raise ValueError("缺少二维码标识 key")

        sess = self.create_worker_session(copy_cookies=False)
        try:
            if key.startswith("wx:"):
                wx_uuid = key[3:]
                try:
                    resp = sess.get(
                        "https://lp.open.weixin.qq.com/connect/l/qrconnect",
                        params={"uuid": wx_uuid, "_": str(int(time.time() * 1000))},
                        headers={"Referer": "https://open.weixin.qq.com/"},
                        timeout=5,
                    )
                except requests.exceptions.Timeout:
                    return {
                        "code": 801,
                        "message": "等待微信扫码",
                        "logged_in": False,
                        "platform": self.platform_name,
                    }
                m = _WX_STATUS_RE.search(resp.text or "")
                if not m:
                    return {
                        "code": 801,
                        "message": "等待微信扫码",
                        "logged_in": False,
                        "platform": self.platform_name,
                    }
                errcode = int(m.group(1))
                wx_code = m.group(2)
                if errcode == 408:
                    return {"code": 801, "message": "等待微信扫码", "logged_in": False, "platform": self.platform_name}
                if errcode == 404:
                    return {"code": 802, "message": "已扫码，请在微信上确认登录", "logged_in": False, "platform": self.platform_name}
                if errcode == 405 and wx_code:
                    self._authorize_wx_qr(sess, wx_code)
                    status = self.get_login_status()
                    return {
                        "code": 803,
                        "message": "登录成功",
                        "logged_in": True,
                        "account": status,
                        "platform": self.platform_name,
                    }
                return {"code": 800, "message": "二维码已过期或已取消", "logged_in": False, "platform": self.platform_name}

            qrsig = key[3:] if key.startswith("qq:") else key
            resp = sess.get(
                "https://ssl.ptlogin2.qq.com/ptqrlogin",
                params={
                    "u1": "https://graph.qq.com/oauth2.0/login_jump",
                    "ptqrtoken": str(hash33(qrsig)),
                    "ptredirect": "0",
                    "h": "1",
                    "t": "1",
                    "g": "1",
                    "from_ui": "1",
                    "ptlang": "2052",
                    "action": f"0-0-{int(time.time() * 1000)}",
                    "js_ver": "20102616",
                    "js_type": "1",
                    "pt_uistyle": "40",
                    "aid": "716027609",
                    "daid": "383",
                    "pt_3rd_aid": "100497308",
                    "has_onekey": "1",
                },
                headers={"Referer": "https://xui.ptlogin2.qq.com/"},
                cookies={"qrsig": qrsig},
                timeout=10,
            )
            m = _QQ_STATUS_RE.search(resp.text or "")
            if not m:
                raise RuntimeError("解析 QQ 扫码状态响应失败")
            args = _QQ_ARGS_RE.findall(m.group(1))
            if not args or not args[0].isdigit():
                raise RuntimeError("解析 QQ 扫码状态码失败")
            pt_code = int(args[0])
            msg = args[4] if len(args) > 4 else ""
            nick = args[5] if len(args) > 5 else ""

            if pt_code == 66:
                return {"code": 801, "message": msg or "等待手机 QQ 扫码", "logged_in": False, "platform": self.platform_name}
            if pt_code == 67:
                return {
                    "code": 802,
                    "message": msg or "已扫码，请在手机 QQ 上确认",
                    "nickname": nick,
                    "logged_in": False,
                    "platform": self.platform_name,
                }
            if pt_code == 0:
                jump_url = args[2] if len(args) > 2 else ""
                sigx_m = _QQ_SIGX_RE.findall(jump_url)
                uin_m = _QQ_UIN_RE.findall(jump_url)
                if not sigx_m or not uin_m:
                    raise RuntimeError("QQ 扫码回调缺少 ptsigx 或 uin")
                if nick:
                    self.auth["nickname"] = nick
                self._authorize_qq_qr(sess, uin=uin_m[0], sigx=sigx_m[0])
                status = self.get_login_status()
                return {
                    "code": 803,
                    "message": "登录成功",
                    "logged_in": True,
                    "account": status,
                    "platform": self.platform_name,
                }
            return {"code": 800, "message": msg or "二维码已过期", "logged_in": False, "platform": self.platform_name}
        finally:
            sess.close()

    def check_qr_login(self, unikey: str) -> Dict[str, Any]:
        return self.check_login_qr(unikey)

    def _refresh_profile_quietly(self) -> bool:
        """向 QQ 音乐查询登录用户昵称、头像与 encrypt_uin，同时校验凭证是否有效。"""
        musicid = int(self.auth.get("musicid") or 0)
        musickey = str(self.auth.get("musickey") or "")
        if not musicid or not musickey:
            return False

        # 通道 1：Web 个人主页头部接口（兼容网页端 qm_keyst 与客户端 musickey）
        try:
            resp = self.http.get(
                "https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg",
                params={
                    "g_tk": str(self._g_tk()),
                    "format": "json",
                    "inCharset": "utf-8",
                    "outCharset": "utf-8",
                    "notice": "0",
                    "cid": "205360838",
                    "needNewCode": "0",
                    "loginUin": str(musicid),
                    "hostUin": "0",
                    "userid": str(musicid),
                    "reqfrom": "1",
                },
                timeout=10,
            )
            if resp.status_code == 200:
                d = resp.json()
                if d.get("code") == 0:
                    creator = ((d.get("data") or {}).get("creator")) or {}
                    nick = str(creator.get("nick") or "").strip()
                    head = str(creator.get("headpic") or "").strip()
                    euin = str(creator.get("encrypt_uin") or "").strip()
                    if nick:
                        self.auth["nickname"] = nick
                    if head:
                        self.auth["avatar_url"] = head
                    if euin:
                        self.auth["encrypt_uin"] = euin
                    return True
        except Exception:
            pass

        # 通道 2：CGI GetLoginUserInfo
        for use_android in (False, True):
            try:
                sub = self._post_cgi(
                    "music.UserInfo.userInfoServer",
                    "GetLoginUserInfo",
                    {},
                    use_android=use_android,
                    timeout=10,
                )
                if sub.get("code") == 0:
                    info = (sub.get("data") or {}).get("userinfo") or (sub.get("data") or {})
                    nick = str(info.get("nick") or info.get("nickname") or "").strip()
                    head = str(info.get("headpic") or info.get("logo") or "").strip()
                    euin = str(info.get("encrypt_uin") or info.get("encryptUin") or "").strip()
                    if nick:
                        self.auth["nickname"] = nick
                    if head:
                        self.auth["avatar_url"] = head
                    if euin:
                        self.auth["encrypt_uin"] = euin
                    return True
            except Exception:
                continue

        return False

    def login_with_cookie(self, raw_cookie: str) -> Dict[str, Any]:
        text = (raw_cookie or "").strip()
        if not text:
            raise ValueError("请粘贴 QQ 音乐 Cookie（需包含 uin/wxuin 与 qm_keyst/qqmusic_key）")

        parsed: Dict[str, str] = {}
        for part in text.replace("\n", ";").split(";"):
            part = part.strip()
            if "=" in part:
                k, v = part.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"')
                if k:
                    parsed[k] = v

        musickey = parsed.get("qm_keyst") or parsed.get("qqmusic_key") or ""
        raw_uin = (
            parsed.get("uin")
            or parsed.get("wxuin")
            or parsed.get("qqmusic_uin")
            or parsed.get("p_uin")
            or parsed.get("p_luin")
            or ""
        )
        musicid = _parse_numeric_uin(raw_uin)
        if not musickey or not musicid:
            raise ValueError(
                "未检测到有效的 QQ 音乐登录字段，请确认已在 y.qq.com 登录并包含 uin（或 wxuin）与 qm_keyst（或 qqmusic_key）"
            )

        is_wx = bool(parsed.get("wxuin")) or musickey.startswith("W_X_") or parsed.get("login_type") == "2" or parsed.get("tmeLoginType") == "1"
        login_type = 1 if is_wx else 2
        euin = parsed.get("euin") or parsed.get("encrypt_uin") or ""

        self.auth = {
            "musicid": musicid,
            "str_musicid": str(musicid),
            "musickey": musickey,
            "encrypt_uin": euin,
            "login_type": login_type,
            "nickname": f"QQ音乐_{musicid}",
            "avatar_url": "",
            "cookies": parsed,
        }
        self.http.cookies.clear()
        self._apply_cookies(self.http)

        if not self._refresh_profile_quietly():
            self.clear_session()
            raise PermissionError("QQ 音乐 Cookie 验证失败或已过期，请在浏览器重新登录 y.qq.com 后再试")

        self._save_session()
        return self.get_login_status()

    def get_login_status(self) -> Dict[str, Any]:
        musicid = int(self.auth.get("musicid") or 0)
        musickey = str(self.auth.get("musickey") or "")
        if not musicid or not musickey:
            return {"logged_in": False, "platform": self.platform_name}
        if not self._refresh_profile_quietly():
            return {"logged_in": False, "platform": self.platform_name}
        return {
            "logged_in": True,
            "platform": self.platform_name,
            "user_id": musicid,
            "nickname": self.auth.get("nickname") or f"QQ音乐_{musicid}",
            "avatar_url": self.auth.get("avatar_url") or "",
            "encrypt_uin": self.auth.get("encrypt_uin") or "",
        }

    # ---------- 歌单链接解析、用户歌单列表与歌单曲目拉取 ----------

    def _extract_id_from_qq_url(self, url: str) -> Optional[str]:
        parsed = urlparse(url)
        if not _is_allowed_qq_host(parsed.hostname):
            return None
        m_path = re.search(r"/playlist/(\d{5,})", parsed.path or "")
        if m_path:
            return f"qq:{m_path.group(1)}"
        for seg in (parsed.query, parsed.fragment, url):
            if not seg:
                continue
            m_q = re.search(r"(?:[?&]|^)(?:id|tid|disstid)=(\d{5,})", seg)
            if m_q:
                return f"qq:{m_q.group(1)}"
        return None

    def _resolve_qq_short_url(self, short_url: str, max_hops: int = 6) -> str:
        sess = self.create_worker_session(copy_cookies=False)
        current = short_url
        try:
            for _ in range(max_hops):
                parsed = urlparse(current)
                if parsed.scheme not in ("http", "https") or not _is_allowed_qq_host(parsed.hostname):
                    raise ValueError(f"短链跳转不在 QQ 音乐白名单域名内: {parsed.hostname or current}")
                direct = self._extract_id_from_qq_url(current)
                if direct:
                    return direct
                resp = sess.get(current, allow_redirects=False, timeout=10)
                loc = resp.headers.get("Location") or resp.headers.get("location")
                if resp.status_code in (301, 302, 303, 307, 308) and loc:
                    next_url = urljoin(current, loc.strip())
                    if not _is_allowed_qq_host(urlparse(next_url).hostname):
                        raise ValueError("QQ 音乐短链重定向目标域名异常")
                    current = next_url
                    continue
                if resp.status_code == 200 and resp.text:
                    m_html = re.search(r"(?:disstid|playlist/|taoge\.html\?[^\"'<>]*?\bid=)(\d{5,})", resp.text)
                    if m_html:
                        return f"qq:{m_html.group(1)}"
                break
        finally:
            sess.close()
        direct = self._extract_id_from_qq_url(current)
        if direct:
            return direct
        raise ValueError("未能从 QQ 音乐分享链接中解析出歌单 ID")

    def extract_playlist_id(self, raw: Any) -> str:
        text = str(raw or "").strip()
        if not text:
            raise ValueError("请输入 QQ 音乐歌单链接或歌单 ID")
        low = text.lower()
        if low.startswith("qq:dir_"):
            dir_num = text.split("dir_", 1)[1].strip()
            if dir_num.isdigit():
                return f"qq:dir_{int(dir_num)}"
        if low.startswith("dir_") and low[4:].isdigit():
            return f"qq:dir_{int(low[4:])}"
        if low.startswith("qq:"):
            rest = text.split(":", 1)[1].strip()
            if rest.isdigit():
                return f"qq:{rest}"
        if re.fullmatch(r"\d{5,}", text):
            return f"qq:{text}"

        urls = re.findall(r"https?://[^\s<>\"'，。！？；、）】]+", text, re.I)
        for u in urls:
            cleaned = u.rstrip(").,;!?]}'\"")
            if _is_allowed_qq_host(urlparse(cleaned).hostname):
                direct = self._extract_id_from_qq_url(cleaned)
                if direct:
                    return direct
                return self._resolve_qq_short_url(cleaned)

        bare = re.findall(r"\b(?:y\.qq\.com|i\.y\.qq\.com|c6\.y\.qq\.com)/[^\s<>\"'，。！？；、）】]+", text, re.I)
        for b in bare:
            full = f"https://{b.rstrip(').,;!?]}')}"
            direct = self._extract_id_from_qq_url(full)
            if direct:
                return direct
            return self._resolve_qq_short_url(full)

        raise ValueError("未识别到有效的 QQ 音乐歌单链接或 ID")

    def list_user_playlists(self, include_subscribed: bool = False) -> List[Dict[str, Any]]:
        status = self.get_login_status()
        if not status.get("logged_in"):
            raise PermissionError("尚未登录 QQ 音乐，请先登录。")
        musicid = int(self.auth["musicid"])
        euin = str(self.auth.get("encrypt_uin") or "")

        sub = self._post_cgi(
            "music.musicasset.PlaylistBaseRead",
            "GetPlaylistByUin",
            {"uin": str(musicid)},
        )
        if sub.get("code") != 0:
            raise RuntimeError(f"获取 QQ 音乐自建歌单失败（code={sub.get('code')}）")
        data = sub.get("data") or {}
        raw_list = data.get("v_playlist") or []
        deleted_set = {int(x) for x in (data.get("v_delTid") or []) if str(x).isdigit()}

        liked_entry: Optional[Dict[str, Any]] = None
        owned_entries: List[Dict[str, Any]] = []

        for p in raw_list:
            if not isinstance(p, dict) or p.get("invalid"):
                continue
            tid = int(p.get("tid") or p.get("id") or p.get("dissid") or 0)
            if tid and tid in deleted_set:
                continue
            dirid = int(p.get("dirId") or p.get("dirid") or 0)
            name = (p.get("dirName") or p.get("title") or p.get("dissname") or f"歌单_{dirid}").strip()
            cnt = int(p.get("songNum") or p.get("songnum") or p.get("song_cnt") or 0)
            dir_show = int(p.get("dirShow") if p.get("dirShow") is not None else 1)

            if dirid == 201 or (name == "我喜欢" and dirid in (0, 201)):
                liked_entry = {
                    "id": "qq:dir_201",
                    "dirid": 201,
                    "tid": tid,
                    "name": "我喜欢",
                    "trackCount": cnt,
                    "privacy": 10 if dir_show == 0 else 0,
                    "specialType": 5,
                    "is_liked": True,
                    "is_owner": True,
                    "subscribed": False,
                    "creator_name": status.get("nickname") or "",
                    "platform": self.platform_name,
                }
            else:
                pid_str = f"qq:{tid}" if tid else f"qq:dir_{dirid}"
                owned_entries.append(
                    {
                        "id": pid_str,
                        "dirid": dirid,
                        "tid": tid,
                        "name": name,
                        "trackCount": cnt,
                        "privacy": 10 if dir_show == 0 else 0,
                        "specialType": 0,
                        "is_liked": False,
                        "is_owner": True,
                        "subscribed": False,
                        "creator_name": status.get("nickname") or "",
                        "platform": self.platform_name,
                    }
                )

        if liked_entry is None:
            liked_cnt = 0
            try:
                fav_param: Dict[str, Any] = {
                    "disstid": 0,
                    "dirid": 201,
                    "tag": 1,
                    "song_begin": 0,
                    "song_num": 1,
                    "userinfo": 1,
                    "orderlist": 1,
                }
                if euin:
                    fav_param["enc_host_uin"] = euin
                fav_sub = self._post_cgi("music.srfDissInfo.DissInfo", "CgiGetDiss", fav_param)
                if fav_sub.get("code") == 0:
                    liked_cnt = int(((fav_sub.get("data") or {}).get("total_song_num")) or 0)
            except Exception:
                pass
            liked_entry = {
                "id": "qq:dir_201",
                "dirid": 201,
                "tid": 0,
                "name": "我喜欢",
                "trackCount": liked_cnt,
                "privacy": 0,
                "specialType": 5,
                "is_liked": True,
                "is_owner": True,
                "subscribed": False,
                "creator_name": status.get("nickname") or "",
                "platform": self.platform_name,
            }

        result = [liked_entry] + owned_entries

        if include_subscribed and euin:
            try:
                offset = 0
                size = 50
                seen_tids = {int(x["tid"]) for x in result if x.get("tid")}
                for _ in range(10):
                    fav_pl_sub = self._post_cgi(
                        "music.musicasset.PlaylistFavRead",
                        "CgiGetPlaylistFavInfo",
                        {"uin": euin, "offset": offset, "size": size},
                    )
                    if fav_pl_sub.get("code") != 0:
                        break
                    fdata = fav_pl_sub.get("data") or {}
                    v_list = fdata.get("v_list") or []
                    if not v_list:
                        break
                    for fp in v_list:
                        ftid = int(fp.get("tid") or fp.get("id") or fp.get("dissid") or 0)
                        if not ftid or ftid in seen_tids:
                            continue
                        seen_tids.add(ftid)
                        result.append(
                            {
                                "id": f"qq:{ftid}",
                                "dirid": int(fp.get("dirId") or fp.get("dirid") or 0),
                                "tid": ftid,
                                "name": (fp.get("title") or fp.get("dissname") or fp.get("name") or f"歌单_{ftid}").strip(),
                                "trackCount": int(fp.get("songnum") or fp.get("songNum") or 0),
                                "privacy": 0,
                                "specialType": 0,
                                "is_liked": False,
                                "is_owner": False,
                                "subscribed": True,
                                "creator_name": fp.get("nickname") or "",
                                "platform": self.platform_name,
                            }
                        )
                    if not fdata.get("hasmore") or len(v_list) < size:
                        break
                    offset += len(v_list)
            except Exception:
                pass

        return result

    @staticmethod
    def _build_native_wiki(song_raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        lang_id = song_raw.get("language")
        genre_id = song_raw.get("genre")
        bpm_val = int(song_raw.get("bpm") or 0)
        subtitle = str(song_raw.get("subtitle") or "").strip()
        title = str(song_raw.get("title") or song_raw.get("name") or "")

        language = ""
        if isinstance(lang_id, int):
            if lang_id in (1, 2, 3, 4, 5, 6, 7):
                language = QQ_LANGUAGE_MAP.get(lang_id, "")
            elif lang_id == 0 and re.search(r"[\u4e00-\u9fff]", title) and not re.search(r"[\u3040-\u30ff\uac00-\ud7af]", title):
                language = "国语"
            elif lang_id == 9:
                language = "无歌词"

        genres: List[str] = []
        if isinstance(genre_id, int) and genre_id in QQ_GENRE_MAP:
            genres.append(QQ_GENRE_MAP[genre_id])

        ost: List[str] = []
        if subtitle and any(k in subtitle for k in ("电影", "电视剧", "网剧", "动画", "动漫", "游戏", "主题曲", "插曲", "片尾曲", "OST")):
            ost.append(subtitle)

        bpm = bpm_val if bpm_val > 0 else None
        if not (language or genres or bpm or ost):
            return None
        return {
            "genres": genres,
            "tags": [],
            "language": language,
            "bpm": bpm,
            "ost": ost,
            "empty": False,
            "source": "qq_native",
            "fetched_at": int(time.time()),
        }

    @classmethod
    def _map_qq_track(cls, s: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        raw_num_id = s.get("id")
        mid = str(s.get("mid") or "").strip()
        if not raw_num_id and not mid:
            return None
        raw_key = str(raw_num_id) if raw_num_id else mid
        sid = f"qq:{raw_key}"
        qq_type = int(s.get("type") or 0)
        name = str(s.get("title") or s.get("name") or "").strip()
        artists = [
            str(a.get("name") or a.get("title") or "").strip()
            for a in (s.get("singer") or [])
            if isinstance(a, dict) and str(a.get("name") or a.get("title") or "").strip()
        ]
        album_obj = s.get("album") or {}
        album = str(album_obj.get("title") or album_obj.get("name") or "").strip()
        tp_raw = s.get("time_public") or album_obj.get("time_public") or ""
        pub_ms = parse_publish_date_ms(tp_raw)
        dt_ms = int(s.get("interval") or 0) * 1000
        subtitle = str(s.get("subtitle") or "").strip()

        switch = int((s.get("action") or {}).get("switch") or 0)
        pay = s.get("pay") or {}
        if switch > 0 and (switch & 0x2) == 0 and switch <= 65536:
            playable = "unavailable"
        elif int(pay.get("pay_play") or 0) == 1 or int(pay.get("pay_month") or 0) == 1:
            playable = "vip"
        else:
            playable = "ok"

        rec: Dict[str, Any] = {
            "id": sid,
            "raw_id": raw_key,
            "platform": "qq",
            "qq_mid": mid,
            "qq_type": qq_type,
            "name": name,
            "artists": artists,
            "album": album,
            "publishTime": pub_ms,
            "dt": dt_ms,
            "pop": 0,
            "alia": [subtitle] if subtitle else [],
            "playable": playable,
        }
        native_wiki = cls._build_native_wiki(s)
        if native_wiki:
            rec["native_wiki"] = native_wiki
        return rec

    def _fetch_diss_raw(
        self, canonical_pid: str, only_ids: bool = False
    ) -> Tuple[str, int, List[Dict[str, Any]]]:
        is_dir = canonical_pid.startswith("qq:dir_")
        if is_dir:
            dirid = int(canonical_pid.split("dir_", 1)[1])
            disstid = 0
        else:
            dirid = 0
            disstid = int(canonical_pid.split(":", 1)[1])

        euin = str(self.auth.get("encrypt_uin") or "")
        page_size = 300
        begin = 0
        total_expected: Optional[int] = None
        pl_title = ""
        raw_songs: List[Dict[str, Any]] = []
        seen_keys: Set[str] = set()

        for _ in range(40):
            param: Dict[str, Any] = {
                "disstid": disstid,
                "dirid": dirid,
                "tag": 1,
                "song_begin": begin,
                "song_num": page_size,
                "userinfo": 1,
                "orderlist": 1,
                "onlysonglist": 1 if only_ids else 0,
            }
            if is_dir and euin:
                param["enc_host_uin"] = euin
            sub = self._post_cgi("music.srfDissInfo.DissInfo", "CgiGetDiss", param)
            code = sub.get("code")
            if code != 0:
                raise RuntimeError(f"拉取 QQ 音乐歌单 {canonical_pid} 失败（code={code}）")
            data = sub.get("data") or {}
            dirinfo = data.get("dirinfo") or {}
            if not pl_title:
                pl_title = str(dirinfo.get("title") or ("我喜欢" if dirid == 201 else f"QQ歌单_{disstid or dirid}")).strip()
            if total_expected is None:
                total_expected = int(data.get("total_song_num") or dirinfo.get("songnum") or 0)

            batch = data.get("songlist") or []
            if not batch:
                break
            added_in_page = 0
            for item in batch:
                if not isinstance(item, dict):
                    continue
                k = str(item.get("id") or item.get("mid") or "")
                if not k or k in seen_keys:
                    continue
                seen_keys.add(k)
                raw_songs.append(item)
                added_in_page += 1

            hasmore = int(data.get("hasmore") or 0)
            begin += len(batch)
            if added_in_page == 0:
                break
            if total_expected and len(raw_songs) >= total_expected:
                break
            if not hasmore and len(batch) < page_size:
                break
            time.sleep(0.2)

        return pl_title, int(total_expected or len(raw_songs)), raw_songs

    def fetch_playlist_tracks(self, playlist_id: Union[str, int]) -> Dict[str, Any]:
        canonical_pid = self.extract_playlist_id(playlist_id)
        pl_title, total_expected, raw_songs = self._fetch_diss_raw(canonical_pid, only_ids=False)
        songs: List[Dict[str, Any]] = []
        for s in raw_songs:
            mapped = self._map_qq_track(s)
            if mapped:
                songs.append(mapped)
        if not songs:
            raise RuntimeError(
                f"QQ 音乐歌单 {canonical_pid} 未返回任何曲目（可能为空、私密或需要先登录 QQ 音乐）"
            )
        return {
            "playlist_id": canonical_pid,
            "platform": self.platform_name,
            "name": pl_title or f"QQ歌单_{canonical_pid}",
            "trackCount": total_expected or len(songs),
            "fetched_trackIds_count": len(songs),
            "fetched_songs_count": len(songs),
            "updated_at": int(time.time()),
            "songs": songs,
        }

    # ---------- 歌词、搜索、新建歌单与安全写同步 ----------

    def fetch_song_lyric(
        self,
        song_id: Union[str, int],
        session: Optional[requests.Session] = None,
        song_mid: str = "",
    ) -> str:
        client = session or self.http
        s_str = str(song_id or "").strip()
        if s_str.lower().startswith("qq:"):
            s_str = s_str.split(":", 1)[1].strip()
        mid = (song_mid or "").strip()
        if not mid and not s_str.isdigit():
            mid = s_str

        if mid:
            try:
                resp = client.get(
                    "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg",
                    params={
                        "songmid": mid,
                        "format": "json",
                        "nobase64": "1",
                        "g_tk": "5381",
                    },
                    headers={"Referer": "https://y.qq.com/", "User-Agent": UA_WEB},
                    timeout=10,
                )
                resp.raise_for_status()
                data = resp.json()
                if data.get("retcode") == 0 or data.get("code") == 0:
                    lrc = str(data.get("lyric") or "")
                    if lrc and "[" not in lrc:
                        try:
                            lrc = base64.b64decode(lrc).decode("utf-8", errors="replace")
                        except Exception:
                            pass
                    lrc = html.unescape(lrc).strip()
                    if not lrc:
                        return "__NOLYRIC__"
                    return lrc
            except Exception:
                pass

        param: Dict[str, Any] = {
            "crypt": 0,
            "lrc_t": 0,
            "qrc": 0,
            "qrc_t": 0,
            "roma": 0,
            "roma_t": 0,
            "trans": 0,
            "trans_t": 0,
            "type": 1,
        }
        if s_str.isdigit():
            param["songId"] = int(s_str)
        elif mid:
            param["songMid"] = mid
        else:
            return ""

        sub = self._post_cgi(
            "music.musichallSong.PlayLyricInfo",
            "GetPlayLyricInfo",
            param,
            session=client,
            timeout=10,
        )
        if sub.get("code") != 0:
            return ""
        raw_lrc = str((sub.get("data") or {}).get("lyric") or "")
        if not raw_lrc:
            return "__NOLYRIC__"
        if "[" not in raw_lrc:
            try:
                raw_lrc = base64.b64decode(raw_lrc).decode("utf-8", errors="replace")
            except Exception:
                pass
        return html.unescape(raw_lrc).strip() or "__NOLYRIC__"

    def search_track(
        self,
        name: str,
        artists: List[str],
        album: str = "",
        session: Optional[requests.Session] = None,
    ) -> Optional[Dict[str, Any]]:
        clean_name = (name or "").strip()
        if not clean_name:
            return None
        art_part = " ".join((artists or [])[:2]).strip()
        query = f"{clean_name} {art_part}".strip()
        client = session or self.http

        best_score = -999.0
        best_item: Optional[Dict[str, Any]] = None

        # 通道 1：零鉴权高速 smartbox_new.fcg
        try:
            resp = client.get(
                "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg",
                params={
                    "format": "json",
                    "inCharset": "utf-8",
                    "outCharset": "utf-8",
                    "key": query,
                },
                headers={"Referer": "https://y.qq.com/", "User-Agent": UA_WEB},
                timeout=8,
            )
            if resp.status_code == 200:
                items = (((resp.json().get("data") or {}).get("song") or {}).get("itemlist")) or []
                for it in items:
                    cid = str(it.get("id") or "").strip()
                    cmid = str(it.get("mid") or "").strip()
                    cname = str(it.get("name") or "").strip()
                    csinger = str(it.get("singer") or "").strip()
                    if not cid or not cname:
                        continue
                    cartists = [x.strip() for x in re.split(r"[/、&]", csinger) if x.strip()] or ([csinger] if csinger else [])
                    sc = score_track_candidate(clean_name, artists or [], cname, cartists, album, "", "ok")
                    if sc > best_score:
                        best_score = sc
                        best_item = {
                            "id": f"qq:{cid}",
                            "raw_id": cid,
                            "qq_mid": cmid,
                            "qq_type": 0,
                            "name": cname,
                            "artists": cartists,
                            "album": "",
                            "playable": "ok",
                            "platform": self.platform_name,
                        }
        except Exception:
            pass

        if best_item and best_score >= 55.0:
            return best_item

        # 通道 2：完整桌面搜索 CGI 兜底（包含专辑与上下架状态）
        try:
            search_id = str(
                random.randint(1, 20) * 18014398509481984
                + random.randint(0, 4194304) * 4294967296
                + int(time.time() * 1000) % 86400000
            )
            sub = self._post_cgi(
                "music.search.SearchCgiService",
                "DoSearchForQQMusicDesktop",
                {
                    "searchid": search_id,
                    "remoteplace": "txt.yqq.top",
                    "query": query,
                    "search_type": 0,
                    "num_per_page": 8,
                    "page_num": 1,
                },
                session=client,
                timeout=10,
            )
            s_list = ((((sub.get("data") or {}).get("body") or {}).get("song") or {}).get("list")) or []
            for s in s_list:
                mapped = self._map_qq_track(s)
                if not mapped:
                    continue
                sc = score_track_candidate(
                    clean_name,
                    artists or [],
                    mapped["name"],
                    mapped["artists"],
                    album,
                    mapped.get("album", ""),
                    mapped.get("playable", "ok"),
                )
                if sc > best_score:
                    best_score = sc
                    best_item = {
                        "id": mapped["id"],
                        "raw_id": mapped["raw_id"],
                        "qq_mid": mapped.get("qq_mid", ""),
                        "qq_type": mapped.get("qq_type", 0),
                        "name": mapped["name"],
                        "artists": mapped["artists"],
                        "album": mapped.get("album", ""),
                        "playable": mapped.get("playable", "ok"),
                        "platform": self.platform_name,
                    }
        except Exception:
            pass

        if best_item and best_score >= 45.0:
            return best_item
        return None

    @staticmethod
    def _check_not_liked_dir_fast(playlist_id: Union[str, int]) -> None:
        raw = str(playlist_id or "").strip().lower()
        if raw in ("201", "dir_201", "qq:dir_201", "qq:201"):
            raise PermissionError("严禁写入或覆盖 QQ 音乐「我喜欢」原歌单")

    def _resolve_writable_playlist(self, playlist_id: Union[str, int]) -> Tuple[str, int]:
        """解析待写入歌单的 (canonical_id, dirid)，严格禁止写入 dirid == 201「我喜欢」。"""
        self._check_not_liked_dir_fast(playlist_id)
        pls = self.list_user_playlists(include_subscribed=False)
        raw = str(playlist_id or "").strip()
        canonical = raw if raw.startswith("qq:") else (f"qq:{raw}" if raw.isdigit() or raw.startswith("dir_") else raw)

        for pl in pls:
            if (
                str(pl.get("id")) == canonical
                or (raw.isdigit() and (int(pl.get("tid") or -1) == int(raw) or int(pl.get("dirid") or -1) == int(raw)))
            ):
                dirid = int(pl.get("dirid") or 0)
                if dirid == 201 or pl.get("is_liked") or pl.get("specialType") == 5:
                    raise PermissionError("严禁写入或覆盖 QQ 音乐「我喜欢」原歌单")
                if dirid <= 0:
                    raise RuntimeError(f"无法获取 QQ 音乐歌单 {playlist_id} 的可写目录 dirid")
                return str(pl["id"]), dirid

        if canonical.startswith("qq:dir_"):
            dirid = int(canonical.split("dir_", 1)[1])
            if dirid == 201:
                raise PermissionError("严禁写入或覆盖 QQ 音乐「我喜欢」原歌单")
            return canonical, dirid

        raise RuntimeError(f"未在当前 QQ 音乐账号自建歌单中找到目标歌单: {playlist_id}")

    def get_playlist_track_ids(self, playlist_id: Union[str, int]) -> List[str]:
        canonical_pid = self.extract_playlist_id(playlist_id)
        _, _, raw_songs = self._fetch_diss_raw(canonical_pid, only_ids=False)
        out: List[str] = []
        for s in raw_songs:
            rk = s.get("id") or s.get("mid")
            if rk:
                out.append(f"qq:{rk}")
        return out

    def create_playlist(self, name: str, privacy: bool = True) -> Dict[str, Any]:
        clean_name = (name or "").strip()
        if clean_name == "我喜欢":
            raise PermissionError("严禁创建或覆盖与 QQ 音乐「我喜欢」同名的原歌单")
        status = self.get_login_status()
        if not status.get("logged_in"):
            raise PermissionError("尚未登录 QQ 音乐，请先登录。")

        sub = self._post_cgi(
            "music.musicasset.PlaylistBaseWrite",
            "AddPlaylist",
            {"dirName": clean_name},
        )
        data = sub.get("data") or {}
        ret_code = data.get("retCode", sub.get("code", -1))
        if sub.get("code") != 0 or ret_code not in (0, None):
            raise RuntimeError(f"创建 QQ 音乐歌单「{clean_name}」失败: {sub}")
        res_obj = data.get("result") or data
        tid = int(res_obj.get("tid") or data.get("tid") or 0)
        dirid = int(res_obj.get("dirId") or res_obj.get("dirid") or data.get("dirId") or data.get("dirid") or 0)
        pid_str = f"qq:{tid}" if tid else f"qq:dir_{dirid}"
        return {
            "id": pid_str,
            "dirid": dirid,
            "tid": tid,
            "name": res_obj.get("dirName") or clean_name,
            "privacy": 10 if privacy else 0,
            "platform": self.platform_name,
        }

    @staticmethod
    def _normalize_write_entries(target_tracks: List[Any]) -> List[Tuple[str, int, int]]:
        """返回去重后的 [(canonical_qq_id, numeric_song_id, write_song_type), ...]。"""
        entries: List[Tuple[str, int, int]] = []
        seen: Set[int] = set()
        for item in target_tracks:
            if isinstance(item, dict):
                raw = item.get("raw_id") or item.get("id") or ""
                s_type = to_songlist_write_type(int(item.get("qq_type") or 0))
            else:
                raw = item
                s_type = 0
            s_str = str(raw or "").strip()
            if s_str.lower().startswith("qq:"):
                s_str = s_str.split(":", 1)[1].strip()
            if not s_str.isdigit():
                continue
            num_id = int(s_str)
            if num_id <= 0 or num_id in seen:
                continue
            seen.add(num_id)
            entries.append((f"qq:{num_id}", num_id, s_type))
        return entries

    def sync_tracks_incremental(
        self, playlist_id: Union[str, int], target_tracks: List[Any]
    ) -> Dict[str, Any]:
        self._check_not_liked_dir_fast(playlist_id)
        canonical_pid, dirid = self._resolve_writable_playlist(playlist_id)
        _, _, raw_existing = self._fetch_diss_raw(canonical_pid, only_ids=False)
        existing_num_ids = {int(s["id"]) for s in raw_existing if str(s.get("id") or "").isdigit()}

        norm_entries = self._normalize_write_entries(target_tracks)
        to_add = [e for e in norm_entries if e[1] not in existing_num_ids]
        if not to_add:
            return {
                "playlist_id": canonical_pid,
                "added": 0,
                "skipped": len(norm_entries),
                "errors": [],
            }

        added = 0
        errors: List[str] = []
        batch_size = 50
        to_add_ordered = list(reversed(to_add))
        for i in range(0, len(to_add_ordered), batch_size):
            batch = to_add_ordered[i : i + batch_size]
            v_song_info = [{"songType": st, "songId": num_id} for _, num_id, st in batch]
            try:
                sub = self._post_cgi(
                    "music.musicasset.PlaylistDetailWrite",
                    "AddSonglist",
                    {"dirId": dirid, "v_songInfo": v_song_info},
                )
                d = sub.get("data") or {}
                if sub.get("code") == 0 and d.get("retCode", 0) == 0:
                    added += len(batch)
                else:
                    errors.append(f"QQ 音乐写入批次 {i // batch_size + 1} 异常: {sub}")
            except Exception as exc:
                errors.append(f"QQ 音乐写入批次 {i // batch_size + 1} 失败: {exc}")
            if i + batch_size < len(to_add_ordered):
                time.sleep(0.6)

        return {
            "playlist_id": canonical_pid,
            "added": added,
            "skipped": len(norm_entries) - len(to_add),
            "errors": errors,
        }

    def replace_playlist_tracks(
        self, playlist_id: Union[str, int], target_tracks: List[Any]
    ) -> Dict[str, Any]:
        """差量覆写刷新 QQ 音乐歌单：严格拦截 dirid==201，先增后删防风控清库。"""
        self._check_not_liked_dir_fast(playlist_id)
        canonical_pid, dirid = self._resolve_writable_playlist(playlist_id)
        _, _, raw_existing = self._fetch_diss_raw(canonical_pid, only_ids=False)
        existing_map: Dict[int, int] = {}
        for s in raw_existing:
            if str(s.get("id") or "").isdigit():
                existing_map[int(s["id"])] = to_songlist_write_type(int(s.get("type") or 0))

        norm_entries = self._normalize_write_entries(target_tracks)
        target_num_set = {e[1] for e in norm_entries}

        to_add = [e for e in norm_entries if e[1] not in existing_map]
        to_remove = [(num_id, st) for num_id, st in existing_map.items() if num_id not in target_num_set]

        errors: List[str] = []
        added = 0
        removed = 0
        batch_size = 50

        to_add_ordered = list(reversed(to_add))
        for i in range(0, len(to_add_ordered), batch_size):
            batch = to_add_ordered[i : i + batch_size]
            v_song_info = [{"songType": st, "songId": num_id} for _, num_id, st in batch]
            try:
                sub = self._post_cgi(
                    "music.musicasset.PlaylistDetailWrite",
                    "AddSonglist",
                    {"dirId": dirid, "v_songInfo": v_song_info},
                )
                d = sub.get("data") or {}
                if sub.get("code") == 0 and d.get("retCode", 0) == 0:
                    added += len(batch)
                else:
                    errors.append(f"QQ 音乐新增批次 {i // batch_size + 1} 异常: {sub}")
            except Exception as exc:
                errors.append(f"QQ 音乐新增批次 {i // batch_size + 1} 失败: {exc}")
            if i + batch_size < len(to_add_ordered):
                time.sleep(0.6)

        if errors:
            errors.append("新增阶段存在异常，已自动中止删除旧曲以保护原歌单安全")
            return {
                "playlist_id": canonical_pid,
                "added": added,
                "removed": 0,
                "skipped": len(norm_entries) - len(to_add),
                "errors": errors,
            }

        if to_add and to_remove:
            time.sleep(0.5)

        for i in range(0, len(to_remove), batch_size):
            batch_rem = to_remove[i : i + batch_size]
            v_del_info = [{"songType": st, "songId": num_id} for num_id, st in batch_rem]
            try:
                sub = self._post_cgi(
                    "music.musicasset.PlaylistDetailWrite",
                    "DelSonglist",
                    {"dirId": dirid, "v_songInfo": v_del_info},
                )
                d = sub.get("data") or {}
                if sub.get("code") == 0 and d.get("retCode", 0) == 0:
                    removed += len(batch_rem)
                else:
                    errors.append(f"QQ 音乐删除旧曲批次 {i // batch_size + 1} 异常: {sub}")
            except Exception as exc:
                errors.append(f"QQ 音乐删除旧曲批次 {i // batch_size + 1} 失败: {exc}")
            if i + batch_size < len(to_remove):
                time.sleep(0.5)

        return {
            "playlist_id": canonical_pid,
            "added": added,
            "removed": removed,
            "skipped": len(norm_entries) - len(to_add),
            "errors": errors,
        }
