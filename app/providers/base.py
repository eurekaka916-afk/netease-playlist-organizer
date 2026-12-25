# -*- coding: utf-8 -*-
"""音乐平台 Provider 抽象层与跨平台公共工具（代理隔离、会话原子落盘、日期解析与曲目匹配评分）。"""
import json
import os
import re
import threading
from abc import ABC, abstractmethod
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Union

_EPOCH = datetime(1970, 1, 1)

_PUNCT_RE = re.compile(r"[\s\-_·.,，。!?！？'\"`~()（）\[\]【】《》<>:：/\\&、+]+")
_BRACKET_RE = re.compile(r"[\(（\[【]([^\)）\]】]*)[\)）\]】]")

_INST_RE = re.compile(r"(?:伴奏|纯音乐|卡拉ok|karaoke|\binst\.?\b|\binstrumental\b)", re.I)
_LIVE_RE = re.compile(r"(?:\blive\b|现场|演唱会|音乐会)", re.I)
_REMIX_RE = re.compile(r"(?:\bremix\b|\bdj\b|混音|慢摇)", re.I)
_COVER_RE = re.compile(r"(?:\bcover\b|翻自|翻唱)", re.I)
_ACOUSTIC_RE = re.compile(r"(?:\bacoustic\b|不插电)", re.I)
_DEMO_RE = re.compile(r"(?:\bdemo\b|小样)", re.I)


def should_use_env_proxy() -> bool:
    """默认直连国内音乐平台（免疫全局代理缺失 SOCKS5 依赖崩溃与海外节点风控），仅显式开启环境变量时走系统代理。"""
    return (
        os.environ.get("NETEASE_USE_ENV_PROXY", "").strip() == "1"
        or os.environ.get("MUSIC_USE_ENV_PROXY", "").strip() == "1"
    )


