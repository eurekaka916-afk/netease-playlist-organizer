# -*- coding: utf-8 -*-
"""歌单自动整理工具本地 FastAPI 后端服务 v2.0（全账号多歌单合并去重、动态分类模板、浏览器插件桥接、PyInstaller 兼容）。"""
from __future__ import annotations

import random
import re
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import urljoin, urlparse

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.classifier import knowledge as kb
from app.classifier.engine import PlaylistClassifier
from app.paths import get_bundle_dir, get_runtime_dir
from app.providers.netease import NeteaseProvider
from app.store import LocalStore

RUNTIME_DIR = get_runtime_dir()
BUNDLE_DIR = get_bundle_dir()
STATIC_DIR = BUNDLE_DIR / "app" / "static"

store = LocalStore(RUNTIME_DIR, BUNDLE_DIR)
provider = NeteaseProvider(store.session_file)

app = FastAPI(title="歌单自动整理器 · Netease Playlist Organizer", version="2.3.0")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# 仅允许本机页面与浏览器扩展向本地回环端口发起跨域请求（供 Chrome/Edge 插件一键传递登录态）
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^(https?://(127\.0\.0\.1|localhost)(:\d+)?|chrome-extension://.*|moz-extension://.*|extension://.*)$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

_sync_lock = threading.Lock()
_sync_state: Dict[str, Any] = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "current_bucket": None,
    "done_buckets": 0,
    "total_buckets": 0,
    "results": [],
    "error": None,
}

_wiki_lock = threading.Lock()
_wiki_stop_event = threading.Event()
_wiki_state: Dict[str, Any] = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "done": 0,
    "total": 0,
    "fetched": 0,
    "failed": 0,
    "reclassified": 0,
    "stopped": False,
    "error": None,
}

LANG_ORDER = list(kb.VALID_LANGUAGES)
SUBGENRE_NONE = "未细分"
MOOD_ORDER = list(kb.VALID_MOODS)
GENRE_ORDER = list(kb.VALID_GENRES)
TAG_ORDER = [
    "深夜氛围", "适合开车", "工作学习", "运动健身", "二次元/游戏",
    "影视OST", "沉底老歌", "怀旧金曲", "翻唱/Live", "近年新歌",
    "变灰不可播", "VIP曲目", "多歌单重复曲"
]

ALLOWED_NETEASE_DOMAINS = ("163.com", "163cn.tv")

_DUP_CLEAN_RE = re.compile(
    r"[\(（\[【][^\)）\]】]*(?:live|现场|演唱会|翻自|cover|remix|dj|acoustic|demo|伴奏|纯音乐|版|ver\.?|feat\.?|ft\.?|remaster|原声|主题曲|插曲|片尾曲)[^\)）\]】]*[\)）\]】]",
    re.I,
)
_DUP_PUNCT_RE = re.compile(r"[\s\-_·.,，。!?！？'\"`~()（）\[\]【】:：/]+")


def _is_allowed_netease_host(hostname: Optional[str]) -> bool:
    if not hostname:
        return False
    host = hostname.lower().strip(".")
    for dom in ALLOWED_NETEASE_DOMAINS:
        if host == dom or host.endswith("." + dom):
            return True
    return False


def _extract_id_from_netease_url(url: str) -> Optional[int]:
    parsed = urlparse(url)
    if not _is_allowed_netease_host(parsed.hostname):
        return None
    for candidate in (url, parsed.query, parsed.fragment, parsed.path):
        if not candidate:
            continue
        m = re.search(r"(?:[?&]|^)id=(\d{4,})", candidate)
        if m:
            return int(m.group(1))
        m2 = re.search(r"/playlist/(\d{4,})", candidate)
        if m2:
            return int(m2.group(1))
    return None


def _resolve_short_netease_url(short_url: str, max_hops: int = 6) -> str:
    sess = provider.create_worker_session(copy_cookies=False)
    current = short_url
    try:
        for _ in range(max_hops):
            parsed = urlparse(current)
            if parsed.scheme not in ("http", "https") or not _is_allowed_netease_host(parsed.hostname):
                raise ValueError(f"短链跳转目标不在网易云白名单域名内: {parsed.hostname or current}")
            if _extract_id_from_netease_url(current) is not None:
                return current
            resp = sess.get(current, allow_redirects=False, timeout=10)
            loc = resp.headers.get("Location") or resp.headers.get("location")
            if resp.status_code in (301, 302, 303, 307, 308) and loc:
                next_url = urljoin(current, loc.strip())
                next_host = urlparse(next_url).hostname
                if not _is_allowed_netease_host(next_host):
                    raise ValueError(f"短链重定向被安全拦截（非网易云域名）: {next_host}")
                current = next_url
                continue
            if resp.status_code == 200 and resp.text:
                m = re.search(
                    r"https?://(?:[a-z0-9-]+\.)?163\.com/[^\s\"'<>]*(?:playlist\?[^\s\"'<>]*id=\d+|/playlist/\d+)",
                    resp.text,
                    re.I,
                )
                if m:
                    return m.group(0)
            break
    finally:
        sess.close()
    return current


def extract_playlist_id(raw: Any) -> int:
    text = str(raw or "").strip()
    if not text:
        raise ValueError("请输入网易云歌单分享链接或纯数字歌单 ID")

    if re.fullmatch(r"\d{5,}", text):
        return int(text)

    urls = re.findall(r"https?://[^\s<>\"'，。！？；、）】]+", text, re.I)
    netease_urls = []
    for u in urls:
        cleaned = u.rstrip(").,;!?]}'\"")
        if _is_allowed_netease_host(urlparse(cleaned).hostname):
            netease_urls.append(cleaned)

    if not netease_urls:
        bare = re.findall(
            r"\b(?:(?:y\.)?music\.163\.com|163cn\.tv)/[^\s<>\"'，。！？；、）】]+",
            text,
            re.I,
        )
        netease_urls = [f"https://{b.rstrip(').,;!?]}')}" for b in bare]

    if not netease_urls:
        raise ValueError(
            "未识别到有效的网易云歌单链接（支持 music.163.com / y.music.163.com / 163cn.tv）或纯数字歌单 ID"
        )

    last_err: Optional[Exception] = None
    for u in netease_urls:
        pid = _extract_id_from_netease_url(u)
        if pid is not None:
            return pid
        try:
            final_url = _resolve_short_netease_url(u)
            pid = _extract_id_from_netease_url(final_url)
            if pid is not None:
                return pid
        except Exception as exc:
            last_err = exc

    if last_err:
        raise ValueError(f"解析网易云分享短链失败：{last_err}")
    raise ValueError("链接中未找到歌单 ID（请确认粘贴的是歌单链接而非单曲链接）")


def _song_year(publish_time: Optional[int]) -> str:
    if not publish_time or publish_time <= 0:
        return "-"
    try:
        return str(datetime.fromtimestamp(publish_time / 1000).year)
    except Exception:
        return "-"


def _song_year_int(publish_time: Optional[int]) -> Optional[int]:
    if not publish_time or publish_time <= 0:
        return None
    try:
        return datetime.fromtimestamp(publish_time / 1000).year
    except Exception:
        return None


def _decade_label(year: Optional[int]) -> str:
    if not year:
        return "未知"
    if year < 1980:
        return "1970s及以前"
    if year < 1990:
        return "1980s"
    if year < 2000:
        return "1990s"
    if year < 2010:
        return "2000s"
    if year < 2020:
        return "2010s"
    return "2020s"


def _resolve_song_playable(song: Dict[str, Any]) -> str:
    """统一解析曲目可播状态（兼容 v2.0 playable 字段与旧版缓存）。"""
    p = song.get("playable")
    if p in ("ok", "vip", "unavailable"):
        return p
    avail = song.get("availability")
    if avail == "grey":
        return "unavailable"
    if avail == "vip_preview":
        return "vip"
    if song.get("fee") in (1, 4):
        return "vip"
    return "ok"


def _split_csv(val: Optional[str]) -> List[str]:
    if not val:
        return []
    return [p.strip() for p in str(val).split(",") if p.strip() and p.strip().lower() != "all"]


def _needs_lyric_enrichment(song: Dict[str, Any]) -> bool:
    arts = song.get("artists") or []
    name = (song.get("name") or "").strip()
    arts_lower = {a.lower() for a in arts}

    if any(a in kb.HK_ARTISTS for a in arts):
        return True
    if name and not re.search(r"[\u4e00-\u9fffA-Za-z\u3040-\u30ff\uac00-\ud7af]", name):
        return True
    has_han_name = bool(re.search(r"[\u4e00-\u9fff]", name))
    if not has_han_name and (
        bool(re.search(r"[\u4e00-\u9fff]", " ".join(arts)))
        or bool(arts_lower & kb.CHINESE_ENGLISH_NAME_LOWER)
    ):
        return True
    bilingual_stars = {"shakira", "céline dion", "celine dion", "camila cabello"}
    if not has_han_name and not re.search(r"[\uac00-\ud7af\u3040-\u30ff]", name):
        if (arts_lower & kb.KPOP_UPBEAT_LOWER) or (arts_lower & kb.KR_BALLAD_LOWER) or (arts_lower & bilingual_stars):
            return True
    return False


def enrich_lyrics_for_songs(songs: List[Dict[str, Any]]) -> int:
    lyrics_cache = store.get_lyrics_cache()
    need = []
    for s in songs:
        sid = str(s["id"])
        if sid in lyrics_cache:
            continue
        if _needs_lyric_enrichment(s):
            need.append(int(s["id"]))

    if not need:
        return 0

    thread_local = threading.local()
    created_sessions: List[Any] = []
    sess_lock = threading.Lock()

    def _get_thread_session():
        sess = getattr(thread_local, "session", None)
        if sess is None:
            sess = provider.create_worker_session(copy_cookies=False)
            thread_local.session = sess
            with sess_lock:
                created_sessions.append(sess)
        return sess

    def _fetch(tid: int) -> Tuple[str, str]:
        sess = _get_thread_session()
        for attempt in range(2):
            try:
                return str(tid), provider.fetch_song_lyric(tid, session=sess)
            except Exception:
                if attempt == 0:
                    time.sleep(0.35)
        return str(tid), ""

    fetched = 0
    try:
        with ThreadPoolExecutor(max_workers=5) as ex:
            for fut in as_completed(ex.submit(_fetch, tid) for tid in need):
                sid, lrc = fut.result()
                if lrc:
                    lyrics_cache[sid] = lrc
                    fetched += 1
    finally:
        for sess in created_sessions:
            try:
                sess.close()
            except Exception:
                pass

    store.save_lyrics_cache(lyrics_cache)
    return fetched


def _compute_wiki_progress(
    songs: List[Dict[str, Any]], wiki_cache: Optional[Dict[str, Any]] = None
) -> Dict[str, Any]:
    cache = wiki_cache if wiki_cache is not None else store.get_wiki_cache()
    total = len(songs)
    cached = 0
    hit = 0
    for s in songs:
        entry = cache.get(str(s["id"]))
        if isinstance(entry, dict):
            cached += 1
            if not entry.get("empty"):
                hit += 1
    with _wiki_lock:
        snap = dict(_wiki_state)
    return {
        "total_songs": total,
        "cached_count": cached,
        "hit_count": hit,
        "missing_count": max(0, total - cached),
        "running": bool(snap.get("running")),
        "done": int(snap.get("done") or 0),
        "task_total": int(snap.get("total") or 0),
        "fetched": int(snap.get("fetched") or 0),
        "failed": int(snap.get("failed") or 0),
        "reclassified": int(snap.get("reclassified") or 0),
        "stopped": bool(snap.get("stopped")),
        "error": snap.get("error"),
    }


def enrich_wiki_for_songs(
    songs: List[Dict[str, Any]],
    *,
    max_workers: int = 4,
    checkpoint_every: int = 40,
    stop_event: Optional[threading.Event] = None,
    on_progress: Optional[Any] = None,
    retry_empty: bool = False,
) -> Dict[str, int]:
    """并发分块拉取网易云官方音乐百科并增量持久化到 wiki_cache.json（支持随时安全暂停）。"""
    wiki_cache = store.get_wiki_cache()
    need: List[int] = []
    seen: Set[int] = set()
    for s in songs:
        tid = int(s["id"])
        if tid in seen:
            continue
        seen.add(tid)
        prev = wiki_cache.get(str(tid))
        if prev is None or (retry_empty and isinstance(prev, dict) and prev.get("empty")):
            need.append(tid)

    total = len(need)
    if total == 0:
        return {"total": 0, "done": 0, "fetched": 0, "failed": 0, "stopped": False}

    thread_local = threading.local()
    created_sessions: List[Any] = []
    sess_lock = threading.Lock()

    def _get_thread_session():
        sess = getattr(thread_local, "session", None)
        if sess is None:
            sess = provider.create_worker_session(copy_cookies=False)
            thread_local.session = sess
            with sess_lock:
                created_sessions.append(sess)
        return sess

    def _fetch(tid: int) -> Tuple[str, Optional[Dict[str, Any]]]:
        if stop_event and stop_event.is_set():
            return str(tid), None
        sess = _get_thread_session()
        for attempt in range(2):
            if stop_event and stop_event.is_set():
                return str(tid), None
            try:
                info = provider.fetch_song_wiki(tid, session=sess)
                time.sleep(random.uniform(0.06, 0.14))
                return str(tid), info
            except Exception:
                if attempt == 0:
                    time.sleep(0.4)
        return str(tid), None

    done = 0
    fetched = 0
    failed = 0
    pending_updates: Dict[str, Dict[str, Any]] = {}
    chunk_size = max(max_workers * 4, 12)
    try:
        with ThreadPoolExecutor(max_workers=max_workers) as ex:
            for start in range(0, total, chunk_size):
                if stop_event and stop_event.is_set():
                    break
                chunk = need[start : start + chunk_size]
                futures = [ex.submit(_fetch, tid) for tid in chunk]
                for fut in as_completed(futures):
                    sid, info = fut.result()
                    if stop_event and stop_event.is_set() and info is None:
                        continue
                    done += 1
                    if info is not None:
                        wiki_cache[sid] = info
                        pending_updates[sid] = info
                        fetched += 1
                    else:
                        failed += 1
                    if len(pending_updates) >= checkpoint_every:
                        store.merge_wiki_cache(pending_updates)
                        pending_updates.clear()
                    if on_progress:
                        on_progress(done, total, fetched, failed)
    finally:
        if pending_updates:
            store.merge_wiki_cache(pending_updates)
            pending_updates.clear()
        for sess in created_sessions:
            try:
                sess.close()
            except Exception:
                pass

    return {
        "total": total,
        "done": done,
        "fetched": fetched,
        "failed": failed,
        "stopped": bool(stop_event and stop_event.is_set()),
    }


