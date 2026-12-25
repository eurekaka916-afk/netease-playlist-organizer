# 手机在线版架构与接口契约（v2.4.0 多平台版）

本文件是 `web/`（手机 PWA）、`relay/`（无状态中转）、分类引擎 JS 移植三个模块共同遵守的契约。

## 1. 总体结构

```
手机浏览器 PWA（web/）
  ├─ 分类引擎（web/js/engine.js，由 Python 引擎移植）
  ├─ 多平台规范化与跨平台指纹（web/js/platforms.js）
  ├─ 本地存储（IndexedDB：多平台歌单、分类结果、百科/匹配缓存、各平台独立登录凭证）
  └─ relay-client.js ──HTTPS──> 中转服务（relay/）──> music.163.com / y.qq.com / gateway.kugou.com
```

- 中转**无状态**：不落盘、不记日志里的 Cookie、不保存任何用户数据；只开放下文白名单接口，不做开放代理。
- 百科数据与用户无关，由中转按歌曲 ID 做共享缓存，减少对网易云的重复请求；QQ 音乐与酷狗曲目的原生语种、流派与 BPM 标签随歌单直接提取并注入 `native_wiki`。
- 登录凭证按平台（`netease` / `qq` / `kugou`）隔离存在手机本地；请求时网易云默认放在 `X-NE-Cookie`（兼容旧版），QQ 音乐与酷狗通过 `X-Platform` + `X-Auth-Cookie`（或 `?platform=qq|kugou`）传给中转转发。
- 所有前端路径使用相对路径，兼容 GitHub Pages 子路径部署。
- 版本号常量：`2.4.0`。

## 2. 目录与归属

| 路径 | 内容 | 负责 |
|---|---|---|
| `relay/` | 中转服务、适配器、测试、README | 中转 |
| `scripts/export_knowledge_js.py` | 把 Python 知识库导出为 JS | 引擎 |
| `web/js/knowledge.generated.js` | 导出产物，禁止手改 | 引擎 |
| `web/js/engine.js` `filters.js` `enrich.js` | 分类、筛选、条目组装 | 引擎 |
| `web/test/` | 对拍与单元测试 | 引擎 |
| `web/index.html` `manifest.webmanifest` `sw.js` `css/` `js/app.js` `store.js` `relay-client.js` `sync-plan.js` | 手机界面与本地存储 | 界面 |

三方只写自己负责的路径，互不改对方文件。

## 3. 中转 HTTP 接口 v1

通用规则：

- 前缀 `/v1`，JSON，UTF-8。
- 成功：`{"ok": true, "data": {...}}`；失败：`{"ok": false, "error": {"code": "字符串", "message": "给用户看的中文说明"}}`。
- HTTP 状态码：400 参数错误、401 未登录或登录失效、403 被保护的操作（如红心歌单）、429 限流、502 网易云上游异常、504 上游超时。
- CORS：`Access-Control-Allow-Origin` 取自配置的白名单（默认放行 `http://localhost:*`、`http://127.0.0.1:*`，生产填前端域名）；允许方法 `GET, POST, OPTIONS`；允许头 `Content-Type, X-NE-Cookie`；正确处理 `OPTIONS` 预检。
- 请求体上限 64 KB；所有 ID 必须是整数；手机号必须匹配 `^1\d{10}$`。
- 每 IP 限流（令牌桶，内存实现，参数可配）；写接口与登录接口更严。
- 绝不在日志里输出 `X-NE-Cookie`、MUSIC_U、验证码。

### 3.1 公开接口（无需登录）

**GET `/v1/ping`** → `data: {service: "npo-relay", version: "2.3.0", time: 秒级时间戳}`

**GET `/v1/playlist?id=<歌单ID>`** → 公开歌单（带了 `X-NE-Cookie` 则可读私密歌单）

```json
{"playlist_id": 3778678, "name": "歌单名", "trackCount": 200, "songs": [
  {"id": 1, "name": "歌名", "artists": ["歌手"], "artist_ids": [1], "album": "专辑",
   "publishTime": 1600000000000, "dt": 215000, "pop": 100, "alia": [], "tns": [],
   "originCoverType": 0, "fee": 0, "playable": "ok"}
]}
```

