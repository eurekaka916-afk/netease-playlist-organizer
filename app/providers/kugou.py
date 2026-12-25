# -*- coding: utf-8 -*-
"""酷狗音乐 Provider：统一 gateway.kugou.com + x-router 路由、扫码/凭证登录、短链与歌单拉取及默认收藏写保护。"""
import base64
import hashlib
import html
import io
import json
import re
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple, Union
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import qrcode
import qrcode.image.svg
import requests

from .base import (
    MusicProvider,
    atomic_write_private_json,
    parse_publish_date_ms,
    score_track_candidate,
    should_use_env_proxy,
)

GATEWAY_BASE = "https://gateway.kugou.com"
LOGIN_USER_BASE = "https://login-user.kugou.com"
LYRICS_BASE = "https://lyrics.kugou.com"

APPID = 1005
SRCAPPID = 2919
CLIENTVER = 20489

WEB_SALT = "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt"
ANDROID_SALT = "OIlwieks28dk2k092lksi2UIkp"

UA_WEB = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)
UA_ANDROID = "Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi"
UA_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15"

ALLOWED_KUGOU_DOMAINS = ("kugou.com", "kugou.cn")

_EM_TAG_RE = re.compile(r"</?em>", re.I)
_FILE_EXT_RE = re.compile(r"\.(?:mp3|flac|wav|ogg|m4a|ape|aac)$", re.I)
_COLLECTION_RE = re.compile(r"(collection_\d+_\d+_\d+_\d+)")

KG_LANG_ALIASES: Dict[str, str] = {
    "国语": "国语",
    "中文": "国语",
    "华语": "国语",
    "普通话": "国语",
    "粤语": "粤语",
    "英语": "英语",
    "英文": "英语",
    "欧美": "英语",
    "日语": "日语",
    "日文": "日语",
    "韩语": "韩语",
    "韩文": "韩语",
    "法语": "法语",
    "西班牙语": "西班牙语",
    "泰语": "泰语",
    "纯音乐": "无歌词",
}


def md5_hex(s: str) -> str:
    return hashlib.md5(s.encode("utf-8")).hexdigest()


def kg_sig_web(params: Dict[str, Any], data: str = "") -> str:
    """酷狗 Web 端 signatureWebParams 签名算法。"""
    ps = "".join(sorted(f"{k}={v}" for k, v in params.items()))
    return md5_hex(f"{WEB_SALT}{ps}{data}{WEB_SALT}")


def kg_sig_android(params: Dict[str, Any], data: str = "") -> str:
    """酷狗 Android 端 signatureAndroidParams 签名算法。"""
    items: List[str] = []
    for k in sorted(params.keys()):
        v = params[k]
        if isinstance(v, (dict, list)):
            v = json.dumps(v, separators=(",", ":"), ensure_ascii=False)
        items.append(f"{k}={v}")
    return md5_hex(f"{ANDROID_SALT}{''.join(items)}{data}{ANDROID_SALT}")


def _is_allowed_kugou_host(hostname: Optional[str]) -> bool:
    if not hostname:
        return False
    host = hostname.lower().strip(".")
    for dom in ALLOWED_KUGOU_DOMAINS:
        if host == dom or host.endswith("." + dom):
            return True
    return False


def split_kugou_artist_and_title(
    raw_name: str, singerinfo: Any = None, fallback_singer: str = ""
) -> Tuple[str, List[str]]:
    """将酷狗常见的 '歌手A、歌手B - 歌名' 干净拆分为纯歌名与歌手列表。"""
    cleaned = _EM_TAG_RE.sub("", str(raw_name or "")).strip()
    cleaned = _FILE_EXT_RE.sub("", cleaned).strip()

    artists: List[str] = []
    if isinstance(singerinfo, list):
        for item in singerinfo:
            if isinstance(item, dict):
                aname = _EM_TAG_RE.sub("", str(item.get("name") or item.get("author_name") or "")).strip()
                if aname and aname not in artists:
                    artists.append(aname)
    if not artists and fallback_singer:
        fb = _EM_TAG_RE.sub("", str(fallback_singer)).strip()
        for part in re.split(r"[、/&,，]", fb):
            p = part.strip()
            if p and p not in artists:
                artists.append(p)

    title = cleaned
    if " - " in cleaned:
        left, right = cleaned.split(" - ", 1)
        left_s = left.strip()
        right_s = right.strip()
        if right_s:
            if not artists:
                for part in re.split(r"[、/&,，]", left_s):
                    p = part.strip()
                    if p and p not in artists:
                        artists.append(p)
                title = right_s
            else:
                joined_low = " ".join(artists).lower()
                left_low = left_s.lower()
                if any(a.lower() in left_low for a in artists) or left_low in joined_low:
                    title = right_s
                else:
                    # 酷狗 name 字段固定格式为 '歌手 - 歌名'
                    title = right_s

    return title or cleaned, artists


