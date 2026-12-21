# -*- coding: utf-8 -*-
"""把 Python 知识库导出为浏览器可用的 ES Module：web/js/knowledge.generated.js。

用法（仓库根目录，使用 .venv 内的解释器）：
    .venv/Scripts/python.exe scripts/export_knowledge_js.py

要点：
- 集合转排序数组，字典保持原顺序（百科情绪、场景映射的遍历顺序影响结果），正则导出为 source 与 flags。
- Python 的 \\b 是 Unicode 感知的，JS 的 \\b 只认 ASCII，这里逐条翻译为等价断言，且不使用 lookbehind：
    * 词首的 \\b 翻译为消耗型前缀 (?:^|[^\\p{L}\\p{N}_])，仅用于「是否命中」判断，与 Python 等价；
    * 词尾的 \\b 翻译为 (?![\\p{L}\\p{N}_])；
    * 「可选非词字符后的 \\b」（如 APT\\.?\\b）展开为等价的两分支。
  同时 \\d 翻译为 \\p{Nd}，并统一加 u 标志（i 对应 re.I）。
- engine.py 内联的正则（不在 knowledge.py 中）登记在 INLINE_PATTERNS，并校验与源码逐字一致，防止漂移。
"""
from __future__ import annotations

import ast
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.classifier import knowledge as kb  # noqa: E402

OUT_PATH = ROOT / "web" / "js" / "knowledge.generated.js"
GEN_CMD = ".venv/Scripts/python.exe scripts/export_knowledge_js.py"

WORD = r"\p{L}\p{N}_"

# engine.py 中内联的正则（名称 -> (Python 源码, 是否 re.I)）。必须与 engine.py 原文逐字一致。
INLINE_PATTERNS: Dict[str, Tuple[str, bool]] = {
    "EXPLICIT_MANDARIN": (r"[\(（]国[\)）]|国语版", False),
    "HK_HINT": (r"(粤语|\(粤\)|廣東|港)", False),
    "KNOWN_EN_BY_KPOP": (r"^(APT\.|Dynamite|Butter|Permission to Dance|Seven|Standing Next to You|Cupid \(Twin Ver)", True),
    "FRENCH_STOP": (r"\b(The|You|Love|Winner|All|My|In|Of|To|Ashes|Heart)\b", True),
    "SPANISH_STOP": (r"\b(Waka|Something|Gotta|Give|Havana|Never|Be|The|Same|Whenever|Underneath)\b", True),
    "OST_WORD": (r"(OST|原声)", True),
    "ROCK_WORD": (r"(乐队|摇滚|\bRock\b|\bMetal\b|\bPunk\b|\bBand\b)", True),
    "RNB_WORD": (r"(\bR&B\b|\bSoul\b|节奏布鲁斯)", True),
    "COUNTRY_WORD": (r"(\bCountry\b|\bBlues\b|乡村|蓝调)", True),
    "DANCE_WORD": (r"(\bDance\b|\bParty\b|\bDisco\b|\bFunk\b|蹦迪)", True),
    "OST_BLOB": (r"(电影|电视剧|网剧|动画|动漫|游戏|主题曲|插曲|片尾曲|片头曲|推广曲|原声|OST|Soundtrack)", True),
    "COVER_LIVE": (r"(Live|现场|演唱会|翻自|Cover|Acoustic|Piano Version|Demo)", True),
}

# knowledge.py 中不导出的兼容旧引用集合（由 ARTIST_PROFILES 派生，JS 不需要）
SKIP_NAMES = {
    "FOLK_INDIE_ARTISTS", "ROCK_BAND_LOWER", "RNB_GROOVE_LOWER", "WESTERN_ACOUSTIC_LOWER",
    "LIVELY_ARTISTS_LOWER", "ENERGETIC_LOWER", "CHILL_LOWER",
}
# 需要保持原始插入顺序的字典（遍历顺序影响判定）
ORDERED_DICTS = {"WIKI_MOOD_SCORES", "WIKI_SCENE_MAP"}


def _is_word_char(c: str) -> bool:
    return c == "_" or c.isalnum()


def _tokenize(src: str) -> List[str]:
    """把正则源码切成 token：转义、字符类、单字符。"""
    tokens: List[str] = []
    i, n = 0, len(src)
    while i < n:
        c = src[i]
        if c == "\\":
            nxt = src[i + 1] if i + 1 < n else ""
            if nxt == "u":
                tokens.append(src[i:i + 6])
                i += 6
            else:
                tokens.append(src[i:i + 2])
                i += 2
        elif c == "[":
            j = i + 1
            if j < n and src[j] == "^":
                j += 1
            if j < n and src[j] == "]":
                j += 1
            while j < n and src[j] != "]":
                j += 2 if src[j] == "\\" else 1
            tokens.append(src[i:j + 1])
            i = j + 1
        else:
            tokens.append(c)
            i += 1
    return tokens