def _reclassify_rule_songs_with_wiki(songs: List[Dict[str, Any]]) -> int:
    """用已缓存的官方百科升级未锁定且未经 AI/人工暂存修改的曲目（绝不覆盖锁定项、AI精分项或仅解锁暂存项）。"""
    cfg = store.get_buckets_config()
    existing = store.get_classifications()
    wiki_cache = store.get_wiki_cache()
    lyrics_cache = store.get_lyrics_cache()

    target_ids: Set[str] = set()
    for s in songs:
        sid = str(s["id"])
        w = wiki_cache.get(sid)
        if not isinstance(w, dict) or w.get("empty"):
            continue
        prev = existing.get(sid) or {}
        if prev.get("locked"):
            continue
        src = prev.get("source") or ""
        if _is_ai_refined_source(src) or src in ("unlocked", "manual_draft"):
            continue
        target_ids.add(sid)

    if not target_ids:
        return 0

    clf = PlaylistClassifier(cfg, store.get_llm_config())
    cls_map = clf.classify_all(
        songs,
        existing,
        lyrics_cache,
        use_llm=False,
        only_unclassified=False,
        target_ids=target_ids,
        wiki_cache=wiki_cache,
    )
    store.save_classifications(cls_map)
    return len(target_ids)


def _run_wiki_enrich_worker(reclassify_unlocked: bool = True, retry_empty: bool = False) -> None:
    try:
        ws = store.get_workspace()
        songs = (ws or {}).get("songs") or []

        def _on_prog(done: int, total: int, fetched: int, failed: int) -> None:
            with _wiki_lock:
                _wiki_state["done"] = done
                _wiki_state["total"] = total
                _wiki_state["fetched"] = fetched
                _wiki_state["failed"] = failed

        res = enrich_wiki_for_songs(
            songs,
            stop_event=_wiki_stop_event,
            on_progress=_on_prog,
            retry_empty=retry_empty,
        )
        reclassified = 0
        if reclassify_unlocked and songs:
            reclassified = _reclassify_rule_songs_with_wiki(songs)

        with _wiki_lock:
            _wiki_state["done"] = res["done"]
            _wiki_state["total"] = res["total"]
            _wiki_state["fetched"] = res["fetched"]
            _wiki_state["failed"] = res["failed"]
            _wiki_state["reclassified"] = reclassified
            _wiki_state["stopped"] = res["stopped"]
    except Exception as exc:
        with _wiki_lock:
            _wiki_state["error"] = str(exc)
    finally:
        with _wiki_lock:
            _wiki_state["running"] = False
            _wiki_state["finished_at"] = int(time.time())


def _build_enriched_songs() -> List[Dict[str, Any]]:
    ws = store.get_workspace()
    songs = (ws or {}).get("songs") or []
    cls_map = store.get_classifications()
    wiki_cache = store.get_wiki_cache()
    total_len = len(songs)
    dust_threshold = int(total_len * 0.7)

    out = []
    for idx, s in enumerate(songs):
        sid = str(s["id"])
        entry = cls_map.get(sid) or {}
        raw_wiki = wiki_cache.get(sid)
        wiki = raw_wiki if isinstance(raw_wiki, dict) and not raw_wiki.get("empty") else None
        is_dusty = total_len >= 20 and idx >= dust_threshold
        tags = list(entry.get("tags") or [])
        if is_dusty and "沉底老歌" not in tags:
            tags.append("沉底老歌")
        playable = _resolve_song_playable(s)
        if playable == "unavailable" and "变灰不可播" not in tags:
            tags.append("变灰不可播")
        if playable == "vip" and "VIP曲目" not in tags:
            tags.append("VIP曲目")
        from_pls = s.get("from_playlists") or []
        if len(from_pls) > 1 and "多歌单重复曲" not in tags:
            tags.append("多歌单重复曲")

        arts_list = s.get("artists") or []
        artists_str = " / ".join(arts_list)
        primary_artist = arts_list[0] if arts_list else "未知歌手"
        album_str = s.get("album") or ""
        year_int = _song_year_int(s.get("publishTime"))
        dt_ms = s.get("dt") or 0
        duration_sec = int(round(dt_ms / 1000)) if dt_ms else 0

        raw_mood = entry.get("mood") or "温暖抒情"
        norm_mood = kb.MOOD_ALIASES.get(raw_mood, raw_mood)
        raw_genre = entry.get("genre") or "流行"
        norm_genre = kb.GENRE_ALIASES.get(raw_genre, raw_genre)

        conf = entry.get("confidence")
        src = entry.get("source") or ""
        if src in ("unlocked", "manual_draft"):
            conf = "low"
        elif not conf:
            if entry.get("locked") or src.startswith("llm:") or src in ("agent", "wiki", "wiki+lyric"):
                conf = "high"
            elif norm_genre == "流行" and norm_mood == "温暖抒情" and src != "rule+lyric":
                conf = "low"
            else:
                conf = "medium"

        out.append(
            {
                "id": int(s["id"]),
                "order": idx + 1,
                "is_dusty": is_dusty,
                "playable": playable,
                "has_playable_field": "playable" in s,
                "from_playlists": from_pls,
                "name": s.get("name") or "",
                "artists": artists_str,
                "artist_list": arts_list,
                "primary_artist": primary_artist,
                "album": album_str,
                "year": str(year_int) if year_int else "-",
                "year_int": year_int,
                "duration_sec": duration_sec,
                "pop": s.get("pop") or 0,
                "alia": (s.get("alia") or [])[:1],
                "bucket_id": entry.get("bucket_id") or "unclassified",
                "language": entry.get("language") or "国语",
                "mood": norm_mood,
                "genre": norm_genre,
                "tags": tags,
                "confidence": conf,
                "source": entry.get("source") or "",
                "locked": bool(entry.get("locked")),
                "reason": entry.get("reason") or "",
                "has_wiki": bool(wiki),
                "bpm": wiki.get("bpm") if wiki else None,
                "wiki_genres": (wiki.get("genres") or [])[:3] if wiki else [],
                "subgenres": PlaylistClassifier.wiki_subgenres(wiki) if wiki else [],
                "wiki_tags": (wiki.get("tags") or [])[:5] if wiki else [],
                "wiki_ost": (wiki.get("ost") or [])[:2] if wiki else [],
            }
        )
    return out


def build_enriched_songs() -> List[Dict[str, Any]]:
    """对外公开别名，供 CLI 脚本复用。"""
    return _build_enriched_songs()


def normalize_filter_spec(raw: Dict[str, Any]) -> Dict[str, Any]:
    """统一兼容单选参数与多选/排除/年代/版权/歌手等高级筛选条件。"""
    def _as_list(plural_key: str, singular_key: Optional[str] = None) -> List[str]:
        val = raw.get(plural_key)
        if isinstance(val, list):
            res = [str(x).strip() for x in val if str(x).strip() and str(x).strip().lower() != "all"]
        elif isinstance(val, str):
            res = _split_csv(val)
        else:
            res = []
        if not res and singular_key:
            sv = raw.get(singular_key)
            if isinstance(sv, str) and sv.strip() and sv.strip().lower() != "all":
                res = _split_csv(sv)
        return res

    def _as_int(key: str) -> Optional[int]:
        v = raw.get(key)
        if v is None or v == "":
            return None
        try:
            return int(v)
        except Exception:
            return None

    return {
        "buckets": _as_list("buckets", "bucket"),
        "languages": _as_list("languages", "language"),
        "exclude_languages": _as_list("exclude_languages"),
        "moods": _as_list("moods", "mood"),
        "exclude_moods": _as_list("exclude_moods"),
        "genres": _as_list("genres", "genre"),
        "exclude_genres": _as_list("exclude_genres"),
        "subgenres": _as_list("subgenres", "subgenre"),
        "exclude_subgenres": _as_list("exclude_subgenres"),
        "tags": _as_list("tags", "tag"),
        "exclude_tags": _as_list("exclude_tags"),
        "year_min": _as_int("year_min"),
        "year_max": _as_int("year_max"),
        "playable": str(raw.get("playable") or raw.get("availability") or "all").strip(),
        "confidence": str(raw.get("confidence") or "all").strip(),
        "artist": str(raw.get("artist") or "").strip(),
        "source_playlist": str(raw.get("source_playlist") or "").strip(),
        "q_low": str(raw.get("q") or "").strip().lower(),
    }


def matches_filters(
    item: Dict[str, Any],
    spec: Dict[str, Any],
    *,
    ignore_dim: Optional[str] = None,
) -> bool:
    if ignore_dim != "bucket" and spec["buckets"] and item["bucket_id"] not in spec["buckets"]:
        return False
    if ignore_dim != "language":
        if spec["languages"] and item["language"] not in spec["languages"]:
            return False
        if spec["exclude_languages"] and item["language"] in spec["exclude_languages"]:
            return False
    if ignore_dim != "mood":
        if spec["moods"] and item["mood"] not in spec["moods"]:
            return False
        if spec["exclude_moods"] and item["mood"] in spec["exclude_moods"]:
            return False
    if ignore_dim != "genre":
        if spec["genres"] and item["genre"] not in spec["genres"]:
            return False
        if spec["exclude_genres"] and item["genre"] in spec["exclude_genres"]:
            return False
    if ignore_dim != "subgenre":
        item_subs = item.get("subgenres") or [SUBGENRE_NONE]
        if spec.get("subgenres") and not any(s in item_subs for s in spec["subgenres"]):
            return False
        if spec.get("exclude_subgenres") and any(s in item_subs for s in spec["exclude_subgenres"]):
            return False
    if ignore_dim != "tag":
        if spec["tags"] and not any(t in item["tags"] for t in spec["tags"]):
            return False
        if spec["exclude_tags"] and any(t in item["tags"] for t in spec["exclude_tags"]):
            return False
    if spec["year_min"] is not None:
        if item["year_int"] is None or item["year_int"] < spec["year_min"]:
            return False
    if spec["year_max"] is not None:
        if item["year_int"] is None or item["year_int"] > spec["year_max"]:
            return False
    play = spec["playable"]
    if play and play != "all":
        if play in ("playable", "ok_or_vip"):
            if item["playable"] == "unavailable":
                return False
        elif play == "grey":
            if item["playable"] != "unavailable":
                return False
        elif play == "vip_preview":
            if item["playable"] != "vip":
                return False
        elif item["playable"] != play:
            return False
    conf = spec["confidence"]
    if conf and conf != "all":
        if conf == "locked":
            if not item["locked"]:
                return False
        elif conf == "unlocked":
            if item["locked"]:
                return False
        elif item["confidence"] != conf:
            return False
    if spec["artist"]:
        target_art = spec["artist"].lower()
        if not any(a.lower() == target_art for a in item.get("artist_list") or []):
            if target_art not in item["artists"].lower():
                return False
    if spec["source_playlist"]:
        if spec["source_playlist"] not in (item.get("from_playlists") or []):
            return False
    if spec["q_low"]:
        hay = f"{item['name']} {item['artists']} {item['album']} {' '.join(item.get('from_playlists') or [])}".lower()
        if spec["q_low"] not in hay:
            return False
    return True


def _matches(
    item: Dict[str, Any],
    *,
    bucket: str = "all",
    language: str = "all",
    mood: str = "all",
    genre: str = "all",
    tag: str = "all",
    q_low: str = "",
    ignore_dim: Optional[str] = None,
) -> bool:
    spec = normalize_filter_spec(
        {
            "bucket": bucket,
            "language": language,
            "mood": mood,
            "genre": genre,
            "tag": tag,
            "q": q_low,
        }
    )
    return matches_filters(item, spec, ignore_dim=ignore_dim)


def smart_shuffle_items(items: List[Dict[str, Any]], seed: Optional[int] = None) -> List[Dict[str, Any]]:
    """真随机洗牌 + 贪心歌手打散（尽量避免同一歌手连续出现）。"""
    if len(items) <= 2:
        return list(items)
    rng = random.Random(seed)
    pool = list(items)
    rng.shuffle(pool)

    by_artist: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for it in pool:
        key = (it.get("primary_artist") or it.get("artists") or str(it["id"])).lower()
        by_artist[key].append(it)

    result: List[Dict[str, Any]] = []
    last_artist: Optional[str] = None
    while by_artist:
        keys = [k for k in by_artist.keys() if k != last_artist]
        if not keys:
            keys = list(by_artist.keys())
        weights = [len(by_artist[k]) for k in keys]
        chosen = rng.choices(keys, weights=weights, k=1)[0]
        result.append(by_artist[chosen].pop())
        last_artist = chosen
        if not by_artist[chosen]:
            del by_artist[chosen]
    return result


def sort_song_items(items: List[Dict[str, Any]], sort: str = "recent") -> List[Dict[str, Any]]:
    out = list(items)
    if sort == "dust":
        out.sort(key=lambda x: x["order"], reverse=True)
    elif sort == "pop":
        out.sort(key=lambda x: x["pop"], reverse=True)
    elif sort == "year_asc":
        out.sort(key=lambda x: x["year_int"] if x["year_int"] is not None else 9999)
    elif sort == "year_desc":
        out.sort(key=lambda x: x["year_int"] if x["year_int"] is not None else 0, reverse=True)
    elif sort == "shuffle":
        out = smart_shuffle_items(out)
    else:
        out.sort(key=lambda x: x["order"])
    return out


def _sort_facet_items(counter: Counter, order_list: List[str]) -> List[Dict[str, Any]]:
    order_map = {k: i for i, k in enumerate(order_list)}
    keys = sorted(counter.keys(), key=lambda k: (order_map.get(k, 999), -counter[k]))
    return [{"value": k, "count": counter[k]} for k in keys if counter[k] > 0]


def _compute_facets_from_spec(all_items: List[Dict[str, Any]], spec: Dict[str, Any]) -> Dict[str, Any]:
    lang_c, mood_c, genre_c, tag_c, sub_c = Counter(), Counter(), Counter(), Counter(), Counter()
    lang_total = mood_total = genre_total = tag_total = sub_total = 0

    for it in all_items:
        if matches_filters(it, spec, ignore_dim="language"):
            lang_c[it["language"]] += 1
            lang_total += 1
        if matches_filters(it, spec, ignore_dim="mood"):
            mood_c[it["mood"]] += 1
            mood_total += 1
        if matches_filters(it, spec, ignore_dim="genre"):
            genre_c[it["genre"]] += 1
            genre_total += 1
        if matches_filters(it, spec, ignore_dim="subgenre"):
            sub_total += 1
            for sg in (it.get("subgenres") or [SUBGENRE_NONE]):
                sub_c[sg] += 1
        if matches_filters(it, spec, ignore_dim="tag"):
            tag_total += 1
            for t in it["tags"]:
                tag_c[t] += 1

    sub_options = _sort_facet_items(sub_c, [])
    sub_options.sort(key=lambda o: o["value"] == SUBGENRE_NONE)
    return {
        "language": {"total": lang_total, "options": _sort_facet_items(lang_c, LANG_ORDER)},
        "mood": {"total": mood_total, "options": _sort_facet_items(mood_c, MOOD_ORDER)},
        "genre": {"total": genre_total, "options": _sort_facet_items(genre_c, GENRE_ORDER)},
        "subgenre": {"total": sub_total, "options": sub_options},
        "tag": {"total": tag_total, "options": _sort_facet_items(tag_c, TAG_ORDER)},
    }


