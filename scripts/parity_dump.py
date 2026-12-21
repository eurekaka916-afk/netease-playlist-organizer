# -*- coding: utf-8 -*-
"""对拍期望值生成器：用 Python 原版引擎与 server.py 筛选逻辑，为 JS 移植版产出期望结果。

用法（仓库根目录，使用 .venv 内的解释器）：
    .venv/Scripts/python.exe scripts/parity_dump.py --all
    .venv/Scripts/python.exe scripts/parity_dump.py --fixture web/test/fixtures/edge.json --out out.json [--no-wiki]

说明：
- server.py 的函数通过 AST 精确抽取后在隔离命名空间执行（不导入 server，避免创建数据目录等副作用），
  _build_enriched_songs 使用注入的假 store，因此执行的就是 server.py 的真实源码。
- 输入夹具格式：{"songs": [...中转 /v1/playlist 的 songs...], "wiki": {"<歌曲ID>": {百科} | null}}。
- --no-wiki 把所有百科置为 null，用于验证无百科兜底路径。
"""
from __future__ import annotations

import __future__
import argparse
import ast
import copy
import hashlib
import json
import random
import re
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

from app.classifier import knowledge as kb  # noqa: E402
from app.classifier.engine import PlaylistClassifier  # noqa: E402
import export_knowledge_js as exporter  # noqa: E402

FIXTURE_DIR = ROOT / "web" / "test" / "fixtures"
EXPECTED_DIR = FIXTURE_DIR / "expected"

SERVER_FUNCS = {
    "_song_year_int", "_resolve_song_playable", "_split_csv", "_build_enriched_songs",
    "normalize_filter_spec", "matches_filters", "smart_shuffle_items", "sort_song_items",
    "_sort_facet_items", "_compute_facets_from_spec", "_recommend_template",
}
SERVER_CONSTS = {"LANG_ORDER", "SUBGENRE_NONE", "MOOD_ORDER", "GENRE_ORDER", "TAG_ORDER"}


class FakeStore:
    """只提供 _build_enriched_songs 用到的三个读取接口。"""

    def __init__(self, songs, classifications, wiki):
        self._songs, self._cls, self._wiki = songs, classifications, wiki

    def get_workspace(self):
        return {"songs": self._songs}

    def get_classifications(self):
        return self._cls

    def get_wiki_cache(self):
        return self._wiki