def _group_bounds(tokens: List[str], open_idx: int) -> int:
    depth = 0
    for k in range(open_idx, len(tokens)):
        if tokens[k] == "(":
            depth += 1
        elif tokens[k] == ")":
            depth -= 1
            if depth == 0:
                return k
    raise ValueError("括号不匹配")


def _alternatives(tokens: List[str], open_idx: int) -> List[List[str]]:
    close = _group_bounds(tokens, open_idx)
    alts: List[List[str]] = [[]]
    depth = 0
    for t in tokens[open_idx + 1:close]:
        if t == "(":
            depth += 1
        elif t == ")":
            depth -= 1
        if t == "|" and depth == 0:
            alts.append([])
        else:
            alts[-1].append(t)
    return alts


def _is_plain_word(tok: str) -> bool:
    return len(tok) == 1 and _is_word_char(tok)


def _starts_with_word(tokens: List[str], idx: int) -> bool:
    """tokens[idx] 起始位置是否必然以词字符开头（支持一层分组）。"""
    if idx >= len(tokens):
        return False
    if tokens[idx] == "(":
        alts = _alternatives(tokens, idx)
        return all(a and _is_plain_word(a[0]) for a in alts)
    return _is_plain_word(tokens[idx])


def _ends_with_word(tokens: List[str], close_idx: int) -> bool:
    """tokens[close_idx] 是 ')' 时，各分支是否都以词字符结尾。"""
    depth = 0
    for k in range(close_idx, -1, -1):
        if tokens[k] == ")":
            depth += 1
        elif tokens[k] == "(":
            depth -= 1
            if depth == 0:
                alts = _alternatives(tokens, k)
                return all(a and _is_plain_word(a[-1]) for a in alts)
    return False


def translate_pattern(src: str) -> str:
    """Python re 源码 -> 等价的 JS (u 标志) 源码；遇到无法证明等价的 \\b 用法时抛错。"""
    tokens = _tokenize(src)
    out: List[str] = []
    for idx, tok in enumerate(tokens):
        if tok == "\\d":
            out.append(r"\p{Nd}")
            continue
        if tok != "\\b":
            out.append(tok)
            continue
        prev_tok = tokens[idx - 1] if idx > 0 else None
        # 词首：后面必然是词字符，前面不是词字符的元素
        if _starts_with_word(tokens, idx + 1) and (prev_tok is None or prev_tok in ("(", "|")):
            out.append(r"(?:^|[^%s])" % WORD)
            continue
        # 词尾：前面是词字符或各分支均以词字符结尾的分组
        if prev_tok is not None and (
            _is_plain_word(prev_tok) or (prev_tok == ")" and _ends_with_word(tokens, idx - 1))
        ):
            out.append(r"(?![%s])" % WORD)
            continue
        # 可选非词字符之后的词尾，如 Creepin'?\b、APT\.?\b
        if (
            prev_tok == "?"
            and idx >= 3
            and not _is_plain_word(tokens[idx - 2])
            and _is_plain_word(tokens[idx - 3])
        ):
            opt = out.pop()  # '?'
            opt_char = out.pop()
            out.append(r"(?:(?![%s])|%s(?=[%s]))" % (WORD, opt_char, WORD))
            assert opt == "?"
            continue
        raise ValueError("无法安全翻译的 \\b 用法: %r (位置 %d)" % (src[:60], idx))
    return "".join(out)


def _js(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def _js_list(items: List[Any], indent: str = "  ") -> str:
    if not items:
        return "[]"
    return "[\n" + ",\n".join(indent + _js(x) for x in items) + "\n]"


def _literal_assign(path: Path, name: str, class_name: str = "") -> Any:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    body = tree.body
    if class_name:
        cls = next(n for n in body if isinstance(n, ast.ClassDef) and n.name == class_name)
        body = cls.body
    for node in body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in node.targets):
            return ast.literal_eval(node.value)
    raise KeyError("未找到常量 %s" % name)


def _check_inline_patterns() -> None:
    """内联正则必须与 engine.py 原文逐字一致，否则提示同步。"""
    text = (ROOT / "app" / "classifier" / "engine.py").read_text(encoding="utf-8")
    for name, (pat, _flag) in INLINE_PATTERNS.items():
        if pat not in text:
            raise SystemExit("INLINE_PATTERNS[%s] 与 engine.py 不一致，请同步后重试：%s" % (name, pat))