def _compute_facets(
    all_items: List[Dict[str, Any]],
    *,
    bucket: str,
    language: str,
    mood: str,
    genre: str,
    tag: str,
    q_low: str,
) -> Dict[str, Any]:
    spec = normalize_filter_spec(
        {
            "bucket": bucket,
            "language": language,
            "mood": mood,
            "genre": genre,
            "tag": tag,
            "q": q_low,
        }
    )
    return _compute_facets_from_spec(all_items, spec)


def _import_and_merge_playlists(
    pids: List[int], use_llm: bool = False, custom_name: Optional[str] = None
) -> Dict[str, Any]:
    """
    拉取 1 个或多个歌单、按歌曲 ID 严格合并去重、生成体检报告并分类。
    安全原则：先完成全部拉取并确认有效曲目非空，再更新运行时工作区与配置，避免失败冲空旧状态。
    """
    unique_pids: List[int] = []
    seen_p = set()
    for p in pids:
        if p not in seen_p:
            seen_p.add(p)
            unique_pids.append(int(p))

    if not unique_pids:
        raise ValueError("请至少提供一个有效的歌单 ID 或链接")

    fetched_list: List[Dict[str, Any]] = []
    for idx, pid in enumerate(unique_pids):
        pl = provider.fetch_playlist_tracks(pid)
        if pl.get("songs"):
            fetched_list.append(pl)
        if idx + 1 < len(unique_pids):
            time.sleep(0.25)

    if not fetched_list:
        raise RuntimeError(
            "未拉取到任何歌曲：目标歌单可能为空、不存在或设为私密（请先登录网易云后再试）。"
        )

    # 合并去重，同时记录每首歌来自哪些原歌单
    merged_songs: List[Dict[str, Any]] = []
    by_song_id: Dict[int, Dict[str, Any]] = {}
    source_meta: List[Dict[str, Any]] = []
    raw_total = 0
    dedup_removed = 0

    for pl in fetched_list:
        pl_name = pl.get("name") or f"歌单_{pl['playlist_id']}"
        pl_songs = pl.get("songs") or []
        raw_total += len(pl_songs)
        source_meta.append(
            {"id": int(pl["playlist_id"]), "name": pl_name, "raw_count": len(pl_songs)}
        )
        store.save_playlist(pl)

        for s in pl_songs:
            sid = int(s["id"])
            if sid in by_song_id:
                dedup_removed += 1
                if pl_name not in by_song_id[sid]["from_playlists"]:
                    by_song_id[sid]["from_playlists"].append(pl_name)
            else:
                copy_song = dict(s)
                copy_song["from_playlists"] = [pl_name]
                by_song_id[sid] = copy_song
                merged_songs.append(copy_song)

    old_ws = store.get_workspace()
    old_ids = {int(s["id"]) for s in (old_ws or {}).get("songs") or []}
    new_count = sum(1 for s in merged_songs if int(s["id"]) not in old_ids)

    dup_examples = [
        {
            "name": s.get("name"),
            "artists": " / ".join(s.get("artists") or []),
            "count": len(s["from_playlists"]),
            "playlists": s["from_playlists"][:4],
        }
        for s in merged_songs
        if len(s["from_playlists"]) > 1
    ][:12]

    ws_name = (
        (custom_name or "").strip()
        or (
            source_meta[0]["name"]
            if len(source_meta) == 1
            else f"合并歌单（{len(source_meta)} 个歌单去重）"
        )
    )
    workspace = {
        "mode": "single" if len(source_meta) == 1 else "merged",
        "name": ws_name,
        "source_playlists": source_meta,
        "raw_total_count": raw_total,
        "dedup_removed_count": dedup_removed,
        "duplicate_examples": dup_examples,
        "updated_at": int(time.time()),
        "songs": merged_songs,
    }

    # 全部拉取合并成功后再更新配置与工作区缓存
    cfg = store.get_buckets_config()
    cfg["source_playlist_id"] = source_meta[0]["id"]
    cfg["source_playlist_ids"] = [m["id"] for m in source_meta]
    store.save_buckets_config(cfg)
    store.save_workspace(workspace)

    lyrics_fetched = enrich_lyrics_for_songs(merged_songs)
    # 小型歌单（缺失百科 <= 50 首）导入时顺手秒级补全官方百科；大型歌单不阻塞导入，由前端异步一键补全
    wiki_cache_now = store.get_wiki_cache()
    missing_wiki = sum(1 for s in merged_songs if str(s["id"]) not in wiki_cache_now)
    wiki_fetched = 0
    if 0 < missing_wiki <= 50:
        wiki_res = enrich_wiki_for_songs(merged_songs)
        wiki_fetched = wiki_res.get("fetched", 0)
        wiki_cache_now = store.get_wiki_cache()

    clf = PlaylistClassifier(cfg, store.get_llm_config())
    cls_map = clf.classify_all(
        merged_songs,
        store.get_classifications(),
        store.get_lyrics_cache(),
        use_llm=use_llm,
        only_unclassified=True,
        wiki_cache=wiki_cache_now,
    )
    store.save_classifications(cls_map)

    return {
        "ok": True,
        "mode": workspace["mode"],
        "playlist_id": source_meta[0]["id"],
        "playlist_name": ws_name,
        "source_playlists": source_meta,
        "raw_total_count": raw_total,
        "total_songs": len(merged_songs),
        "dedup_removed_count": dedup_removed,
        "new_songs": new_count,
        "lyrics_fetched": lyrics_fetched,
        "wiki_fetched": wiki_fetched,
    }


def _import_and_classify_playlist(pid: int, use_llm: bool = False) -> Dict[str, Any]:
    return _import_and_merge_playlists([pid], use_llm=use_llm)


def _normalize_title_for_dup(name: str) -> str:
    cleaned = _DUP_CLEAN_RE.sub("", name or "")
    cleaned = _DUP_PUNCT_RE.sub("", cleaned).strip().lower()
    return cleaned


def _tool_generated_playlist_names() -> Set[str]:
    """收集由本工具管理的输出歌单名，一键整理全部歌单时自动排除防套娃。"""
    cfg = store.get_buckets_config()
    names: Set[str] = {
        "随心听", "每日考古", "灰歌待复活",
        "· 随心听", "· 每日考古", "· 灰歌待复活",
    }
    for b in cfg.get("buckets") or []:
        if b.get("name"):
            names.add(str(b["name"]).strip())
    for tpl in store.get_templates():
        for b in tpl.get("buckets") or []:
            if b.get("name"):
                names.add(str(b["name"]).strip())
    for sp in store.get_smart_playlists():
        if sp.get("name"):
            names.add(str(sp["name"]).strip())
    return names


