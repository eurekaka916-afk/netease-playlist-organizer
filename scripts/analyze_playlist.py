# -*- coding: utf-8 -*-
"""命令行歌单拉取、跨平台多歌单合并去重、歌词补齐、四维打标与画像分析工具（支持网易云 / QQ 音乐 / 酷狗音乐）。"""
import argparse
import json
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Optional

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.server import (
    _import_and_merge_playlists,
    _recommend_template,
    parse_playlist_inputs,
    store,
)


def _decade_label(publish_time: Optional[int]) -> str:
    if not publish_time or publish_time <= 0:
        return "未知"
    try:
        y = datetime.fromtimestamp(publish_time / 1000).year
        if y < 1980:
            return "1970s及以前"
        if y < 1990:
            return "1980s"
        if y < 2000:
            return "1990s"
        if y < 2010:
            return "2000s"
        if y < 2020:
            return "2010s"
        return "2020s"
    except Exception:
        return "未知"


def main() -> None:
    parser = argparse.ArgumentParser(
        description="拉取一个或多个音乐歌单（支持网易云 / QQ 音乐 / 酷狗混合输入）、跨平台合并去重并输出四维智能画像分析报告"
    )
    parser.add_argument(
        "playlists",
        nargs="+",
        help="一个或多个歌单分享链接（支持网易云 / QQ 音乐 / 酷狗短链）或歌单 ID",
    )
    parser.add_argument(
        "--platform",
        default="netease",
        choices=["netease", "qq", "kugou"],
        help="纯数字 ID 默认归属平台（默认：netease；粘贴分享链接会自动识别对应平台）",
    )
    parser.add_argument("--use-llm", action="store_true", help="使用配置的兼容大模型精分")
    parser.add_argument("--json", action="store_true", dest="as_json", help="以 JSON 格式输出结构化摘要")
    args = parser.parse_args()

    specs = parse_playlist_inputs(args.playlists, default_platform=args.platform)
    res = _import_and_merge_playlists(
        specs, use_llm=args.use_llm, default_platform=args.platform
    )

    ws = store.get_workspace() or {}
    songs = ws.get("songs") or []
    cfg = store.get_buckets_config()
    cls_map = store.get_classifications()

    lang_c = Counter(cls_map[str(s["id"])]["language"] for s in songs)
    mood_c = Counter(cls_map[str(s["id"])]["mood"] for s in songs)
    genre_c = Counter(cls_map[str(s["id"])]["genre"] for s in songs)
    bucket_c = Counter(cls_map[str(s["id"])]["bucket_id"] for s in songs)
    artist_c = Counter((s.get("artists") or ["未知"])[0] for s in songs)
    decade_c = Counter(_decade_label(s.get("publishTime")) for s in songs)
    plat_c = Counter(s.get("platform") or "netease" for s in songs)
    ost_cnt = sum(1 for s in songs if "影视OST" in (cls_map[str(s["id"])].get("tags") or []))
    unavail_cnt = sum(1 for s in songs if s.get("playable") == "unavailable")
    rec_tpl = _recommend_template(songs, cls_map)

    summary = {
        "mode": res["mode"],
        "playlist_id": res["playlist_id"],
        "playlist_name": res["playlist_name"],
        "source_playlists": res["source_playlists"],
        "platforms": dict(plat_c),
        "raw_total_count": res["raw_total_count"],
        "dedup_removed_count": res["dedup_removed_count"],
        "total_songs": len(songs),
        "unavailable_count": unavail_cnt,
        "lyrics_newly_fetched": res["lyrics_fetched"],
        "ost_count": ost_cnt,
        "recommended_template": rec_tpl,
        "top_artists": artist_c.most_common(15),
        "decades": dict(decade_c),
        "languages": lang_c.most_common(),
        "moods": mood_c.most_common(),
        "genres": genre_c.most_common(),
        "scheme_b_buckets": [
            {"id": b["id"], "name": b["name"], "count": bucket_c[b["id"]]}
            for b in (cfg.get("buckets") or [])
        ],
    }

    if args.as_json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return

    total = len(songs) or 1
    print(
        f"工作区: {res['playlist_name']} | 合并前 {res['raw_total_count']} 首 -> 去重后 {len(songs)} 首"
        f"（剔除重复 {res['dedup_removed_count']} 首，变灰不可播 {unavail_cnt} 首，新补歌词 {res['lyrics_fetched']} 首）"
    )
    print(f"影视/剧集 OST 曲目: {ost_cnt} 首 ({ost_cnt / total * 100:.1f}%)")
    if rec_tpl.get("reason"):
        print(f"智能模板建议 [{rec_tpl['template_id']}]: {rec_tpl['reason']}")
    print("\n【语种分布】")
    for k, v in lang_c.most_common():
        print(f"  - {k}: {v} 首 ({v / total * 100:.1f}%)")
    print("\n【情绪氛围分布】")
    for k, v in mood_c.most_common():
        print(f"  - {k}: {v} 首 ({v / total * 100:.1f}%)")
    print("\n【精细曲风分布】")
    for k, v in genre_c.most_common():
        print(f"  - {k}: {v} 首 ({v / total * 100:.1f}%)")
    print(f"\n【当前分类方案：{cfg.get('scheme_name', '默认方案')}】")
    for b in cfg.get("buckets") or []:
        c = bucket_c[b["id"]]
        print(f"  - {b['name']}: {c} 首 ({c / total * 100:.1f}%)")
    print("\n【Top 12 高频歌手】")
    print("  " + " / ".join(f"{a}({c})" for a, c in artist_c.most_common(12)))


if __name__ == "__main__":
    main()
