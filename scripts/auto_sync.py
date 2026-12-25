# -*- coding: utf-8 -*-
"""无头自动维护脚本：定时拉取最新歌单 -> 增量分类 -> 同步分类歌单与智能歌单 -> 轮换考古盲盒 -> 刷新灰歌待复活歌单（支持多平台）。"""
import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Tuple

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.server import (
    PLATFORM_LABELS,
    SongId,
    _collect_bucket_items,
    _import_and_merge_playlists,
    _is_protected_liked_playlist,
    _tool_generated_playlist_names,
    build_enriched_songs,
    coerce_entity_id,
    compute_health_report,
    infer_platform_from_id,
    matches_filters,
    normalize_filter_spec,
    parse_playlist_inputs,
    providers,
    resolve_songs_for_platform,
    smart_shuffle_items,
    sort_song_items,
    store,
)


def _sync_named_playlist(
    target_platform: str,
    by_name: Dict[str, Dict[str, Any]],
    name: str,
    items: List[Dict[str, Any]],
    *,
    mode: str = "replace",
    privacy: bool = True,
) -> Dict[str, Any]:
    target_prov = providers[target_platform]
    matched = by_name.get(name)
    if matched and _is_protected_liked_playlist(matched):
        return {
            "name": name,
            "platform": target_platform,
            "action": "安全拦截",
            "added": 0,
            "removed": 0,
            "errors": [f"禁止修改{PLATFORM_LABELS[target_platform]}红心/我喜欢源歌单"],
        }
    if not items:
        return {
            "name": name,
            "platform": target_platform,
            "action": "跳过空列表",
            "added": 0,
            "removed": 0,
            "errors": [],
        }

    matched_refs, unmatched_items = resolve_songs_for_platform(
        items, target_platform, allow_network_search=True
    )
    if not matched_refs:
        return {
            "name": name,
            "platform": target_platform,
            "action": "未匹配到曲目",
            "matched_count": 0,
            "unmatched_count": len(unmatched_items),
            "added": 0,
            "removed": 0,
            "errors": [],
        }

    if matched:
        pid = matched["id"]
        if mode == "replace":
            res = target_prov.replace_playlist_tracks(pid, matched_refs)
            return {
                "name": name,
                "platform": target_platform,
                "action": "差量对齐",
                "matched_count": len(matched_refs),
                "unmatched_count": len(unmatched_items),
                **res,
            }
        res = target_prov.sync_tracks_incremental(pid, matched_refs)
        return {
            "name": name,
            "platform": target_platform,
            "action": "增量追加",
            "matched_count": len(matched_refs),
            "unmatched_count": len(unmatched_items),
            **res,
        }

    created = target_prov.create_playlist(name, privacy=privacy)
    pid = created["id"]
    time.sleep(0.6)
    res = target_prov.sync_tracks_incremental(pid, matched_refs)
    by_name[name] = {"id": pid, "name": name, "specialType": 0, "is_liked": False}
    return {
        "name": name,
        "platform": target_platform,
        "action": "新建隐私歌单" if privacy else "新建公开歌单",
        "matched_count": len(matched_refs),
        "unmatched_count": len(unmatched_items),
        **res,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="多平台音乐歌单无头自动维护脚本（适合配合定时任务每周自动执行）"
    )
    parser.add_argument(
        "--platform",
        default="netease",
        choices=["netease", "qq", "kugou"],
        help="目标同步音乐平台（默认：netease）",
    )
    parser.add_argument("--no-refresh", action="store_true", help="跳过拉取最新源歌单，直接使用本地工作区缓存")
    parser.add_argument("--all-owned", action="store_true", help="合并刷新目标账号下全部自建源歌单（自动排除工具输出歌单）")
    parser.add_argument("--playlist-ids", default="", help="指定刷新单个或多个歌单 ID / 链接（逗号分隔）")
    parser.add_argument("--use-llm", action="store_true", help="对新增曲目启用已配置的外部大模型精分")
    parser.add_argument("--sync-buckets", action="store_true", help="同步全部自定义分类歌单")
    parser.add_argument("--mode", default="copy", choices=["copy", "move"], help="分类同步模式：copy（增量追加）或 move（严格对齐）")
    parser.add_argument("--sort", default="recent", choices=["recent", "dust", "pop", "year_asc", "year_desc", "shuffle"], help="分类歌单同步排序")
    parser.add_argument("--sync-smart", action="store_true", help="同步全部已保存的智能歌单")
    parser.add_argument("--archaeology", type=int, default=0, help="轮换并推送沉底考古盲盒首数（例如 30；0 表示不执行）")
    parser.add_argument("--archaeology-name", default="每日考古", help="考古目标歌单名")
    parser.add_argument("--sync-grey", action="store_true", help="将变灰无版权曲目同步至独立待复活隐私歌单")
    parser.add_argument("--grey-name", default="灰歌待复活", help="灰歌待复活歌单名")
    parser.add_argument("--json", action="store_true", dest="as_json", help="JSON 格式输出执行结果")
    args = parser.parse_args()

    if not (args.sync_buckets or args.sync_smart or args.archaeology > 0 or args.sync_grey):
        args.sync_buckets = True

    plat = args.platform
    target_prov = providers[plat]
    status = target_prov.get_login_status()
    if not status.get("logged_in"):
        print(f"尚未登录{PLATFORM_LABELS[plat]}，请先在本地控制台完成登录。", file=sys.stderr)
        sys.exit(1)

    report: Dict[str, Any] = {
        "platform": plat,
        "account": status.get("nickname"),
        "started_at": int(time.time()),
        "refresh": None,
        "buckets": [],
        "smart_playlists": [],
        "archaeology": None,
        "grey_playlist": None,
    }

    existing_playlists = target_prov.list_user_playlists()
    by_name = {pl["name"]: pl for pl in existing_playlists}

    if not args.no_refresh:
        if args.playlist_ids.strip():
            specs = parse_playlist_inputs(args.playlist_ids, default_platform=plat)
            if specs:
                report["refresh"] = _import_and_merge_playlists(
                    specs, use_llm=args.use_llm, default_platform=plat
                )
        elif args.all_owned:
            tool_names = _tool_generated_playlist_names()
            specs = [
                (plat, coerce_entity_id(p["id"]))
                for p in existing_playlists
                if (_is_protected_liked_playlist(p) or (p.get("name") or "").strip() not in tool_names)
                and (p.get("trackCount") or 0) > 0
            ]
            if specs:
                report["refresh"] = _import_and_merge_playlists(
                    specs,
                    use_llm=args.use_llm,
                    custom_name=f"{PLATFORM_LABELS[plat]}自建歌单总库（{len(specs)} 个）" if len(specs) > 1 else None,
                    default_platform=plat,
                )
        else:
            ws = store.get_workspace()
            src_specs: List[Tuple[str, SongId]] = [
                (m.get("platform") or infer_platform_from_id(m["id"]), coerce_entity_id(m["id"]))
                for m in ((ws or {}).get("source_playlists") or [])
            ]
            if not src_specs:
                cfg = store.get_buckets_config()
                if cfg.get("source_playlist_id"):
                    cid = coerce_entity_id(cfg["source_playlist_id"])
                    src_specs = [(infer_platform_from_id(cid), cid)]
                else:
                    liked = next((p for p in existing_playlists if _is_protected_liked_playlist(p)), None)
                    if not liked:
                        print("未找到源歌单或红心/我喜欢歌单。", file=sys.stderr)
                        sys.exit(1)
                    src_specs = [(plat, coerce_entity_id(liked["id"]))]
            report["refresh"] = _import_and_merge_playlists(
                src_specs, use_llm=args.use_llm, default_platform=plat
            )

    if args.sync_buckets:
        cfg, grouped, _ = _collect_bucket_items(sort=args.sort)
        privacy = bool(cfg.get("default_privacy", True))
        sync_mode = "replace" if args.mode == "move" else "append"
        for b in cfg.get("buckets") or []:
            b_items = grouped.get(b["id"]) or []
            res = _sync_named_playlist(plat, by_name, b["name"], b_items, mode=sync_mode, privacy=privacy)
            report["buckets"].append(res)
            time.sleep(0.5)

    if args.sync_smart:
        all_items = build_enriched_songs()
        for sp in store.get_smart_playlists():
            spec = normalize_filter_spec(sp.get("filters") or {})
            matched = sort_song_items([it for it in all_items if matches_filters(it, spec)], sp.get("sort") or "recent")
            if sp.get("limit"):
                matched = matched[: int(sp["limit"])]
            res = _sync_named_playlist(
                plat,
                by_name,
                sp["name"],
                matched,
                mode=sp.get("mode") or "replace",
                privacy=bool(sp.get("privacy", True)),
            )
            report["smart_playlists"].append(res)
            time.sleep(0.5)

    if args.archaeology > 0:
        all_items = build_enriched_songs()
        start_idx = int(len(all_items) * 0.7)
        pool = [it for it in all_items[start_idx:] if it["playable"] != "unavailable"]
        hist = store.get_archaeology_history()
        drawn_map = hist.get("drawn") or {}
        fresh = [it for it in pool if str(it["id"]) not in drawn_map]
        if len(fresh) < min(args.archaeology, len(pool)):
            fresh = pool
        picked = smart_shuffle_items(fresh)[: args.archaeology]
        picked_ids = [coerce_entity_id(it["id"]) for it in picked]
        res = _sync_named_playlist(plat, by_name, args.archaeology_name, picked, mode="replace", privacy=True)
        if res.get("action") not in ("安全拦截", "未匹配到曲目") and not res.get("errors") and picked_ids:
            now = int(time.time())
            for sid in picked_ids:
                hist["drawn"][str(sid)] = now
            hist["last_batch"] = picked_ids
            hist["updated_at"] = now
            store.save_archaeology_history(hist)
        report["archaeology"] = {**res, "count": len(picked_ids)}

    if args.sync_grey:
        health = compute_health_report()
        grey_items = health["grey_songs"]
        report["grey_playlist"] = _sync_named_playlist(
            plat, by_name, args.grey_name, grey_items, mode="replace", privacy=True
        )

    report["finished_at"] = int(time.time())

    if args.as_json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return

    print(f"自动维护完成（平台：{PLATFORM_LABELS[plat]}，账号：{report['account']}）")
    if report["refresh"]:
        r = report["refresh"]
        print(f"- 刷新工作区「{r['playlist_name']}」：共 {r['total_songs']} 首，新增 {r['new_songs']} 首")
    if report["buckets"]:
        print(f"- 同步分类歌单：{len(report['buckets'])} 个（模式：{args.mode}，排序：{args.sort}）")
        for b in report["buckets"]:
            print(f"    {b['name']}: {b['action']} (+{b.get('added', 0)} / -{b.get('removed', 0)})")
    if report["smart_playlists"]:
        print(f"- 同步智能歌单：{len(report['smart_playlists'])} 个")
    if report["archaeology"]:
        a = report["archaeology"]
        print(f"- 轮换考古歌单「{a['name']}」：{a['count']} 首 (+{a.get('added', 0)} / -{a.get('removed', 0)})")
    if report["grey_playlist"]:
        g = report["grey_playlist"]
        print(f"- 更新灰歌复活歌单「{g['name']}」：+{g.get('added', 0)} / -{g.get('removed', 0)}")


if __name__ == "__main__":
    main()