def load_server_namespace() -> Dict[str, Any]:
    """从 server.py 抽取所需函数与常量，在隔离命名空间执行。"""
    tree = ast.parse((ROOT / "app" / "server.py").read_text(encoding="utf-8"))
    body = []
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in SERVER_FUNCS:
            body.append(node)
        elif isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id in SERVER_CONSTS for t in node.targets
        ):
            body.append(node)
    found = {n.name for n in body if isinstance(n, ast.FunctionDef)}
    missing = SERVER_FUNCS - found
    if missing:
        raise SystemExit("server.py 中缺少函数: %s" % sorted(missing))
    module = ast.Module(body=body, type_ignores=[])
    ast.fix_missing_locations(module)
    code = compile(module, "server_extract", "exec", flags=__future__.annotations.compiler_flag, dont_inherit=True)
    ns: Dict[str, Any] = {
        "random": random, "re": re, "Counter": Counter, "defaultdict": defaultdict, "datetime": datetime,
        "kb": kb, "PlaylistClassifier": PlaylistClassifier,
        "Any": Any, "Dict": Dict, "List": List, "Optional": Optional, "Set": Set, "Tuple": Tuple,
    }
    exec(code, ns)
    return ns


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def strip_ts(entry: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(entry)
    out.pop("updated_at", None)
    return out


def build_configs() -> List[Tuple[str, Dict[str, Any]]]:
    buckets = json.loads((ROOT / "config" / "buckets.json").read_text(encoding="utf-8"))
    templates = json.loads((ROOT / "config" / "templates.json").read_text(encoding="utf-8"))["templates"]
    configs: List[Tuple[str, Dict[str, Any]]] = [("default", buckets)]
    for t in templates:
        configs.append((t["id"], {"scheme_name": t["name"], "buckets": t["buckets"]}))
    return configs


def build_filter_cases(items: List[Dict[str, Any]], bucket_ids: List[str]) -> List[Dict[str, Any]]:
    """基于实际数据生成覆盖各维度的原始筛选条件（含单选写法、逗号多选、排除、年份、歌手、搜索等）。"""
    langs = sorted({i["language"] for i in items})
    moods = sorted({i["mood"] for i in items})
    genres = sorted({i["genre"] for i in items})
    subs = sorted({s for i in items for s in i["subgenres"]}) + ["未细分"]
    tags = sorted({t for i in items for t in i["tags"]})
    cases: List[Dict[str, Any]] = [{}]
    for v in langs:
        cases.append({"language": v})
        cases.append({"exclude_languages": [v]})
    for v in moods:
        cases.append({"moods": [v]})
    for v in genres:
        cases.append({"genre": v})
        cases.append({"exclude_genres": [v]})
    for v in subs:
        cases.append({"subgenres": [v]})
    cases.append({"exclude_subgenres": ["未细分"]})
    cases.append({"subgenres": subs[:2] + ["未细分"], "languages": langs[:2]})
    for v in tags:
        cases.append({"tag": v})
        cases.append({"exclude_tags": [v]})
    for b in bucket_ids:
        cases.append({"bucket": b})
    cases += [
        {"language": ",".join(langs[:2]), "mood": "all", "genre": "ALL"},
        {"languages": "国语,英语", "moods": [moods[0]]},
        {"languages": langs[:1], "genres": genres[:2], "tags": tags[:2]},
        {"genres": genres[:3], "exclude_moods": moods[:1], "exclude_tags": tags[:1]},
        {"year_min": 2010}, {"year_max": 1999}, {"year_min": 2000, "year_max": 2015},
        {"year_min": "2018", "year_max": "2022"}, {"year_min": "abc"}, {"year_min": 2025, "year_max": 2020},
        {"playable": "ok"}, {"playable": "vip"}, {"playable": "unavailable"}, {"playable": "playable"},
        {"playable": "ok_or_vip"}, {"playable": "grey"}, {"playable": "vip_preview"}, {"availability": "vip"},
        {"confidence": "high"}, {"confidence": "medium"}, {"confidence": "low"},
        {"confidence": "locked"}, {"confidence": "unlocked"},
        {"q": "love"}, {"q": "  Remix "}, {"q": "live"}, {"q": "周"}, {"q": "zzzzzz"},
        {"q": "love", "languages": ["英语"], "year_min": 2015},
    ]
    seen = set()
    for it in items:
        if it["primary_artist"] not in seen and len(seen) < 6:
            seen.add(it["primary_artist"])
            cases.append({"artist": it["primary_artist"]})
            cases.append({"artist": it["primary_artist"][:3].upper()})
    pls = sorted({p for i in items for p in i["from_playlists"]})
    for p in pls:
        cases.append({"source_playlist": p})
    return cases


def make_existing(songs, base_cls, target_buckets) -> Dict[str, Dict[str, Any]]:
    """按序号构造覆盖各保护场景的已有分类，作为 remap 输入。"""
    bucket_ids = [b["id"] for b in target_buckets]
    existing: Dict[str, Dict[str, Any]] = {}
    for i, s in enumerate(songs):
        sid = str(s["id"])
        if i % 11 == 10:
            continue  # 缺失条目：走全新分类
        e = copy.deepcopy(base_cls[sid])
        e["bucket_id"] = bucket_ids[i % len(bucket_ids)]
        r = i % 9
        if r == 1:
            e["locked"] = True
        elif r == 2:
            e["source"] = "agent"
        elif r == 3:
            e["source"] = "llm:deepseek-chat"
        elif r == 4:
            e["source"] = "unlocked"
        elif r == 5:
            e["source"] = "manual_draft"
        elif r == 6:
            e["engine_version"] = 3
        elif r == 7:
            e["language"], e["mood"], e["genre"] = "中文", "活泼轻快", "说唱"
        elif r == 8:
            e["locked"] = True
            e["bucket_id"] = "bucket_not_exist"
        existing[sid] = e
    return existing


def dump(fixture_path: Path, out_path: Path, no_wiki: bool) -> None:
    ns = load_server_namespace()
    data = json.loads(fixture_path.read_text(encoding="utf-8"))
    songs = data["songs"]
    wiki_map = {str(k): (None if no_wiki else v) for k, v in (data.get("wiki") or {}).items()}
    for s in songs:
        wiki_map.setdefault(str(s["id"]), None)

    configs = build_configs()
    classifications: Dict[str, Dict[str, Any]] = {}
    clfs: Dict[str, PlaylistClassifier] = {}
    for cid, cfg in configs:
        clf = PlaylistClassifier(cfg)
        clfs[cid] = clf
        full = clf.classify_all(songs, {}, {}, wiki_cache=wiki_map)
        classifications[cid] = {sid: strip_ts(v) for sid, v in full.items()}

    wiki_maps = {}
    for sid, w in wiki_map.items():
        wiki_maps[sid] = {
            "language": PlaylistClassifier._map_wiki_language(w),
            "genre": PlaylistClassifier._map_wiki_genre(w),
            "mood": PlaylistClassifier._map_wiki_mood(w),
            "subgenres": PlaylistClassifier.wiki_subgenres(w),
        }

    # 条目组装与筛选基于 balanced_zh 的分类结果
    cls_main = classifications["balanced_zh"]
    ns["store"] = FakeStore(songs, cls_main, wiki_map)
    enriched = ns["_build_enriched_songs"]()
    bucket_ids = [b["id"] for b in dict(configs)["balanced_zh"]["buckets"]]

    filter_cases = []
    for raw in build_filter_cases(enriched, bucket_ids):
        spec = ns["normalize_filter_spec"](raw)
        hits = [it for it in enriched if ns["matches_filters"](it, spec)]
        ids = [it["id"] for it in ns["sort_song_items"](hits, "recent")]
        filter_cases.append({
            "raw": raw, "spec": spec, "ids": ids,
            "facets": ns["_compute_facets_from_spec"](enriched, spec),
        })
    sorts = {k: [it["id"] for it in ns["sort_song_items"](enriched, k)] for k in ("recent", "dust", "pop", "year_asc", "year_desc")}
    rec = ns["_recommend_template"](songs, cls_main)

    remap = {}
    for cid, cfg in configs:
        if cid == "balanced_zh":
            continue
        existing = make_existing(songs, cls_main, cfg["buckets"])
        result = clfs[cid].remap_existing_to_current_buckets(songs, existing, {}, wiki_cache=wiki_map)
        remap[cid] = {
            "existing": existing,
            "result": {sid: strip_ts(v) for sid, v in result.items()},
        }

    payload = {
        "fixture": fixture_path.name,
        "fixture_sha256": sha256_file(fixture_path),
        "wiki_mode": "nowiki" if no_wiki else "wiki",
        "utc_offset_minutes": int(datetime.now().astimezone().utcoffset().total_seconds() // 60),
        "song_count": len(songs),
        "configs": [c for c, _ in configs],
        "classifications": classifications,
        "wiki_maps": wiki_maps,
        "enriched": enriched,
        "filter_cases": filter_cases,
        "sorts": sorts,
        "recommend": rec,
        "remap": remap,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    print("已写入 %s（%d 首，%d 个筛选用例）" % (out_path, len(songs), len(filter_cases)))


# ---------- 正则语料：逐条证明 \b / re.I 行为与 Python 一致 ----------

CONTEXTS_FULL = [
    "{w}", "{w} x", "x {w}", "你{w}", "{w}你", "你{w}你", "a{w}", "{w}a", "1{w}", "{w}1", "_{w}", "{w}_",
    "é{w}", "{w}é", "({w})", "{w}.", ".{w}", "{w}'s", "{w}'", "{w}-x", "歌 {w} 歌", "{U}", "{L}", "한{w}", "{w}한", "ー{w}ー",
]
CONTEXTS_PLAIN = ["{w}", "x{w}x", "{U}", "{L}"]


def _seeds(src: str) -> List[str]:
    """从正则源码的各分支提取字面量种子（处理可选的 .? 与 '?）。"""
    seeds: Set[str] = set()
    for alt in re.split(r"[|()]", src):
        for variant in (alt.replace(r"\.?", "").replace("'?", ""), alt.replace(r"\.?", ".").replace("'?", "'")):
            v = variant.replace(r"\b", "")
            v = re.sub(r"\\(.)", r"\1", v)
            if not v or len(v) > 30 or re.search(r"[\[\]+*?^${}]", v):
                continue
            seeds.add(v)
    return sorted(seeds)


def dump_regex_corpus(out_path: Path) -> None:
    pats: List[Tuple[str, Any]] = []
    for name, v in sorted(vars(kb).items()):
        if isinstance(v, re.Pattern):
            pats.append(("RE." + name, v))
    for name, (src, ci) in sorted(exporter.INLINE_PATTERNS.items()):
        pats.append(("INLINE_RE." + name, re.compile(src, re.I if ci else 0)))
    extra_seeds = ["APT", "APT.", "Creepin", "Creepin'", "Creepin'x", "R&B", "R&Bx", "Op. 12", "BWV 1007", "Op.١٢", "ñandú", "ÑANDÚ", "İstanbul", "straße"]
    corpus = {}
    total = 0
    for name, pat in pats:
        seeds = _seeds(pat.pattern)
        has_b = r"\b" in pat.pattern
        if name in ("RE.INSTRUMENTAL_TITLE_RE", "RE.SPANISH_TITLE_RE", "RE.UPBEAT_TITLE_RE"):
            seeds = sorted(set(seeds) | set(extra_seeds))
        probes: List[str] = []
        for w in seeds:
            ascii_word = bool(re.match(r"^[A-Za-z0-9]", w)) or bool(re.search(r"[A-Za-z0-9]$", w))
            ctxs = CONTEXTS_FULL if (has_b and ascii_word) else CONTEXTS_PLAIN
            for c in ctxs:
                probes.append(c.replace("{w}", w).replace("{U}", w.upper()).replace("{L}", w.lower()))
        probes = sorted(set(probes))
        results = "".join("1" if pat.search(p) else "0" for p in probes)
        corpus[name] = {"probes": probes, "results": results}
        total += len(probes)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(json.dumps(corpus, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    print("已写入 %s（%d 条正则，%d 条探针）" % (out_path, len(corpus), total))


def main() -> None:
    ap = argparse.ArgumentParser(description="生成 JS 对拍期望值")
    ap.add_argument("--fixture", help="输入夹具 JSON")
    ap.add_argument("--out", help="输出期望 JSON")
    ap.add_argument("--no-wiki", action="store_true", help="把全部百科置为 null")
    ap.add_argument("--all", action="store_true", help="对 hot200 与 edge 各生成有百科/无百科两份，并生成正则语料")
    args = ap.parse_args()
    if args.all:
        for fx in ("hot200", "edge"):
            for no_wiki in (False, True):
                dump(FIXTURE_DIR / (fx + ".json"), EXPECTED_DIR / ("%s.%s.json" % (fx, "nowiki" if no_wiki else "wiki")), no_wiki)
        dump_regex_corpus(FIXTURE_DIR / "regex_corpus.json")
        return
    if not (args.fixture and args.out):
        ap.error("需要 --fixture 与 --out，或使用 --all")
    dump(Path(args.fixture), Path(args.out), args.no_wiki)


if __name__ == "__main__":
    main()