def compute_health_report(all_items: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """生成歌单体检报告：无版权变灰、VIP 曲目、同曲多版本重复与多歌单合并去重记录。"""
    ws = store.get_workspace() or {}
    items = all_items if all_items is not None else _build_enriched_songs()
    grey_songs = [it for it in items if it["playable"] == "unavailable"]
    vip_songs = [it for it in items if it["playable"] == "vip"]
    has_playable_data = any(it.get("has_playable_field") for it in items)

    dup_buckets: Dict[Tuple[str, str], List[Dict[str, Any]]] = defaultdict(list)
    for it in items:
        norm_title = _normalize_title_for_dup(it["name"])
        norm_art = _DUP_PUNCT_RE.sub("", (it["primary_artist"] or "")).lower()
        if norm_title and norm_art:
            dup_buckets[(norm_title, norm_art)].append(it)

    duplicate_groups = []
    dup_extra_count = 0
    for (norm_title, _), group in dup_buckets.items():
        if len(group) >= 2:
            dup_extra_count += len(group) - 1
            duplicate_groups.append(
                {
                    "key": norm_title,
                    "title": group[0]["name"],
                    "artist": group[0]["primary_artist"],
                    "count": len(group),
                    "songs": [
                        {
                            "id": s["id"],
                            "order": s["order"],
                            "name": s["name"],
                            "artists": s["artists"],
                            "album": s["album"],
                            "year": s["year"],
                            "playable": s["playable"],
                            "bucket_id": s["bucket_id"],
                        }
                        for s in group
                    ],
                }
            )
    duplicate_groups.sort(key=lambda g: g["count"], reverse=True)

    return {
        "total_songs": len(items),
        "has_playable_data": has_playable_data,
        "grey_count": len(grey_songs),
        "vip_count": len(vip_songs),
        "dup_group_count": len(duplicate_groups),
        "dup_extra_count": dup_extra_count,
        "dedup_removed_count": ws.get("dedup_removed_count", 0),
        "duplicate_examples": ws.get("duplicate_examples") or [],
        "grey_songs": grey_songs,
        "vip_songs": vip_songs[:300],
        "duplicate_groups": duplicate_groups[:150],
    }


def compute_analytics_report(all_items: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """生成听歌画像大盘数据：年代分布、语种×情绪热力矩阵、5 阶段口味时间线、本命歌手 Top 20 与曲风分布。"""
    cfg = store.get_buckets_config()
    items = all_items if all_items is not None else _build_enriched_songs()
    total = len(items)
    if total == 0:
        return {"has_data": False}

    years = [it["year_int"] for it in items if it["year_int"]]
    min_year = min(years) if years else None
    max_year = max(years) if years else None

    decade_order = ["1970s及以前", "1980s", "1990s", "2000s", "2010s", "2020s"]
    decade_c = Counter(_decade_label(it["year_int"]) for it in items)
    decades = [
        {"label": d, "count": decade_c[d], "percent": round(decade_c[d] / total * 100, 1)}
        for d in decade_order
    ]
    peak_decade = max(decades, key=lambda x: x["count"])["label"] if decades else "-"

    lang_c = Counter(it["language"] for it in items)
    genre_c = Counter(it["genre"] for it in items)
    bucket_c = Counter(it["bucket_id"] for it in items)

    top_langs = [k for k, _ in lang_c.most_common(6)]
    matrix_cells: Dict[str, Dict[str, int]] = {lang: {m: 0 for m in MOOD_ORDER} for lang in top_langs}
    max_cell = 0
    for it in items:
        lang = it["language"]
        mood = it["mood"]
        if lang in matrix_cells and mood in matrix_cells[lang]:
            matrix_cells[lang][mood] += 1
            if matrix_cells[lang][mood] > max_cell:
                max_cell = matrix_cells[lang][mood]

    lang_mood_matrix = {
        "languages": top_langs,
        "moods": MOOD_ORDER,
        "max_count": max_cell,
        "rows": [
            {
                "language": lang,
                "total": lang_c[lang],
                "cells": [{"mood": m, "count": matrix_cells[lang][m]} for m in MOOD_ORDER],
            }
            for lang in top_langs
        ],
    }

    artist_songs: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for it in items:
        artist_songs[it["primary_artist"]].append(it)
    top_artists_raw = sorted(artist_songs.items(), key=lambda kv: len(kv[1]), reverse=True)[:20]
    top10_sum = sum(len(v) for _, v in top_artists_raw[:10])
    top_artists = []
    for art, grp in top_artists_raw:
        main_lang = Counter(x["language"] for x in grp).most_common(1)[0][0]
        main_mood = Counter(x["mood"] for x in grp).most_common(1)[0][0]
        top_artists.append(
            {
                "name": art,
                "count": len(grp),
                "percent": round(len(grp) / total * 100, 1),
                "main_language": main_lang,
                "main_mood": main_mood,
            }
        )

    chrono = sorted(items, key=lambda x: x["order"], reverse=True)
    stage_names = ["早期初心", "探索阶段", "过渡时期", "近期高频", "最新心动"]
    n_stages = 5 if total >= 15 else 1
    chunk = max(1, total // n_stages)
    taste_timeline = []
    for i in range(n_stages):
        start = i * chunk
        end = total if i == n_stages - 1 else (i + 1) * chunk
        seg = chrono[start:end]
        if not seg:
            continue
        seg_len = len(seg)
        top_lang = Counter(x["language"] for x in seg).most_common(1)[0][0]
        top_mood = Counter(x["mood"] for x in seg).most_common(1)[0][0]
        top_art = Counter(x["primary_artist"] for x in seg).most_common(1)[0][0]
        seg_langs = Counter(x["language"] for x in seg)
        taste_timeline.append(
            {
                "stage": stage_names[i] if n_stages == 5 else "全部收藏",
                "range_label": f"#{seg[-1]['order']}–#{seg[0]['order']}",
                "count": seg_len,
                "top_language": top_lang,
                "top_mood": top_mood,
                "signature_artist": top_art,
                "language_mix": [
                    {"label": k, "count": v, "percent": round(v / seg_len * 100, 1)}
                    for k, v in seg_langs.most_common(4)
                ],
            }
        )

    ost_cnt = sum(1 for it in items if "影视OST" in it["tags"])
    grey_cnt = sum(1 for it in items if it["playable"] == "unavailable")
    vip_cnt = sum(1 for it in items if it["playable"] == "vip")
    dusty_cnt = sum(1 for it in items if it["is_dusty"])
    locked_cnt = sum(1 for it in items if it["locked"])

    return {
        "has_data": True,
        "kpis": {
            "total_songs": total,
            "min_year": min_year,
            "max_year": max_year,
            "year_span": (max_year - min_year) if (min_year and max_year) else 0,
            "peak_decade": peak_decade,
            "unique_artists": len(artist_songs),
            "top10_artist_share": round(top10_sum / total * 100, 1),
            "ost_count": ost_cnt,
            "ost_percent": round(ost_cnt / total * 100, 1),
            "grey_count": grey_cnt,
            "vip_count": vip_cnt,
            "dusty_count": dusty_cnt,
            "locked_count": locked_cnt,
        },
        "decades": decades,
        "lang_mood_matrix": lang_mood_matrix,
        "top_artists": top_artists,
        "taste_timeline": taste_timeline,
        "genres": [
            {"label": k, "count": v, "percent": round(v / total * 100, 1)}
            for k, v in genre_c.most_common()
        ],
        "languages": [
            {"label": k, "count": v, "percent": round(v / total * 100, 1)}
            for k, v in lang_c.most_common()
        ],
        "buckets": [
            {
                "id": b["id"],
                "name": b["name"],
                "short_name": b.get("short_name") or b["name"],
                "count": bucket_c[b["id"]],
                "percent": round(bucket_c[b["id"]] / total * 100, 1),
            }
            for b in (cfg.get("buckets") or [])
        ],
    }


def _is_ai_refined_source(source: str) -> bool:
    s = str(source or "")
    return s == "agent" or s.startswith("llm:")


def _compute_agent_progress(all_items: List[Dict[str, Any]]) -> Dict[str, int]:
    total_unlocked = 0
    ai_refined = 0
    low_conf = 0
    unlocked_review = 0
    for it in all_items:
        if it["locked"]:
            continue
        total_unlocked += 1
        src = it.get("source") or ""
        if _is_ai_refined_source(src):
            ai_refined += 1
        if it["confidence"] == "low":
            low_conf += 1
        if src in ("unlocked", "manual_draft"):
            unlocked_review += 1
    return {
        "total_unlocked": total_unlocked,
        "ai_refined_count": ai_refined,
        "unrefined_count": max(0, total_unlocked - ai_refined),
        "low_confidence_count": low_conf,
        "unlocked_review_count": unlocked_review,
    }


def export_songs_for_agent(
    *,
    scope: str = "unrefined",
    limit: int = 80,
    offset: int = 0,
    with_lyrics: bool = True,
    include_locked: bool = False,
) -> Dict[str, Any]:
    """导出待精分曲目与当前分类方案契约，供本机 Agent 或网页版大模型免 API Key 协同精分。"""
    cfg = store.get_buckets_config()
    ws = store.get_workspace() or {}
    items = _build_enriched_songs()
    lyrics_cache = store.get_lyrics_cache()
    progress = _compute_agent_progress(items)

    id_filter: Optional[Set[int]] = None
    if scope.startswith("ids:"):
        raw_ids = scope.split(":", 1)[1]
        id_filter = {int(x.strip()) for x in raw_ids.split(",") if x.strip().isdigit()}

    selected = []
    for it in items:
        if id_filter is not None:
            if it["id"] not in id_filter:
                continue
            if it["locked"] and not include_locked:
                continue
        else:
            if it["locked"] and not include_locked:
                continue
            if scope == "unrefined":
                if _is_ai_refined_source(it.get("source") or ""):
                    continue
            elif scope == "low_confidence":
                if it["confidence"] != "low":
                    continue
            elif scope == "unlocked_review":
                if (it.get("source") or "") not in ("unlocked", "manual_draft"):
                    continue
            elif scope == "unclassified":
                if it["bucket_id"] != "unclassified":
                    continue
            elif scope.startswith("bucket:"):
                target_bid = scope.split(":", 1)[1]
                if it["bucket_id"] != target_bid:
                    continue
            # scope == "all_unlocked" 保留全部未锁定曲目
        selected.append(it)

    safe_limit = max(1, min(limit, 300))
    safe_offset = max(0, offset)
    batch = selected[safe_offset : safe_offset + safe_limit]
    compact_songs = []
    for it in batch:
        rec: Dict[str, Any] = {
            "id": it["id"],
            "name": it["name"],
            "artists": it["artist_list"],
            "album": it["album"],
            "year": it["year"],
            "current": {
                "bucket_id": it["bucket_id"],
                "language": it["language"],
                "mood": it["mood"],
                "genre": it["genre"],
                "confidence": it["confidence"],
                "source": it.get("source") or "",
            },
        }
        if it.get("has_wiki"):
            wiki_brief: Dict[str, Any] = {}
            if it.get("wiki_genres"):
                wiki_brief["genres"] = it["wiki_genres"]
            if it.get("wiki_tags"):
                wiki_brief["tags"] = it["wiki_tags"]
            if it.get("bpm"):
                wiki_brief["bpm"] = it["bpm"]
            if it.get("wiki_ost"):
                wiki_brief["ost"] = it["wiki_ost"]
            if wiki_brief:
                rec["wiki"] = wiki_brief
        if with_lyrics:
            raw_lrc = lyrics_cache.get(str(it["id"]), "")
            if raw_lrc == "__NOLYRIC__":
                rec["lyric_snippet"] = "[纯音乐]"
            elif raw_lrc:
                cleaned = PlaylistClassifier._clean_lyric(raw_lrc)
                rec["lyric_snippet"] = cleaned[:160].replace("\n", " / ")
        compact_songs.append(rec)

    src_pls = ws.get("source_playlists") or []
    next_offset = safe_offset + len(compact_songs)
    return {
        "playlist_id": src_pls[0]["id"] if src_pls else cfg.get("source_playlist_id"),
        "playlist_name": ws.get("name") or "",
        "scope": scope,
        "offset": safe_offset,
        "limit": safe_limit,
        "total_candidates": len(selected),
        "exported_count": len(compact_songs),
        "has_more": next_offset < len(selected),
        "next_offset": next_offset,
        "progress": progress,
        "buckets": [
            {"id": b["id"], "name": b["name"], "description": b.get("description") or ""}
            for b in (cfg.get("buckets") or [])
        ],
        "valid_enums": {
            "languages": LANG_ORDER,
            "moods": MOOD_ORDER,
            "genres": GENRE_ORDER,
        },
        "songs": compact_songs,
    }


def apply_agent_classifications(
    items: List[Dict[str, Any]], *, force_locked: bool = False, source_label: str = "agent"
) -> Dict[str, Any]:
    """将 Agent 精分结果做强枚举与合法桶校验后原子落盘。"""
    cfg = store.get_buckets_config()
    ws = store.get_workspace() or {}
    clf = PlaylistClassifier(cfg, store.get_llm_config())
    valid_bucket_ids = {b["id"] for b in (cfg.get("buckets") or [])}
    bucket_name_to_id: Dict[str, str] = {}
    for b in cfg.get("buckets") or []:
        bid_val = b["id"]
        if b.get("name"):
            bucket_name_to_id[str(b["name"]).strip()] = bid_val
        if b.get("short_name"):
            bucket_name_to_id[str(b["short_name"]).strip()] = bid_val
    songs_by_id = {str(s["id"]): s for s in (ws.get("songs") or [])}
    existing = store.get_classifications()
    wiki_cache = store.get_wiki_cache()
    now = int(time.time())

    applied = 0
    skipped_locked = 0
    invalid = 0
    for item in items:
        sid = str(item.get("id") or "").strip()
        if not sid:
            invalid += 1
            continue
        prev = dict(existing.get(sid) or {})
        if prev.get("locked") and not force_locked:
            skipped_locked += 1
            continue
        lang = PlaylistClassifier._sanitize_enum(
            item.get("language") or prev.get("language"),
            kb.VALID_LANGUAGES,
            prev.get("language") or "国语",
            kb.LANGUAGE_ALIASES,
        )
        mood = PlaylistClassifier._sanitize_enum(
            item.get("mood") or prev.get("mood"),
            kb.VALID_MOODS,
            prev.get("mood") or "温暖抒情",
            kb.MOOD_ALIASES,
        )
        genre = PlaylistClassifier._sanitize_enum(
            item.get("genre") or prev.get("genre"),
            kb.VALID_GENRES,
            prev.get("genre") or "流行",
            kb.GENRE_ALIASES,
        )
        song_obj = songs_by_id.get(sid)
        if song_obj:
            prof = clf._lookup_artist_profile(song_obj.get("artists") or [])
            tags = clf._detect_tags(song_obj, genre, mood, prof, wiki=wiki_cache.get(sid))
        else:
            tags = prev.get("tags") or []

        raw_bid = str(item.get("bucket_id") or "").strip()
        if raw_bid in valid_bucket_ids:
            bid = raw_bid
        elif raw_bid in bucket_name_to_id:
            bid = bucket_name_to_id[raw_bid]
        elif song_obj:
            bid, _ = clf._map_to_bucket(song_obj, lang, genre, mood, tags)
        else:
            bid = prev.get("bucket_id")
        if bid not in valid_bucket_ids:
            invalid += 1
            continue
        existing[sid] = {
            "bucket_id": bid,
            "language": lang,
            "mood": mood,
            "genre": genre,
            "tags": tags,
            "confidence": "high",
            "source": source_label,
            "engine_version": PlaylistClassifier.ENGINE_VERSION,
            "locked": bool(item.get("lock", False)),
            "reason": item.get("reason") or "Agent 语义精分",
            "updated_at": now,
        }
        applied += 1

    if applied:
        store.save_classifications(existing)
    return {
        "ok": True,
        "applied": applied,
        "skipped_locked": skipped_locked,
        "invalid": invalid,
    }


# ---------- Pydantic 请求模型（全量使用 Optional/List 兼容 Python 3.9） ----------

class SongPatchBody(BaseModel):
    bucket_id: Optional[str] = None
    language: Optional[str] = None
    mood: Optional[str] = None
    genre: Optional[str] = None
    lock: bool = True


class BatchSongsBody(BaseModel):
    song_ids: List[int]
    bucket_id: Optional[str] = None
    language: Optional[str] = None
    mood: Optional[str] = None
    genre: Optional[str] = None
    lock: bool = True


class BatchByArtistBody(BaseModel):
    artist: str
    bucket_id: Optional[str] = None
    language: Optional[str] = None
    mood: Optional[str] = None
    genre: Optional[str] = None


class UnlockSongsBody(BaseModel):
    song_ids: Optional[List[int]] = None
    unlock_all: bool = False
    reclassify: bool = False


class ReclassifyBody(BaseModel):
    scope: str = "all_unlocked"  # all_unlocked | low_confidence | filtered
    use_llm: bool = False
    filters: Optional[Dict[str, Any]] = None


class RefreshBody(BaseModel):
    playlist_input: Optional[str] = None
    use_llm: bool = False


class MergePlaylistsBody(BaseModel):
    playlist_inputs: List[str]
    merge_name: Optional[str] = None
    use_llm: bool = False


class LoadAllOwnedBody(BaseModel):
    include_subscribed: bool = False
    exclude_tool_generated: bool = True
    merge_name: Optional[str] = None
    use_llm: bool = False


class SwitchPlaylistBody(BaseModel):
    playlist_id: Any


class BucketRulesModel(BaseModel):
    languages: Optional[List[str]] = None
    moods: Optional[List[str]] = None
    genres: Optional[List[str]] = None
    tags: Optional[List[str]] = None
    keywords: Optional[List[str]] = None
    fallback: bool = False


class BucketConfigItem(BaseModel):
    id: str
    name: str
    short_name: Optional[str] = None
    color: Optional[str] = None
    description: Optional[str] = None
    rules: Optional[BucketRulesModel] = None


class BucketsUpdateBody(BaseModel):
    default_privacy: bool = True
    scheme_name: Optional[str] = None
    template_id: Optional[str] = None
    buckets: List[BucketConfigItem]
    reclassify: bool = True


class ApplyTemplateBody(BaseModel):
    template_id: str


class LLMConfigBody(BaseModel):
    enabled: bool = False
    base_url: str = "https://api.deepseek.com/v1"
    api_key: str = ""
    model: str = "deepseek-chat"


class SyncExecuteBody(BaseModel):
    privacy: bool = True
    bucket_ids: Optional[List[str]] = None
    name_overrides: Optional[Dict[str, str]] = None
    mode: str = "copy"  # copy（增量追加） | move（严格差量对齐，移出改桶旧歌）
    sort: str = "recent"  # recent | dust | pop | year_asc | year_desc | shuffle


class CustomSyncBody(BaseModel):
    playlist_name: str = "随心听"
    mode: str = "replace"
    privacy: bool = True
    sort: str = "recent"
    limit: Optional[int] = None
    bucket: str = "all"
    buckets: Optional[List[str]] = None
    language: str = "all"
    languages: Optional[List[str]] = None
    exclude_languages: Optional[List[str]] = None
    mood: str = "all"
    moods: Optional[List[str]] = None
    exclude_moods: Optional[List[str]] = None
    genre: str = "all"
    genres: Optional[List[str]] = None
    exclude_genres: Optional[List[str]] = None
    subgenres: Optional[List[str]] = None
    exclude_subgenres: Optional[List[str]] = None
    tag: str = "all"
    tags: Optional[List[str]] = None
    exclude_tags: Optional[List[str]] = None
    year_min: Optional[int] = None
    year_max: Optional[int] = None
    playable: str = "all"
    availability: str = "all"
    confidence: str = "all"
    artist: str = ""
    source_playlist: str = ""
    q: str = ""


class GreySyncBody(BaseModel):
    playlist_name: str = "灰歌待复活"
    mode: str = "replace"
    privacy: bool = True


class ArchaeologyDrawBody(BaseModel):
    count: int = 30
    dust_percent: int = 30
    exclude_recent: bool = True
    exclude_grey: bool = True
    artist_spread: bool = True


class ArchaeologySyncBody(BaseModel):
    song_ids: List[int]
    playlist_name: str = "每日考古"
    privacy: bool = True


class SmartPlaylistSaveBody(BaseModel):
    id: Optional[str] = None
    name: str
    filters: Dict[str, Any] = {}
    sort: str = "recent"
    limit: Optional[int] = None
    privacy: bool = True
    mode: str = "replace"


class SmartPlaylistSyncBody(BaseModel):
    ids: Optional[List[str]] = None


class WikiEnrichBody(BaseModel):
    reclassify_unlocked: bool = True
    retry_empty: bool = False


class AgentApplyBody(BaseModel):
    items: List[Dict[str, Any]]
    force_locked: bool = False


class CookieLoginBody(BaseModel):
    cookie: str


# ---------- 页面入口与健康检查 ----------

@app.get("/", response_class=HTMLResponse)
def index_page():
    html_file = STATIC_DIR / "index.html"
    return HTMLResponse(html_file.read_text(encoding="utf-8"))


@app.get("/api/ping")
def api_ping():
    """供浏览器插件自动发现正在运行的本地控制台端口。"""
    return {"ok": True, "app": "netease-playlist-organizer", "version": "2.3.0"}


# ---------- 核心概览、歌单体检与模板接口 ----------

def _recommend_template(songs: List[Dict[str, Any]], cls_map: Dict[str, Dict[str, Any]]) -> Dict[str, str]:
    """根据当前歌单的真实语种与流派画像，推荐最贴合的分类模板。"""
    n = len(songs)
    if n < 5:
        return {"template_id": "balanced_zh", "reason": ""}
    lang_cnt: Counter = Counter()
    genre_cnt: Counter = Counter()
    acg_cnt = 0
    for s in songs:
        c = cls_map.get(str(s["id"])) or {}
        lang = c.get("language") or "国语"
        genre = kb.GENRE_ALIASES.get(c.get("genre") or "流行", c.get("genre") or "流行")
        tags = c.get("tags") or []
        lang_cnt[lang] += 1
        genre_cnt[genre] += 1
        if "二次元/游戏" in tags or lang in ("日语", "无歌词"):
            acg_cnt += 1

    en_ratio = lang_cnt["英语"] / n
    foreign_ratio = sum(lang_cnt[x] for x in ("英语", "日语", "韩语", "法语", "西班牙语", "泰语", "其他外语")) / n
    acg_ratio = acg_cnt / n
    rhythm_ratio = sum(genre_cnt[g] for g in ("说唱与Hip-Hop", "电音与EDM", "R&B与灵魂", "摇滚与乐队")) / n

    if acg_ratio >= 0.25:
        return {
            "template_id": "acg_gaming",
            "reason": f"检测到二次元/日音/纯音乐占比约 {round(acg_ratio * 100)}%，推荐切换「二次元与游戏原声版」",
        }
    if en_ratio >= 0.40 or (foreign_ratio >= 0.48 and rhythm_ratio >= 0.22):
        return {
            "template_id": "mood_genre_8",
            "reason": f"检测到欧美与多流派曲目占比约 {round(max(en_ratio, foreign_ratio) * 100)}%，推荐切换「氛围与流派 8 分法」避免全挤在欧美大类里",
        }
    if rhythm_ratio >= 0.35:
        return {
            "template_id": "western_focus",
            "reason": f"检测到说唱/电音/R&B/摇滚占比约 {round(rhythm_ratio * 100)}%，推荐切换「欧美与节奏细分版」或「氛围与流派 8 分法」",
        }
    return {
        "template_id": "balanced_zh",
        "reason": "当前曲库以华语及综合曲风为主，「华语均衡 5 分法」较贴合，也可切到「氛围与流派 8 分法」按场景细拆",
    }


def _ensure_classifications_upgraded() -> Tuple[Dict[str, Any], Optional[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """当用户从旧版升级到精细引擎时，自动平滑刷新内置模板规则与未锁定曲目的分类结果（复用本地歌词缓存，不丢登录态与合并歌单）。"""
    cfg = store.get_buckets_config()
    ws = store.get_workspace()
    cls_map = store.get_classifications()
    eng_ver = PlaylistClassifier.ENGINE_VERSION

    # 1. 若当前停留在旧引擎写入的内置模板配置上，自动同步最新模板规则（自定义模板不动）
    cfg_changed = False
    if cfg.get("engine_version", 1) < eng_ver:
        tid = cfg.get("template_id")
        if tid and tid != "custom":
            tpl = next((t for t in store.get_templates() if t["id"] == tid), None)
            if tpl:
                cfg["scheme_name"] = tpl["name"]
                cfg["buckets"] = tpl["buckets"]
        cfg["engine_version"] = eng_ver
        store.save_buckets_config(cfg)
        cfg_changed = True

    # 2. 若工作区已有曲目且存在旧引擎版本的未锁定分类，复用本地歌词缓存瞬时重算
    songs = (ws or {}).get("songs") or []
    if songs:
        needs_upgrade = cfg_changed or any(
            (not cls_map.get(str(s["id"])) or (
                not cls_map[str(s["id"])].get("locked")
                and cls_map[str(s["id"])].get("engine_version", 1) < eng_ver
            ))
            for s in songs
        )
        if needs_upgrade:
            clf = PlaylistClassifier(cfg, store.get_llm_config())
            cls_map = clf.remap_existing_to_current_buckets(
                songs, cls_map, store.get_lyrics_cache(), wiki_cache=store.get_wiki_cache()
            )
            store.save_classifications(cls_map)

    return cfg, ws, cls_map


@app.get("/api/overview")
def api_overview():
    cfg, ws, cls_map = _ensure_classifications_upgraded()
    all_items = _build_enriched_songs()
    songs = (ws or {}).get("songs") or []
    cnt = Counter(it["bucket_id"] for it in all_items)
    manual_count = sum(1 for it in all_items if it["locked"])
    agent_progress = _compute_agent_progress(all_items)
    low_conf_count = agent_progress["low_confidence_count"]
    unavailable_count = sum(1 for it in all_items if it["playable"] == "unavailable")
    vip_count = sum(1 for it in all_items if it["playable"] == "vip")
    dusty_count = sum(1 for it in all_items if it["is_dusty"])
    has_playable_data = any(it.get("has_playable_field") for it in all_items)

    buckets_out = []
    total = len(all_items) or 1
    for b in cfg.get("buckets") or []:
        c = cnt[b["id"]]
        buckets_out.append({**b, "count": c, "percent": round(c / total * 100, 1) if all_items else 0.0})

    source_pls = (ws or {}).get("source_playlists") or []
    first_pid = source_pls[0]["id"] if source_pls else cfg.get("source_playlist_id")
    rec = _recommend_template(songs, cls_map)

    llm_cfg = store.get_llm_config()
    smart_list = store.get_smart_playlists()
    arch_hist = store.get_archaeology_history()
    return {
        "has_playlist": bool(all_items),
        "scheme_name": cfg.get("scheme_name", "华语均衡 5 分法"),
        "template_id": cfg.get("template_id", "balanced_zh"),
        "recommended_template": rec,
        "default_privacy": cfg.get("default_privacy", True),
        "source_playlist": {
            "id": first_pid,
            "name": (ws or {}).get("name") or "尚未导入歌单",
            "mode": (ws or {}).get("mode", "single"),
            "source_playlists": source_pls,
            "track_count": len(all_items),
            "raw_total_count": (ws or {}).get("raw_total_count", len(all_items)),
            "dedup_removed_count": (ws or {}).get("dedup_removed_count", 0),
            "duplicate_examples": (ws or {}).get("duplicate_examples") or [],
            "updated_at": (ws or {}).get("updated_at"),
        },
        "health": {
            "has_playable_data": has_playable_data,
            "dedup_removed": (ws or {}).get("dedup_removed_count", 0),
            "unavailable_count": unavailable_count,
            "vip_count": vip_count,
            "dusty_count": dusty_count,
        },
        "manual_locked_count": manual_count,
        "low_confidence_count": low_conf_count,
        "agent_progress": agent_progress,
        "wiki_progress": _compute_wiki_progress(songs),
        "smart_playlists_count": len(smart_list),
        "archaeology_drawn_count": len(arch_hist.get("drawn") or {}),
        "local_playlists": store.list_local_playlists(),
        "buckets": buckets_out,
        "templates": [
            {
                "id": t["id"],
                "name": t["name"],
                "summary": t.get("summary", ""),
                "bucket_count": len(t.get("buckets") or []),
            }
            for t in store.get_templates()
        ],
        "account": provider.get_login_status(),
        "llm": {
            "enabled": bool(llm_cfg.get("enabled")),
            "base_url": llm_cfg.get("base_url") or "https://api.deepseek.com/v1",
            "model": llm_cfg.get("model") or "deepseek-chat",
            "has_key": bool(llm_cfg.get("api_key")),
        },
        "options": {
            "languages": LANG_ORDER,
            "moods": MOOD_ORDER,
            "genres": GENRE_ORDER,
            "tags": TAG_ORDER,
        },
    }


@app.get("/api/templates")
def api_templates():
    return {"templates": store.get_templates()}


@app.post("/api/templates/apply")
def api_apply_template(body: ApplyTemplateBody):
    templates = store.get_templates()
    target = next((t for t in templates if t["id"] == body.template_id), None)
    if not target:
        raise HTTPException(status_code=404, detail=f"未找到分类模板: {body.template_id}")

    cfg = store.get_buckets_config()
    cfg["template_id"] = target["id"]
    cfg["scheme_name"] = target["name"]
    cfg["buckets"] = target["buckets"]
    cfg["engine_version"] = PlaylistClassifier.ENGINE_VERSION
    store.save_buckets_config(cfg)

    ws = store.get_workspace()
    remapped_count = 0
    if ws and ws.get("songs"):
        clf = PlaylistClassifier(cfg, store.get_llm_config())
        new_map = clf.remap_existing_to_current_buckets(
            ws["songs"],
            store.get_classifications(),
            store.get_lyrics_cache(),
            wiki_cache=store.get_wiki_cache(),
        )
        store.save_classifications(new_map)
        remapped_count = len(ws["songs"])

    return {"ok": True, "template_id": target["id"], "scheme_name": target["name"], "remapped_count": remapped_count}


@app.get("/api/songs")
def api_songs(
    bucket: str = Query(default="all"),
    buckets: str = Query(default=""),
    language: str = Query(default="all"),
    languages: str = Query(default=""),
    exclude_languages: str = Query(default=""),
    mood: str = Query(default="all"),
    moods: str = Query(default=""),
    exclude_moods: str = Query(default=""),
    genre: str = Query(default="all"),
    genres: str = Query(default=""),
    exclude_genres: str = Query(default=""),
    subgenres: str = Query(default=""),
    exclude_subgenres: str = Query(default=""),
    tag: str = Query(default="all"),
    tags: str = Query(default=""),
    exclude_tags: str = Query(default=""),
    year_min: Optional[int] = Query(default=None),
    year_max: Optional[int] = Query(default=None),
    playable: str = Query(default="all"),
    availability: str = Query(default="all"),
    confidence: str = Query(default="all"),
    artist: str = Query(default=""),
    source_playlist: str = Query(default=""),
    q: str = Query(default=""),
    sort: str = Query(default="recent"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=60, ge=10, le=200),
):
    all_items = _build_enriched_songs()
    spec = normalize_filter_spec(
        {
            "bucket": bucket,
            "buckets": buckets,
            "language": language,
            "languages": languages,
            "exclude_languages": exclude_languages,
            "mood": mood,
            "moods": moods,
            "exclude_moods": exclude_moods,
            "genre": genre,
            "genres": genres,
            "exclude_genres": exclude_genres,
            "subgenres": subgenres,
            "exclude_subgenres": exclude_subgenres,
            "tag": tag,
            "tags": tags,
            "exclude_tags": exclude_tags,
            "year_min": year_min,
            "year_max": year_max,
            "playable": playable if playable != "all" else availability,
            "confidence": confidence,
            "artist": artist,
            "source_playlist": source_playlist,
            "q": q,
        }
    )

    matched = [it for it in all_items if matches_filters(it, spec)]
    facets = _compute_facets_from_spec(all_items, spec)
    matched = sort_song_items(matched, sort)

    total_matched = len(matched)
    start = (page - 1) * page_size
    page_items = matched[start : start + page_size]

    return {
        "total": total_matched,
        "page": page,
        "page_size": page_size,
        "total_pages": max(1, (total_matched + page_size - 1) // page_size),
        "facets": facets,
        "items": page_items,
    }


@app.post("/api/songs/batch")
def api_batch_update_songs(body: BatchSongsBody):
    if not body.song_ids:
        raise HTTPException(status_code=400, detail="请至少勾选一首歌曲")
    cfg = store.get_buckets_config()
    if body.bucket_id:
        valid = {b["id"] for b in (cfg.get("buckets") or [])}
        if body.bucket_id not in valid:
            raise HTTPException(status_code=400, detail="无效的歌单分类 ID")
    if body.language and body.language not in kb.VALID_LANGUAGES:
        raise HTTPException(status_code=400, detail="无效的语种选项")
    if body.mood and body.mood not in kb.VALID_MOODS:
        raise HTTPException(status_code=400, detail="无效的情绪选项")
    if body.genre and body.genre not in kb.VALID_GENRES:
        raise HTTPException(status_code=400, detail="无效的曲风选项")

    updated = store.batch_update_songs(
        body.song_ids,
        bucket_id=body.bucket_id,
        language=body.language,
        mood=body.mood,
        genre=body.genre,
        lock=body.lock,
        reason="批量微调",
    )
    return {"ok": True, "updated": updated}


@app.post("/api/songs/batch_by_artist")
def api_batch_by_artist(body: BatchByArtistBody):
    artist = body.artist.strip()
    if not artist:
        raise HTTPException(status_code=400, detail="请指定歌手名称")
    all_items = _build_enriched_songs()
    target_low = artist.lower()
    ids = [
        it["id"]
        for it in all_items
        if any(a.lower() == target_low for a in it.get("artist_list") or [])
    ]
    if not ids:
        raise HTTPException(status_code=404, detail=f"当前曲库中未找到歌手「{artist}」的歌曲")
    cfg = store.get_buckets_config()
    if body.bucket_id:
        valid = {b["id"] for b in (cfg.get("buckets") or [])}
        if body.bucket_id not in valid:
            raise HTTPException(status_code=400, detail="无效的歌单分类 ID")
    updated = store.batch_update_songs(
        ids,
        bucket_id=body.bucket_id,
        language=body.language,
        mood=body.mood,
        genre=body.genre,
        lock=True,
        reason=f"按歌手批量修正({artist})",
    )
    return {"ok": True, "artist": artist, "updated": updated}


@app.post("/api/songs/unlock")
def api_unlock_songs(body: UnlockSongsBody):
    if not body.unlock_all and not body.song_ids:
        raise HTTPException(status_code=400, detail="请指定要解锁的歌曲")
    unlocked = store.unlock_songs(body.song_ids, unlock_all=body.unlock_all)
    if unlocked and body.reclassify:
        cfg = store.get_buckets_config()
        ws = store.get_workspace()
        songs = (ws or {}).get("songs") or []
        if songs:
            target_set = None if body.unlock_all else {str(x) for x in (body.song_ids or [])}
            clf = PlaylistClassifier(cfg, store.get_llm_config())
            cls_map = clf.classify_all(
                songs,
                store.get_classifications(),
                store.get_lyrics_cache(),
                use_llm=False,
                only_unclassified=False,
                target_ids=target_set,
                wiki_cache=store.get_wiki_cache(),
            )
            store.save_classifications(cls_map)
    return {"ok": True, "unlocked": unlocked}


@app.get("/api/songs/{song_id}/lyric")
def api_song_lyric(song_id: int):
    ws = store.get_workspace()
    song = next((s for s in ((ws or {}).get("songs") or []) if int(s["id"]) == song_id), None)
    cache = store.get_lyrics_cache()
    sid = str(song_id)
    raw_lyric = cache.get(sid)
    fetched_now = False
    if raw_lyric is None:
        try:
            raw_lyric = provider.fetch_song_lyric(song_id)
            if raw_lyric:
                cache[sid] = raw_lyric
                store.save_lyrics_cache(cache)
                fetched_now = True
        except Exception:
            raw_lyric = ""

    is_instrumental = raw_lyric == "__NOLYRIC__" or "纯音乐，请欣赏" in (raw_lyric or "")
    lines = []
    if raw_lyric and not is_instrumental:
        for line in raw_lyric.splitlines():
            txt = re.sub(r"\[[^\]]*\]", "", line).strip()
            if txt:
                lines.append(txt)

    # 顺手加载/缓存该曲目的网易云官方音乐百科（曲风/推荐标签/BPM/影视关联）
    wiki_cache = store.get_wiki_cache()
    wiki_entry = wiki_cache.get(sid)
    if wiki_entry is None:
        try:
            wiki_entry = provider.fetch_song_wiki(song_id)
            store.merge_wiki_cache({sid: wiki_entry})
        except Exception:
            wiki_entry = None
    wiki_out = (
        {
            "genres": wiki_entry.get("genres") or [],
            "tags": wiki_entry.get("tags") or [],
            "language": wiki_entry.get("language") or "",
            "bpm": wiki_entry.get("bpm"),
            "ost": wiki_entry.get("ost") or [],
        }
        if isinstance(wiki_entry, dict) and not wiki_entry.get("empty")
        else None
    )

    return {
        "song_id": song_id,
        "name": (song or {}).get("name") or f"歌曲 {song_id}",
        "artists": " / ".join((song or {}).get("artists") or []),
        "album": (song or {}).get("album") or "",
        "is_instrumental": is_instrumental,
        "lines": lines,
        "fetched_now": fetched_now,
        "wiki": wiki_out,
        "web_url": f"https://music.163.com/#/song?id={song_id}",
        "app_url": f"orpheus://song/{song_id}",
        "outchain_url": f"https://music.163.com/outchain/player?type=2&id={song_id}&auto=0&height=66",
    }


@app.post("/api/classify/rerun")
def api_rerun_classify(body: ReclassifyBody):
    cfg = store.get_buckets_config()
    ws = store.get_workspace()
    songs = (ws or {}).get("songs") or []
    if not songs:
        raise HTTPException(status_code=400, detail="尚未导入歌单")

    all_items = _build_enriched_songs()
    target_ids: Optional[Set[str]] = None
    if body.scope == "low_confidence":
        target_ids = {str(it["id"]) for it in all_items if not it["locked"] and it["confidence"] == "low"}
    elif body.scope == "filtered":
        spec = normalize_filter_spec(body.filters or {})
        target_ids = {str(it["id"]) for it in all_items if not it["locked"] and matches_filters(it, spec)}
    else:
        target_ids = {str(it["id"]) for it in all_items if not it["locked"]}

    if not target_ids:
        return {"ok": True, "processed": 0, "message": "没有需要重跑的未锁定曲目"}

    if body.use_llm:
        llm_cfg = store.get_llm_config()
        if not llm_cfg.get("enabled") or not llm_cfg.get("api_key"):
            raise HTTPException(
                status_code=400,
                detail="尚未启用或配置外部 AI API Key；也可以直接使用本机 Agent 免 Key 协同精分。",
            )

    clf = PlaylistClassifier(cfg, store.get_llm_config())
    cls_map = clf.classify_all(
        songs,
        store.get_classifications(),
        store.get_lyrics_cache(),
        use_llm=body.use_llm,
        only_unclassified=False,
        target_ids=target_ids,
        wiki_cache=store.get_wiki_cache(),
    )
    store.save_classifications(cls_map)
    return {"ok": True, "processed": len(target_ids), "use_llm": body.use_llm}


@app.patch("/api/songs/{song_id}/bucket")
def api_update_song_meta(song_id: int, body: SongPatchBody):
    cfg = store.get_buckets_config()
    if body.bucket_id:
        valid = {b["id"] for b in (cfg.get("buckets") or [])}
        if body.bucket_id not in valid:
            raise HTTPException(status_code=400, detail="无效的歌单分类 ID")
    if body.language and body.language not in kb.VALID_LANGUAGES:
        raise HTTPException(status_code=400, detail="无效的语种选项")
    if body.mood and body.mood not in kb.VALID_MOODS:
        raise HTTPException(status_code=400, detail="无效的情绪选项")
    if body.genre and body.genre not in kb.VALID_GENRES:
        raise HTTPException(status_code=400, detail="无效的曲风选项")

    entry = store.update_song_bucket(
        song_id,
        bucket_id=body.bucket_id,
        language=body.language,
        mood=body.mood,
        genre=body.genre,
        lock=body.lock,
        reason="手动微调",
    )
    return {"ok": True, "song_id": song_id, "classification": entry}


# ---------- 全账号歌单列举、单歌单导入与多歌单合并去重 ----------

@app.get("/api/netease/playlists")
def api_list_user_playlists(include_subscribed: bool = Query(default=False)):
    """获取当前登录账号下的歌单（默认自建歌单，可选包含收藏歌单），自动标记红心与工具输出歌单。"""
    status = provider.get_login_status()
    if not status.get("logged_in"):
        raise HTTPException(status_code=401, detail="请先登录网易云音乐")
    try:
        tool_names = _tool_generated_playlist_names()
        playlists = provider.list_user_playlists(include_subscribed=include_subscribed)
        for pl in playlists:
            name = (pl.get("name") or "").strip()
            pl["is_liked"] = pl.get("specialType") == 5
            pl["is_tool_generated"] = (not pl["is_liked"]) and (name in tool_names)
        return {"account": status, "playlists": playlists}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"拉取账号歌单列表失败: {exc}")


@app.post("/api/playlists/merge")
def api_merge_playlists(body: MergePlaylistsBody):
    """支持同时传入多个歌单 ID / 分享链接，合并去重后统一分类。"""
    if not body.playlist_inputs:
        raise HTTPException(status_code=400, detail="请至少选择或输入一个歌单")
    pids: List[int] = []
    for raw in body.playlist_inputs:
        if not str(raw or "").strip():
            continue
        try:
            pids.append(extract_playlist_id(raw))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"歌单输入无效（{raw}）：{exc}")
    if not pids:
        raise HTTPException(status_code=400, detail="未解析出有效的歌单 ID")
    try:
        return _import_and_merge_playlists(pids, use_llm=body.use_llm, custom_name=body.merge_name)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"合并拉取歌单失败: {exc}")


@app.post("/api/playlist/load_all_owned")
def api_load_all_owned_playlists(body: LoadAllOwnedBody):
    """一键拉取并合并去重当前账号下的全部自建源歌单（默认自动排除工具生成的分类/智能歌单防套娃）。"""
    status = provider.get_login_status()
    if not status.get("logged_in"):
        raise HTTPException(status_code=401, detail="请先登录网易云音乐")
    try:
        tool_names = _tool_generated_playlist_names()
        all_pls = provider.list_user_playlists(include_subscribed=body.include_subscribed)
        picked: List[int] = []
        for pl in all_pls:
            if not body.include_subscribed and not pl.get("is_owner", True):
                continue
            name = (pl.get("name") or "").strip()
            if body.exclude_tool_generated and pl.get("specialType") != 5 and name in tool_names:
                continue
            if (pl.get("trackCount") or 0) <= 0:
                continue
            picked.append(int(pl["id"]))
        if not picked:
            raise HTTPException(status_code=404, detail="未找到可整理的自建源歌单")
        default_name = (
            f"全部歌单总库（{len(picked)} 个歌单）"
            if body.include_subscribed
            else f"全部自建歌单总库（{len(picked)} 个）"
        )
        return _import_and_merge_playlists(
            picked,
            use_llm=body.use_llm,
            custom_name=(body.merge_name or "").strip() or (default_name if len(picked) > 1 else None),
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"拉取全部歌单失败: {exc}")


@app.get("/api/playlists/local")
def api_local_playlists():
    cfg = store.get_buckets_config()
    ws = store.get_workspace() or {}
    return {
        "current_id": cfg.get("source_playlist_id"),
        "current_mode": ws.get("mode", "single"),
        "current_name": ws.get("name") or "",
        "playlists": store.list_local_playlists(),
    }


@app.post("/api/playlists/switch")
def api_switch_local_playlist(body: SwitchPlaylistBody):
    pl = store.get_playlist(body.playlist_id)
    if not pl or not pl.get("songs"):
        raise HTTPException(status_code=404, detail="未找到该本地歌单缓存")
    pid = pl["playlist_id"]
    name = pl.get("name") or f"歌单_{pid}"
    songs = pl.get("songs") or []
    workspace = {
        "mode": "single",
        "name": name,
        "source_playlists": [{"id": int(pid), "name": name, "raw_count": len(songs)}],
        "raw_total_count": len(songs),
        "dedup_removed_count": 0,
        "duplicate_examples": [],
        "updated_at": pl.get("updated_at") or int(time.time()),
        "songs": songs,
    }
    cfg = store.get_buckets_config()
    cfg["source_playlist_id"] = pid
    cfg["source_playlist_ids"] = [int(pid)]
    store.save_buckets_config(cfg)
    store.save_workspace(workspace)
    return {"ok": True, "playlist_id": pid, "name": name, "track_count": len(songs)}


@app.delete("/api/playlists/local/{playlist_id}")
def api_delete_local_playlist(playlist_id: str):
    cfg = store.get_buckets_config()
    if str(cfg.get("source_playlist_id") or "") == str(playlist_id):
        raise HTTPException(status_code=400, detail="不能删除当前正在使用的歌单缓存，请先切换到其他歌单")
    path = store.playlist_file(playlist_id)
    if not path.exists():
        raise HTTPException(status_code=404, detail="未找到该本地歌单缓存")
    path.unlink()
    return {"ok": True}


@app.post("/api/playlist/refresh")
def api_refresh_playlist(body: RefreshBody):
    cfg = store.get_buckets_config()
    if body.playlist_input:
        # 支持多行/逗号分隔一次粘贴多个链接
        parts = [p.strip() for p in re.split(r"[\r\n]+", body.playlist_input) if p.strip()]
        pids: List[int] = []
        for p in parts:
            try:
                pids.append(extract_playlist_id(p))
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
        try:
            return _import_and_merge_playlists(pids, use_llm=body.use_llm)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"拉取网易云歌单失败: {exc}")

    # 未传新输入时，沿用当前工作区的全部源歌单刷新
    ws = store.get_workspace()
    existing_pids = [m["id"] for m in ((ws or {}).get("source_playlists") or [])]
    if not existing_pids and cfg.get("source_playlist_id"):
        existing_pids = [int(cfg["source_playlist_id"])]
    if not existing_pids:
        raise HTTPException(status_code=400, detail="请先粘贴网易云歌单链接或 ID，或登录后勾选你的歌单")
    try:
        return _import_and_merge_playlists(existing_pids, use_llm=body.use_llm)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"刷新网易云歌单失败: {exc}")


@app.post("/api/playlist/load_my_liked")
def api_load_my_liked(use_llm: bool = Query(default=False)):
    status = provider.get_login_status()
    if not status.get("logged_in"):
        raise HTTPException(status_code=401, detail="请先登录网易云音乐")
    playlists = provider.list_user_playlists()
    liked = next((p for p in playlists if p.get("specialType") == 5), None)
    if not liked:
        raise HTTPException(status_code=404, detail="未在当前账号下找到「我喜欢的音乐」歌单，请手动勾选或粘贴歌单链接")
    try:
        return _import_and_merge_playlists([int(liked["id"])], use_llm=use_llm)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"拉取红心歌单失败: {exc}")


