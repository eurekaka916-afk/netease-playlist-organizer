# 音乐歌单自动整理工具（网易云 / QQ 音乐 / 酷狗音乐）

<p>
  <a href="https://linux.do" alt="LINUX DO">
    <img src="https://img.shields.io/badge/LINUX-DO-FFB003.svg?logo=data:image/svg%2bxml;base64,DQo8c3ZnIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjEwMCIgaGVpZ2h0PSIxMDAiPjxwYXRoIGQ9Ik00Ni44Mi0uMDU1aDYuMjVxMjMuOTY5IDIuMDYyIDM4IDIxLjQyNmM1LjI1OCA3LjY3NiA4LjIxNSAxNi4xNTYgOC44NzUgMjUuNDV2Ni4yNXEtMi4wNjQgMjMuOTY4LTIxLjQzIDM4LTExLjUxMiA3Ljg4NS0yNS40NDUgOC44NzRoLTYuMjVxLTIzLjk3LTIuMDY0LTM4LjAwNC0yMS40M1EuOTcxIDY3LjA1Ni0uMDU0IDUzLjE4di02LjQ3M0MxLjM2MiAzMC43ODEgOC41MDMgMTguMTQ4IDIxLjM3IDguODE3IDI5LjA0NyAzLjU2MiAzNy41MjcuNjA0IDQ2LjgyMS0uMDU2IiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZWNlY2VjO2ZpbGwtb3BhY2l0eToxIi8+PHBhdGggZD0iTTQ3LjI2NiAyLjk1N3EyMi41My0uNjUgMzcuNzc3IDE1LjczOGE0OS43IDQ5LjcgMCAwIDEgNi44NjcgMTAuMTU3cS00MS45NjQuMjIyLTgzLjkzIDAgOS43NS0xOC42MTYgMzAuMDI0LTI0LjM4N2E2MSA2MSAwIDAgMSA5LjI2Mi0xLjUwOCIgc3R5bGU9InN0cm9rZTpub25lO2ZpbGwtcnVsZTpldmVub2RkO2ZpbGw6IzE5MTkxOTtmaWxsLW9wYWNpdHk6MSIvPjxwYXRoIGQ9Ik03Ljk4IDcwLjkyNmMyNy45NzctLjAzNSA1NS45NTQgMCA4My45My4xMTNRODMuNDI2IDg3LjQ3MyA2Ni4xMyA5NC4wODZxLTE4LjgxIDYuNTQ0LTM2LjgzMi0xLjg5OC0xNC4yMDMtNy4wOS0yMS4zMTctMjEuMjYyIiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZjlhZjAwO2ZpbGwtb3BhY2l0eToxIi8+PC9zdmc+" alt="LINUX DO" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-ec4141.svg" alt="MIT License" />
  </a>
</p>

做这个小工具的契机很简单：我平时听歌习惯随手点个红心/喜欢，但从来不会去手动整理，而且换过几个听歌软件之后，歌还分散在不同的 App 里。时间一长，“我喜欢的音乐 / 我喜欢”和其他几个大歌单里攒了一两千首歌，什么语种、什么风格全混在一起。想按当时的情绪或场景找歌听特别麻烦，而且很多早期收藏的好歌慢慢就沉底放不到了。

所以做了这个多平台歌单整理工具，现已同时支持**网易云音乐、QQ 音乐、酷狗音乐**：既有打开即用的手机在线网页版和电脑本地版，也可以当成 Agent Skill 装进自己的 AI 工具里。

## 主要功能

- **网易云 / QQ 音乐 / 酷狗三平台独立整理与跨平台合并去重**
  不局限在单一平台，也不局限在“我喜欢”。支持分别扫码登录网易云、QQ 音乐（支持手机 QQ 扫码与微信扫码）、酷狗音乐，既可以单独整理某个平台的歌单，也可以把三个平台里的多个歌单一次性勾选或混贴分享链接（含 `163cn.tv`、`c6.y.qq.com`、`t1.kugou.com` 短链）合到一起整理。合并时会自动识别跨平台同名同歌手曲目去重（同时保留 Live / Remix 等不同版本），并在写回任意目标平台时自动搜歌匹配该平台曲库；所有导出和同步页面也都备有“一键复制纯歌名文本（去 App 内文字导入）”兜底。