def build() -> str:
    _check_inline_patterns()
    lines: List[str] = []
    w = lines.append
    w("// 由脚本生成，禁止手改。")
    w("// 生成命令：%s" % GEN_CMD)
    w("// 来源：app/classifier/knowledge.py、app/classifier/engine.py（ENGINE_VERSION）、app/server.py（TAG_ORDER 等）、config/templates.json、config/buckets.json")
    w("// 正则中的 \\b 已翻译为 Unicode 感知的等价断言（无 lookbehind），详见 scripts/export_knowledge_js.py。")
    w("")
    w("const dict = (obj) => Object.freeze(Object.assign(Object.create(null), obj));")
    w("const rx = (source, flags) => new RegExp(source, flags);")
    w("")
    w("export const ENGINE_VERSION = %d;" % _literal_assign(ROOT / "app/classifier/engine.py", "ENGINE_VERSION", "PlaylistClassifier"))
    w("export const SUBGENRE_NONE = %s;" % _js(_literal_assign(ROOT / "app/server.py", "SUBGENRE_NONE")))
    w("export const TAG_ORDER = %s;" % _js_list(list(_literal_assign(ROOT / "app/server.py", "TAG_ORDER"))))
    w("")

    members = {n: v for n, v in vars(kb).items() if not n.startswith("_") and n not in SKIP_NAMES}
    handled = set()

    # 1. 合法枚举（元组 -> 数组）
    for name in sorted(n for n, v in members.items() if isinstance(v, tuple) and n.startswith("VALID_")):
        w("export const %s = Object.freeze(%s);" % (name, _js_list(list(members[name]))))
        handled.add(name)
    w("")

    # 2. 字典：别名映射（无序语义）与有序映射
    for name in sorted(n for n, v in members.items() if n.endswith("_ALIASES") and isinstance(v, dict)):
        w("export const %s = dict(%s);" % (name, _js(members[name])))
        handled.add(name)
    w("")
    for name in sorted(ORDERED_DICTS):
        entries = []
        for k, v in members[name].items():
            entries.append([k] + (list(v) if isinstance(v, tuple) else [v]))
        w("// 保持 knowledge.py 中的插入顺序（遍历顺序影响判定）")
        w("export const %s = new Map(%s.map(([k, ...rest]) => [k, rest.length === 1 ? rest[0] : rest]));" % (name, _js_list(entries)))
        handled.add(name)
    w("")
    w("// [关键词数组, 目标曲风]，按特异度从高到低匹配")
    w("export const WIKI_GENRE_RULES = %s;" % _js_list([[list(kws), g] for kws, g in kb.WIKI_GENRE_RULES]))
    handled.add("WIKI_GENRE_RULES")
    w("")

    # 3. 歌手画像：key -> [genre, mood, tags]，按 key 排序保证输出稳定
    profiles = [[k, v[0], v[1], list(v[2])] for k, v in sorted(kb.ARTIST_PROFILES.items())]
    w("// 歌手多维画像：小写艺人名 -> [曲风, 默认情绪, 场景标签数组]")
    w("export const ARTIST_PROFILES = new Map(%s.map(([k, g, m, t]) => [k, [g, m, t]]));" % _js_list(profiles))
    handled.add("ARTIST_PROFILES")
    w("")

    # 4. 集合 -> 排序数组 -> Set（_LOWER 集合使用 Python 的 lower() 结果，避免两端大小写折叠差异）
    for name in sorted(n for n, v in members.items() if isinstance(v, (set, frozenset))):
        w("export const %s = new Set(%s);" % (name, _js_list(sorted(members[name]))))
        handled.add(name)
    w("")

    # 5. 正则
    w("// 正则：[source, flags]，source 已把 Python 语义的 \\b、\\d 翻译为 u 模式下的等价写法")
    w("export const RE = Object.freeze({")
    pats = sorted((n, v) for n, v in members.items() if isinstance(v, re.Pattern))
    for name, pat in pats:
        flags = "iu" if pat.flags & re.I else "u"
        w("  %s: rx(%s, %s)," % (name, _js(translate_pattern(pat.pattern)), _js(flags)))
        handled.add(name)
    w("});")
    w("")
    w("// engine.py 内联正则")
    w("export const INLINE_RE = Object.freeze({")
    for name in sorted(INLINE_PATTERNS):
        pat, ci = INLINE_PATTERNS[name]
        w("  %s: rx(%s, %s)," % (name, _js(translate_pattern(pat)), _js("iu" if ci else "u")))
    w("});")
    w("")

    leftover = sorted(set(members) - handled - {"re", "Dict", "Tuple", "annotations"})
    if leftover:
        raise SystemExit("knowledge.py 出现未处理的导出项，请扩展导出脚本: %s" % leftover)

    # 6. 配置文件
    templates = json.loads((ROOT / "config" / "templates.json").read_text(encoding="utf-8"))
    buckets = json.loads((ROOT / "config" / "buckets.json").read_text(encoding="utf-8"))
    w("// config/templates.json 的 templates 数组（含 id、name、summary、buckets）")
    w("export const TEMPLATES = %s;" % json.dumps(templates["templates"], ensure_ascii=False, indent=2))
    w("")
    w("// config/buckets.json")
    w("export const DEFAULT_BUCKETS = %s;" % json.dumps(buckets, ensure_ascii=False, indent=2))
    w("")
    return "\n".join(lines)


def main() -> None:
    text = build()
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    # Python 3.9 的 write_text 不支持 newline 参数，用二进制写入固定 LF 换行
    OUT_PATH.write_bytes(text.replace("\r\n", "\n").encode("utf-8"))
    print("已生成 %s（%d 字节）" % (OUT_PATH, len(text.encode("utf-8"))))


if __name__ == "__main__":
    main()