字段与桌面版 `NeteaseProvider.fetch_playlist_tracks` 完全一致；`playable` 取 `ok | vip | unavailable`，判定逻辑移植自 `classify_track_playable`。业务码必须校验，歌单为空要返回明确错误而不是空列表。

**GET `/v1/wiki?ids=1,2,3`**（最多 20 个）→ `data: {"items": {"1": {...}, "2": null}}`

- 每个值与桌面版 `fetch_song_wiki` 输出一致：`{genres:[...], tags:[...], language:"", bpm:int|null, ost:[...], empty:bool, fetched_at:秒}`。
- 上游失败的 ID 返回 `null`，由客户端重试，不要整体报错。
- 内部最多 4 并发，加 60 到 140 毫秒随机间隔；结果走共享缓存，成功结果 TTL 30 天，`empty:true` 的结果 TTL 3 天。缓存抽象为 `cache.get(key)` / `cache.put(key, value, ttlSeconds)`，各适配器自己实现（Workers 用 Cache API，Node 用内存 LRU）。
- 同一次请求里重复 ID 去重。

### 3.2 登录接口

手机页面只提供二维码登录（短信登录对第三方容易被网易云拦截，已移除；Cookie 登录对普通用户太麻烦，页面不再提供）。

**POST `/v1/auth/qr/create`** → `data: {unikey, qr_url, qr_svg}`（`qr_url` 形如 `https://music.163.com/login?codekey=...`，`qr_svg` 为内联矢量二维码，二维码库需随代码打包，禁止外部 CDN）

**GET `/v1/auth/qr/check?unikey=`** → `data: {code, message, cookie?, account?}`；`code` 取 800 过期、801 待扫码、802 待确认、803 成功（803 时带 `cookie`、`account`）、8821 风控。

**POST `/v1/auth/cookie`** `{raw}`（手机页面不使用，保留给自部署和脚本） → 解析纯 MUSIC_U 或完整 Cookie 串，向网易云验证后返回 `data: {cookie, account}`；无效返回 401。

`account` 结构：`{user_id, nickname, avatar_url}`。`cookie` 是一个 `名=值; 名=值` 的字符串，客户端原样存起来，之后放进 `X-NE-Cookie`。

### 3.3 需要登录的接口（请求头带 `X-NE-Cookie`，缺失或失效返回 401）

**GET `/v1/me`** → `data: {account}`

**GET `/v1/me/playlists?include_subscribed=0`** → `data: {playlists: [{id, name, trackCount, privacy, specialType, is_owner, creator_name}]}`，分页拉全，逻辑同桌面版 `list_user_playlists`。

**GET `/v1/playlist/tracks?id=`** → `data: {track_ids: [...]}`（读取目标歌单现有曲目，用于客户端做差量）

**POST `/v1/playlist/create`** `{name, privacy}` → `data: {id, name, privacy}`；`privacy` 为布尔，默认建议 `true`（隐私歌单）。

**POST `/v1/playlist/add`** `{pid, track_ids}`（最多 50 个）→ `data: {added: n}`；上游 code 200 与 502 都视为成功，与桌面版一致。

**POST `/v1/playlist/remove`** `{pid, track_ids}`（最多 50 个）→ `data: {removed: n}`

写接口的服务端保护：必须确认目标歌单属于当前登录用户，且 `specialType != 5`（红心歌单），否则返回 403，`error.code = "PROTECTED_PLAYLIST"`。这个校验要有短时缓存，避免每批都重新拉歌单列表。差量先加后删、分批 50 首、批间限速等节奏由客户端控制，中转只做单批转发。

## 4. 网易云加密与上游细节

- `weapi` 加密（AES-128-CBC 双层 + RSA 无填充）移植自 `app/providers/netease.py` 里的 `weapi_encrypt`。
- **性能要求**：中转可能跑在 CPU 时间很紧的边缘环境，禁止每次请求都做 RSA 大数运算。随机 secKey 可固定为常量并预先算好 `encSecKey`（服务端只是解密它），每次请求只做 AES。AES 使用 WebCrypto（`crypto.subtle`），Node 18+ 同样可用。
- 不加密的公开接口优先用（`api/v6/playlist/detail`、`api/v3/song/detail`）。
- 请求头沿用桌面版（Referer、User-Agent、`os=pc` 等 Cookie），具体以 `NeteaseProvider.create_worker_session` 为准。