@app.post("/api/config/buckets")
def api_update_buckets(body: BucketsUpdateBody):
    if not body.buckets:
        raise HTTPException(status_code=400, detail="至少保留 1 个分类歌单")

    palette = ["#6366f1", "#10b981", "#f59e0b", "#ec4899", "#0ea5e9", "#ef4444", "#8b5cf6", "#14b8a6"]
    cfg = store.get_buckets_config()
    old_by_id = {b["id"]: b for b in (cfg.get("buckets") or [])}
    cfg["default_privacy"] = body.default_privacy
    if body.scheme_name:
        cfg["scheme_name"] = body.scheme_name.strip()
    if body.template_id:
        cfg["template_id"] = body.template_id.strip()

    new_buckets: List[Dict[str, Any]] = []
    seen_ids = set()
    for idx, item in enumerate(body.buckets):
        bid = re.sub(r"[^a-zA-Z0-9_-]", "", item.id.strip()) or f"custom_{idx + 1}"
        if bid in seen_ids:
            bid = f"{bid}_{idx + 1}"
        seen_ids.add(bid)
        old = old_by_id.get(bid) or {}
        name = item.name.strip() or old.get("name") or f"分类{idx + 1}"
        entry: Dict[str, Any] = {
            "id": bid,
            "name": name,
            "short_name": (item.short_name or name.lstrip("· ")).strip(),
            "color": (item.color or old.get("color") or palette[idx % len(palette)]).strip(),
            "description": (item.description if item.description is not None else old.get("description", "")).strip(),
        }
        if item.rules is not None:
            entry["rules"] = {
                k: v for k, v in item.rules.model_dump().items() if v
            }
        elif old.get("rules"):
            entry["rules"] = old["rules"]
        new_buckets.append(entry)

    cfg["buckets"] = new_buckets
    cfg["engine_version"] = PlaylistClassifier.ENGINE_VERSION
    store.save_buckets_config(cfg)

    if body.reclassify:
        ws = store.get_workspace()
        if ws and ws.get("songs"):
            clf = PlaylistClassifier(cfg, store.get_llm_config())
            new_map = clf.remap_existing_to_current_buckets(
                ws["songs"],
                store.get_classifications(),
                store.get_lyrics_cache(),
                wiki_cache=store.get_wiki_cache(),
            )
            store.save_classifications(new_map)

    return {"ok": True, "config": cfg}


