# -*- coding: utf-8 -*-
"""网易云音乐 Provider：weapi 加密、默认免疫系统代理、分页查询、业务码校验与差量先加后删同步。"""
from __future__ import annotations

import base64
import io
import json
import os
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import qrcode
import qrcode.image.svg
import requests
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from .base import (
    MusicProvider,
    atomic_write_private_json,
    score_track_candidate,
    should_use_env_proxy,
)

PRESET_KEY = b"0CoJUm6Qyw8W8jud"
IV = b"0102030405060708"
PUBKEY_HEX = (
    "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a"
    "876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114a"
    "f6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef5274"
    "1d546b8e289dc6935b3ece0462db0a22b8e7"
)
RSA_E = 0x10001
BASE62 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Referer": "https://music.163.com/",
    "Origin": "https://music.163.com",
}


def _aes_cbc_encrypt(text: bytes, key: bytes) -> bytes:
    """AES-128-CBC + PKCS7 加密并返回 Base64 字节串。"""
    padder = padding.PKCS7(128).padder()
    padded = padder.update(text) + padder.finalize()
    cipher = Cipher(algorithms.AES(key), modes.CBC(IV))
    encryptor = cipher.encryptor()
    return base64.b64encode(encryptor.update(padded) + encryptor.finalize())


def weapi_encrypt(payload: Dict[str, Any]) -> Dict[str, str]:
    """按网易云 weapi 规范加密请求体。"""
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    sec_key = "".join(BASE62[b % 62] for b in os.urandom(16)).encode("ascii")
    params = _aes_cbc_encrypt(_aes_cbc_encrypt(raw, PRESET_KEY), sec_key).decode("ascii")
    rev_num = int.from_bytes(sec_key[::-1], "big")
    enc_sec_key = format(pow(rev_num, RSA_E, int(PUBKEY_HEX, 16)), "0256x")
    return {"params": params, "encSecKey": enc_sec_key}


def classify_track_playable(
    song: Dict[str, Any], priv: Optional[Dict[str, Any]] = None
) -> str:
    """按网易云权限特征统一判定可播状态：unavailable（变灰无版权）/ vip / ok。"""
    p = priv or {}
    # 网易云匿名请求下正常可播 VIP 曲也可能返回 st=-100（但 subp=1）；
    # 真正下架/无版权变灰特征：st == -200，或 noCopyrightRcmd 非空，或 st < 0 且 subp/pl/cp 全为 0
    st_val = p.get("st", 0)
    subp_val = p.get("subp", 1)
    pl_val = p.get("pl", 0)
    cp_val = p.get("cp", 0)
    fee_val = song.get("fee", 0)
    is_unavailable = (
        (st_val == -200)
        or bool(song.get("noCopyrightRcmd"))
        or (st_val < 0 and subp_val == 0 and pl_val == 0 and cp_val == 0)
    )
    if is_unavailable:
        return "unavailable"
    if fee_val in (1, 4):
        return "vip"
    return "ok"