def atomic_write_private_json(path: Path, payload: Dict[str, Any]) -> None:
    """原子持久化敏感会话 JSON，POSIX 下收紧权限为 0600。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    try:
        tmp.write_text(text, encoding="utf-8")
        if os.name == "posix":
            try:
                os.chmod(tmp, 0o600)
            except OSError:
                pass
        tmp.replace(path)
        if os.name == "posix":
            try:
                os.chmod(path, 0o600)
            except OSError:
                pass
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def parse_publish_date_ms(raw: Any) -> Optional[int]:
    """将 YYYY-MM-DD / YYYY-MM / YYYY 解析为毫秒时间戳（兼容 Windows 下 1970 年前日期）。"""
    s = str(raw or "").strip()
    if not s or s.startswith("0000"):
        return None
    s = s.split(" ")[0].replace(".", "-").replace("/", "-")
    for fmt in ("%Y-%m-%d", "%Y-%m", "%Y"):
        try:
            dt = datetime.strptime(s, fmt)
            if dt.year < 1900 or dt.year > 2100:
                return None
            return int((dt - _EPOCH).total_seconds() * 1000)
        except ValueError:
            continue
    m = re.match(r"^(\d{4})", s)
    if m:
        yr = int(m.group(1))
        if 1900 <= yr <= 2100:
            return int((datetime(yr, 1, 1) - _EPOCH).total_seconds() * 1000)
    return None


def extract_version_markers(text: str) -> Set[str]:
    """提取曲目名称中的版本特征标记，避免 Live/Remix/伴奏与原版混淆。"""
    raw = str(text or "")
    markers: Set[str] = set()
    if _INST_RE.search(raw):
        markers.add("inst")
    if _LIVE_RE.search(raw):
        markers.add("live")
    if _REMIX_RE.search(raw):
        markers.add("remix")
    if _COVER_RE.search(raw):
        markers.add("cover")
    if _ACOUSTIC_RE.search(raw):
        markers.add("acoustic")
    if _DEMO_RE.search(raw):
        markers.add("demo")
    return markers


def normalize_core_title(title: str) -> str:
    """提取去除括号附加说明与标点后的核心歌名。"""
    s = str(title or "").strip()
    if not s:
        return ""
    stripped = _BRACKET_RE.sub("", s).strip()
    core = _PUNCT_RE.sub("", stripped).lower()
    if core:
        return core
    return _PUNCT_RE.sub("", s).lower()


def normalize_title_keep_version(title: str) -> str:
    """归一化歌名并保留版本特征后缀（用于跨平台精确合并去重）。"""
    core = normalize_core_title(title)
    if not core:
        return ""
    markers = sorted(extract_version_markers(title))
    if markers:
        return f"{core}|{'+'.join(markers)}"
    return core


def normalize_artist_name(artist: str) -> str:
    """归一化歌手名用于跨平台比对。"""
    s = str(artist or "").strip()
    if not s:
        return ""
    s_no_bracket = _BRACKET_RE.sub("", s).strip()
    norm = _PUNCT_RE.sub("", s_no_bracket).lower()
    return norm or _PUNCT_RE.sub("", s).lower()


def score_track_candidate(
    target_name: str,
    target_artists: List[str],
    cand_name: str,
    cand_artists: List[str],
    target_album: str = "",
    cand_album: str = "",
    playable: str = "ok",
) -> float:
    """计算搜索候选曲目与目标曲目的综合匹配得分（低于 45 分视为不匹配）。"""
    t_core = normalize_core_title(target_name)
    c_core = normalize_core_title(cand_name)
    if not t_core or not c_core:
        return -100.0

    t_markers = extract_version_markers(target_name)
    c_markers = extract_version_markers(cand_name)

    # 严格拦截人声原版误配成伴奏
    if ("inst" in c_markers) != ("inst" in t_markers):
        return -100.0

    score = 0.0
    if t_core == c_core:
        score += 60.0
    elif t_core in c_core or c_core in t_core:
        ratio = min(len(t_core), len(c_core)) / max(len(t_core), len(c_core))
        if ratio >= 0.55:
            score += 36.0 + ratio * 12.0
        else:
            return -20.0
    else:
        common = len(set(t_core) & set(c_core))
        union = len(set(t_core) | set(c_core)) or 1
        jaccard = common / union
        if jaccard < 0.65:
            return -30.0
        score += jaccard * 30.0

    # 版本特征一致性
    for mk, penalty in (("live", 18.0), ("remix", 20.0), ("cover", 22.0), ("acoustic", 12.0)):
        if (mk in t_markers) and (mk in c_markers):
            score += 8.0
        elif (mk not in t_markers) and (mk in c_markers):
            score -= penalty
        elif (mk in t_markers) and (mk not in c_markers):
            score -= penalty * 0.6

    # 歌手匹配度
    t_arts = [normalize_artist_name(a) for a in (target_artists or []) if normalize_artist_name(a)]
    c_arts = [normalize_artist_name(a) for a in (cand_artists or []) if normalize_artist_name(a)]
    c_full_raw = normalize_artist_name(" ".join(cand_artists or []))
    if t_arts and c_arts:
        exact_art = any(ta == ca for ta in t_arts for ca in c_arts)
        partial_art = any(
            (len(ta) >= 2 and (ta in ca or ca in ta or ta in c_full_raw))
            for ta in t_arts
            for ca in c_arts
        )
        if exact_art:
            score += 40.0
        elif partial_art:
            score += 26.0
        else:
            score -= 25.0

    # 专辑辅助加分
    t_alb = normalize_core_title(target_album)
    c_alb = normalize_core_title(cand_album)
    if t_alb and c_alb and (t_alb == c_alb or t_alb in c_alb or c_alb in t_alb):
        score += 8.0

    # 可播状态偏好
    if playable == "unavailable":
        score -= 30.0
    elif playable == "ok":
        score += 6.0
    elif playable == "vip":
        score += 3.0

    return score


class MusicProvider(ABC):
    """音乐平台适配器抽象基类。"""

    platform_name: str = "base"

    @property
    def session(self) -> Any:
        """返回默认 HTTP 会话实例（兼容 session 与 http 属性访问）。"""
        return getattr(self, "http", None)

    @abstractmethod
    def get_login_status(self) -> Dict[str, Any]:
        """检查当前本地登录状态并返回账号信息。"""

    @abstractmethod
    def fetch_playlist_tracks(self, playlist_id: Union[str, int]) -> Dict[str, Any]:
        """拉取指定歌单的完整曲目元数据。"""

    @abstractmethod
    def list_user_playlists(self, include_subscribed: bool = False) -> List[Dict[str, Any]]:
        """获取当前登录用户已创建的歌单列表。"""

    @abstractmethod
    def create_playlist(self, name: str, privacy: bool = True) -> Dict[str, Any]:
        """创建新歌单（默认隐私歌单，避免弄乱主页）。"""

    @abstractmethod
    def sync_tracks_incremental(
        self, playlist_id: Union[str, int], target_tracks: List[Any]
    ) -> Dict[str, Any]:
        """幂等增量添加歌曲到目标歌单（自动跳过已存在曲目）。"""
