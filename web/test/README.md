# 分类引擎对拍与测试说明

本目录验证 `web/js/` 的 JS 引擎与桌面版 Python 引擎结果一致。纯 Node 内置测试，不依赖 npm 包。

## 运行

```
cd web
npm test
```

等价于 `node --test test/regex.test.mjs test/unit.test.mjs test/parity.test.mjs`，需要 Node 18 及以上（开发环境为 Node 24）。

## 数据与期望值

| 文件 | 说明 |
|---|---|
| `fixtures/hot200.json` | 真实只读拉取的公开歌单 3778678（热歌榜 200 首）及其官方百科，由 `fetch_fixture.py` 生成 |
| `fixtures/edge.json` | 手写 60 首边缘用例：繁体歌手、纯数字歌名、英文艺名、Remix 与 Live 与 Slowed、纯音乐、粤语与闽南语、K-Pop、日语、法西语、英文单词紧邻汉字、百科为空与缺失、百科多语种、无二级曲风、originCoverType 为 2 等 |
| `fixtures/expected/*.json` | Python 期望值，`<夹具>.wiki.json` 为带百科，`<夹具>.nowiki.json` 为百科全部置 null |
| `fixtures/regex_corpus.json` | 每条正则的探针与 Python 命中结果（共 34 条正则、9022 条探针） |

夹具或 Python 引擎变化后，重新生成期望值（仓库根目录）：

```
.venv/Scripts/python.exe scripts/export_knowledge_js.py
.venv/Scripts/python.exe scripts/parity_dump.py --all
```

期望文件内记录夹具的 sha256，夹具变化而期望未更新时测试会直接失败并提示重跑。

`parity_dump.py` 不导入 `app/server.py`（避免创建数据目录等副作用），而是用 AST 精确抽取其中的 `normalize_filter_spec`、`matches_filters`、`_compute_facets_from_spec`、`sort_song_items`、`_build_enriched_songs`、`_recommend_template` 等函数，在隔离命名空间执行，因此对拍的就是 `server.py` 的真实源码。

## 对拍维度

对每份夹具、有百科与无百科两种输入各跑一次，每个维度一致率不得低于 99%，不一致条目逐条打印：

- 官方百科映射：语种、曲风、情绪、二级曲风
- 分类结果：语种、曲风、二级曲风、情绪、场景标签、置信度、来源、理由文案
- 大类：默认五桶（`config/buckets.json`）加 5 套模板，共 6 套
- 条目组装：以 Python 分类结果作输入，逐字段比较 `buildEnrichedSongs`
- 筛选：条件归一化、命中集合、facet 统计，分别在 Python 条目（纯筛选逻辑）与 JS 条目（端到端）上比较
- 排序：recent、dust、pop、year_asc、year_desc
- 模板推荐
- 切模板重分桶：按序号构造 locked、agent、`llm:`、unlocked、manual_draft、旧引擎版本、旧枚举别名、原桶不存在、缺失条目等输入，对 5 套目标方案逐条比较

## 正则等价性

Python 的 `\b` 对 Unicode 敏感（汉字、数字、下划线、重音字母都算词字符），JS 的 `\b` 只认 ASCII。`scripts/export_knowledge_js.py` 把每个 `\b` 翻译为等价断言，不使用 lookbehind：

- 词首 `\b` 译为消耗型前缀 `(?:^|[^\p{L}\p{N}_])`，仅用于判断「是否命中」，与 Python 等价（引擎内没有取匹配位置或计数的用法）
- 词尾 `\b` 译为 `(?![\p{L}\p{N}_])`
- 可选非词字符之后的 `\b`（`APT\.?\b`、`Creepin'?\b`）展开为两个分支
- `\d` 译为 `\p{Nd}`，统一使用 `u` 标志，`re.I` 对应 `i`
- 遇到无法证明等价的 `\b` 用法，导出脚本直接报错

`regex.test.mjs` 用语料证明一致：每条正则的每个词配 26 种上下文（前后紧邻汉字、数字、下划线、重音字母、标点、大小写等），共 9022 条探针，全部与 Python 一致。同时用「朴素 ASCII `\b`」作对照，证明测试能区分两种语义（对照组在 26 个关键用例中判错 10 个）。

## 已知差异

截至目前，对拍所有维度、两份夹具、两种百科输入均为 100% 一致，没有遗留的不一致条目。以下是语义上存在但未造成差异、需要使用者知道的点：

1. 时区：「怀旧金曲」「近年新歌」和年份按本机时区取年，与 Python `datetime.fromtimestamp` 行为相同。期望文件记录生成时的时区偏移，不一致时测试会打印警告；发布时间恰在年末年初的歌曲跨时区可能得到不同年份，这是桌面版本身的行为。
2. `\s`：Python 的 `\s` 含 `\x1c` 到 `\x1f`，JS 含 `\uFEFF`，仅在歌名里出现这些控制字符时才会有差异，实际数据中未出现。
3. `str.strip()` 与 `trim()` 的空白集合有同样的细微差别，影响同上。
4. 歌手打散的随机序列无法与 Python 的 Mersenne Twister 对齐，因此 `smartShuffle` 不做逐条对拍，改为单元测试验证：保留全部元素、同 seed 可复现、同歌手连续比例远低于纯随机。
5. 歌词语种识别（`detect_lyric_language`）未移植，手机端 `raw_lyric` 恒为空，对拍均按 `raw_lyric=""` 的路径执行。

## 单元测试

`unit.test.mjs`：`wikiSubgenres` 的各种输入、保护逻辑（locked、agent、`llm:`、unlocked、manual_draft）、`recommendTemplate` 各分支与优先级、`smartShuffle`、`computeFacets` 的未细分处理、`normalizeFilterSpec`、`buildEnrichedSongs`。