## 5. 分类引擎 JS 接口（`web/js/`，ES Module）

```js
// engine.js
export const ENGINE_VERSION = 4;
export const TEMPLATES;                       // config/templates.json 内容（含 id、name、buckets）
export const DEFAULT_BUCKETS;                 // config/buckets.json 内容
export function createClassifier(bucketsConfig): {
  classifySong(song, wiki /* 可为 null */): ClassResult,
};
export function classifyAll(songs, existing, wikiMap, bucketsConfig, opts?): Record<string, ClassResult>;
export function remapToBuckets(songs, existing, wikiMap, bucketsConfig): Record<string, ClassResult>; // 切模板用，保护 locked/agent/unlocked/manual_draft
export function recommendTemplate(enrichedItems): { id, reason } | null;
export function wikiSubgenres(wiki): string[];
export const VALID: { languages, moods, genres, sceneTags };   // 合法枚举
```

`ClassResult` 与 Python `classify_rule_single` 输出同构：`{bucket_id, language, mood, genre, subgenres, tags, confidence, source, engine_version, locked, reason, updated_at}`。手机端不拉歌词，`raw_lyric` 恒为空字符串；语种优先用官方百科，其次用歌名、歌手等规则兜底。

```js
// filters.js
export const SUBGENRE_NONE = "未细分";
export function normalizeFilterSpec(raw): Spec;   // 对应 server.py normalize_filter_spec，含 subgenres / exclude_subgenres
export function matchesFilters(item, spec, { ignoreDim } = {}): boolean;
export function computeFacets(items, spec): { language, mood, genre, subgenre, tag };  // 结构同 /api/songs 的 facets
export function sortSongItems(items, sort, seed?): Item[];   // recent | dust | pop | year_asc | year_desc | shuffle
export function smartShuffle(items, seed?): Item[];           // 贪心歌手打散

// enrich.js
export function buildEnrichedSongs({ songs, classifications, wikiCache, fromPlaylistsBySongId? }): Item[];
```

`Item` 与 `server.py` 的 `_build_enriched_songs` 输出字段一致（id、order、name、artists、artist_list、primary_artist、album、year、year_int、playable、bucket_id、language、mood、genre、subgenres、tags、confidence、source、locked、reason、has_wiki、bpm、wiki_genres、wiki_tags、wiki_ost 等）。

**一致性要求**：由 `scripts/export_knowledge_js.py` 从 `app/classifier/knowledge.py` 自动生成 `knowledge.generated.js`（集合转数组，编译后的正则导出为 `{source, flags}` 并在 JS 端重建）。Python 正则的 `\b` 在中文字符旁的行为与 JS 不同，移植时必须逐条处理并写进测试。对拍：同一份歌曲加百科输入，Python 与 JS 的语种、曲风、二级曲风、情绪、大类、场景标签一致率不低于 99%，差异逐条记录原因。

## 6. 本地存储（IndexedDB，`store.js`）

库名 `npo`，对象仓库：`workspace`（当前歌单与歌曲）、`classifications`、`wiki`（歌曲 ID 到百科）、`settings`（模板 ID、中转地址、自定义命名草稿）、`session`（Cookie 与账号信息）。退出登录必须清除 `session`。提供「清除全部本地数据」。

## 7. 手机端界面要求

- 视觉沿用桌面版 `app/static/styles.css` 里的设计变量：浅灰底、白卡片、细边框、网易云红。
- 文案口语化、简短；不使用 emoji；避免英文单词做标题；按钮写动作。
- 底部四个标签：整理、筛选、生成歌单、我的。主按钮高度不小于 44px，触控目标不小于 44px。
- 所有弹层用底部抽屉；列表用卡片行，不用横向滚动的大表格。
- 窄屏 360 到 430 宽度无横向溢出；支持安全区（`env(safe-area-inset-bottom)`）。
- PWA：`manifest.webmanifest`（名称、图标、`display: standalone`）、`sw.js` 只缓存应用壳（不缓存 `/v1/` 接口），可离线打开已保存的歌单。
- 不依赖任何外部字体、CDN 或统计脚本。
- 首次进入和登录页必须说明：登录凭证只保存在本机，会经中转转发但中转不保存；并给出自部署说明入口。