class NeteaseProvider(MusicProvider):
    """网易云音乐适配器实现。"""

    platform_name = "netease"

    def __init__(self, session_file: Path):
        self.session_file = session_file
        self.http = self.create_worker_session(copy_cookies=False)
        self._load_session()

    def create_worker_session(self, copy_cookies: bool = True) -> requests.Session:
        """创建线程隔离的 requests.Session，统一遵循 trust_env 代理策略。"""
        sess = requests.Session()
        sess.trust_env = should_use_env_proxy()
        sess.headers.update(DEFAULT_HEADERS)
        if copy_cookies and hasattr(self, "http"):
            for c in self.http.cookies:
                sess.cookies.set(c.name, c.value, domain=c.domain or ".music.163.com")
        return sess

    def _load_session(self) -> None:
        """从本地加载已保存的登录 Cookie。"""
        if not self.session_file.exists():
            return
        try:
            saved = json.loads(self.session_file.read_text(encoding="utf-8"))
            cookies = saved.get("cookies") or {}
            for k, v in cookies.items():
                self.http.cookies.set(k, v, domain=".music.163.com")
        except Exception:
            pass

    def _save_session(self) -> None:
        """原子持久化会话 Cookie 到本地文件，POSIX 下权限设为 0600。"""
        cookies_dict = {c.name: c.value for c in self.http.cookies}
        payload = {
            "platform": self.platform_name,
            "updated_at": int(time.time()),
            "cookies": cookies_dict,
        }
        atomic_write_private_json(self.session_file, payload)

    def clear_session(self) -> None:
        """退出登录并清除本地会话文件。"""
        self.http.cookies.clear()
        if self.session_file.exists():
            self.session_file.unlink()

    def _csrf(self) -> str:
        return self.http.cookies.get("__csrf") or ""

    def _post_weapi(self, path: str, payload: Dict[str, Any], timeout: int = 15) -> Dict[str, Any]:
        csrf = self._csrf()
        body = dict(payload)
        body.setdefault("csrf_token", csrf)
        url = f"https://music.163.com{path}"
        if csrf and "csrf_token=" not in url:
            sep = "&" if "?" in url else "?"
            url = f"{url}{sep}csrf_token={csrf}"
        resp = self.http.post(url, data=weapi_encrypt(body), timeout=timeout)
        resp.raise_for_status()
        return resp.json()

    # ---------- 扫码登录（type=3 新通道）与 Cookie 直连 ----------

    def create_qr_login(self) -> Dict[str, Any]:
        """申请新版 type=3 扫码登录 unikey 并生成纯矢量 SVG 二维码。"""
        if not self.http.cookies.get("os"):
            self.http.cookies.set("os", "pc", domain=".music.163.com")
            self.http.cookies.set("appver", "3.0.18", domain=".music.163.com")
        res = self._post_weapi("/weapi/login/qrcode/unikey", {"type": 3})
        unikey = res.get("unikey")
        if res.get("code") != 200 or not unikey:
            raise RuntimeError(f"获取扫码 unikey 失败: {res}")
        qr_url = f"https://music.163.com/login?codekey={unikey}"
        qr = qrcode.QRCode(border=2, box_size=8)
        qr.add_data(qr_url)
        qr.make(fit=True)
        img = qr.make_image(image_factory=qrcode.image.svg.SvgPathImage)
        buf = io.BytesIO()
        img.save(buf)
        return {
            "unikey": unikey,
            "qr_url": qr_url,
            "qr_svg": buf.getvalue().decode("utf-8"),
            "platform": self.platform_name,
        }

    def create_login_qr(self, qr_type: str = "netease") -> Dict[str, Any]:
        """多平台统一扫码创建入口。"""
        return self.create_qr_login()

    def check_qr_login(self, unikey: str) -> Dict[str, Any]:
        """轮询扫码登录状态：800过期 / 801待扫码 / 802待确认 / 803成功 / 8821风控。"""
        res = self._post_weapi(
            "/weapi/login/qrcode/client/login",
            {"type": 3, "key": unikey, "noCheckToken": True},
        )
        code = res.get("code")
        if code == 803:
            self._save_session()
            status = self.get_login_status()
            return {
                "code": 803,
                "message": "登录成功",
                "logged_in": True,
                "account": status,
                "platform": self.platform_name,
            }
        return {
            "code": code,
            "message": res.get("message") or "",
            "nickname": res.get("nickname") or "",
            "avatar": res.get("avatarUrl") or "",
            "logged_in": False,
            "platform": self.platform_name,
        }

    def check_login_qr(self, unikey: str) -> Dict[str, Any]:
        """多平台统一扫码轮询入口。"""
        return self.check_qr_login(unikey)

    def login_with_cookie(self, raw_cookie: str) -> Dict[str, Any]:
        """支持粘贴纯 MUSIC_U 值或完整 Cookie 字符串直连登录。"""
        text = (raw_cookie or "").strip()
        if not text:
            raise ValueError("请粘贴 MUSIC_U 或完整 Cookie 内容")

        parsed: Dict[str, str] = {}
        if "=" in text:
            for part in text.replace("\n", ";").split(";"):
                part = part.strip()
                if "=" in part:
                    k, v = part.split("=", 1)
                    k = k.strip()
                    v = v.strip().strip('"')
                    if k:
                        parsed[k] = v
        else:
            parsed["MUSIC_U"] = text.strip('"')

        if not parsed.get("MUSIC_U"):
            raise ValueError("未检测到 MUSIC_U 字段，请确认复制的是 music.163.com 下的 MUSIC_U")

        self.http.cookies.clear()
        parsed.setdefault("os", "pc")
        parsed.setdefault("appver", "3.0.18")
        for k, v in parsed.items():
            self.http.cookies.set(k, v, domain=".music.163.com")

        if not self.http.cookies.get("__csrf"):
            try:
                self.http.get("https://music.163.com/", timeout=10)
            except Exception:
                pass

        status = self.get_login_status()
        if not status.get("logged_in"):
            self.http.cookies.clear()
            raise PermissionError("Cookie 验证失败或已过期，请确认已在浏览器登录 music.163.com 后重新复制 MUSIC_U")

        self._save_session()
        return status

    def get_login_status(self) -> Dict[str, Any]:
        if not self.http.cookies.get("MUSIC_U"):
            return {"logged_in": False, "platform": self.platform_name}
        try:
            res = self._post_weapi("/weapi/w/nuser/account/get", {})
            profile = res.get("profile")
            account = res.get("account")
            if profile and account:
                return {
                    "logged_in": True,
                    "platform": self.platform_name,
                    "user_id": profile.get("userId") or account.get("id"),
                    "nickname": profile.get("nickname"),
                    "avatar_url": profile.get("avatarUrl"),
                }
        except Exception:
            pass
        return {"logged_in": False, "platform": self.platform_name}

    @staticmethod
    def _coerce_netease_int_id(raw_id: Union[str, int]) -> int:
        s = str(raw_id).strip()
        if s.lower().startswith("netease:"):
            s = s.split(":", 1)[1].strip()
        return int(s)

    # ---------- 歌单与歌词读取（严格校验业务码） ----------

    def fetch_playlist_tracks(self, playlist_id: Union[str, int]) -> Dict[str, Any]:
        """拉取指定歌单全部曲目元数据，并严格校验歌单详情与分批歌曲详情业务码。"""
        pid = self._coerce_netease_int_id(playlist_id)
        resp = self.http.get(
            f"https://music.163.com/api/v6/playlist/detail?id={pid}", timeout=20
        )
        resp.raise_for_status()
        detail = resp.json()
        detail_code = detail.get("code")
        pl = detail.get("playlist") or {}
        track_ids = [item["id"] for item in (pl.get("trackIds") or [])]

        # 若已登录且首次拉取无权/为空，尝试通过 weapi 会话通道读取私密歌单
        if (detail_code != 200 or not track_ids) and self.http.cookies.get("MUSIC_U"):
            detail = self._post_weapi(
                "/weapi/v6/playlist/detail", {"id": pid, "n": 1000, "s": 8}
            )
            detail_code = detail.get("code")
            pl = detail.get("playlist") or {}
            track_ids = [item["id"] for item in (pl.get("trackIds") or [])]

        if detail_code != 200:
            msg = detail.get("message") or detail.get("msg") or "接口返回异常"
            raise RuntimeError(f"拉取歌单 {pid} 失败（code={detail_code}）：{msg}")

        if not track_ids:
            raise RuntimeError(
                f"歌单 {pid} 未返回任何曲目：该歌单可能为空、不存在或设为私密（请先登录网易云后再拉取）"
            )

        songs: List[Dict[str, Any]] = []
        batch_size = 300
        for i in range(0, len(track_ids), batch_size):
            batch = track_ids[i : i + batch_size]
            r = self.http.post(
                "https://music.163.com/api/v3/song/detail",
                data={"c": json.dumps([{"id": tid} for tid in batch])},
                timeout=20,
            )
            r.raise_for_status()
            batch_json = r.json()
            if batch_json.get("code") != 200:
                msg = batch_json.get("message") or batch_json.get("msg") or "批量歌曲详情接口异常"
                raise RuntimeError(
                    f"拉取歌曲详情第 {i // batch_size + 1} 批失败（code={batch_json.get('code')}）：{msg}"
                )
            priv_by_id = {
                p.get("id"): p
                for p in (batch_json.get("privileges") or [])
                if p.get("id") is not None
            }
            for s in batch_json.get("songs") or []:
                sid = s.get("id")
                priv = priv_by_id.get(sid) or {}
                fee_val = s.get("fee", 0)
                playable = classify_track_playable(s, priv)
                songs.append(
                    {
                        "id": int(sid),
                        "raw_id": str(sid),
                        "platform": self.platform_name,
                        "name": s.get("name"),
                        "artists": [
                            a.get("name") for a in (s.get("ar") or []) if a.get("name")
                        ],
                        "artist_ids": [
                            a.get("id") for a in (s.get("ar") or []) if a.get("id")
                        ],
                        "album": (s.get("al") or {}).get("name"),
                        "publishTime": s.get("publishTime"),
                        "dt": s.get("dt"),
                        "pop": s.get("pop"),
                        "alia": s.get("alia") or [],
                        "tns": s.get("tns") or [],
                        "originCoverType": s.get("originCoverType", 0),
                        "fee": fee_val,
                        "playable": playable,
                    }
                )
            if i + batch_size < len(track_ids):
                time.sleep(0.25)

        if not songs:
            raise RuntimeError(f"歌单 {pid} 的歌曲详情拉取为空，请稍后重试")

        return {
            "playlist_id": pid,
            "platform": self.platform_name,
            "name": pl.get("name") or f"歌单_{pid}",
            "trackCount": pl.get("trackCount") or len(songs),
            "fetched_trackIds_count": len(track_ids),
            "fetched_songs_count": len(songs),
            "updated_at": int(time.time()),
            "songs": songs,
        }

    def fetch_song_playable_map(self, track_ids: List[int]) -> Dict[int, Dict[str, Any]]:
        """批量回填已有本地缓存歌单的版权/VIP 状态（每批 300 首）。"""
        result: Dict[int, Dict[str, Any]] = {}
        batch_size = 300
        for i in range(0, len(track_ids), batch_size):
            batch = track_ids[i : i + batch_size]
            r = self.http.post(
                "https://music.163.com/api/v3/song/detail",
                data={"c": json.dumps([{"id": tid} for tid in batch])},
                timeout=20,
            )
            r.raise_for_status()
            batch_json = r.json()
            if batch_json.get("code") != 200:
                msg = batch_json.get("message") or batch_json.get("msg") or "批量歌曲详情接口异常"
                raise RuntimeError(
                    f"扫描版权状态第 {i // batch_size + 1} 批失败（code={batch_json.get('code')}）：{msg}"
                )
            priv_by_id = {
                p.get("id"): p
                for p in (batch_json.get("privileges") or [])
                if p.get("id") is not None
            }
            for s in batch_json.get("songs") or []:
                sid = s.get("id")
                if sid is None:
                    continue
                priv = priv_by_id.get(sid) or {}
                result[int(sid)] = {
                    "fee": s.get("fee", 0),
                    "playable": classify_track_playable(s, priv),
                }
            if i + batch_size < len(track_ids):
                time.sleep(0.25)
        return result

    def fetch_song_wiki(
        self, song_id: int, session: Optional[requests.Session] = None
    ) -> Dict[str, Any]:
        """拉取网易云官方音乐百科（曲风/推荐标签/语种/BPM/影视关联），免登录可用。"""
        client = session or self.create_worker_session(copy_cookies=False)
        own_session = session is None
        try:
            resp = client.post(
                "https://music.163.com/weapi/song/play/about/block/page",
                data=weapi_encrypt({"songId": int(song_id), "csrf_token": ""}),
                timeout=12,
            )
            resp.raise_for_status()
            data = resp.json()
            if data.get("code") != 200:
                raise RuntimeError(f"音乐百科接口返回 code={data.get('code')}")

            genres: List[str] = []
            tags: List[str] = []
            language = ""
            bpm: Optional[int] = None
            ost: List[str] = []

            for block in ((data.get("data") or {}).get("blocks") or []):
                if block.get("code") != "SONG_PLAY_ABOUT_SONG_BASIC":
                    continue
                for creative in (block.get("creatives") or []):
                    ui = creative.get("uiElement") or {}
                    title = ((ui.get("mainTitle") or {}).get("title") or "").strip()
                    ctype = (creative.get("creativeType") or "").strip()
                    res_titles = [
                        ((r.get("uiElement") or {}).get("mainTitle") or {}).get("title", "").strip()
                        for r in (creative.get("resources") or [])
                    ]
                    res_titles = [x for x in res_titles if x]
                    text_links = [
                        (tl.get("text") or "").strip()
                        for tl in (ui.get("textLinks") or [])
                        if (tl.get("text") or "").strip()
                    ]
                    if title == "曲风":
                        genres = res_titles
                    elif title == "推荐标签":
                        tags = res_titles
                    elif ctype == "language" or title == "语种":
                        language = (text_links or res_titles or [""])[0]
                    elif ctype == "bpm" or title == "BPM":
                        raw_bpm = (text_links or res_titles or [""])[0]
                        if raw_bpm.isdigit():
                            bpm = int(raw_bpm)
                    elif title == "影视节目":
                        ost = res_titles

            is_empty = not (genres or tags or language or bpm or ost)
            return {
                "genres": genres,
                "tags": tags,
                "language": language,
                "bpm": bpm,
                "ost": ost,
                "empty": is_empty,
                "fetched_at": int(time.time()),
            }
        finally:
            if own_session:
                try:
                    client.close()
                except Exception:
                    pass

    def fetch_song_lyric(
        self, song_id: Union[int, str], session: Optional[requests.Session] = None
    ) -> str:
        """获取单首歌曲歌词纯文本（支持传入线程隔离 Session）。"""
        sid = self._coerce_netease_int_id(song_id)
        client = session or self.http
        resp = client.get(
            f"https://music.163.com/api/song/lyric?id={sid}&lv=1", timeout=10
        )
        resp.raise_for_status()
        data = resp.json()
        if data.get("code") != 200:
            raise RuntimeError(f"歌词接口返回 code={data.get('code')}")
        if data.get("nolyric"):
            return "__NOLYRIC__"
        return (data.get("lrc") or {}).get("lyric") or ""

    def search_track(
        self,
        name: str,
        artists: List[str],
        album: str = "",
        session: Optional[requests.Session] = None,
    ) -> Optional[Dict[str, Any]]:
        """在网易云搜索最匹配的可播单曲，用于跨平台同步映射。"""
        clean_name = (name or "").strip()
        if not clean_name:
            return None
        art_part = " ".join((artists or [])[:2]).strip()
        query = f"{clean_name} {art_part}".strip()
        client = session or self.http
        url = "https://music.163.com/weapi/cloudsearch/get/web"
        pc_url = "https://music.163.com/api/cloudsearch/pc"

        def _fetch_candidates(q_str: str) -> List[Dict[str, Any]]:
            songs_list: List[Dict[str, Any]] = []
            try:
                payload = {"s": q_str, "type": 1, "limit": 8, "offset": 0, "csrf_token": ""}
                resp = client.post(url, data=weapi_encrypt(payload), timeout=12)
                resp.raise_for_status()
                data = resp.json()
                if data.get("code") == 200:
                    songs_list = ((data.get("result") or {}).get("songs")) or []
            except Exception:
                songs_list = []
            if not songs_list:
                try:
                    resp_pc = client.post(
                        pc_url,
                        data={"s": q_str, "type": "1", "limit": "8", "offset": "0"},
                        timeout=12,
                    )
                    resp_pc.raise_for_status()
                    data_pc = resp_pc.json()
                    if data_pc.get("code") == 200:
                        songs_list = ((data_pc.get("result") or {}).get("songs")) or []
                except Exception:
                    songs_list = []
            return songs_list

        candidates = _fetch_candidates(query)
        if not candidates and art_part:
            candidates = _fetch_candidates(clean_name)

        best_score = -999.0
        best_item: Optional[Dict[str, Any]] = None
        for s in candidates:
            sid = s.get("id")
            if sid is None:
                continue
            s_name = (s.get("name") or "").strip()
            s_artists = [
                a.get("name")
                for a in (s.get("ar") or s.get("artists") or [])
                if a.get("name")
            ]
            s_album = ((s.get("al") or s.get("album") or {}).get("name") or "").strip()
            priv = s.get("privilege") or {}
            playable = classify_track_playable(s, priv)
            sc = score_track_candidate(
                clean_name, artists or [], s_name, s_artists, album, s_album, playable
            )
            if sc > best_score:
                best_score = sc
                best_item = {
                    "id": int(sid),
                    "raw_id": str(sid),
                    "name": s_name,
                    "artists": s_artists,
                    "album": s_album,
                    "playable": playable,
                    "platform": self.platform_name,
                }
        if best_item and best_score >= 45.0:
            return best_item
        return None

    # ---------- 歌单管理与安全同步（分页查询 + 差量先加后删） ----------

    def list_user_playlists(self, include_subscribed: bool = False) -> List[Dict[str, Any]]:
        """分页拉取当前登录用户的歌单列表（默认仅自建歌单，可选包含收藏歌单），突破 200 个上限。"""
        status = self.get_login_status()
        if not status.get("logged_in"):
            raise PermissionError("尚未登录网易云音乐，请先登录。")
        uid = status["user_id"]

        result: List[Dict[str, Any]] = []
        seen_ids = set()
        offset = 0
        limit = 100
        max_pages = 50

        for _ in range(max_pages):
            res = self._post_weapi(
                "/weapi/user/playlist",
                {"uid": uid, "limit": limit, "offset": offset, "includeVideo": False},
            )
            if res.get("code") != 200:
                raise RuntimeError(f"获取用户歌单列表失败（code={res.get('code')}）：{res}")
            page_items = res.get("playlist") or []
            if not page_items:
                break

            new_in_page = 0
            for pl in page_items:
                pid = pl.get("id")
                if pid in seen_ids:
                    continue
                seen_ids.add(pid)
                new_in_page += 1
                creator = pl.get("creator") or {}
                is_owner = creator.get("userId") == uid
                if is_owner or include_subscribed:
                    special_type = pl.get("specialType", 0)
                    result.append(
                        {
                            "id": pid,
                            "name": pl.get("name"),
                            "trackCount": pl.get("trackCount", 0),
                            "privacy": pl.get("privacy", 0),
                            "specialType": special_type,
                            "is_liked": special_type == 5,
                            "is_owner": is_owner,
                            "creator_name": creator.get("nickname") or "",
                            "platform": self.platform_name,
                        }
                    )

            more = res.get("more")
            if more is False or len(page_items) < limit or new_in_page == 0:
                break
            offset += len(page_items)
            time.sleep(0.2)

        return result

    def _fetch_playlist_meta_and_ids(
        self, playlist_id: Union[str, int], forbid_liked_write: bool = False
    ) -> Tuple[int, List[int]]:
        pid = self._coerce_netease_int_id(playlist_id)
        res = self._post_weapi(
            "/weapi/v6/playlist/detail", {"id": pid, "n": 1000, "s": 0}
        )
        if res.get("code") != 200:
            raise RuntimeError(f"读取目标歌单 {pid} 失败（code={res.get('code')}）")
        pl = res.get("playlist") or {}
        if forbid_liked_write and pl.get("specialType") == 5:
            raise PermissionError("严禁写入或覆盖网易云音乐「我喜欢的音乐」红心源歌单")
        return pid, [int(item["id"]) for item in (pl.get("trackIds") or [])]

    def get_playlist_track_ids(self, playlist_id: Union[str, int]) -> List[int]:
        _, ids = self._fetch_playlist_meta_and_ids(playlist_id, forbid_liked_write=False)
        return ids

    def create_playlist(self, name: str, privacy: bool = True) -> Dict[str, Any]:
        res = self._post_weapi(
            "/weapi/playlist/create",
            {
                "name": name,
                "privacy": "10" if privacy else "0",
                "type": "NORMAL",
            },
        )
        if res.get("code") != 200:
            raise RuntimeError(f"创建歌单「{name}」失败: {res}")
        pl = res.get("playlist") or {}
        return {
            "id": res.get("id") or pl.get("id"),
            "name": pl.get("name") or name,
            "privacy": 10 if privacy else 0,
            "platform": self.platform_name,
        }

    def _normalize_target_ids(self, target_tracks: List[Any]) -> List[int]:
        out: List[int] = []
        for item in target_tracks:
            if isinstance(item, dict):
                raw = item.get("id") if item.get("id") is not None else item.get("raw_id")
            else:
                raw = item
            if raw is None:
                continue
            out.append(self._coerce_netease_int_id(raw))
        return out

    def sync_tracks_incremental(
        self, playlist_id: Union[str, int], target_track_ids: List[Any]
    ) -> Dict[str, Any]:
        """幂等增量写入歌曲到目标歌单（分批 50 首 + 限速 + 自动去重）。"""
        pid, existing_list = self._fetch_playlist_meta_and_ids(
            playlist_id, forbid_liked_write=True
        )
        norm_targets = self._normalize_target_ids(target_track_ids)
        existing = set(existing_list)
        seen = set()
        to_add: List[int] = []
        for tid in norm_targets:
            if tid not in existing and tid not in seen:
                seen.add(tid)
                to_add.append(tid)

        if not to_add:
            return {"playlist_id": pid, "added": 0, "skipped": len(norm_targets), "errors": []}

        to_add_ordered = list(reversed(to_add))
        added = 0
        errors: List[str] = []
        batch_size = 50

        for i in range(0, len(to_add_ordered), batch_size):
            batch = to_add_ordered[i : i + batch_size]
            try:
                res = self._post_weapi(
                    "/weapi/playlist/manipulate/tracks",
                    {
                        "op": "add",
                        "pid": pid,
                        "trackIds": json.dumps(batch),
                        "imme": "true",
                    },
                    timeout=20,
                )
                if res.get("code") in (200, 502):
                    added += len(batch)
                else:
                    errors.append(f"批次 {i // batch_size + 1} 返回异常: {res}")
            except Exception as exc:
                errors.append(f"批次 {i // batch_size + 1} 请求失败: {exc}")

            if i + batch_size < len(to_add_ordered):
                time.sleep(0.8)

        return {
            "playlist_id": pid,
            "added": added,
            "skipped": len(norm_targets) - len(to_add),
            "errors": errors,
        }

    def replace_playlist_tracks(
        self, playlist_id: Union[str, int], target_track_ids: List[Any]
    ) -> Dict[str, Any]:
        """差量覆写刷新目标歌单：严格先补齐新曲、全部成功后再删多余旧曲，防止风控中断导致歌单被清空。"""
        pid, existing = self._fetch_playlist_meta_and_ids(
            playlist_id, forbid_liked_write=True
        )
        norm_targets = self._normalize_target_ids(target_track_ids)
        existing_set = set(existing)

        dedup_target: List[int] = []
        seen = set()
        for tid in norm_targets:
            if tid not in seen:
                seen.add(tid)
                dedup_target.append(tid)
        target_set = set(dedup_target)

        to_add = [tid for tid in dedup_target if tid not in existing_set]
        to_remove = [tid for tid in existing if tid not in target_set]

        errors: List[str] = []
        added = 0
        removed = 0
        batch_size = 50

        # 第一步：先补齐缺失的新曲
        to_add_ordered = list(reversed(to_add))
        for i in range(0, len(to_add_ordered), batch_size):
            batch = to_add_ordered[i : i + batch_size]
            try:
                res = self._post_weapi(
                    "/weapi/playlist/manipulate/tracks",
                    {
                        "op": "add",
                        "pid": pid,
                        "trackIds": json.dumps(batch),
                        "imme": "true",
                    },
                    timeout=20,
                )
                if res.get("code") in (200, 502):
                    added += len(batch)
                else:
                    errors.append(f"写入新曲批次 {i // batch_size + 1} 异常: {res}")
            except Exception as exc:
                errors.append(f"写入新曲批次 {i // batch_size + 1} 失败: {exc}")
            if i + batch_size < len(to_add_ordered):
                time.sleep(0.7)

        # 如果新增阶段出现任何报错，为保护原歌单安全，直接中止删除阶段
        if errors:
            errors.append("写入阶段存在异常，已自动中止删除旧曲以保护原歌单不被清空")
            return {
                "playlist_id": pid,
                "removed": 0,
                "added": added,
                "skipped": len(dedup_target) - len(to_add),
                "errors": errors,
            }

        if to_add and to_remove:
            time.sleep(0.6)

        # 第二步：新增全部成功后，再清理多余旧曲
        for i in range(0, len(to_remove), batch_size):
            batch = to_remove[i : i + batch_size]
            try:
                res = self._post_weapi(
                    "/weapi/playlist/manipulate/tracks",
                    {
                        "op": "del",
                        "pid": pid,
                        "trackIds": json.dumps(batch),
                        "imme": "true",
                    },
                    timeout=20,
                )
                if res.get("code") == 200:
                    removed += len(batch)
                else:
                    errors.append(f"清理多余旧曲批次 {i // batch_size + 1} 异常: {res}")
            except Exception as exc:
                errors.append(f"清理多余旧曲批次 {i // batch_size + 1} 失败: {exc}")
            if i + batch_size < len(to_remove):
                time.sleep(0.6)

        return {
            "playlist_id": pid,
            "removed": removed,
            "added": added,
            "skipped": len(dedup_target) - len(to_add),
            "errors": errors,
        }
