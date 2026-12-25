# 歌单整理器：无状态多平台中转服务（relay）

手机在线版（`web/`）的配套后端，支持网易云音乐（`netease`）、QQ 音乐（`qq`）与酷狗音乐（`kugou`）。浏览器页面不能直接跨域访问各音乐平台上游，也不能在前端安全完成协议签名与加密，因此由本中转服务代为转发。

- 无状态：不落盘，不记录 Cookie、`MUSIC_U`、`qm_keyst`、`token`、验证码，也不保存任何用户数据。
- 只开放下文列出的接口，固定各音乐平台官方上游域名与封闭短链解析白名单，不是开放代理。
- 零运行时依赖（二维码库 `qrcode-generator` 已随代码放在 `vendor/`，MIT 协议；MD5、SHA-1、`zzcSign` 与 RSA 均为纯 JS 实现）。
- 同一份核心代码（`src/`）可运行在 Node 18+、Cloudflare Workers、腾讯云开发云函数。
- 版本：2.4.0。接口契约见 [docs/mobile-architecture.md](../docs/mobile-architecture.md)。

## 平台选择与鉴权请求头

所有业务接口均按以下优先级确定目标平台（省略时默认 `netease`，100% 向后兼容）：

1. 查询参数：`?platform=netease|qq|kugou`
2. JSON 请求体字段：`{"platform": "netease" | "qq" | "kugou"}`
3. 请求头：`X-Platform: netease | qq | kugou`

登录凭证通过请求头 `X-Auth-Cookie`（或兼容旧版 `X-NE-Cookie`）传递：

- `netease`：需包含 `MUSIC_U`
- `qq`：需包含 `uin`（或 `p_uin` / `wxuin` / `qqmusic_uin`）与 `qm_keyst`（或 `qqmusic_key`）
- `kugou`：需包含 `userid`（或 `KugooID`）与 `token`（或 `t`）

## 接口一览

统一返回 `{"ok": true, "data": ...}` 或 `{"ok": false, "error": {"code", "message"}}`，`message` 为面向用户的中文说明。

| 方法与路径 | 登录 | 说明 |
|---|---|---|
| `GET /v1/ping` | 否 | 健康检查，返回 `service`、`version`、`time`、`platforms` |
| `GET /v1/playlist?id=&platform=` | 可选 | 读取歌单全部歌曲；带登录凭证可读私密歌单 |
| `GET /v1/wiki?ids=1,2,3` | 否 | 网易云官方音乐百科，最多 20 首；QQ 与酷狗曲目在歌单读取中直接返回 `native_wiki` |
| `GET /v1/resolve?url=` | 否 | 安全解析三平台分享链接或短链（封闭白名单 + 最多 4 跳手动重定向防 SSRF），返回 `{platform, id, resolved_url}` |
| `GET /v1/search?platform=&title=&artist=` | 否 | 按歌名、歌手与可选 `album` 在目标平台搜索并评分匹配单曲，返回 `{matched, track}` |
| `POST /v1/auth/qr/create` | 否 | 获取扫码登录二维码（网易云返回内联 SVG；QQ 支持 `qr_type: "qq" \| "wx"` Base64 图片；酷狗返回 Base64 图片） |
| `GET /v1/auth/qr/check?unikey=&platform=` | 否 | 轮询扫码状态，统一映射为 `800`（过期）/ `801`（待扫）/ `802`（待确认）/ `803`（成功并返回 `cookie` 与 `account`） |
| `POST /v1/auth/cookie` | 否 | 粘贴对应平台 Cookie 验证登录 `{raw, platform}` |
| `GET /v1/me` | 是 | 当前登录账号信息 |
| `GET /v1/me/playlists?include_subscribed=0` | 是 | 我的歌单列表（完整分页拉取，自动标注红心/默认收藏歌单） |
| `GET /v1/playlist/tracks?id=` | 是 | 歌单现有曲目 ID 列表，用于客户端做差量同步 |
| `POST /v1/playlist/create` | 是 | 新建歌单 `{name, privacy}`，默认隐私歌单 |
| `POST /v1/playlist/add` | 是 | 单批加歌 `{pid, track_ids, tracks_meta}`，最多 50 首 |
| `POST /v1/playlist/remove` | 是 | 单批删歌 `{pid, track_ids, tracks_meta}`，最多 50 首 |