@app.post("/api/config/llm")
def api_update_llm(body: LLMConfigBody):
    cur = store.get_llm_config()
    api_key = body.api_key.strip() if body.api_key.strip() else cur.get("api_key", "")
    new_cfg = {
        "enabled": body.enabled,
        "base_url": body.base_url.strip() or "https://api.deepseek.com/v1",
        "api_key": api_key,
        "model": body.model.strip() or "deepseek-chat",
    }
    store.save_llm_config(new_cfg)
    return {"ok": True, "enabled": new_cfg["enabled"], "has_key": bool(api_key)}


# ---------- 网易云扫码登录与 Cookie / 插件一键直连 ----------

@app.post("/api/netease/qr/create")
def api_qr_create():
    try:
        return provider.create_qr_login()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"申请扫码二维码失败: {exc}")


@app.get("/api/netease/qr/check")
def api_qr_check(unikey: str = Query(...)):
    try:
        return provider.check_qr_login(unikey)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"检查扫码状态失败: {exc}")


@app.post("/api/netease/cookie_login")
def api_cookie_login(body: CookieLoginBody):
    try:
        account = provider.login_with_cookie(body.cookie)
        return {"ok": True, "account": account}
    except (ValueError, PermissionError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Cookie 登录异常: {exc}")


@app.post("/api/netease/logout")
def api_logout():
    provider.clear_session()
    return {"ok": True}


# ---------- 固定分类歌单同步（含 Move/Copy Diff、歌手打散洗牌、行内改名与 specialType == 5 红心保护） ----------

def _collect_bucket_items(
    sort: str = "recent",
) -> Tuple[Dict[str, Any], Dict[str, List[Dict[str, Any]]], Dict[int, Dict[str, Any]]]:
    cfg = store.get_buckets_config()
    all_items = _build_enriched_songs()
    by_id = {it["id"]: it for it in all_items}
    grouped: Dict[str, List[Dict[str, Any]]] = {b["id"]: [] for b in (cfg.get("buckets") or [])}
    for it in all_items:
        bid = it["bucket_id"]
        if bid in grouped:
            grouped[bid].append(it)
    for bid in grouped:
        grouped[bid] = sort_song_items(grouped[bid], sort)
    return cfg, grouped, by_id


def _collect_bucket_song_ids(sort: str = "recent") -> Tuple[Dict[str, Any], Dict[str, List[int]]]:
    cfg, grouped, _ = _collect_bucket_items(sort=sort)
    return cfg, {bid: [it["id"] for it in items] for bid, items in grouped.items()}


@app.get("/api/sync/preview")
def api_sync_preview(
    privacy: bool = Query(default=True),
    mode: str = Query(default="copy"),
    sort: str = Query(default="recent"),
):
    status = provider.get_login_status()
    if not status.get("logged_in"):
        raise HTTPException(status_code=401, detail="请先登录网易云音乐")

    cfg, grouped, by_id = _collect_bucket_items(sort=sort)
    existing_playlists = provider.list_user_playlists()
    by_name = {pl["name"]: pl for pl in existing_playlists}

    plan = []
    for b in cfg.get("buckets") or []:
        target_items = grouped.get(b["id"]) or []
        target_ids = [it["id"] for it in target_items]
        target_set = set(target_ids)
        matched = by_name.get(b["name"])
        if matched and matched.get("specialType") == 5:
            plan.append(
                {
                    "bucket_id": b["id"],
                    "name": b["name"],
                    "action": "blocked_liked",
                    "blocked": True,
                    "block_reason": "安全拦截：该名称与「我喜欢的音乐」红心源歌单重名，禁止写入，请先改名",
                    "existing_playlist_id": matched["id"],
                    "existing_count": matched.get("trackCount", 0),
                    "target_total": len(target_ids),
                    "will_add": 0,
                    "will_remove": 0,
                    "will_skip": len(target_ids),
                    "to_add_songs": [],
                    "to_remove_songs": [],
                    "privacy": bool(matched.get("privacy", 0) == 10),
                }
            )
        elif matched:
            existing_ids = provider.get_playlist_track_ids(matched["id"])
            existing_set = set(existing_ids)
            to_add = [it for it in target_items if it["id"] not in existing_set]
            to_remove_ids = [tid for tid in existing_ids if tid not in target_set] if mode == "move" else []
            to_remove_songs = []
            for tid in to_remove_ids[:120]:
                info = by_id.get(tid)
                to_remove_songs.append(
                    {
                        "id": tid,
                        "name": info["name"] if info else f"曲目 #{tid}",
                        "artists": info["artists"] if info else "非当前分类曲目",
                    }
                )
            plan.append(
                {
                    "bucket_id": b["id"],
                    "name": b["name"],
                    "action": "move_sync" if mode == "move" else "update",
                    "blocked": False,
                    "existing_playlist_id": matched["id"],
                    "existing_count": len(existing_ids),
                    "target_total": len(target_ids),
                    "will_add": len(to_add),
                    "will_remove": len(to_remove_ids),
                    "will_skip": len(target_ids) - len(to_add),
                    "to_add_songs": [
                        {"id": s["id"], "name": s["name"], "artists": s["artists"]}
                        for s in to_add[:120]
                    ],
                    "to_remove_songs": to_remove_songs,
                    "privacy": bool(matched.get("privacy", 0) == 10),
                }
            )
        else:
            plan.append(
                {
                    "bucket_id": b["id"],
                    "name": b["name"],
                    "action": "create",
                    "blocked": False,
                    "existing_playlist_id": None,
                    "existing_count": 0,
                    "target_total": len(target_ids),
                    "will_add": len(target_ids),
                    "will_remove": 0,
                    "will_skip": 0,
                    "to_add_songs": [
                        {"id": s["id"], "name": s["name"], "artists": s["artists"]}
                        for s in target_items[:120]
                    ],
                    "to_remove_songs": [],
                    "privacy": privacy,
                }
            )

    return {"account": status, "mode": mode, "sort": sort, "plan": plan}


def _run_sync_worker(
    privacy: bool,
    bucket_ids: Optional[List[str]],
    name_overrides: Optional[Dict[str, str]] = None,
    mode: str = "copy",
    sort: str = "recent",
) -> None:
    global _sync_state
    try:
        cfg, grouped = _collect_bucket_song_ids(sort=sort)
        buckets = cfg.get("buckets") or []
        if bucket_ids:
            selected = set(bucket_ids)
            buckets = [b for b in buckets if b["id"] in selected]
        overrides = name_overrides or {}

        existing_playlists = provider.list_user_playlists()
        by_name = {pl["name"]: pl for pl in existing_playlists}

        _sync_state["total_buckets"] = len(buckets)
        _sync_state["done_buckets"] = 0
        _sync_state["results"] = []

        for b in buckets:
            target_name = str(overrides.get(b["id"]) or "").strip() or b["name"]
            _sync_state["current_bucket"] = target_name
            target_ids = grouped.get(b["id"]) or []
            if not target_ids and mode != "move":
                _sync_state["results"].append(
                    {"name": target_name, "action": "跳过空分类", "added": 0, "removed": 0, "skipped": 0, "errors": []}
                )
                _sync_state["done_buckets"] += 1
                continue

            matched = by_name.get(target_name)
            if matched and matched.get("specialType") == 5:
                _sync_state["results"].append(
                    {
                        "bucket_id": b["id"],
                        "name": target_name,
                        "playlist_id": matched["id"],
                        "action": "安全拦截",
                        "added": 0,
                        "removed": 0,
                        "skipped": len(target_ids),
                        "errors": ["禁止向「我喜欢的音乐」源歌单（specialType=5）写入，请修改目标歌单名"],
                    }
                )
                _sync_state["done_buckets"] += 1
                continue

            if matched:
                pid = matched["id"]
                if mode == "move":
                    res = provider.replace_playlist_tracks(pid, target_ids)
                    action = f"严格对齐（+{res['added']} / -{res['removed']}）"
                else:
                    res = provider.sync_tracks_incremental(pid, target_ids)
                    action = "增量追加"
            else:
                if not target_ids:
                    _sync_state["results"].append(
                        {"name": target_name, "action": "跳过空分类", "added": 0, "removed": 0, "skipped": 0, "errors": []}
                    )
                    _sync_state["done_buckets"] += 1
                    continue
                created = provider.create_playlist(target_name, privacy=privacy)
                pid = created["id"]
                by_name[target_name] = {"id": pid, "name": target_name, "specialType": 0}
                action = "新建隐私歌单" if privacy else "新建公开歌单"
                time.sleep(0.6)
                res = provider.sync_tracks_incremental(pid, target_ids)

            _sync_state["results"].append(
                {
                    "bucket_id": b["id"],
                    "name": target_name,
                    "playlist_id": pid,
                    "action": action,
                    "added": res["added"],
                    "removed": res.get("removed", 0),
                    "skipped": res["skipped"],
                    "errors": res["errors"],
                }
            )
            _sync_state["done_buckets"] += 1
            time.sleep(0.6)
    except Exception as exc:
        _sync_state["error"] = str(exc)
    finally:
        _sync_state["running"] = False
        _sync_state["current_bucket"] = None
        _sync_state["finished_at"] = int(time.time())


@app.post("/api/sync/execute")
def api_sync_execute(body: SyncExecuteBody):
    status = provider.get_login_status()
    if not status.get("logged_in"):
        raise HTTPException(status_code=401, detail="请先登录网易云音乐")

    with _sync_lock:
        if _sync_state["running"]:
            raise HTTPException(status_code=409, detail="已有同步任务正在执行中，请稍候")
        _sync_state.update(
            {
                "running": True,
                "started_at": int(time.time()),
                "finished_at": None,
                "current_bucket": "准备中...",
                "done_buckets": 0,
                "total_buckets": 0,
                "results": [],
                "error": None,
            }
        )

    threading.Thread(
        target=_run_sync_worker,
        args=(body.privacy, body.bucket_ids, body.name_overrides, body.mode, body.sort),
        daemon=True,
    ).start()
    return {"ok": True}


def _run_custom_sync_worker(body: CustomSyncBody, track_ids: List[int]) -> None:
    global _sync_state
    try:
        name = body.playlist_name.strip() or "随心听"
        _sync_state["total_buckets"] = 1
        _sync_state["done_buckets"] = 0
        _sync_state["current_bucket"] = name

        existing_playlists = provider.list_user_playlists()
        by_name = {pl["name"]: pl for pl in existing_playlists}
        matched = by_name.get(name)

        if matched and matched.get("specialType") == 5:
            raise RuntimeError("安全拦截：禁止直接修改「我喜欢的音乐」源歌单！")

        if matched:
            pid = matched["id"]
            if body.mode == "replace":
                res = provider.replace_playlist_tracks(pid, track_ids)
                _sync_state["results"] = [
                    {
                        "name": name,
                        "playlist_id": pid,
                        "action": f"差量刷新（新增 {res['added']} 首，清理多余旧曲 {res['removed']} 首）",
                        "added": res["added"],
                        "skipped": res.get("skipped", 0),
                        "errors": res["errors"],
                    }
                ]
            else:
                res = provider.sync_tracks_incremental(pid, track_ids)
                _sync_state["results"] = [
                    {
                        "name": name,
                        "playlist_id": pid,
                        "action": "增量追加至已有歌单",
                        "added": res["added"],
                        "skipped": res["skipped"],
                        "errors": res["errors"],
                    }
                ]
        else:
            created = provider.create_playlist(name, privacy=body.privacy)
            pid = created["id"]
            time.sleep(0.6)
            res = provider.sync_tracks_incremental(pid, track_ids)
            _sync_state["results"] = [
                {
                    "name": name,
                    "playlist_id": pid,
                    "action": "新建隐私歌单" if body.privacy else "新建公开歌单",
                    "added": res["added"],
                    "skipped": res["skipped"],
                    "errors": res["errors"],
                }
            ]
        _sync_state["done_buckets"] = 1
    except Exception as exc:
        _sync_state["error"] = str(exc)
    finally:
        _sync_state["running"] = False
        _sync_state["current_bucket"] = None
        _sync_state["finished_at"] = int(time.time())


@app.post("/api/sync/custom")
def api_sync_custom(body: CustomSyncBody):
    status = provider.get_login_status()
    if not status.get("logged_in"):
        raise HTTPException(status_code=401, detail="请先登录网易云音乐")

    all_items = _build_enriched_songs()
    spec = normalize_filter_spec(body.model_dump())
    matched = [it for it in all_items if matches_filters(it, spec)]
    matched = sort_song_items(matched, body.sort)
    if body.limit and body.limit > 0:
        matched = matched[: body.limit]
    if not matched:
        raise HTTPException(status_code=400, detail="当前筛选条件没有匹配到任何歌曲")

    track_ids = [it["id"] for it in matched]

    with _sync_lock:
        if _sync_state["running"]:
            raise HTTPException(status_code=409, detail="已有同步任务正在执行中，请稍候")
        _sync_state.update(
            {
                "running": True,
                "started_at": int(time.time()),
                "finished_at": None,
                "current_bucket": body.playlist_name,
                "done_buckets": 0,
                "total_buckets": 1,
                "results": [],
                "error": None,
            }
        )

    threading.Thread(target=_run_custom_sync_worker, args=(body, track_ids), daemon=True).start()
    return {"ok": True, "count": len(track_ids), "playlist_name": body.playlist_name}


@app.get("/api/sync/status")
def api_sync_status():
    return _sync_state


@app.get("/api/export/grey", response_class=PlainTextResponse)
def api_export_grey():
    report = compute_health_report()
    lines = [f"{it['name']} - {it['artists']}" for it in report["grey_songs"]]
    return PlainTextResponse("\n".join(lines))


@app.get("/api/export/{bucket_id}", response_class=PlainTextResponse)
def api_export_text(bucket_id: str):
    all_items = _build_enriched_songs()
    lines = [
        f"{it['name']} - {it['artists']}"
        for it in all_items
        if bucket_id == "all" or it["bucket_id"] == bucket_id
    ]
    return PlainTextResponse("\n".join(lines))


@app.get("/api/export_filtered", response_class=PlainTextResponse)
def api_export_filtered(
    bucket: str = Query(default="all"),
    buckets: str = Query(default=""),
    language: str = Query(default="all"),
    languages: str = Query(default=""),
    exclude_languages: str = Query(default=""),
    mood: str = Query(default="all"),
    moods: str = Query(default=""),
    exclude_moods: str = Query(default=""),
    genre: str = Query(default="all"),
    genres: str = Query(default=""),
    exclude_genres: str = Query(default=""),
    subgenres: str = Query(default=""),
    exclude_subgenres: str = Query(default=""),
    tag: str = Query(default="all"),
    tags: str = Query(default=""),
    exclude_tags: str = Query(default=""),
    year_min: Optional[int] = Query(default=None),
    year_max: Optional[int] = Query(default=None),
    playable: str = Query(default="all"),
    availability: str = Query(default="all"),
    confidence: str = Query(default="all"),
    artist: str = Query(default=""),
    source_playlist: str = Query(default=""),
    q: str = Query(default=""),
    sort: str = Query(default="recent"),
):
    all_items = _build_enriched_songs()
    spec = normalize_filter_spec(
        {
            "bucket": bucket,
            "buckets": buckets,
            "language": language,
            "languages": languages,
            "exclude_languages": exclude_languages,
            "mood": mood,
            "moods": moods,
            "exclude_moods": exclude_moods,
            "genre": genre,
            "genres": genres,
            "exclude_genres": exclude_genres,
            "subgenres": subgenres,
            "exclude_subgenres": exclude_subgenres,
            "tag": tag,
            "tags": tags,
            "exclude_tags": exclude_tags,
            "year_min": year_min,
            "year_max": year_max,
            "playable": playable if playable != "all" else availability,
            "confidence": confidence,
            "artist": artist,
            "source_playlist": source_playlist,
            "q": q,
        }
    )
    matched = sort_song_items([it for it in all_items if matches_filters(it, spec)], sort)
    lines = [f"{it['name']} - {it['artists']}" for it in matched]
    return PlainTextResponse("\n".join(lines))


# ---------- 歌单体检、版权回填扫描与独立「灰歌待复活」歌单 ----------

@app.get("/api/health")
def api_health():
    return compute_health_report()


@app.post("/api/health/scan_privileges")
def api_scan_privileges():
    ws = store.get_workspace()
    songs = (ws or {}).get("songs") or []
    if not songs:
        raise HTTPException(status_code=400, detail="尚未导入歌单")
    try:
        track_ids = [int(s["id"]) for s in songs]
        play_map = provider.fetch_song_playable_map(track_ids)
        for s in songs:
            info = play_map.get(int(s["id"]))
            if info is not None:
                s["fee"] = info["fee"]
                s["playable"] = info["playable"]
        ws["songs"] = songs
        ws["updated_at"] = int(time.time())
        store.save_workspace(ws)
        # 若为单歌单工作区，同步更新单歌单缓存文件
        src_pls = ws.get("source_playlists") or []
        if ws.get("mode") == "single" and len(src_pls) == 1:
            single_pl = store.get_playlist(src_pls[0]["id"])
            if isinstance(single_pl, dict) and single_pl.get("songs"):
                for s in single_pl["songs"]:
                    info = play_map.get(int(s["id"]))
                    if info is not None:
                        s["fee"] = info["fee"]
                        s["playable"] = info["playable"]
                single_pl["updated_at"] = ws["updated_at"]
                store.save_playlist(single_pl)
        report = compute_health_report()
        return {
            "ok": True,
            "scanned": len(play_map),
            "grey_count": report["grey_count"],
            "vip_count": report["vip_count"],
        }
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"扫描版权状态失败: {exc}")


