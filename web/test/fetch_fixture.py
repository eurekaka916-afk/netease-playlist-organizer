# -*- coding: utf-8 -*-
"""只读拉取公开歌单与官方百科，生成对拍夹具 web/test/fixtures/hot200.json。

用法（仓库根目录）：
    .venv/Scripts/python.exe web/test/fetch_fixture.py [歌单ID]

默认歌单 3778678（热歌榜）。百科 4 并发、每次请求间隔 80 毫秒；失败的 ID 记为 null。
"""
from __future__ import annotations

import json
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from app.providers.netease import NeteaseProvider  # noqa: E402

OUT = ROOT / "web" / "test" / "fixtures" / "hot200.json"
INTERVAL_SEC = 0.08
WORKERS = 4

_gate = threading.Lock()
_last = [0.0]


def _throttle() -> None:
    """全局节流：任意两次百科请求的发起间隔不小于 80 毫秒。"""
    with _gate:
        wait = _last[0] + INTERVAL_SEC - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.monotonic()


def main() -> None:
    pid = int(sys.argv[1]) if len(sys.argv) > 1 else 3778678
    with tempfile.TemporaryDirectory() as tmp:
        provider = NeteaseProvider(Path(tmp) / "s.json")
        playlist = provider.fetch_playlist_tracks(pid)
        songs = playlist["songs"]
        print("歌单", playlist["name"], "共", len(songs), "首")

        def work(sid: int):
            sess = provider.create_worker_session(copy_cookies=False)
            try:
                for attempt in range(2):
                    _throttle()
                    try:
                        return str(sid), provider.fetch_song_wiki(sid, session=sess)
                    except Exception as exc:  # noqa: BLE001
                        if attempt == 1:
                            print("百科失败", sid, exc)
                return str(sid), None
            finally:
                sess.close()

        wiki = {}
        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            for sid, info in pool.map(work, [s["id"] for s in songs]):
                wiki[sid] = info

    ok = sum(1 for v in wiki.values() if v and not v.get("empty"))
    print("有效百科", ok, "空百科", sum(1 for v in wiki.values() if v and v.get("empty")),
          "失败", sum(1 for v in wiki.values() if v is None))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "source": "netease public playlist (read-only)",
        "playlist_id": playlist["playlist_id"],
        "name": playlist["name"],
        "songs": songs,
        "wiki": wiki,
    }
    # Python 3.9 的 write_text 不支持 newline 参数，用二进制写入固定 LF 换行
    OUT.write_bytes(json.dumps(payload, ensure_ascii=False, indent=1).encode("utf-8"))
    print("已写入", OUT)


if __name__ == "__main__":
    main()
