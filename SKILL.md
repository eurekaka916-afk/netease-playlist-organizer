---
name: netease-playlist-organizer
description: >-
  Analyze, merge, deduplicate, classify, and organize one or multiple playlists across
  NetEase Cloud Music, QQ Music, and Kugou Music (including "Liked Songs / 我喜欢的音乐 /
  我喜欢 / 默认收藏" and self-created playlists) by language, mood, genre, and scene,
  with switchable classification templates, custom buckets, unavailable/VIP track health
  checks, a browser extension for multi-platform cookie login, and safe cross-platform
  incremental syncing or plain-text export.
---

# 多平台音乐歌单自动整理 Skill（网易云 / QQ 音乐 / 酷狗音乐）

用于分析和整理网易云音乐、QQ 音乐、酷狗音乐歌单（支持三平台“我喜欢的音乐 / 我喜欢 / 默认收藏”及任意多个自建歌单的单平台独立整理、跨平台合并去重与歌单体检）。内置 5 套预设分类模板并支持自由增删自定义大类与指定默认归类（兜底），同时提供本地桌面控制台与手机在线网页版（`web/` + `relay/`），按语种、情绪、曲风、官方二级细分曲风、场景自由组合筛选，再安全写回目标平台歌单（跨平台曲目自动搜歌匹配，并提供纯文本导入兜底）。

## 适用场景

- 分析单个或多个歌单里主要是什么类型的歌（语种、曲风、年代、常听歌手、沉底老歌、变灰与 VIP 歌曲统计）。
- 把分散在红心歌单和多个自建歌单里的歌合并去重，拆成几个干净的隐私歌单，不把个人主页弄花哨。
- 根据听歌偏好切换 5 套精细分类模板（华语均衡 5 分法、氛围与流派 8 分法、欧美节奏细分、二次元与游戏原声、纯情绪场景 6 分法），或自定义增删大类及匹配规则。
- 临时按组合找歌听（例如深夜暗黑氛围、适合开车、工作学习、韩语轻快日常、粤语伤感、沉底民谣），直接建歌单或刷进“随心听”。

## 执行步骤

> 路径提示：执行下方命令前，请先切换到本 `SKILL.md` 所在的目录（不要在用户当前工作目录直接运行相对路径）。

### 1. 准备运行环境

在 Skill 根目录检查 `.venv` 及其核心依赖；若不存在或依赖不完整，则初始化并安装 [requirements.txt](./requirements.txt)（若官方 PyPI 超时，可加 `-i https://pypi.tuna.tsinghua.edu.cn/simple`）：

```bash
# Windows (PowerShell)
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt

# macOS / Linux
python3 -m venv .venv
./.venv/bin/python -m pip install -r requirements.txt
```

### 2. 拉取并分析单个或多个歌单（支持跨平台混传）

获取用户的网易云、QQ 音乐或酷狗歌单分享链接（支持 `music.163.com`、`163cn.tv`、`y.qq.com`、`c6.y.qq.com`、`kugou.com`、`t1.kugou.com` 短链或带前缀 ID `qq:<id>` / `kugou:<id>`，可一次混合传入多个平台链接合并去重），使用 `.venv` 内的 Python 运行 [analyze_playlist.py](./scripts/analyze_playlist.py)：

```bash
# Windows (PowerShell)
.\.venv\Scripts\python.exe scripts/analyze_playlist.py "https://music.163.com/playlist?id=<ID_1>" "https://y.qq.com/n/ryqq/playlist/<ID_2>" "https://t1.kugou.com/<SHORT>"

# macOS / Linux
./.venv/bin/python scripts/analyze_playlist.py "https://music.163.com/playlist?id=<ID_1>" "https://y.qq.com/n/ryqq/playlist/<ID_2>" "https://t1.kugou.com/<SHORT>"
```

脚本会拉取全部曲目元数据与播放权限（识别变灰/VIP 曲目）、自动合并去重、对港乐及双语曲目补齐歌词特征、基于 350+ 歌手画像与版本特征完成精细四维标注（11 曲风、6 情绪、8 场景），并输出统计结果与 `recommended_template` 智能模板建议。根据真实数据向用户汇报歌单构成；如果用户的欧美/说唱/电音/二次元占比高，应主动建议切换到「氛围与流派 8 分法」等更适配的模板，或通过 `POST /api/config/buckets` 为用户量身定制分类方案，避免把上千首外语歌全堆在默认欧美大类里。

如果用户的歌单设为私密导致未登录时拉取为空，直接跳到第 3 步启动本地页面，让用户先在页面右上角登录（或用配套浏览器插件 `extension/` 一键传登录态），再通过「选择 / 合并歌单」勾选全账号自建歌单导入。

### 3. 后台启动本地网页控制台

作为 Agent 启动 [run.py](./run.py) 时，请务必**以守护/后台进程方式启动并加上 `--no-browser`**，避免阻塞当前终端交互（默认监听 `127.0.0.1:8765`，被占用会自动顺延）：

```bash
# Windows (PowerShell，建议通过后台任务启动)
.\.venv\Scripts\python.exe run.py --port 8765 --no-browser

# macOS / Linux（建议后台运行）
./.venv/bin/python run.py --port 8765 --no-browser &
```

启动后请求 `GET http://127.0.0.1:8765/api/ping` 或 `/api/overview`（或实际顺延后的端口）确认服务已就绪，再将地址提供给用户。用户在浏览器打开页面后可以：
- 登录网易云（扫码、`extension/` 浏览器插件一键同步，或粘贴 `MUSIC_U` Cookie）。
- 一键勾选全账号多个歌单或粘贴多个链接合并去重，查看重复/变灰/VIP 歌单体检结果。
- 免登录、免 API Key 一键补全网易云官方音乐百科（曲风、情绪/场景标签、BPM 与影视动漫关联，持久化缓存至本地 `data/wiki_cache.json`），大幅提升单曲分类准确度；需要更深度精分时还可按批免 Key 导出给网页版 AI 或当前 Agent 续批处理。
- 一键切换 5 套预设分类模板（系统也会按歌单画像给出推荐模板），或在设置中自由增删大类、编辑匹配规则并即时重算。
- 通过语种、情绪、曲风、场景多选与排除筛选面板组合找歌，批量微调并锁定单曲或按歌手整批修正。
- 预览移动对齐 / 复制增量模式下的歌单级曲目 Diff 与同歌手打散洗牌排序后再同步；一键导出变灰无版权歌曲为独立的「灰歌待复活」歌单；查看听歌画像大盘、抽取「沉底考古」盲盒或维护自定义智能歌单。

### 4. Agent 进阶协同脚本（免 API Key 精分 / AI DJ / 无头维护）

- **本地 Agent 免 API Key 全自动精分**（在 Antigravity / Codex / Claude Code 等本地 Agent 中运行时，用户只要说“帮我精分歌单”，Agent 应直接用自身模型循环调用以下脚本全自动完成，无需让用户配置 API Key 或手动复制粘贴 JSON）：
  ```bash
  # 1) 查看当前百科覆盖率与待精分进度：
  ./.venv/bin/python scripts/agent_classify.py status
  # 2) （可选，推荐）先补全网易云官方音乐百科，自动大幅提升规则准确度并为精分提供官方曲风/情绪/BPM 参考：
  ./.venv/bin/python scripts/agent_classify.py wiki
  # 3) 循环导出 -> 由 Agent 自身模型判断 -> 回写（每次 apply 后 unrefined 自动续批下一批，直到 unrefined_count == 0）：
  ./.venv/bin/python scripts/agent_classify.py export --scope unrefined --limit 80
  ./.venv/bin/python scripts/agent_classify.py apply -i /path/to/refined.json
  ```
- **自然语言 AI DJ 选曲与推送**（支持多选/排除/屏蔽灰歌/智能打散并直推「随心听」）：
  ```bash
  ./.venv/bin/python scripts/dj_push.py --languages 粤语,国语 --moods 慵懒放松,暗黑氛围 --tags 深夜氛围 --exclude-grey --limit 25 --push
  ```
- **无头自动维护**（适合配合定时任务定期同步分类、智能歌单、考古与灰歌待复活）：
  ```bash
  ./.venv/bin/python scripts/auto_sync.py --sync-buckets --mode copy --sort shuffle --sync-smart --archaeology 30 --sync-grey
  ```

### 5. 手机在线版（可选独立部署）

仓库同时内置零构建依赖的手机版 PWA 前端（`web/`）与无状态转发服务（`relay/`，支持本地 Node、腾讯云 SCF Web 函数或 Cloudflare Workers 部署）：
- 支持手机扫码登录、单歌单独立切换与多歌单合并去重、5 套预设模板与点选式自定义分类规则（含显式默认兜底标注）、滑歌自动折叠头部、官方二级细分曲风筛选、听歌画像、灰歌待复活体检与沉底老歌考古。
- 本地预览可分别在 `relay/` 运行 `node adapters/node-server.js`、在仓库根目录运行 `node web/dev/serve.mjs --port 8790`。

## 注意事项

1. 不要修改或删除用户原本的“我喜欢的音乐”（`specialType == 5`）。
2. 登录凭证仅保存在本地 `data/session.json`，可选的 LLM API Key 仅保存在 `data/llm_config.json`，官方音乐百科缓存保存在 `data/wiki_cache.json`，运行时分类配置保存在 `data/buckets_config.json`，合并工作区保存在 `data/workspace.json`（不修改 Git 跟踪的 `config/buckets.json` 与 `config/templates.json`）。
3. 网易云请求默认不走系统代理（免疫 SOCKS5 代理报错与海外节点风控）；如需显式走环境代理，可设置环境变量 `NETEASE_USE_ENV_PROXY=1`。

更多架构、免环境打包和扩展说明见 [architecture.md](./references/architecture.md)。