### 状态码

200 成功；400 参数错误（含 `BAD_PLATFORM`、`HOST_NOT_ALLOWED`、`TOO_MANY_REDIRECTS`）；401 未登录或登录失效；403 被保护的操作（`PROTECTED_PLAYLIST`）或来源不在白名单（`ORIGIN_NOT_ALLOWED`）或需要额外验证（`NEED_VERIFY`）；404 接口或歌单不存在；405 方法不对；413 请求体超过 64KB；429 限流（带 `Retry-After`）；502 上游平台异常；504 上游平台超时。

### 多平台写接口保护

`add` / `remove` 按 `${platform}:${credentialHash}` 隔离缓存并校验歌单归属与保护属性，非当前账号自建歌单或红心/默认收藏歌单（网易云 `specialType === 5`、QQ 音乐 `dirid === 201`「我喜欢」、酷狗 `listid` 为 `1`/`2` 或「我喜欢」/「默认收藏」）一律返回 403 `PROTECTED_PLAYLIST`。新建歌单成功后立即登记至内存缓存。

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
| `UPSTREAM_TIMEOUT_MS` | 15000 | 访问上游平台的单次超时 |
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
4. 建议绑定自定义域名：Cache API 在 `workers.dev` 域名下通常不生效（以 Cloudflare 官方文档为准），不生效时百科缓存只剩单实例内存缓存，功能不受影响。

### 自部署（Node）

任意能运行 Node 18+ 的机器或容器：`HOST=0.0.0.0 PORT=8787 ALLOW_ORIGINS=https://你的前端域名 npm start`。建议放在 Nginx / Caddy 之后提供 HTTPS，并设置 `TRUST_PROXY=1`。可用 pm2 或 systemd 守护。内存缓存重启即清空，属正常行为。

### 腾讯云开发 / 云函数

1. 新建 Node.js 18 及以上的云函数，上传 `relay/` 整个目录（含 `adapters/`、`src/`、`vendor/`、`package.json`，无需 `node_modules`）。
2. 执行方法填 `adapters/cloudbase.js` 的 `main_handler`（部分环境为 `main`，两者都已导出）。
3. 绑定 API 网关触发器，开启「集成请求」；如网关带路径前缀（如 `/release`），设置环境变量 `BASE_PATH=/release`。
4. 在函数环境变量里配置 `ALLOW_ORIGINS` 等。

## 隐私说明

- 登录凭证只经过中转：客户端将其放在 `X-Auth-Cookie` 或 `X-NE-Cookie` 请求头里，中转转发给对应音乐平台后立即丢弃。
- 中转不使用数据库或文件，不落盘；日志只记录「方法、路径、状态码、耗时」，不含查询串、请求头与请求体；所有日志与错误输出再经过统一脱敏（`MUSIC_U`、`qm_keyst`、`qqmusic_key`、`p_skey`、`pt4_token`、`token`、`Kugoo`、长令牌、验证码、手机号）。
- 唯一共享缓存的是公开百科数据（按歌曲 ID，与用户无关）。写保护的校验缓存只在内存里，键是平台前缀加凭证哈希，不含明文。

## 测试

```bash
cd relay
npm test
```

使用 `node --test`，不依赖外部包。覆盖三平台登录、歌单读取、新建与增删曲目、红心与默认收藏歌单写保护、`/v1/resolve` 短链解析与 SSRF 阻断、`/v1/search` 跨平台搜歌、纯 JS MD5/SHA-1/签名/RSA 对拍、日志脱敏以及三个运行时适配器。
