# -*- coding: utf-8 -*-
"""自然语言 AI DJ 助手 CLI：按多维条件（含排除、年代、来源平台、屏蔽变灰、智能打散洗牌）查曲并推送到网易云 / QQ 音乐 / 酷狗。"""
import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.server import (
    PLATFORM_LABELS,
    _is_protected_liked_playlist,
    build_enriched_songs,
    matches_filters,
    normalize_filter_spec,
    providers,
    resolve_songs_for_platform,
    sort_song_items,
)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="自然语言 AI DJ 选曲与多平台推送工具（支持多选/排除/屏蔽灰歌/智能洗牌/跨平台直推随心听）"
    )
    parser.add_argument("--buckets", default="", help="包含分类桶 ID（逗号分隔）")
    parser.add_argument("--languages", default="", help="包含语种（逗号分隔，如 国语,粤语）")
    parser.add_argument("--exclude-languages", default="", help="排除语种（逗号分隔）")
    parser.add_argument("--moods", default="", help="包含情绪（逗号分隔，如 温暖抒情,慵懒放松）")
    parser.add_argument("--exclude-moods", default="", help="排除情绪（逗号分隔）")
    parser.add_argument("--genres", default="", help="包含曲风（逗号分隔）")
    parser.add_argument("--exclude-genres", default="", help="排除曲风（逗号分隔）")
    parser.add_argument("--tags", default="", help="包含标签（如 深夜氛围,适合开车,影视OST,沉底老歌）")
    parser.add_argument("--exclude-tags", default="", help="排除标签（如 翻唱/Live,变灰不可播）")
    parser.add_argument("--year-min", type=int, default=None, help="最早发行年份")
    parser.add_argument("--year-max", type=int, default=None, help="最晚发行年份")
    parser.add_argument("--artist", default="", help="指定歌手")
    parser.add_argument("--source-platform", default="", help="筛选曲目来源平台（netease / qq / kugou）")
    parser.add_argument("--q", default="", help="关键词搜索（歌名/歌手/专辑）")
    parser.add_argument("--exclude-grey", action="store_true", help="自动排除变灰不可播曲目")
    parser.add_argument("--song-ids", default="", help="直接指定精选歌曲 ID 列表（逗号分隔，支持混合平台 ID）")
    parser.add_argument(
        "--sort",
        default="shuffle",
        choices=["shuffle", "recent", "dust", "pop", "year_asc", "year_desc"],
        help="排序策略（默认 shuffle：真随机 + 同歌手打散）",
    )
    parser.add_argument("--limit", type=int, default=25, help="挑选曲目数（默认 25，0 表示不限）")
    parser.add_argument(
        "--platform",
        default="netease",
        choices=["netease", "qq", "kugou"],
        help="推送目标平台（默认：netease）",
    )
    parser.add_argument("--push", action="store_true", help="直接推送到目标平台歌单（默认仅预览输出）")
    parser.add_argument("--name", default="随心听", help="推送目标歌单名（默认：随心听）")
    parser.add_argument("--mode", default="replace", choices=["replace", "append"], help="覆写刷新或增量追加")
    parser.add_argument("--public", action="store_true", help="新建时设为公开歌单（默认隐私歌单）")
    parser.add_argument("--json", action="store_true", dest="as_json", help="JSON 格式输出")
    args = parser.parse_args()

    all_items = build_enriched_songs()
    if not all_items:
        print("当前尚未导入任何本地歌单，请先拉取歌单。", file=sys.stderr)
        sys.exit(1)

    if args.song_ids.strip():
        wanted = [x.strip() for x in args.song_ids.split(",") if x.strip()]
        by_id = {str(it["id"]): it for it in all_items}
        selected = [by_id[i] for i in wanted if i in by_id]
    else:
        spec = normalize_filter_spec(
            {
                "buckets": args.buckets,
                "languages": args.languages,
                "exclude_languages": args.exclude_languages,
                "moods": args.moods,
                "exclude_moods": args.exclude_moods,
                "genres": args.genres,
                "exclude_genres": args.exclude_genres,
                "tags": args.tags,
                "exclude_tags": args.exclude_tags,
                "year_min": args.year_min,
                "year_max": args.year_max,
                "artist": args.artist,
                "source_platform": args.source_platform,
                "q": args.q,
                "playable": "playable" if args.exclude_grey else "all",
            }
        )
        matched = [it for it in all_items if matches_filters(it, spec)]
        matched = sort_song_items(matched, args.sort)
        selected = matched[: args.limit] if args.limit and args.limit > 0 else matched

    if not selected:
        print("没有匹配到符合条件的歌曲，建议放宽某个筛选条件。", file=sys.stderr)
        sys.exit(1)

    push_result: Dict[str, Any] = {}
    if args.push:
        plat = args.platform
        target_prov = providers[plat]
        status = target_prov.get_login_status()
        if not status.get("logged_in"):
            print(f"尚未登录{PLATFORM_LABELS[plat]}，请先在本地网页控制台完成登录。", file=sys.stderr)
            sys.exit(1)
        existing = target_prov.list_user_playlists()
        by_name = {pl["name"]: pl for pl in existing}
        target_name = args.name.strip() or "随心听"
        matched_pl = by_name.get(target_name)
        if matched_pl and _is_protected_liked_playlist(matched_pl):
            print(f"安全拦截：禁止修改{PLATFORM_LABELS[plat]}「我喜欢/默认收藏」源歌单。", file=sys.stderr)
            sys.exit(1)

        matched_refs, unmatched_items = resolve_songs_for_platform(
            selected, plat, allow_network_search=True
        )
        if not matched_refs:
            print(f"在{PLATFORM_LABELS[plat]}未能搜索匹配到任何对应曲目。", file=sys.stderr)
            sys.exit(1)

        if matched_pl:
            pid = matched_pl["id"]
            if args.mode == "replace":
                push_result = target_prov.replace_playlist_tracks(pid, matched_refs)
                push_result["action"] = "差量覆写刷新"
            else:
                push_result = target_prov.sync_tracks_incremental(pid, matched_refs)
                push_result["action"] = "增量追加"
        else:
            created = target_prov.create_playlist(target_name, privacy=not args.public)
            pid = created["id"]
            time.sleep(0.6)
            push_result = target_prov.sync_tracks_incremental(pid, matched_refs)
            push_result["action"] = "新建隐私歌单" if not args.public else "新建公开歌单"
        push_result["playlist_name"] = target_name
        push_result["platform"] = plat
        push_result["matched_count"] = len(matched_refs)
        push_result["unmatched_count"] = len(unmatched_items)

    summary = {
        "matched_count": len(selected),
        "pushed": bool(args.push),
        "push_result": push_result or None,
        "songs": [
            {
                "id": it["id"],
                "platform": it.get("platform", "netease"),
                "platforms": it.get("platforms", [it.get("platform", "netease")]),
                "name": it["name"],
                "artists": it["artists"],
                "year": it["year"],
                "language": it["language"],
                "mood": it["mood"],
                "genre": it["genre"],
                "tags": it["tags"],
                "playable": it["playable"],
            }
            for it in selected
        ],
    }

    if args.as_json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return

    print(f"已选出 {len(selected)} 首歌曲（排序：{args.sort}）：")
    for idx, it in enumerate(selected, 1):
        print(
            f"  {idx:02d}. {it['name']} - {it['artists']}  [{it['language']} · {it['mood']} · {it['genre']} · {it['year']}]"
        )
    if args.push:
        print(
            f"\n已推送至{PLATFORM_LABELS[args.platform]}「{push_result['playlist_name']}」（{push_result['action']}）："
            f"+{push_result.get('added', 0)} / -{push_result.get('removed', 0)}，跳过 {push_result.get('skipped', 0)}"
            f"（匹配 {push_result.get('matched_count', 0)} 首，未匹配 {push_result.get('unmatched_count', 0)} 首）"
        )
        if push_result.get("errors"):
            print("警告：", "; ".join(push_result["errors"]), file=sys.stderr)


if __name__ == "__main__":
    main()