class KugouProvider(MusicProvider):
    """酷狗音乐适配器实现。"""

    platform_name = "kugou"

    def __init__(self, session_file: Path):
        self.session_file = session_file
        self.auth: Dict[str, Any] = {
            "userid": 0,
            "token": "",
            "mid": md5_hex(str(uuid.uuid4())),
            "dfid": "-",
            "nickname": "",
            "avatar_url": "",
        }
        self.http = self.create_worker_session(copy_cookies=False)
        self._gid_title_cache: Dict[str, str] = {}
        self._listid_meta_cache: Dict[int, Dict[str, Any]] = {}
        self._load_session()

    def create_worker_session(self, copy_cookies: bool = True) -> requests.Session:
        sess = requests.Session()
        sess.trust_env = should_use_env_proxy()
        sess.headers.update({"User-Agent": UA_ANDROID})
        return sess

    def _load_session(self) -> None:
        if not self.session_file.exists():
            return
        try:
            saved = json.loads(self.session_file.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                for k in ("userid", "token", "mid", "dfid", "nickname", "avatar_url"):
                    if k in saved and saved[k] is not None:
                        self.auth[k] = saved[k]
                if saved.get("avatar") and not self.auth.get("avatar_url"):
                    self.auth["avatar_url"] = saved["avatar"]
        except Exception:
            pass

    def _save_session(self) -> None:
        payload = {
            "platform": self.platform_name,
            "updated_at": int(time.time()),
            "userid": int(self.auth.get("userid") or 0),
            "token": str(self.auth.get("token") or ""),
            "mid": str(self.auth.get("mid") or md5_hex(str(uuid.uuid4()))),
            "dfid": str(self.auth.get("dfid") or "-"),
            "nickname": str(self.auth.get("nickname") or ""),
            "avatar": str(self.auth.get("avatar_url") or ""),
            "avatar_url": str(self.auth.get("avatar_url") or ""),
        }
        atomic_write_private_json(self.session_file, payload)

    def clear_session(self) -> None:
        keep_mid = self.auth.get("mid") or md5_hex(str(uuid.uuid4()))
        self.auth = {
            "userid": 0,
            "token": "",
            "mid": keep_mid,
            "dfid": "-",
            "nickname": "",
            "avatar_url": "",
        }
        self.http.cookies.clear()
        if self.session_file.exists():
            self.session_file.unlink()

    def _gateway_request(
        self,
        method: str,
        path: str,
        *,
        params: Optional[Dict[str, Any]] = None,
        body_obj: Optional[Dict[str, Any]] = None,
        x_router: Optional[str] = None,
        sig_mode: str = "android",
        include_auth_params: bool = True,
        session: Optional[requests.Session] = None,
        timeout: int = 12,
    ) -> Dict[str, Any]:
        client = session or self.http
        ct = int(time.time())
        mid = str(self.auth.get("mid") or md5_hex("kugou-mid"))
        dfid = str(self.auth.get("dfid") or "-")
        p: Dict[str, Any] = {
            "dfid": dfid,
            "mid": mid,
            "uuid": "-",
            "appid": APPID,
            "clientver": CLIENTVER,
            "clienttime": ct,
        }
        userid = int(self.auth.get("userid") or 0)
        token = str(self.auth.get("token") or "")
        if include_auth_params and userid and token:
            p["userid"] = userid
            p["token"] = token
        if params:
            p.update(params)

        body_str = (
            json.dumps(body_obj, separators=(",", ":"), ensure_ascii=False)
            if body_obj is not None
            else ""
        )
        p["signature"] = (
            kg_sig_web(p, body_str) if sig_mode == "web" else kg_sig_android(p, body_str)
        )

        hdrs: Dict[str, str] = {
            "User-Agent": UA_WEB if sig_mode == "web" else UA_ANDROID,
            "dfid": dfid,
            "mid": mid,
            "clienttime": str(p["clienttime"]),
            "kg-rc": "1",
            "kg-thash": "5d816a0",
            "kg-rec": "1",
            "kg-rf": "B9EDA08A64250DEFFBCADDEE00F8F25F",
        }
        if x_router:
            hdrs["x-router"] = x_router
        url = f"{GATEWAY_BASE}{path}"
        if body_obj is not None:
            hdrs["Content-Type"] = "application/json;charset=utf-8"
            resp = client.request(
                method.upper(),
                url,
                params=p,
                data=body_str.encode("utf-8"),
                headers=hdrs,
                timeout=timeout,
            )
        else:
            resp = client.request(method.upper(), url, params=p, headers=hdrs, timeout=timeout)
        resp.raise_for_status()
        return resp.json()

    # ---------- 扫码登录与 Cookie/凭证登录 ----------

    def _login_qr_request(self, path: str, params: Dict[str, Any]) -> Dict[str, Any]:
        """优先直连 login-user.kugou.com（响应约 300ms，规避 gateway.kugou.com 偶发 12s 连接超时），失败时回退网关。"""
        ct = int(time.time())
        mid = str(self.auth.get("mid") or md5_hex("kugou-mid"))
        dfid = str(self.auth.get("dfid") or "-")
        p: Dict[str, Any] = {
            "dfid": dfid,
            "mid": mid,
            "uuid": "-",
            "appid": APPID,
            "clientver": CLIENTVER,
            "clienttime": ct,
        }
        p.update(params)
        p["signature"] = kg_sig_web(p, "")
        hdrs = {
            "User-Agent": UA_WEB,
            "Referer": "https://www.kugou.com/",
        }
        last_err: Optional[Exception] = None
        try:
            resp = self.http.get(f"{LOGIN_USER_BASE}{path}", params=p, headers=hdrs, timeout=6)
            resp.raise_for_status()
            data = resp.json()
            if isinstance(data, dict):
                return data
        except Exception as exc:
            last_err = exc

        for router in ("login-user.kugou.com", "login.user.kugou.com"):
            try:
                return self._gateway_request(
                    "GET",
                    path,
                    params=params,
                    x_router=router,
                    sig_mode="web",
                    include_auth_params=False,
                    timeout=8,
                )
            except Exception as exc:
                last_err = exc
        raise RuntimeError(f"酷狗登录服务连接超时或不可用: {last_err}")

    def create_login_qr(self, qr_type: str = "kugou") -> Dict[str, Any]:
        res = self._login_qr_request(
            "/v2/qrcode",
            {
                "appid": 1001,
                "type": 1,
                "plat": 4,
                "srcappid": SRCAPPID,
                "qrcode_txt": f"https://h5.kugou.com/apps/loginQRCode/html/index.html?appid={APPID}&",
            },
        )
        data_obj = res.get("data") or {}
        qr_key = str(data_obj.get("qrcode") or "").strip()
        if not qr_key:
            raise RuntimeError(f"获取酷狗扫码二维码失败: {res}")

        raw_img = str(data_obj.get("qrcode_img") or "").strip()
        if raw_img:
            qr_image = raw_img if raw_img.startswith("data:image") else f"data:image/png;base64,{raw_img}"
            return {
                "unikey": qr_key,
                "qr_image": qr_image,
                "platform": self.platform_name,
            }

        qr_url = f"https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode={qr_key}"
        qr = qrcode.QRCode(border=2, box_size=8)
        qr.add_data(qr_url)
        qr.make(fit=True)
        svg_img = qr.make_image(image_factory=qrcode.image.svg.SvgPathImage)
        buf = io.BytesIO()
        svg_img.save(buf)
        return {
            "unikey": qr_key,
            "qr_url": qr_url,
            "qr_svg": buf.getvalue().decode("utf-8"),
            "platform": self.platform_name,
        }

    def create_qr_login(self, qr_type: str = "kugou") -> Dict[str, Any]:
        return self.create_login_qr(qr_type=qr_type)

    def check_login_qr(self, unikey: str) -> Dict[str, Any]:
        key = str(unikey or "").strip()
        if not key:
            raise ValueError("缺少酷狗二维码 key")

        res = self._login_qr_request(
            "/v2/get_userinfo_qrcode",
            {
                "appid": APPID,
                "plat": 4,
                "srcappid": SRCAPPID,
                "qrcode": key,
            },
        )
        d = res.get("data")
        if not isinstance(d, dict):
            raise RuntimeError(f"检查酷狗二维码状态失败: {res}")

        st = int(d.get("status") if d.get("status") is not None else 1)
        if st in (0, 3):
            msg = "已取消登录，请重新生成二维码" if st == 3 else "二维码已过期"
            return {"code": 800, "message": msg, "logged_in": False, "platform": self.platform_name}
        if st == 1:
            return {"code": 801, "message": "等待酷狗 App 扫码", "logged_in": False, "platform": self.platform_name}
        if st == 2:
            return {
                "code": 802,
                "message": "已扫码，请在酷狗 App 上确认登录",
                "nickname": str(d.get("nickname") or ""),
                "avatar": str(d.get("pic") or ""),
                "logged_in": False,
                "platform": self.platform_name,
            }
        if st == 4:
            uid = int(d.get("userid") or 0)
            tok = str(d.get("token") or "").strip()
            if not uid or not tok:
                raise RuntimeError(f"酷狗扫码成功但缺少 userid/token: {d}")
            self.auth["userid"] = uid
            self.auth["token"] = tok
            self.auth["nickname"] = str(d.get("nickname") or f"酷狗用户_{uid}").strip()
            self.auth["avatar_url"] = str(d.get("pic") or "").strip()
            self._save_session()
            return {
                "code": 803,
                "message": "登录成功",
                "logged_in": True,
                "account": self.get_login_status(),
                "platform": self.platform_name,
            }
        return {"code": 800, "message": f"未知二维码状态 ({st})", "logged_in": False, "platform": self.platform_name}

    def check_qr_login(self, unikey: str) -> Dict[str, Any]:
        return self.check_login_qr(unikey)

    def login_with_cookie(self, raw_cookie: str) -> Dict[str, Any]:
        text = (raw_cookie or "").strip()
        if not text:
            raise ValueError("请粘贴酷狗登录凭证（userid 与 token，或浏览器 Cookie）")

        parsed: Dict[str, str] = {}
        for part in text.replace("\n", ";").split(";"):
            part = part.strip()
            if "=" in part:
                k, v = part.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"')
                if k:
                    parsed[k] = v

        # 兼容酷狗网页版复合 KuGoo Cookie: KugooID=xxx&t=yyy&NickName=zzz
        if "KuGoo" in parsed and "&" in parsed["KuGoo"]:
            for sub in parsed["KuGoo"].split("&"):
                if "=" in sub:
                    sk, sv = sub.split("=", 1)
                    parsed.setdefault(sk.strip(), sv.strip())

        raw_uid = parsed.get("userid") or parsed.get("KugooID") or parsed.get("uid") or ""
        tok = parsed.get("token") or parsed.get("t") or ""
        nick_hint = unquote(parsed.get("NickName") or parsed.get("nickname") or "").strip()

        if not str(raw_uid).isdigit() or not tok:
            raise ValueError("未检测到有效的 userid（或 KugooID）与 token（或 t）字段")

        self.auth["userid"] = int(raw_uid)
        self.auth["token"] = tok
        if parsed.get("dfid"):
            self.auth["dfid"] = parsed["dfid"]
        if parsed.get("mid") or parsed.get("kg_mid"):
            self.auth["mid"] = parsed.get("mid") or parsed.get("kg_mid")
        if nick_hint:
            self.auth["nickname"] = nick_hint
        elif not self.auth.get("nickname"):
            self.auth["nickname"] = f"酷狗用户_{raw_uid}"

        # 调用云歌单列表验证 userid + token 是否真实有效
        try:
            self._fetch_cloud_playlists_page(page=1, pagesize=5)
        except Exception as exc:
            self.clear_session()
            raise PermissionError(f"酷狗登录凭证验证失败或已过期: {exc}")

        self._save_session()
        return self.get_login_status()

    def get_login_status(self) -> Dict[str, Any]:
        uid = int(self.auth.get("userid") or 0)
        tok = str(self.auth.get("token") or "").strip()
        if not uid or not tok:
            return {"logged_in": False, "platform": self.platform_name}
        return {
            "logged_in": True,
            "platform": self.platform_name,
            "user_id": uid,
            "nickname": self.auth.get("nickname") or f"酷狗用户_{uid}",
            "avatar_url": self.auth.get("avatar_url") or "",
        }

    # ---------- 用户云歌单与公开/分享歌单解析 ----------

    def _fetch_cloud_playlists_page(self, page: int = 1, pagesize: int = 60) -> Dict[str, Any]:
        uid = int(self.auth.get("userid") or 0)
        tok = str(self.auth.get("token") or "")
        if not uid or not tok:
            raise PermissionError("尚未登录酷狗音乐")
        res = self._gateway_request(
            "POST",
            "/v7/get_all_list",
            params={"plat": 1, "userid": uid, "token": tok},
            body_obj={
                "userid": uid,
                "token": tok,
                "total_ver": 979,
                "type": 2,
                "page": page,
                "pagesize": pagesize,
            },
            x_router="cloudlist.service.kugou.com",
        )
        if res.get("status") != 1 or int(res.get("error_code") or 0) != 0:
            raise RuntimeError(f"读取酷狗账号歌单失败（err={res.get('error_code')}）: {res.get('error') or res}")
        return res.get("data") or {}

    def list_user_playlists(self, include_subscribed: bool = False) -> List[Dict[str, Any]]:
        status = self.get_login_status()
        if not status.get("logged_in"):
            raise PermissionError("尚未登录酷狗音乐，请先登录。")
        uid = int(self.auth["userid"])

        result: List[Dict[str, Any]] = []
        seen_listids: Set[int] = set()
        pagesize = 60
        for page in range(1, 15):
            data = self._fetch_cloud_playlists_page(page=page, pagesize=pagesize)
            info_list = data.get("info") or []
            if not info_list:
                break
            new_cnt = 0
            for pl in info_list:
                if not isinstance(pl, dict):
                    continue
                listid = int(pl.get("listid") or 0)
                if not listid or listid in seen_listids:
                    continue
                seen_listids.add(listid)
                new_cnt += 1

                name = str(pl.get("name") or f"歌单_{listid}").strip()
                create_uid = int(pl.get("list_create_userid") or uid)
                is_owner = (create_uid == uid) or (listid in (1, 2))
                if not is_owner and not include_subscribed:
                    continue
                is_liked = (listid in (1, 2)) or (name in ("我喜欢", "默认收藏"))
                gid = str(pl.get("global_collection_id") or pl.get("list_create_gid") or "").strip()
                if not gid and is_owner and uid:
                    gid = f"collection_3_{uid}_{listid}_0"
                track_cnt = int(pl.get("count") or 0)
                self._listid_meta_cache[listid] = {
                    "gid": gid,
                    "name": name,
                    "count": track_cnt,
                    "is_owner": is_owner,
                }
                result.append(
                    {
                        "id": f"kugou:list_{listid}",
                        "listid": listid,
                        "global_collection_id": gid,
                        "name": name,
                        "trackCount": track_cnt,
                        "privacy": 10 if int(pl.get("is_pri") or 0) == 1 else 0,
                        "specialType": 5 if is_liked else 0,
                        "is_liked": is_liked,
                        "is_owner": is_owner,
                        "creator_name": str(pl.get("list_create_username") or ""),
                        "platform": self.platform_name,
                    }
                )
            if len(info_list) < pagesize or new_cnt == 0:
                break
            time.sleep(0.15)
        # 优先将有歌曲的「我喜欢」排在最前，避免空「默认收藏」（0 首）抢占首位默认勾选
        result.sort(
            key=lambda x: (
                0 if (x.get("is_liked") and (x.get("trackCount") or 0) > 0 and x.get("name") == "我喜欢") else (
                    1 if (x.get("is_liked") and (x.get("trackCount") or 0) > 0) else (
                        2 if not x.get("is_liked") else 3
                    )
                )
            )
        )
        return result

    def _resolve_specialid_to_gid(self, specialid: str) -> Tuple[str, str]:
        """将酷狗数字 specialid 转换为 global_collection_id 与标题。"""
        sess = self.create_worker_session(copy_cookies=False)
        try:
            html_resp = sess.get(
                f"https://www.kugou.com/yy/special/single/{specialid}.html",
                headers={"User-Agent": UA_WEB},
                timeout=10,
            )
            if html_resp.status_code == 200 and html_resp.text:
                m_col = _COLLECTION_RE.search(html_resp.text)
                title = ""
                m_t = re.search(r"<title>(.*?)</title>", html_resp.text, re.S | re.I)
                if m_t:
                    title = html.unescape(m_t.group(1)).split("_")[0].split("-")[0].strip()
                if m_col:
                    col_id = m_col.group(1)
                    if title:
                        self._gid_title_cache[col_id] = title
                    return f"kugou:{col_id}", title
        except Exception:
            pass
        finally:
            sess.close()
        return f"kugou:special_{specialid}", ""

    def _extract_kugou_target_from_url(self, url: str) -> Optional[str]:
        parsed = urlparse(url)
        if not _is_allowed_kugou_host(parsed.hostname):
            return None
        m_col = _COLLECTION_RE.search(url)
        if m_col:
            return f"kugou:{m_col.group(1)}"

        qs = parse_qs(parsed.query or "")
        for key in ("global_specialid", "global_collection_id", "gid"):
            vals = qs.get(key) or []
            if vals and vals[0].strip():
                v = vals[0].strip()
                return v if v.startswith("kugou:") else f"kugou:{v}"

        m_single = re.search(r"/(?:special/single|plist/list)/(\d+)", parsed.path or "")
        if m_single:
            gid, _ = self._resolve_specialid_to_gid(m_single.group(1))
            return gid

        sp_vals = qs.get("specialid") or []
        if sp_vals:
            sp = sp_vals[0].strip()
            if sp.isdigit() and int(sp) > 0:
                gid, _ = self._resolve_specialid_to_gid(sp)
                return gid
        return None

    def _resolve_kugou_short_url(self, short_url: str, max_hops: int = 6) -> str:
        sess = self.create_worker_session(copy_cookies=False)
        sess.headers.update({"User-Agent": UA_WEB})
        current = short_url
        try:
            for _ in range(max_hops):
                parsed = urlparse(current)
                if parsed.scheme not in ("http", "https") or not _is_allowed_kugou_host(parsed.hostname):
                    raise ValueError(f"酷狗短链跳转域名不在安全白名单内: {parsed.hostname or current}")
                direct = self._extract_kugou_target_from_url(current)
                if direct:
                    return direct
                resp = sess.get(current, allow_redirects=False, timeout=10)
                loc = resp.headers.get("Location") or resp.headers.get("location")
                if resp.status_code in (301, 302, 303, 307, 308) and loc:
                    next_url = urljoin(current, loc.strip())
                    if not _is_allowed_kugou_host(urlparse(next_url).hostname):
                        raise ValueError("酷狗短链重定向域名被安全拦截")
                    current = next_url
                    continue
                if resp.status_code == 200 and resp.text:
                    m_col = _COLLECTION_RE.search(resp.text)
                    if m_col:
                        return f"kugou:{m_col.group(1)}"
                    m_sp = re.search(r"(?:special/single/|specialid[\"'\s:=]+)(\d{4,})", resp.text)
                    if m_sp:
                        gid, _ = self._resolve_specialid_to_gid(m_sp.group(1))
                        return gid
                break
        finally:
            sess.close()
        direct = self._extract_kugou_target_from_url(current)
        if direct:
            return direct
        raise ValueError("无法从酷狗分享链接中解析出有效的歌单标识")

    def extract_playlist_id(self, raw: Any) -> str:
        text = str(raw or "").strip()
        if not text:
            raise ValueError("请输入酷狗歌单分享链接或歌单 ID")
        low = text.lower()
        if low.startswith("kugou:list_"):
            num = text.split("list_", 1)[1].strip()
            if num.isdigit():
                return f"kugou:list_{int(num)}"
        if low.startswith("list_") and low[5:].isdigit():
            return f"kugou:list_{int(low[5:])}"
        if low.startswith("kugou:collection_") or low.startswith("kugou:special_"):
            return f"kugou:{text.split(':', 1)[1].strip()}"
        m_col = _COLLECTION_RE.search(text)
        if m_col and "http" not in low:
            return f"kugou:{m_col.group(1)}"
        if low.startswith("kugou:"):
            rest = text.split(":", 1)[1].strip()
            if rest.isdigit():
                gid, _ = self._resolve_specialid_to_gid(rest)
                return gid
            return f"kugou:{rest}"
        if re.fullmatch(r"\d{4,}", text):
            gid, _ = self._resolve_specialid_to_gid(text)
            return gid

        urls = re.findall(r"https?://[^\s<>\"'，。！？；、）】]+", text, re.I)
        for u in urls:
            cleaned = u.rstrip(").,;!?]}'\"")
            if _is_allowed_kugou_host(urlparse(cleaned).hostname):
                return self._resolve_kugou_short_url(cleaned)

        bare = re.findall(
            r"\b(?:t1\.kugou\.com|t\.service\.kugou\.com|m\.kugou\.com|www\.kugou\.com|activity\.kugou\.com)/[^\s<>\"'，。！？；、）】]+",
            text,
            re.I,
        )
        for b in bare:
            return self._resolve_kugou_short_url(f"https://{b.rstrip(').,;!?]}')}")

        raise ValueError("未识别到有效的酷狗歌单链接或 ID")

    @staticmethod
    def _map_kugou_track(t: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        h = str(t.get("hash") or t.get("FileHash") or "").strip().upper()
        raw_name = str(t.get("name") or t.get("filename") or t.get("SongName") or "").strip()
        if not h and not raw_name:
            return None
        title, artists = split_kugou_artist_and_title(
            raw_name,
            singerinfo=t.get("singerinfo"),
            fallback_singer=str(t.get("singername") or t.get("SingerName") or ""),
        )
        album_obj = t.get("albuminfo") if isinstance(t.get("albuminfo"), dict) else {}
        album = _EM_TAG_RE.sub(
            "",
            str(album_obj.get("name") or t.get("album_name") or t.get("AlbumName") or ""),
        ).strip()
        kg_album_id = int(t.get("album_id") or album_obj.get("id") or t.get("AlbumID") or 0)
        kg_mixsongid = int(
            t.get("mixsongid")
            or t.get("add_mixsongid")
            or t.get("album_audio_id")
            or t.get("MixSongID")
            or 0
        )
        kg_fileid = int(t.get("fileid") or 0)

        pub_ms = parse_publish_date_ms(t.get("publish_date") or t.get("PublishDate") or "")
        raw_dt = int(t.get("timelen") or t.get("duration") or t.get("Duration") or 0)
        dt_ms = raw_dt * 1000 if 0 < raw_dt < 2000 else raw_dt

        priv = int(t.get("privilege") if t.get("privilege") is not None else (t.get("Privilege") or 0))
        pay_type = int(t.get("pay_type") if t.get("pay_type") is not None else (t.get("PayType") or 0))
        if priv == 0 and not h:
            playable = "unavailable"
        elif priv == 10 or pay_type in (1, 2, 3):
            playable = "vip"
        else:
            playable = "ok"

        sid_key = h if h else f"nohash_{kg_mixsongid or md5_hex(raw_name)[:12]}"
        rec: Dict[str, Any] = {
            "id": f"kugou:{sid_key}",
            "raw_id": h or sid_key,
            "platform": "kugou",
            "kg_album_id": kg_album_id,
            "kg_mixsongid": kg_mixsongid,
            "kg_fileid": kg_fileid,
            "name": title,
            "artists": artists,
            "album": album,
            "publishTime": pub_ms,
            "dt": dt_ms,
            "pop": 0,
            "alia": [],
            "playable": playable,
        }

        bpm_val = int(t.get("bpm") or 0)
        raw_lang = str(t.get("language") or "").strip()
        norm_lang = KG_LANG_ALIASES.get(raw_lang, "")
        if bpm_val > 0 or norm_lang:
            rec["native_wiki"] = {
                "genres": [],
                "tags": [],
                "language": norm_lang,
                "bpm": bpm_val if bpm_val > 0 else None,
                "ost": [],
                "empty": False,
                "source": "kugou_native",
                "fetched_at": int(time.time()),
            }
        return rec

    def _fetch_cloud_list_raw(self, listid: int, gid_hint: str = "") -> List[Dict[str, Any]]:
        uid = int(self.auth.get("userid") or 0)
        tok = str(self.auth.get("token") or "")
        if not uid or not tok:
            raise PermissionError("读取酷狗云歌单需要先登录酷狗账号")

        cached_meta = self._listid_meta_cache.get(int(listid)) or {}
        gid = str(gid_hint or cached_meta.get("gid") or f"collection_3_{uid}_{int(listid)}_0").strip()

        # 优先走 /pubsongs/v2/get_other_list_file_nofilt（返回含 fileid/hash/mixsongid 的完整曲目，且不触发无 dfid 的 20028 风控）
        if gid:
            pub_out: List[Dict[str, Any]] = []
            pub_seen: Set[str] = set()
            pub_pagesize = 100
            begin_idx = 0
            pub_ok = False
            try:
                for _ in range(50):
                    tr_res = self._gateway_request(
                        "GET",
                        "/pubsongs/v2/get_other_list_file_nofilt",
                        params={
                            "area_code": 1,
                            "begin_idx": begin_idx,
                            "plat": 1,
                            "type": 1,
                            "mode": 1,
                            "personal_switch": 1,
                            "extend_fields": "abtags,hot_cmt,popularization",
                            "pagesize": pub_pagesize,
                            "global_collection_id": gid,
                        },
                    )
                    if tr_res.get("status") != 1 or int(tr_res.get("error_code") or 0) != 0:
                        break
                    pub_ok = True
                    tr_data = tr_res.get("data") or {}
                    total_cnt = int(tr_data.get("count") or 0)
                    batch = tr_data.get("info") or tr_data.get("songs") or []
                    if not batch:
                        break
                    added = 0
                    for t in batch:
                        if not isinstance(t, dict):
                            continue
                        key = str(t.get("fileid") or t.get("hash") or t.get("name") or "")
                        if key and key in pub_seen:
                            continue
                        if key:
                            pub_seen.add(key)
                        pub_out.append(t)
                        added += 1
                    begin_idx += len(batch)
                    if len(batch) < pub_pagesize or added == 0 or (total_cnt and len(pub_out) >= total_cnt):
                        break
                    time.sleep(0.12)
                if pub_ok and (pub_out or int(cached_meta.get("count") or 0) == 0):
                    return pub_out
            except Exception:
                pass

        # 兜底回退 /v4/get_list_all_file_v3
        pagesize = 300
        out: List[Dict[str, Any]] = []
        seen: Set[str] = set()
        for page in range(1, 30):
            res = self._gateway_request(
                "POST",
                "/v4/get_list_all_file_v3",
                body_obj={
                    "listid": int(listid),
                    "userid": uid,
                    "type": 0,
                    "page": page,
                    "pagesize": pagesize,
                    "area_code": 1,
                    "allplatform": 1,
                    "show_cover": 1,
                    "token": tok,
                },
                x_router="cloudlist.service.kugou.com",
            )
            if res.get("status") != 1:
                err_code = res.get("error_code")
                if int(err_code or 0) == 20028:
                    raise RuntimeError(f"读取酷狗云歌单 {listid} 触发平台安全校验 (20028)，请稍后重试或改用歌单分享链接导入")
                raise RuntimeError(f"读取酷狗云歌单 {listid} 失败: {res}")
            data = res.get("data") or {}
            info = data.get("info") or data.get("songs") or []
            if not info:
                break
            added = 0
            for t in info:
                if not isinstance(t, dict):
                    continue
                key = str(t.get("fileid") or t.get("hash") or t.get("name") or "")
                if key and key in seen:
                    continue
                if key:
                    seen.add(key)
                out.append(t)
                added += 1
            total = int(data.get("count") or 0)
            if len(info) < pagesize or added == 0 or (total and len(out) >= total):
                break
            time.sleep(0.15)
        return out

    def fetch_playlist_tracks(self, playlist_id: Union[str, int]) -> Dict[str, Any]:
        canonical = self.extract_playlist_id(playlist_id)
        rest = canonical.split(":", 1)[1] if ":" in canonical else canonical

        # 1. 登录用户自建/收藏云歌单 list_<id>
        if rest.startswith("list_"):
            listid = int(rest.split("list_", 1)[1])
            pl_name = f"酷狗歌单_{listid}"
            gid_hint = ""
            if listid not in self._listid_meta_cache:
                try:
                    self.list_user_playlists(include_subscribed=True)
                except Exception:
                    pass
            meta = self._listid_meta_cache.get(listid) or {}
            if meta.get("name"):
                pl_name = str(meta["name"])
            if meta.get("gid"):
                gid_hint = str(meta["gid"])
            raw_tracks = self._fetch_cloud_list_raw(listid, gid_hint=gid_hint)
            songs = [m for m in (self._map_kugou_track(t) for t in raw_tracks) if m]
            if not songs:
                raise RuntimeError(f"酷狗云歌单「{pl_name}」为空")
            return {
                "playlist_id": canonical,
                "platform": self.platform_name,
                "name": pl_name,
                "trackCount": len(songs),
                "fetched_trackIds_count": len(songs),
                "fetched_songs_count": len(songs),
                "updated_at": int(time.time()),
                "songs": songs,
            }

        # 2. 移动端 H5 老歌单兜底 special_<id>
        if rest.startswith("special_"):
            spid = rest.split("special_", 1)[1]
            sess = self.create_worker_session(copy_cookies=False)
            try:
                r_m = sess.get(
                    f"https://m.kugou.com/plist/list/{spid}?json=true",
                    headers={"User-Agent": UA_IPHONE},
                    timeout=10,
                )
                r_m.raise_for_status()
                d_m = r_m.json()
                pl_info = ((d_m.get("info") or {}).get("list")) or {}
                raw_list = ((d_m.get("list") or {}).get("list") or {}).get("info") or []
                songs = [m for m in (self._map_kugou_track(t) for t in raw_list) if m]
                if not songs:
                    raise RuntimeError(f"酷狗歌单 {spid} 未返回任何曲目")
                return {
                    "playlist_id": canonical,
                    "platform": self.platform_name,
                    "name": str(pl_info.get("specialname") or f"酷狗歌单_{spid}").strip(),
                    "trackCount": int(pl_info.get("songcount") or len(songs)),
                    "fetched_trackIds_count": len(songs),
                    "fetched_songs_count": len(songs),
                    "updated_at": int(time.time()),
                    "songs": songs,
                }
            finally:
                sess.close()

        # 3. 标准公开歌单 global_collection_id (collection_...)
        gid = rest
        pl_name = self._gid_title_cache.get(gid, "")
        total_expected = 0
        if not pl_name and self.auth.get("userid") and self.auth.get("token"):
            try:
                info_res = self._gateway_request(
                    "POST",
                    "/pubsongs/v3/get_list_info",
                    body_obj={
                        "data": [{"global_collection_id": gid}],
                        "userid": int(self.auth.get("userid") or 0),
                        "token": str(self.auth.get("token") or ""),
                    },
                )
                info_arr = info_res.get("data") or []
                if isinstance(info_arr, list) and info_arr and isinstance(info_arr[0], dict):
                    pl_name = str(info_arr[0].get("name") or "").strip()
                    total_expected = int(info_arr[0].get("count") or 0)
            except Exception:
                pass

        pagesize = 100
        begin_idx = 0
        songs: List[Dict[str, Any]] = []
        seen_ids: Set[str] = set()
        for _ in range(30):
            tr_res = self._gateway_request(
                "GET",
                "/pubsongs/v2/get_other_list_file_nofilt",
                params={
                    "area_code": 1,
                    "begin_idx": begin_idx,
                    "plat": 1,
                    "type": 1,
                    "mode": 1,
                    "personal_switch": 1,
                    "extend_fields": "abtags,hot_cmt,popularization",
                    "pagesize": pagesize,
                    "global_collection_id": gid,
                },
            )
            tr_data = tr_res.get("data") or {}
            if not total_expected:
                total_expected = int(tr_data.get("count") or 0)
            batch = tr_data.get("info") or tr_data.get("songs") or []
            if not batch:
                break
            added_page = 0
            for t in batch:
                if not isinstance(t, dict):
                    continue
                mapped = self._map_kugou_track(t)
                if not mapped or mapped["id"] in seen_ids:
                    continue
                seen_ids.add(mapped["id"])
                songs.append(mapped)
                added_page += 1
            begin_idx += len(batch)
            if added_page == 0 or len(batch) < pagesize or (total_expected and len(songs) >= total_expected):
                break
            time.sleep(0.15)

        if not songs:
            raise RuntimeError(f"酷狗歌单 {gid} 未返回任何曲目")
        return {
            "playlist_id": f"kugou:{gid}",
            "platform": self.platform_name,
            "name": pl_name or f"酷狗歌单_{gid[-8:]}",
            "trackCount": total_expected or len(songs),
            "fetched_trackIds_count": len(songs),
            "fetched_songs_count": len(songs),
            "updated_at": int(time.time()),
            "songs": songs,
        }

    # ---------- 搜索、歌词、新建歌单与写操作保护 ----------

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

        res = self._gateway_request(
            "GET",
            "/v2/search/song",
            params={
                "keyword": query,
                "page": 1,
                "pagesize": 8,
                "platform": "AndroidFilter",
                "iscorrection": 1,
                "privilegefilter": 0,
                "area_code": 1,
                "dopicfull": 1,
            },
            x_router="complexsearch.kugou.com",
            include_auth_params=False,
            session=session,
            timeout=10,
        )
        candidates = ((res.get("data") or {}).get("lists")) or []
        best_score = -999.0
        best_item: Optional[Dict[str, Any]] = None
        for c in candidates:
            fh = str(c.get("FileHash") or "").strip().upper()
            if not fh:
                continue
            s_name = _EM_TAG_RE.sub("", str(c.get("SongName") or "")).strip()
            singer_raw = _EM_TAG_RE.sub("", str(c.get("SingerName") or "")).strip()
            s_artists = [x.strip() for x in re.split(r"[、/&,，]", singer_raw) if x.strip()]
            s_album = _EM_TAG_RE.sub("", str(c.get("AlbumName") or "")).strip()
            priv = int(c.get("Privilege") or 0)
            pay_t = int(c.get("PayType") or 0)
            playable = "vip" if (priv == 10 or pay_t in (1, 2, 3)) else "ok"

            sc = score_track_candidate(
                clean_name, artists or [], s_name, s_artists, album, s_album, playable
            )
            if sc > best_score:
                best_score = sc
                best_item = {
                    "id": f"kugou:{fh}",
                    "raw_id": fh,
                    "kg_album_id": int(c.get("AlbumID") or 0),
                    "kg_mixsongid": int(c.get("MixSongID") or 0),
                    "name": s_name,
                    "artists": s_artists,
                    "album": s_album,
                    "playable": playable,
                    "platform": self.platform_name,
                }

        if best_item and best_score >= 45.0:
            return best_item
        return None

    def fetch_song_lyric(
        self, song_id: Union[str, int], session: Optional[requests.Session] = None
    ) -> str:
        s_str = str(song_id or "").strip()
        if s_str.lower().startswith("kugou:"):
            s_str = s_str.split(":", 1)[1].strip()
        file_hash = s_str.upper()
        if not file_hash or file_hash.startswith("NOHASH_"):
            return ""
        client = session or self.http
        s_resp = client.get(
            f"{LYRICS_BASE}/search",
            params={
                "ver": 1,
                "man": "yes",
                "client": "mobi",
                "keyword": "",
                "duration": "",
                "hash": file_hash,
            },
            headers={"User-Agent": UA_WEB},
            timeout=10,
        )
        s_resp.raise_for_status()
        candidates = (s_resp.json().get("candidates")) or []
        if not candidates:
            return "__NOLYRIC__"
        cand = candidates[0]
        cid = cand.get("id")
        accesskey = cand.get("accesskey")
        if not cid or not accesskey:
            return ""
        dl_resp = client.get(
            f"{LYRICS_BASE}/download",
            params={
                "ver": 1,
                "client": "pc",
                "id": cid,
                "accesskey": accesskey,
                "fmt": "lrc",
                "charset": "utf8",
            },
            headers={"User-Agent": UA_WEB},
            timeout=10,
        )
        dl_resp.raise_for_status()
        b64_content = str(dl_resp.json().get("content") or "").strip()
        if not b64_content:
            return ""
        return base64.b64decode(b64_content).decode("utf-8", errors="replace")

    @staticmethod
    def _check_not_liked_list_fast(playlist_id: Union[str, int]) -> None:
        raw = str(playlist_id or "").strip()
        low = raw.lower()
        if low in (
            "1",
            "2",
            "list_1",
            "list_2",
            "kugou:list_1",
            "kugou:list_2",
            "kugou:1",
            "kugou:2",
        ) or raw in ("我喜欢", "默认收藏"):
            raise PermissionError("严禁写入或覆盖酷狗音乐「我喜欢 / 默认收藏」原歌单")

    def _resolve_writable_listid(self, playlist_id: Union[str, int]) -> Tuple[str, int]:
        self._check_not_liked_list_fast(playlist_id)
        raw = str(playlist_id or "").strip()
        low = raw.lower()
        listid = 0
        if low.startswith("kugou:list_"):
            s = raw.split("list_", 1)[1].strip()
            if s.isdigit():
                listid = int(s)
        elif low.startswith("list_") and low[5:].isdigit():
            listid = int(low[5:])
        elif raw.isdigit():
            listid = int(raw)

        if listid in (1, 2):
            raise PermissionError("严禁写入或覆盖酷狗音乐「我喜欢 / 默认收藏」原歌单")

        pls = self.list_user_playlists(include_subscribed=False)
        for pl in pls:
            if int(pl.get("listid") or -1) == listid or str(pl.get("id")) == raw:
                resolved = int(pl.get("listid") or 0)
                if resolved in (1, 2) or pl.get("is_liked") or pl.get("specialType") == 5 or pl.get("name") in ("我喜欢", "默认收藏"):
                    raise PermissionError("严禁写入或覆盖酷狗音乐「我喜欢 / 默认收藏」原歌单")
                return f"kugou:list_{resolved}", resolved

        if listid > 2:
            return f"kugou:list_{listid}", listid
        raise RuntimeError(f"未在当前酷狗账号自建歌单中找到目标歌单: {playlist_id}")

    def get_playlist_track_ids(self, playlist_id: Union[str, int]) -> List[str]:
        canonical = self.extract_playlist_id(playlist_id)
        rest = canonical.split(":", 1)[1] if ":" in canonical else canonical
        if rest.startswith("list_"):
            listid = int(rest.split("list_", 1)[1])
            raw_tracks = self._fetch_cloud_list_raw(listid)
            return [
                f"kugou:{str(t.get('hash') or '').strip().upper()}"
                for t in raw_tracks
                if str(t.get("hash") or "").strip()
            ]
        pl = self.fetch_playlist_tracks(canonical)
        return [str(s["id"]) for s in (pl.get("songs") or [])]

    def create_playlist(self, name: str, privacy: bool = True) -> Dict[str, Any]:
        clean_name = (name or "").strip()
        if clean_name in ("我喜欢", "默认收藏"):
            raise PermissionError("严禁创建或覆盖与酷狗音乐「我喜欢 / 默认收藏」同名的歌单")
        status = self.get_login_status()
        if not status.get("logged_in"):
            raise PermissionError("尚未登录酷狗音乐，请先登录。")
        uid = int(self.auth["userid"])
        tok = str(self.auth["token"])
        ct = int(time.time())

        res = self._gateway_request(
            "POST",
            "/cloudlist.service/v5/add_list",
            params={"last_time": ct, "last_area": "gztx", "userid": uid, "token": tok},
            body_obj={
                "userid": uid,
                "token": tok,
                "total_ver": 0,
                "name": clean_name,
                "type": 0,
                "source": 1,
                "is_pri": 1 if privacy else 0,
                "from_shupinmv": 0,
            },
        )
        if res.get("status") != 1 or int(res.get("error_code") or 0) != 0:
            raise RuntimeError(f"创建酷狗歌单「{clean_name}」失败: {res}")
        d = res.get("data") or {}
        info = d.get("info") if isinstance(d.get("info"), dict) else d
        listid = int((info or {}).get("listid") or d.get("listid") or 0)
        if not listid:
            raise RuntimeError(f"创建酷狗歌单未返回 listid: {res}")
        return {
            "id": f"kugou:list_{listid}",
            "listid": listid,
            "name": clean_name,
            "privacy": 10 if privacy else 0,
            "platform": self.platform_name,
        }

    @staticmethod
    def _normalize_write_resources(target_tracks: List[Any]) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        seen: Set[str] = set()
        for item in target_tracks:
            if isinstance(item, dict):
                raw_h = item.get("raw_id") or item.get("id") or ""
                title = str(item.get("name") or "").strip()
                arts = item.get("artists") or []
                if isinstance(arts, str):
                    art_str = arts.strip()
                else:
                    art_str = "、".join(str(a).strip() for a in arts if str(a).strip())
                disp_name = f"{art_str} - {title}" if (art_str and title) else (title or str(raw_h))
                album_id = int(item.get("kg_album_id") or 0)
                mixsongid = int(item.get("kg_mixsongid") or 0)
            else:
                raw_h = item
                disp_name = ""
                album_id = 0
                mixsongid = 0

            h = str(raw_h or "").strip()
            if h.lower().startswith("kugou:"):
                h = h.split(":", 1)[1].strip()
            h = h.upper()
            if not h or h.startswith("NOHASH_") or h in seen:
                continue
            seen.add(h)
            out.append(
                {
                    "number": 1,
                    "name": disp_name or h,
                    "hash": h,
                    "size": 0,
                    "sort": 0,
                    "timelen": 0,
                    "bitrate": 0,
                    "album_id": album_id,
                    "mixsongid": mixsongid,
                }
            )
        return out

    def sync_tracks_incremental(
        self, playlist_id: Union[str, int], target_tracks: List[Any]
    ) -> Dict[str, Any]:
        self._check_not_liked_list_fast(playlist_id)
        canonical_pid, listid = self._resolve_writable_listid(playlist_id)
        uid = int(self.auth["userid"])
        tok = str(self.auth["token"])

        raw_existing = self._fetch_cloud_list_raw(listid)
        existing_hashes = {
            str(t.get("hash") or "").strip().upper()
            for t in raw_existing
            if str(t.get("hash") or "").strip()
        }

        resources = self._normalize_write_resources(target_tracks)
        to_add = [r for r in resources if r["hash"] not in existing_hashes]
        if not to_add:
            return {
                "playlist_id": canonical_pid,
                "added": 0,
                "skipped": len(resources),
                "errors": [],
            }

        added = 0
        errors: List[str] = []
        batch_size = 50
        to_add_ordered = list(reversed(to_add))
        for i in range(0, len(to_add_ordered), batch_size):
            batch = to_add_ordered[i : i + batch_size]
            ct = int(time.time())
            try:
                res = self._gateway_request(
                    "POST",
                    "/cloudlist.service/v6/add_song",
                    params={"last_time": ct, "last_area": "gztx", "userid": uid, "token": tok},
                    body_obj={
                        "userid": uid,
                        "token": tok,
                        "listid": listid,
                        "list_ver": 0,
                        "type": 0,
                        "slow_upload": 1,
                        "scene": "false;null",
                        "data": batch,
                    },
                )
                if res.get("status") == 1 and int(res.get("error_code") or 0) == 0:
                    added += len(batch)
                else:
                    errors.append(f"酷狗写入批次 {i // batch_size + 1} 异常: {res}")
            except Exception as exc:
                errors.append(f"酷狗写入批次 {i // batch_size + 1} 失败: {exc}")
            if i + batch_size < len(to_add_ordered):
                time.sleep(0.6)

        return {
            "playlist_id": canonical_pid,
            "added": added,
            "skipped": len(resources) - len(to_add),
            "errors": errors,
        }

    def replace_playlist_tracks(
        self, playlist_id: Union[str, int], target_tracks: List[Any]
    ) -> Dict[str, Any]:
        """差量覆写刷新酷狗云歌单：严格拦截 listid 1/2，先新增全部成功后再按 fileid 删除旧曲。"""
        self._check_not_liked_list_fast(playlist_id)
        canonical_pid, listid = self._resolve_writable_listid(playlist_id)
        uid = int(self.auth["userid"])
        tok = str(self.auth["token"])

        raw_existing = self._fetch_cloud_list_raw(listid)
        existing_hashes: Set[str] = set()
        to_remove_fileids: List[int] = []

        resources = self._normalize_write_resources(target_tracks)
        target_hash_set = {r["hash"] for r in resources}

        for t in raw_existing:
            h = str(t.get("hash") or "").strip().upper()
            fid = int(t.get("fileid") or 0)
            if h:
                existing_hashes.add(h)
            if fid and h not in target_hash_set:
                to_remove_fileids.append(fid)

        to_add = [r for r in resources if r["hash"] not in existing_hashes]
        errors: List[str] = []
        added = 0
        removed = 0
        batch_size = 50

        to_add_ordered = list(reversed(to_add))
        for i in range(0, len(to_add_ordered), batch_size):
            batch = to_add_ordered[i : i + batch_size]
            ct = int(time.time())
            try:
                res = self._gateway_request(
                    "POST",
                    "/cloudlist.service/v6/add_song",
                    params={"last_time": ct, "last_area": "gztx", "userid": uid, "token": tok},
                    body_obj={
                        "userid": uid,
                        "token": tok,
                        "listid": listid,
                        "list_ver": 0,
                        "type": 0,
                        "slow_upload": 1,
                        "scene": "false;null",
                        "data": batch,
                    },
                )
                if res.get("status") == 1 and int(res.get("error_code") or 0) == 0:
                    added += len(batch)
                else:
                    errors.append(f"酷狗新增批次 {i // batch_size + 1} 异常: {res}")
            except Exception as exc:
                errors.append(f"酷狗新增批次 {i // batch_size + 1} 失败: {exc}")
            if i + batch_size < len(to_add_ordered):
                time.sleep(0.6)

        if errors:
            errors.append("新增阶段存在异常，已自动中止删除旧曲以保护原歌单安全")
            return {
                "playlist_id": canonical_pid,
                "added": added,
                "removed": 0,
                "skipped": len(resources) - len(to_add),
                "errors": errors,
            }

        if to_add and to_remove_fileids:
            time.sleep(0.5)

        for i in range(0, len(to_remove_fileids), batch_size):
            batch_fids = to_remove_fileids[i : i + batch_size]
            try:
                res = self._gateway_request(
                    "POST",
                    "/v4/delete_songs",
                    body_obj={
                        "listid": listid,
                        "userid": uid,
                        "data": [{"fileid": fid} for fid in batch_fids],
                        "type": 0,
                        "token": tok,
                        "list_ver": 0,
                    },
                    x_router="cloudlist.service.kugou.com",
                )
                if res.get("status") == 1 and int(res.get("error_code") or 0) == 0:
                    removed += len(batch_fids)
                else:
                    errors.append(f"酷狗删除旧曲批次 {i // batch_size + 1} 异常: {res}")
            except Exception as exc:
                errors.append(f"酷狗删除旧曲批次 {i // batch_size + 1} 失败: {exc}")
            if i + batch_size < len(to_remove_fileids):
                time.sleep(0.5)

        return {
            "playlist_id": canonical_pid,
            "added": added,
            "removed": removed,
            "skipped": len(resources) - len(to_add),
            "errors": errors,
        }