@app.post("/api/sync/grey_playlist")
def api_sync_grey_playlist(body: GreySyncBody):
    status = provider.get_login_status()
    if not status.get("logged_in"):
        raise HTTPException(status_code=401, detail="请先登录网易云音乐")
    report = compute_health_report()
    grey_ids = [s["id"] for s in report["grey_songs"]]
    if not grey_ids:
        raise HTTPException(status_code=400, detail="当前未检测到变灰无版权歌曲（可先点击「扫描版权状态」）")

    custom_body = CustomSyncBody(
        playlist_name=body.playlist_name.strip() or "灰歌待复活",
        mode=body.mode,
        privacy=body.privacy,
    )
    with _sync_lock:
        if _sync_state["running"]:
            raise HTTPException(status_code=409, detail="已有同步任务正在执行中，请稍候")
        _sync_state.update(
            {
                "running": True,
                "started_at": int(time.time()),
                "finished_at": None,
                "current_bucket": custom_body.playlist_name,
                "done_buckets": 0,
                "total_buckets": 1,
                "results": [],
                "error": None,
            }
        )
    threading.Thread(
        target=_run_custom_sync_worker, args=(custom_body, grey_ids), daemon=True
    ).start()
    return {"ok": True, "count": len(grey_ids), "playlist_name": custom_body.playlist_name}


