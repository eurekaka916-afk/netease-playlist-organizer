# 网易云歌单整理器：无状态中转服务（relay）

手机在线版（`web/`）的配套后端。浏览器页面不能直接跨域访问网易云，也不能自己做 weapi 加密，所以由这个中转服务代为转发。

- 无状态：不落盘，不记录 Cookie、MUSIC_U、验证码，也不保存任何用户数据。
- 只开放下文列出的接口，固定上游主机 `music.163.com`，不是开放代理。
- 零运行时依赖（二维码库 `qrcode-generator` 已随代码放在 `vendor/`，MIT 协议，许可证声明保留在文件头）。
- 同一份核心代码（`src/`）可运行在 Node 18+、Cloudflare Workers、腾讯云开发云函数。
- 版本：2.3.0。接口契约见 [docs/mobile-architecture.md](../docs/mobile-architecture.md)。

## 接口一览

统一返回 `{"ok": true, "data": ...}` 或 `{"ok": false, "error": {"code", "message"}}`，`message` 为面向用户的中文说明。

| 方法与路径 | 登录 | 说明 |
|---|---|---|
| `GET /v1/ping` | 否 | 健康检查，返回 `service`、`version`、`time` |
| `GET /v1/playlist?id=` | 可选 | 读取歌单全部歌曲；带 `X-NE-Cookie` 可读私密歌单 |
| `GET /v1/wiki?ids=1,2,3` | 否 | 官方音乐百科，最多 20 首，失败的 ID 返回 `null`，结果共享缓存 |
| `POST /v1/auth/qr/create` | 否 | 获取扫码登录二维码（内联 SVG） |
| `GET /v1/auth/qr/check?unikey=` | 否 | 轮询扫码状态 800/801/802/803/8821 |
| `POST /v1/auth/cookie` | 否 | 粘贴 MUSIC_U 或完整 Cookie 登录 `{raw}` |
| `GET /v1/me` | 是 | 当前账号 |
| `GET /v1/me/playlists?include_subscribed=0` | 是 | 我的歌单（分页拉全） |
| `GET /v1/playlist/tracks?id=` | 是 | 歌单现有曲目 ID，用于客户端做差量 |
| `POST /v1/playlist/create` | 是 | 新建歌单 `{name, privacy}`，默认隐私歌单 |
| `POST /v1/playlist/add` | 是 | 单批加歌 `{pid, track_ids}`，最多 50 首 |
| `POST /v1/playlist/remove` | 是 | 单批删歌 `{pid, track_ids}`，最多 50 首 |

登录凭证放在请求头 `X-NE-Cookie`（`名=值; 名=值` 字符串，由登录接口返回，客户端原样保存）。

### 状态码

200 成功；400 参数错误；401 未登录或登录失效；403 被保护的操作（`PROTECTED_PLAYLIST`）或来源不在白名单（`ORIGIN_NOT_ALLOWED`）或需要额外验证（`NEED_VERIFY`）；404 接口或歌单不存在；405 方法不对；413 请求体超过 64KB；429 限流（带 `Retry-After`）；502 网易云异常；504 网易云超时。

### 写接口保护

`add` / `remove` 会先确认目标歌单属于当前登录用户，且 `specialType` 不是 5（「我喜欢的音乐」），否则返回 403 `PROTECTED_PLAYLIST`。校验结果按登录凭证的 SHA-256 前缀做内存短时缓存（默认 120 秒），多批写入只拉一次歌单列表；新建的歌单会立即登记。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `ALLOW_ORIGINS` | `http://localhost:*,http://127.0.0.1:*` | 允许访问中转的前端来源，逗号分隔。支持 `https://app.example.com`（精确）、`http://localhost:*`（端口通配）、`*.example.com`（子域通配，不含根域名）、`*`（全放行，仅调试用）。带 `Origin` 但不在白名单的请求直接 403 |
| `RATE_LIMIT_READ` | 90 | 读接口每分钟额度（每 IP），桶容量为额度的一半 |
| `RATE_LIMIT_WIKI` | 120 | 百科接口每分钟额度 |
| `RATE_LIMIT_WRITE` | 90 | 写接口每分钟额度 |
| `RATE_LIMIT_LOGIN` | 12 | 登录接口每分钟额度 |
| `WIKI_TTL_DAYS` | 30 | 百科成功结果的缓存天数；`empty:true` 的结果固定缓存 3 天（不超过该值） |
| `OWNER_CACHE_TTL_SECONDS` | 120 | 写保护校验结果的缓存秒数 |
| `UPSTREAM_TIMEOUT_MS` | 15000 | 访问网易云的单次超时 |
| `BASE_PATH` | 空 | 部署在路径前缀下时设置，例如网关前缀 `/release` |
| `LOG_LEVEL` | `info` | `info` 记请求摘要与错误，`error` 只记错误，`silent` 不输出 |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | 仅 Node 适配器。要对外提供服务时才显式设置 `HOST=0.0.0.0` |
| `TRUST_PROXY` | 空 | 仅 Node 适配器。设为 `1` 时用 `X-Forwarded-For` 识别客户端 IP，必须位于可信反向代理之后才能开启 |
| `CACHE_MAX_ENTRIES` | 20000 | 仅 Node 适配器。内存缓存条数上限 |

## 本地运行

需要 Node 18 或更高版本，无需 `npm install`。