- **5 套精细分类模板 + 自由增删自定义大类 + 画像智能推荐**
  内置 350+ 中外高频歌手多维画像与单曲版本/歌词特征识别，把曲风细拆为 11 类（说唱与 Hip-Hop、R&B 与灵魂、电音与 EDM、摇滚与乐队、舞曲与 K-Pop、爵士与轻电子、民谣与独立、乡村与蓝调、古风与国风、纯音乐与器乐、流行），情绪细分为 6 档（暗黑氛围、燃向动感、轻快日常、慵懒放松、深情伤感、温暖抒情），并提供 5 套可直接切换的模板：
  1. **华语均衡 5 分法（默认）**：华语抒情、民谣文艺、粤语经典、律动与乐队、欧美与外语
  2. **氛围与流派 8 分法**：直接按「说唱节奏、电音高能、暗黑氛围、开车律动、轻快日常、深情伤感、沉底重温、慵懒工作」精细拆歌，特别适合欧美曲库或流派跨度大的歌单
  3. **欧美与节奏细分版**：把说唱 Hip-Hop、电音 EDM、暗黑 R&B、摇滚乐队、欧美流行原声和华语日韩清楚拆开
  4. **二次元与游戏原声版**：单独拎出二次元与日音、游戏原声与纯音乐、K-Pop 与电音高燃
  5. **纯情绪场景 6 分法**：完全打破语种界限，按 6 种氛围直接分歌

  导入歌单后会自动分析语种和流派占比，如果发现你的歌单以欧美/电音/说唱或二次元为主，会在页面顶部提示一键切到最适配的模板，避免几千首歌全堆在一个大类里。你也可以在设置里自由增删、改名大类和规则，切完立刻重算。新建同步的歌单默认设为**隐私歌单**，只有自己在手机端看得到，不会把主页弄得很花哨。

- **按语种、情绪、曲风、场景自由组合筛选**
  每首歌同时标有语种（国语、粤语、闽南语、英语、韩语、日语等）、6 档情绪、11 类曲风和场景标签（深夜氛围、适合开车、工作学习、运动健身、二次元/游戏、影视 OST、沉底老歌等）。
  比如今天想听**深夜暗黑氛围**、**强节奏适合开车**、**韩语轻快日常**，或者把早年收藏的**沉底民谣**翻出来听，在页面里直接点选组合就能筛出来。

- **细分到二级曲风**
  接了网易云官方音乐百科，能拿到每首歌的官方二级曲风（比如华语流行、中文说唱、旋律说唱、日系摇滚、动漫原声），可以单独筛选、多选和排除。官方没收录的歌归在“未细分”，页面会直接告诉你细分了多少首。

- **听歌画像、歌单体检与沉底考古**
  自动汇总发行年代分布、语种 × 情绪矩阵、5 阶段收藏口味变迁和常听歌手榜单；体检功能可以把变灰无版权的歌单独收进「灰歌待复活」隐私歌单，并识别同一歌手的同曲多版本重复；沉底考古盲盒能从最早收藏的后 30%–70% 老歌里随机打捞好歌，一键刷进「每日考古」重温。

- **筛出来的歌可以直接建歌单，或者刷进随心听**
  筛选出某一组歌后，可以按当前组合直接新建一个独立歌单；如果不想歌单越建越多，也可以点“刷新「随心听」”，反复覆写同一个隐私歌单，手机端随时切着听。

- **浏览器插件三平台一键免扫码登录**
  手动按 F12 找 Cookie 太麻烦。仓库配了一个极简 Chrome / Edge 扩展（`extension/`）：只要你在浏览器里登录过网页版网易云（`music.163.com`）、QQ 音乐（`y.qq.com`）或酷狗音乐（`kugou.com`），点一下扩展图标就能自动识别并把已登录平台的登录态同步给本地整理工具。

- **双语/粤语识别与手动微调**
  针对港乐双语歌手（像陈奕迅、张学友、王菲这类国粤都唱的），会自动补拉歌词结合填词人信息做区分，不配外部大模型 API 也能直接分。也预留了 DeepSeek / OpenAI 兼容接口，有需要可以自己填 Key 用大模型分类。
  觉得哪首歌分得不对，在网页里改一下就会锁定，后续刷新歌单或切模板不会覆盖你的修改。

- **不改原歌单，数据全在本地**
  原“我喜欢的音乐”不会被修改或删除。登录凭证和歌单数据只存在你自己电脑的 `data/` 目录下，同步前可以先看差异预览，增量去重写入。每个歌单也支持导出纯文本（`歌名 - 歌手`），方便导入其他听歌软件。

## 怎么用

### 方式一：免 Python 桌面单文件版（适合非开发者）

前往 GitHub Releases 下载对应系统的压缩包（Windows 为 `NeteasePlaylistOrganizer.exe`，macOS 为可执行文件，包里同时附带 `extension/` 浏览器插件目录）：

- 双击运行后会自动在浏览器打开 `http://127.0.0.1:8765`，数据保存在程序同级的 `data/` 目录下。
- 如果你想自己本地打包桌面版：
  ```bash
  pip install pyinstaller
  python scripts/build_desktop.py
  ```
  生成的可执行文件和配套插件会输出在 `dist/` 目录。

### 方式二：源码直接运行