# ---------- 听歌画像大盘 ----------

@app.get("/api/analytics")
def api_analytics():
    return compute_analytics_report()


# ---------- 沉底考古盲盒 ----------

@app.post("/api/archaeology/draw")
def api_archaeology_draw(body: ArchaeologyDrawBody):
    all_items = _build_enriched_songs()
    if not all_items:
        raise HTTPException(status_code=400, detail="尚未导入歌单")
    total = len(all_items)
    dust_pct = max(10, min(80, body.dust_percent))
    start_idx = int(total * (1 - dust_pct / 100.0))
    pool = list(all_items[start_idx:])
    if body.exclude_grey:
        pool = [it for it in pool if it["playable"] != "unavailable"]
    if not pool:
        return {"ok": True, "pool_total": 0, "fresh_remaining": 0, "used_fallback": False, "items": []}

    hist = store.get_archaeology_history()
    drawn_map = hist.get("drawn") or {}
    fresh_pool = [it for it in pool if str(it["id"]) not in drawn_map] if body.exclude_recent else pool
    used_fallback = False
    if len(fresh_pool) < min(body.count, len(pool)):
        fresh_pool = pool
        used_fallback = True

    picked_pool = smart_shuffle_items(fresh_pool) if body.artist_spread else random.sample(fresh_pool, len(fresh_pool))
    count = max(1, min(body.count, len(picked_pool)))
    batch = picked_pool[:count]

    return {
        "ok": True,
        "pool_total": len(pool),
        "fresh_remaining": max(0, len([it for it in pool if str(it["id"]) not in drawn_map])),
        "used_fallback": used_fallback,
        "items": batch,
    }


def _run_archaeology_sync_worker(body: CustomSyncBody, track_ids: List[int]) -> None:
    """执行考古歌单同步，仅在同步无报错后记录已抽历史，避免失败或 409 时提前消耗候选池。"""
    _run_custom_sync_worker(body, track_ids)
    results = _sync_state.get("results") or []
    has_err = bool(_sync_state.get("error")) or any(bool(r.get("errors")) for r in results)
    if not has_err and results:
        hist = store.get_archaeology_history()
        now = int(time.time())
        for sid in track_ids:
            hist["drawn"][str(sid)] = now
        hist["last_batch"] = [int(x) for x in track_ids]
        hist["updated_at"] = now
        store.save_archaeology_history(hist)


@app.post("/api/archaeology/sync")
def api_archaeology_sync(body: ArchaeologySyncBody):
    status = provider.get_login_status()
    if not status.get("logged_in"):
        raise HTTPException(status_code=401, detail="请先登录网易云音乐")
    if not body.song_ids:
        raise HTTPException(status_code=400, detail="请先抽取考古曲目")

    now = int(time.time())
    custom_body = CustomSyncBody(
        playlist_name=body.playlist_name.strip() or "每日考古",
        mode="replace",
        privacy=body.privacy,
    )
    with _sync_lock:
        if _sync_state["running"]:
            raise HTTPException(status_code=409, detail="已有同步任务正在执行中，请稍候")
        _sync_state.update(
            {
                "running": True,
                "started_at": now,
                "finished_at": None,
                "current_bucket": custom_body.playlist_name,
                "done_buckets": 0,
                "total_buckets": 1,
                "results": [],
                "error": None,
            }
        )
    threading.Thread(
        target=_run_archaeology_sync_worker,
        args=(custom_body, [int(x) for x in body.song_ids]),
        daemon=True,
    ).start()
    return {"ok": True, "count": len(body.song_ids), "playlist_name": custom_body.playlist_name}


@app.post("/api/archaeology/reset")
def api_archaeology_reset():
    store.save_archaeology_history({"drawn": {}, "last_batch": [], "updated_at": int(time.time())})
    return {"ok": True}


# ---------- 自定义智能歌单 ----------

@app.get("/api/smart_playlists")
def api_list_smart_playlists():
    all_items = _build_enriched_songs()
    items = store.get_smart_playlists()
    out = []
    for sp in items:
        spec = normalize_filter_spec(sp.get("filters") or {})
        matched = [it for it in all_items if matches_filters(it, spec)]
        limit = sp.get("limit")
        eff_count = min(len(matched), int(limit)) if limit else len(matched)
        out.append({**sp, "matched_count": len(matched), "effective_count": eff_count})
    return {"items": out}


@app.post("/api/smart_playlists")
def api_save_smart_playlist(body: SmartPlaylistSaveBody):
    if not body.name.strip():
        raise HTTPException(status_code=400, detail="智能歌单名称不能为空")
    saved = store.upsert_smart_playlist(body.model_dump())
    return {"ok": True, "item": saved}


@app.delete("/api/smart_playlists/{sp_id}")
def api_delete_smart_playlist(sp_id: str):
    ok = store.delete_smart_playlist(sp_id)
    if not ok:
        raise HTTPException(status_code=404, detail="未找到该智能歌单")
    return {"ok": True}


def _run_smart_playlists_worker(targets: List[Dict[str, Any]]) -> None:
    global _sync_state
    try:
        all_items = _build_enriched_songs()
        existing_playlists = provider.list_user_playlists()
        by_name = {pl["name"]: pl for pl in existing_playlists}
        _sync_state["total_buckets"] = len(targets)
        _sync_state["done_buckets"] = 0
        _sync_state["results"] = []

        for sp in targets:
            name = sp["name"]
            _sync_state["current_bucket"] = name
            spec = normalize_filter_spec(sp.get("filters") or {})
            matched = [it for it in all_items if matches_filters(it, spec)]
            matched = sort_song_items(matched, sp.get("sort") or "recent")
            if sp.get("limit"):
                matched = matched[: int(sp["limit"])]
            track_ids = [it["id"] for it in matched]
            if not track_ids:
                _sync_state["results"].append(
                    {"name": name, "action": "跳过空结果", "added": 0, "removed": 0, "skipped": 0, "errors": []}
                )
                _sync_state["done_buckets"] += 1
                continue

            matched_pl = by_name.get(name)
            if matched_pl and matched_pl.get("specialType") == 5:
                _sync_state["results"].append(
                    {
                        "name": name,
                        "action": "安全拦截",
                        "added": 0,
                        "removed": 0,
                        "skipped": len(track_ids),
                        "errors": ["禁止修改「我喜欢的音乐」红心源歌单"],
                    }
                )
                _sync_state["done_buckets"] += 1
                continue

            if matched_pl:
                pid = matched_pl["id"]
                if (sp.get("mode") or "replace") == "replace":
                    res = provider.replace_playlist_tracks(pid, track_ids)
                    action = f"差量刷新（+{res['added']} / -{res['removed']}）"
                else:
                    res = provider.sync_tracks_incremental(pid, track_ids)
                    action = "增量追加"
            else:
                created = provider.create_playlist(name, privacy=bool(sp.get("privacy", True)))
                pid = created["id"]
                by_name[name] = {"id": pid, "name": name, "specialType": 0}
                time.sleep(0.6)
                res = provider.sync_tracks_incremental(pid, track_ids)
                action = "新建隐私歌单" if sp.get("privacy", True) else "新建公开歌单"

            _sync_state["results"].append(
                {
                    "name": name,
                    "playlist_id": pid,
                    "action": action,
                    "added": res["added"],
                    "removed": res.get("removed", 0),
                    "skipped": res["skipped"],
                    "errors": res["errors"],
                }
            )
            _sync_state["done_buckets"] += 1
            time.sleep(0.5)
    except Exception as exc:
        _sync_state["error"] = str(exc)
    finally:
        _sync_state["running"] = False
        _sync_state["current_bucket"] = None
        _sync_state["finished_at"] = int(time.time())


@app.post("/api/smart_playlists/sync")
def api_sync_smart_playlists(body: SmartPlaylistSyncBody):
    status = provider.get_login_status()
    if not status.get("logged_in"):
        raise HTTPException(status_code=401, detail="请先登录网易云音乐")
    all_sps = store.get_smart_playlists()
    targets = [sp for sp in all_sps if sp["id"] in set(body.ids)] if body.ids else all_sps
    if not targets:
        raise HTTPException(status_code=400, detail="没有可同步的智能歌单")
    with _sync_lock:
        if _sync_state["running"]:
            raise HTTPException(status_code=409, detail="已有同步任务正在执行中，请稍候")
        _sync_state.update(
            {
                "running": True,
                "started_at": int(time.time()),
                "finished_at": None,
                "current_bucket": targets[0]["name"],
                "done_buckets": 0,
                "total_buckets": len(targets),
                "results": [],
                "error": None,
            }
        )
    threading.Thread(target=_run_smart_playlists_worker, args=(targets,), daemon=True).start()
    return {"ok": True, "count": len(targets)}


# ---------- 网易云官方音乐百科异步补全 ----------


@app.post("/api/wiki/enrich")
def api_wiki_enrich(body: WikiEnrichBody):
    ws = store.get_workspace()
    songs = (ws or {}).get("songs") or []
    if not songs:
        raise HTTPException(status_code=400, detail="尚未导入歌单")

    wiki_cache = store.get_wiki_cache()
    missing = sum(
        1
        for s in songs
        if str(s["id"]) not in wiki_cache
        or (body.retry_empty and isinstance(wiki_cache.get(str(s["id"])), dict) and wiki_cache[str(s["id"])].get("empty"))
    )

    already_cached_reclassified: Optional[int] = None
    with _wiki_lock:
        if _wiki_state["running"]:
            raise HTTPException(status_code=409, detail="官方音乐百科补全任务正在后台运行中")
        if missing == 0:
            already_cached_reclassified = (
                _reclassify_rule_songs_with_wiki(songs) if body.reclassify_unlocked else 0
            )
            _wiki_state.update(
                {
                    "running": False,
                    "done": 0,
                    "total": 0,
                    "fetched": 0,
                    "failed": 0,
                    "reclassified": already_cached_reclassified,
                    "stopped": False,
                    "error": None,
                    "finished_at": int(time.time()),
                }
            )
        else:
            _wiki_stop_event.clear()
            _wiki_state.update(
                {
                    "running": True,
                    "started_at": int(time.time()),
                    "finished_at": None,
                    "done": 0,
                    "total": missing,
                    "fetched": 0,
                    "failed": 0,
                    "reclassified": 0,
                    "stopped": False,
                    "error": None,
                }
            )

    if already_cached_reclassified is not None:
        return {
            "ok": True,
            "started": False,
            "already_cached": True,
            "reclassified": already_cached_reclassified,
            "wiki_progress": _compute_wiki_progress(songs, wiki_cache),
        }

    threading.Thread(
        target=_run_wiki_enrich_worker,
        args=(body.reclassify_unlocked, body.retry_empty),
        daemon=True,
    ).start()
    return {
        "ok": True,
        "started": True,
        "already_cached": False,
        "total": missing,
        "wiki_progress": _compute_wiki_progress(songs, wiki_cache),
    }


@app.get("/api/wiki/status")
def api_wiki_status():
    ws = store.get_workspace()
    songs = (ws or {}).get("songs") or []
    return _compute_wiki_progress(songs)


@app.post("/api/wiki/stop")
def api_wiki_stop():
    _wiki_stop_event.set()
    with _wiki_lock:
        running = bool(_wiki_state["running"])
    return {"ok": True, "stopping": running}


# ---------- Agent 免 Key 协同精分 ----------

@app.get("/api/agent/export")
def api_agent_export(
    scope: str = Query(default="unrefined"),
    limit: int = Query(default=80, ge=1, le=300),
    offset: int = Query(default=0, ge=0),
    with_lyrics: bool = Query(default=True),
    include_locked: bool = Query(default=False),
):
    return export_songs_for_agent(
        scope=scope,
        limit=limit,
        offset=offset,
        with_lyrics=with_lyrics,
        include_locked=include_locked,
    )


@app.post("/api/agent/apply")
def api_agent_apply(body: AgentApplyBody):
    if not body.items:
        raise HTTPException(status_code=400, detail="items 不能为空")
    return apply_agent_classifications(body.items, force_locked=body.force_locked, source_label="agent")