```bash
cd relay
npm start                 # 监听 http://127.0.0.1:8787
# 前端在别的端口调试时：
ALLOW_ORIGINS="http://localhost:*" PORT=8790 npm start
```

Windows PowerShell：`$env:PORT=8790; npm start`。验证：浏览器打开 `http://127.0.0.1:8787/v1/ping`。

## 部署

### Cloudflare Workers

1. 安装 wrangler 并登录：`npm i -g wrangler && wrangler login`。
2. 修改 `wrangler.toml` 里的 `ALLOW_ORIGINS` 为你的前端域名。
3. 在 `relay/` 目录执行 `wrangler deploy`。
4. 建议绑定自定义域名：Cache API 在 `workers.dev` 域名下通常不生效（以 Cloudflare 官方文档为准），不生效时百科缓存只剩单实例内存缓存，功能不受影响但会多访问网易云。

（本仓库只提供配置，没有执行过真实部署。）

### 自部署（Node）

任意能运行 Node 18+ 的机器或容器：`HOST=0.0.0.0 PORT=8787 ALLOW_ORIGINS=https://你的前端域名 npm start`。建议放在 Nginx / Caddy 之后提供 HTTPS，并设置 `TRUST_PROXY=1`。可用 pm2 或 systemd 守护。内存缓存重启即清空，属正常行为。

### 腾讯云开发 / 云函数（未在真实平台验证）

1. 新建 Node.js 18 及以上的云函数，上传 `relay/` 整个目录（含 `adapters/`、`src/`、`vendor/`、`package.json`，无需 `node_modules`）。
2. 执行方法填 `adapters/cloudbase.js` 的 `main_handler`（部分环境为 `main`，两者都已导出）。
3. 绑定 API 网关触发器，开启「集成请求」；如网关带路径前缀（如 `/release`），设置环境变量 `BASE_PATH=/release`。
4. 在函数环境变量里配置 `ALLOW_ORIGINS` 等。
5. 事件字段名按腾讯云 API 网关集成请求格式编写，已用模拟事件做过单元测试，真实平台字段以官方文档为准。

## 隐私说明

- 登录凭证只经过中转：手机浏览器把它放在 `X-NE-Cookie` 请求头里，中转转发给网易云，之后立即丢弃。
- 中转不使用数据库或文件，不落盘；日志只记录「方法、路径、状态码、耗时」，不含查询串、请求头与请求体；所有日志与错误输出再经过一道脱敏（Cookie、MUSIC_U、长令牌、验证码、手机号，手机号最多显示为 `138****0000`）。
- 唯一共享缓存的是百科数据（按歌曲 ID，与用户无关）。写保护的校验缓存只在内存里，键是凭证哈希，不含明文。
- 代码很短，欢迎自行审阅；不放心可以自己部署一份（见上）。

## 已知限制

- 免费平台额度有限（Workers 免费版每天 10 万次请求，且每次请求的子请求数上限为 50、CPU 时间也有上限）。读取歌单需要 1 + 每 300 首 1 次子请求，所以免费版最多约能一次读取 14000 首；百科每次最多 20 个子请求，在上限内。更大的歌单请改用付费计划或自部署。
- 边缘环境 CPU 时间很紧：加密已改为固定 secKey 并预算 RSA，每次请求只做 AES（WebCrypto），不做大数运算。
- 网易云风控：大量请求、境外机房出口、短时间重复登录都可能触发 `8821` 或 HTTP 460；网页端只提供扫码登录；短信登录对第三方最容易被拦，已移除。
- 限流是每个实例各自的内存令牌桶，多实例或无服务器环境下只能做粗粒度保护。
- 百科缓存在 Node 与云函数里是内存缓存，冷启动后清空。
- 不提供歌词、搜索、播放等接口。

## 测试

```bash
cd relay
npm test
```

使用 `node --test`，不依赖外部包。覆盖：全部路由的成功与失败、参数校验、CORS 预检与白名单、限流、体积限制、缓存命中不再请求上游、百科部分失败返回 `null`、红心歌单写保护 403、日志无 Cookie；三个适配器；weapi 对拍；二维码校验。

- weapi 与二维码对拍需要仓库根目录 `.venv` 里的 Python（用桌面版 `app/providers/netease.py` 作为参照）；找不到时对应用例自动跳过，可用环境变量 `NPO_PYTHON` 指定解释器。
- 二维码「真实解码」还需要 `opencv-python-headless`，不属于仓库依赖：`pip install --target <目录> opencv-python-headless`，再设置 `NPO_PYDEPS=<目录>`；未设置时只校验尺寸与版本一致，并在输出中提示。

## 需要真机验证（自动化测试无法覆盖）

以下涉及真实账号或会对真人产生影响，没有在联调中调用，只用假上游做过单元测试：

1. 扫码登录的 803 成功分支（真实手机扫码后 Cookie 的合并与账号读取）。
2. Cookie 登录成功路径（需要真实 MUSIC_U，手机页面已不使用）。
3. `me`、`me/playlists`、`playlist/tracks`、`create`、`add`、`remove` 对真实账号的行为，特别是红心歌单保护与「新建后立刻写入」。
4. Cloudflare Workers 真实部署（请求头 `Origin`/`Referer`/`Cookie` 能否被平台原样发出、Cache API 是否生效）。
5. 腾讯云开发云函数的事件格式与路径前缀。