需要 Python 3.9 及以上版本。

- **Windows**：下载后直接双击 `start.bat`，第一次运行会自动装好依赖并打开浏览器。
- **macOS / Linux**：
  ```bash
  chmod +x start.sh
  ./start.sh
  ```
- **手动运行**：
  ```bash
  python -m venv .venv
  # Windows: .\.venv\Scripts\python.exe -m pip install -r requirements.txt
  # macOS/Linux: ./.venv/bin/python -m pip install -r requirements.txt
  python run.py --port 8765
  ```

打开页面后：
1. 点右上角登录账号（支持网易云、QQ 音乐、酷狗音乐扫码，浏览器插件一键同步登录，或粘贴 Cookie）；
2. 点“选择 / 合并歌单”，勾选一个或多个平台下的歌单，或者直接混贴多个歌单链接合并去重；
3. 按需切换分类模板、增删自定义大类，或者用语种/情绪/曲风筛选微调；
4. 点同步选择目标平台写回（或一键复制纯文本去 App 内文字导入），回手机里就能直接听了。

### 配套浏览器插件怎么装（免 F12 一键登录）

1. 打开 Chrome（`chrome://extensions/`）或 Edge（`edge://extensions/`），打开右上角「开发者模式」；
2. 点击「加载已解压的扩展程序」，选择仓库里的 `extension/` 文件夹；
3. 在浏览器打开并登录 `https://music.163.com`、`https://y.qq.com` 或 `https://www.kugou.com`；
4. 确认本地整理工具已启动，点浏览器右上角插件图标，再点「一键同步登录到本地工具」即可。

### 方式三：作为 Agent Skill 使用

把这个仓库克隆到你的 Skills 目录（支持 Antigravity、Claude Code、Codex 等）：

```bash
git clone https://github.com/eurekaka916-afk/netease-playlist-organizer.git ~/.agents/skills/netease-playlist-organizer
```

装好后直接把你的网易云、QQ 音乐或酷狗歌单链接（支持一次混发多个）发给 AI，让它帮你分析歌单构成、跨平台合并去重或启动本地页面整理就行。

### 方式四：手机在线版（网页）

在线体验地址：https://eurekaka916-afk.github.io/netease-playlist-organizer/

手机浏览器直接打开就能用，不用装软件，也不用开电脑，可以添加到手机桌面。首页支持网易云、QQ 音乐（QQ / 微信扫码）、酷狗音乐三平台扫码登录，登录后能直接勾选单平台或多平台歌单合并整理（不登录也可以直接粘贴三平台公开歌单链接体验），支持切换 5 套分类模板、自定义分类与默认归类、按二级曲风胶囊筛选、查看听歌画像与歌单体检、抽沉底考古盲盒，并一键写回对应平台歌单或复制纯文本导入。

- 歌单和分类结果只存在你手机里。
- 读取歌曲和登录要经过一个只负责转发的“中转服务”，它不保存任何内容、不记录登录凭证。不放心的话可以自己部署一份，步骤在 [relay/README.md](./relay/README.md)，再到页面的「我的」里改中转地址。
- 页面代码在 `web/`，本地试用：先运行 `node relay/adapters/node-server.js` 启动中转，再运行 `node web/dev/serve.mjs --port 8790`，然后用浏览器打开 `http://127.0.0.1:8790`（需要 Node 18 及以上）。

## 常见问题

- **拉取歌单为空或同步报错**：程序默认不走系统代理，避开了大部分代理导致的报错和风控；如果你的网络必须走环境变量代理，可以设置 `NETEASE_USE_ENV_PROXY=1`。
- **我的红心 / 我喜欢歌单是私密的怎么办**：不用改公开，先扫码登录对应平台账号，再勾选自己的“我喜欢的音乐 / 我喜欢 / 默认收藏”就能直接读取整理；同时程序对三平台默认红心歌单均做了强制禁写保护，绝不会误改原收藏。
- **跨平台合并后的歌怎么同步到另一个平台**：比如把网易云和 QQ 音乐歌单合并整理后想写进 QQ 音乐，同步时选择目标平台为 QQ 音乐，工具会自动在目标平台搜索匹配同名同歌手曲目后再写入；遇到平台无版权的曲目，也可以点“复制纯歌名文本”用 App 内置的文字导入兜底。
- **8765 端口被占用**：程序会自动顺延换到下一个空闲端口（比如 8766）并打开浏览器，浏览器插件也会自动扫描 `8765-8775` 端口。

## 说明

桌面版的数据与账号凭证仅保留在本地，不上传任何第三方服务器；手机在线版的数据也只存在手机里，只有读取歌曲、登录和写入歌单时会经过上面说的中转服务转发。工具仅用于个人整理歌单，请勿频繁高频请求接口。

[MIT License](./LICENSE)
