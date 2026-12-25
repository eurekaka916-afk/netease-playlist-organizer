# -*- coding: utf-8 -*-
"""本地 JSON 数据仓储 v2.4：兼容冻结打包路径、跨平台多歌单合并工作区、曲目匹配缓存、并发安全原子写入与 0600 权限。"""
import json
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

SongId = Union[int, str]


def _coerce_store_id(raw: Any) -> SongId:
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw
    s = str(raw or "").strip()
    if s.isdigit():
        return int(s)
    if s.lower().startswith("netease:") and s.split(":", 1)[1].strip().isdigit():
        return int(s.split(":", 1)[1].strip())
    return s


def _infer_store_platform(raw_id: Any) -> str:
    s = str(raw_id or "").strip().lower()
    if s.startswith("qq:") or s.startswith("dir_"):
        return "qq"
    if s.startswith("kugou:") or s.startswith("collection_") or s.startswith("list_"):
        return "kugou"
    return "netease"


class LocalStore:
    """本地文件持久化管理器（区分只读打包资源目录 bundle_dir 与可写运行目录 runtime_dir）。"""

    def __init__(self, runtime_dir: Path, bundle_dir: Optional[Path] = None):
        self.runtime_dir = runtime_dir
        self.bundle_dir = bundle_dir or runtime_dir
        self.root_dir = runtime_dir

        self.bundle_config_dir = self.bundle_dir / "config"
        self.runtime_config_dir = self.runtime_dir / "config"
        self.data_dir = self.runtime_dir / "data"
        self.data_dir.mkdir(parents=True, exist_ok=True)

        # 只读默认模板（位于仓库/打包资源内，运行时永不修改）
        self.default_buckets_file = self.bundle_config_dir / "buckets.json"
        self.templates_file = self.bundle_config_dir / "templates.json"

        # 运行时可写数据（全部落在 data/ 下，被 .gitignore 忽略）
        self.runtime_buckets_file = self.data_dir / "buckets_config.json"
        self.workspace_file = self.data_dir / "workspace.json"
        self.lyrics_file = self.data_dir / "lyrics_cache.json"
        self.wiki_file = self.data_dir / "wiki_cache.json"
        self.track_matches_file = self.data_dir / "track_matches.json"
        self.classifications_file = self.data_dir / "classifications.json"
        self.session_file = self.data_dir / "session.json"
        self.qq_session_file = self.data_dir / "session_qq.json"
        self.kugou_session_file = self.data_dir / "session_kugou.json"
        self.smart_playlists_file = self.data_dir / "smart_playlists.json"
        self.archaeology_file = self.data_dir / "archaeology_history.json"

        # 兼容 v1.x 的 config/llm_config.json 路径，优先读 data/llm_config.json
        self.llm_config_file = self.data_dir / "llm_config.json"
        self.legacy_llm_config_file = self.runtime_config_dir / "llm_config.json"
        self._wiki_io_lock = threading.Lock()
        self._track_matches_lock = threading.Lock()

    @staticmethod
    def _read_json(path: Path, default: Any) -> Any:
        if not path.exists():
            return default
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return default

    @staticmethod
    def _chmod_private(path: Path) -> None:
        if os.name == "posix":
            try:
                os.chmod(path, 0o600)
            except OSError:
                pass

    @classmethod
    def _write_json(cls, path: Path, data: Any, private: bool = False) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_name = f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
        tmp = path.with_name(tmp_name)
        payload = json.dumps(data, ensure_ascii=False, indent=2)
        try:
            tmp.write_text(payload, encoding="utf-8")
            if private:
                cls._chmod_private(tmp)
            tmp.replace(path)
            if private:
                cls._chmod_private(path)
        finally:
            if tmp.exists():
                try:
                    tmp.unlink()
                except OSError:
                    pass

    # ---------- 预设分类模板（只读） ----------

    def get_templates(self) -> List[Dict[str, Any]]:
        data = self._read_json(self.templates_file, {"templates": []})
        return data.get("templates") or []

    # ---------- 歌单方案配置（运行时写入 data/buckets_config.json） ----------

    def get_buckets_config(self) -> Dict[str, Any]:
        if self.runtime_buckets_file.exists():
            cfg = self._read_json(self.runtime_buckets_file, None)
            if isinstance(cfg, dict) and cfg.get("buckets"):
                return cfg
        return self._read_json(self.default_buckets_file, {})

    def save_buckets_config(self, cfg: Dict[str, Any]) -> None:
        self._write_json(self.runtime_buckets_file, cfg, private=False)

    # ---------- LLM 配置（POSIX 下 0600 保护） ----------

    def get_llm_config(self) -> Dict[str, Any]:
        default = {
            "enabled": False,
            "base_url": "https://api.deepseek.com/v1",
            "api_key": "",
            "model": "deepseek-chat",
        }
        if self.llm_config_file.exists():
            return self._read_json(self.llm_config_file, default)
        if self.legacy_llm_config_file.exists():
            return self._read_json(self.legacy_llm_config_file, default)
        return default

    def save_llm_config(self, cfg: Dict[str, Any]) -> None:
        self._write_json(self.llm_config_file, cfg, private=True)

    # ---------- 工作区曲库（支持单歌单 & 跨平台多歌单合并去重） ----------

    def get_workspace(self) -> Optional[Dict[str, Any]]:
        """读取当前工作区（优先读 v2.x 合并工作区，兼容 v1.x 单歌单缓存）。"""
        ws = self._read_json(self.workspace_file, None)
        if isinstance(ws, dict) and ws.get("songs"):
            return ws
        # 向下兼容旧版单歌单缓存
        cfg = self.get_buckets_config()
        pid = cfg.get("source_playlist_id")
        if pid:
            pl = self.get_playlist(pid)
            if isinstance(pl, dict) and pl.get("songs"):
                cid = _coerce_store_id(pid)
                plat = pl.get("platform") or _infer_store_platform(cid)
                return {
                    "mode": "single",
                    "name": pl.get("name") or f"歌单_{pid}",
                    "source_playlists": [
                        {
                            "id": cid,
                            "platform": plat,
                            "name": pl.get("name") or f"歌单_{pid}",
                            "raw_count": len(pl.get("songs") or []),
                        }
                    ],
                    "raw_total_count": len(pl.get("songs") or []),
                    "dedup_removed_count": 0,
                    "duplicate_examples": [],
                    "updated_at": pl.get("updated_at") or int(time.time()),
                    "songs": pl.get("songs") or [],
                }
        return None

    def save_workspace(self, workspace_data: Dict[str, Any]) -> None:
        self._write_json(self.workspace_file, workspace_data, private=False)

    # ---------- 单歌单缓存（保留平台前缀区分，如 playlist_qq_123.json） ----------

    def playlist_file(self, playlist_id: SongId) -> Path:
        raw = str(playlist_id).strip().replace(":", "_")
        safe = "".join(ch for ch in raw if ch.isalnum() or ch in ("_", "-"))
        return self.data_dir / f"playlist_{safe}.json"

    def get_playlist(self, playlist_id: SongId) -> Optional[Dict[str, Any]]:
        return self._read_json(self.playlist_file(playlist_id), None)

    def save_playlist(self, playlist_data: Dict[str, Any]) -> None:
        pid = playlist_data["playlist_id"]
        self._write_json(self.playlist_file(pid), playlist_data, private=False)

    def list_local_playlists(self) -> List[Dict[str, Any]]:
        """列出本地已缓存的单歌单，便于随时快速切换工作区。"""
        out: List[Dict[str, Any]] = []
        for path in sorted(self.data_dir.glob("playlist_*.json")):
            data = self._read_json(path, None)
            if not isinstance(data, dict):
                continue
            songs = data.get("songs") or []
            pid = _coerce_store_id(data.get("playlist_id"))
            plat = data.get("platform") or _infer_store_platform(pid)
            out.append(
                {
                    "playlist_id": pid,
                    "platform": plat,
                    "name": data.get("name") or path.stem,
                    "track_count": len(songs),
                    "updated_at": data.get("updated_at") or 0,
                }
            )
        out.sort(key=lambda x: x.get("updated_at") or 0, reverse=True)
        return out

    # ---------- 歌词特征缓存 ----------

    def get_lyrics_cache(self) -> Dict[str, str]:
        return self._read_json(self.lyrics_file, {})

    def save_lyrics_cache(self, cache: Dict[str, str]) -> None:
        self._write_json(self.lyrics_file, cache, private=False)

    # ---------- 音乐百科缓存（网易云官方音乐百科 + QQ/酷狗原生标签种子） ----------

    def get_wiki_cache(self) -> Dict[str, Dict[str, Any]]:
        data = self._read_json(self.wiki_file, {})
        return data if isinstance(data, dict) else {}

    def save_wiki_cache(self, cache: Dict[str, Dict[str, Any]]) -> None:
        with self._wiki_io_lock:
            self._write_json(self.wiki_file, cache, private=False)

    def merge_wiki_cache(self, partial: Dict[str, Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
        """并发安全按 key 合并写回音乐百科缓存，避免后台批量补全与单曲抽屉互相覆盖。"""
        if not partial:
            return self.get_wiki_cache()
        with self._wiki_io_lock:
            current = self.get_wiki_cache()
            current.update(partial)
            self._write_json(self.wiki_file, current, private=False)
            return current

    # ---------- 跨平台曲目搜索匹配缓存 ----------

    def get_track_matches(self) -> Dict[str, Dict[str, Any]]:
        data = self._read_json(self.track_matches_file, {})
        return data if isinstance(data, dict) else {}

    def save_track_matches(self, cache: Dict[str, Dict[str, Any]]) -> None:
        with self._track_matches_lock:
            self._write_json(self.track_matches_file, cache, private=False)

    def merge_track_matches(
        self, partial: Dict[str, Dict[str, Any]]
    ) -> Dict[str, Dict[str, Any]]:
        """并发安全合并跨平台曲目匹配结果缓存。"""
        if not partial:
            return self.get_track_matches()
        with self._track_matches_lock:
            current = self.get_track_matches()
            current.update(partial)
            self._write_json(self.track_matches_file, current, private=False)
            return current

    # ---------- 分类结果持久化 ----------

    def get_classifications(self) -> Dict[str, Dict[str, Any]]:
        return self._read_json(self.classifications_file, {})

    def save_classifications(self, items: Dict[str, Dict[str, Any]]) -> None:
        self._write_json(self.classifications_file, items, private=False)

    def update_song_bucket(
        self,
        song_id: SongId,
        bucket_id: Optional[str] = None,
        language: Optional[str] = None,
        mood: Optional[str] = None,
        genre: Optional[str] = None,
        lock: bool = True,
        reason: str = "手动微调",
    ) -> Dict[str, Any]:
        all_items = self.get_classifications()
        sid = str(song_id)
        entry = dict(all_items.get(sid) or {})
        if bucket_id:
            entry["bucket_id"] = bucket_id
        if language:
            entry["language"] = language
        if mood:
            entry["mood"] = mood
        if genre:
            entry["genre"] = genre
        is_locked = bool(lock)
        entry.update(
            {
                "source": "manual" if is_locked else "manual_draft",
                "confidence": "high" if is_locked else "low",
                "locked": is_locked,
                "reason": reason if is_locked else "手动暂存（待 AI 复核）",
                "updated_at": int(time.time()),
            }
        )
        all_items[sid] = entry
        self.save_classifications(all_items)
        return entry

    def batch_update_songs(
        self,
        song_ids: List[SongId],
        *,
        bucket_id: Optional[str] = None,
        language: Optional[str] = None,
        mood: Optional[str] = None,
        genre: Optional[str] = None,
        lock: bool = True,
        reason: str = "批量微调",
    ) -> int:
        all_items = self.get_classifications()
        now = int(time.time())
        updated = 0
        is_locked = bool(lock)
        for raw_id in song_ids:
            sid = str(raw_id)
            entry = dict(all_items.get(sid) or {})
            if bucket_id:
                entry["bucket_id"] = bucket_id
            if language:
                entry["language"] = language
            if mood:
                entry["mood"] = mood
            if genre:
                entry["genre"] = genre
            entry.update(
                {
                    "source": "manual" if is_locked else "manual_draft",
                    "confidence": "high" if is_locked else "low",
                    "locked": is_locked,
                    "reason": reason if is_locked else "批量暂存（待 AI 复核）",
                    "updated_at": now,
                }
            )
            all_items[sid] = entry
            updated += 1
        if updated:
            self.save_classifications(all_items)
        return updated

    def unlock_songs(
        self, song_ids: Optional[List[SongId]] = None, unlock_all: bool = False
    ) -> int:
        """解除锁定并保留当前分类，同时将置信度重置为 low、标记为 unlocked，使其自动进入待 AI 精分队列。"""
        all_items = self.get_classifications()
        targets = None if unlock_all else {str(x) for x in (song_ids or [])}
        unlocked = 0
        now = int(time.time())
        for sid, entry in all_items.items():
            if not isinstance(entry, dict) or not entry.get("locked"):
                continue
            if unlock_all or (targets is not None and sid in targets):
                entry["locked"] = False
                entry["confidence"] = "low"
                entry["source"] = "unlocked"
                entry["reason"] = "已解锁（保留当前分类，待 AI 复核）"
                entry["updated_at"] = now
                unlocked += 1
        if unlocked:
            self.save_classifications(all_items)
        return unlocked

    # ---------- 自定义智能歌单 ----------

    def get_smart_playlists(self) -> List[Dict[str, Any]]:
        data = self._read_json(self.smart_playlists_file, [])
        return data if isinstance(data, list) else []

    def save_smart_playlists(self, items: List[Dict[str, Any]]) -> None:
        self._write_json(self.smart_playlists_file, items, private=False)

    def upsert_smart_playlist(self, item: Dict[str, Any]) -> Dict[str, Any]:
        items = self.get_smart_playlists()
        sp_id = (item.get("id") or "").strip() or f"sp_{uuid.uuid4().hex[:8]}"
        record = {
            "id": sp_id,
            "name": (item.get("name") or "智能歌单").strip(),
            "filters": item.get("filters") or {},
            "sort": item.get("sort") or "recent",
            "limit": item.get("limit"),
            "privacy": bool(item.get("privacy", True)),
            "mode": item.get("mode") or "replace",
            "platform": (item.get("platform") or "netease").strip().lower(),
            "updated_at": int(time.time()),
        }
        replaced = False
        for i, existing in enumerate(items):
            if existing.get("id") == sp_id:
                items[i] = record
                replaced = True
                break
        if not replaced:
            items.insert(0, record)
        self.save_smart_playlists(items)
        return record

    def delete_smart_playlist(self, sp_id: str) -> bool:
        items = self.get_smart_playlists()
        new_items = [x for x in items if x.get("id") != sp_id]
        if len(new_items) == len(items):
            return False
        self.save_smart_playlists(new_items)
        return True

    # ---------- 沉底考古打捞历史 ----------

    def get_archaeology_history(self) -> Dict[str, Any]:
        data = self._read_json(self.archaeology_file, None)
        if not isinstance(data, dict):
            return {"drawn": {}, "last_batch": [], "updated_at": None}
        data.setdefault("drawn", {})
        data.setdefault("last_batch", [])
        return data

    def save_archaeology_history(self, hist: Dict[str, Any]) -> None:
        self._write_json(self.archaeology_file, hist, private=False)
