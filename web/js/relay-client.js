// 中转客户端：所有对外请求统一走这里。
// 处理超时、重试、429 退避、401 登录失效的统一回调。接口见 docs/mobile-architecture.md 第 3 节。

export class RelayError extends Error {
  constructor({ code = "UNKNOWN", message = "请求失败", status = 0, retryAfterMs = 0, network = false, authExpired = false } = {}) {
    super(message);
    this.name = "RelayError";
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.network = network;
    this.authExpired = authExpired;
  }
}

const defaultSleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });

function abortError() {
  return new RelayError({ code: "ABORTED", message: "已取消" });
}

function joinUrl(base, path) {
  return `${String(base || "").replace(/\/+$/, "")}${path}`;
}

function buildQuery(query) {
  if (!query) return "";
  const parts = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === "") continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

/** 解析 Retry-After（秒数或日期），返回毫秒。 */
function parseRetryAfter(value) {
  if (!value) return 0;
  const n = Number(value);
  if (Number.isFinite(n)) return Math.max(0, n * 1000);
  const t = Date.parse(value);
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : 0;
}

/**
 * 创建客户端。
 * - baseUrl / getBaseUrl：中转地址（可在界面里改，所以允许函数形式）
 * - getCookie：返回当前登录 Cookie 或空
 * - onAuthExpired：任意带 Cookie 的请求遇到 401 时回调一次
 * - retries：网络错误与 5xx 的最大重试次数；retries429：限流退避次数
 */
export function createRelayClient({
  baseUrl = "",
  getBaseUrl,
  getCookie = () => "",
  onAuthExpired = () => {},
  fetchImpl,
  timeoutMs = 20000,
  retries = 2,
  retries429 = 3,
  backoffMs = 600,
  maxBackoffMs = 15000,
  sleep = defaultSleep,
} = {}) {
  let currentBase = baseUrl;
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));

  function base() {
    return getBaseUrl ? getBaseUrl() : currentBase;
  }

  async function attemptOnce({ method, url, headers, body, timeout, signal }) {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeout);
    const onOuterAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw abortError();
      }
      signal.addEventListener("abort", onOuterAbort, { once: true });
    }
    try {
      let resp;
      try {
        resp = await doFetch(url, { method, headers, body, signal: ctrl.signal, cache: "no-store" });
      } catch (err) {
        if (signal && signal.aborted) throw abortError();
        if (timedOut) {
          throw new RelayError({ code: "TIMEOUT", message: "请求超时了，网络慢或者中转没响应，稍后再试。", network: true });
        }
        throw new RelayError({
          code: "NETWORK",
          message: "连不上转发服务。如果你手机开着 VPN / 梯子，网页打开后请先关掉梯子再点一次；若在微信或自带浏览器里受限，请点右上角用 Safari / Chrome / Edge 打开。",
          network: true,
        });
      }
      let json = null;
      let text = "";
      try {
        text = await resp.text();
        json = text ? JSON.parse(text) : null;
      } catch (_) {
        json = null;
      }
      return { resp, json };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onOuterAbort);
    }
  }

  function toError(resp, json) {
    const status = resp.status;
    const err = json && json.error ? json.error : {};
    const headers = resp.headers;
    const retryAfterMs = parseRetryAfter(headers && typeof headers.get === "function" ? headers.get("Retry-After") : "");
    let message = err.message || "";
    let code = err.code || "";
    if (status === 401) {
      code = code || "UNAUTHORIZED";
      message = message || "登录已失效，请重新登录。";
    } else if (status === 429) {
      code = code || "RATE_LIMITED";
      message = message || "请求太频繁被限流了，稍等一会儿再试。";
    } else if (status === 403) {
      code = code || "FORBIDDEN";
      message = message || "这个操作不被允许。";
    } else if (status === 400) {
      code = code || "BAD_REQUEST";
      message = message || "参数不对，检查一下输入。";
    } else if (status === 502 || status === 504) {
      code = code || (status === 504 ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR");
      message = message || "音乐平台那边暂时没响应，稍后再试。";
    } else if (!code) {
      code = json ? "ERROR" : "BAD_RESPONSE";
      message = message || (json ? "请求失败了。" : "中转返回的内容看不懂，确认中转地址是否正确。");
    }
    return new RelayError({ code, message, status, retryAfterMs });
  }

  async function request(path, opts = {}) {
    const {
      method = "GET",
      query,
      body,
      // auth：true 发送 Cookie 且 401 视为登录失效；"optional" 有就带；false 不带
      auth = true,
      platform = "",
      idempotent = method === "GET",
      signal,
      timeoutMs: reqTimeout = timeoutMs,
      retries: reqRetries = retries,
    } = opts;
    const plat = platform ? String(platform).trim().toLowerCase() : "";
    const mergedQuery = plat && plat !== "netease" ? { platform: plat, ...(query || {}) } : query;
    const url = joinUrl(base(), `/v1${path}${buildQuery(mergedQuery)}`);
    const headers = {};
    if (plat && plat !== "netease") {
      headers["X-Platform"] = plat;
    }
    let cookie = "";
    if (auth) {
      cookie = getCookie(plat || "netease") || "";
      if (cookie) {
        if (plat && plat !== "netease") headers["X-Auth-Cookie"] = cookie;
        else headers["X-NE-Cookie"] = cookie;
      }
    }
    let payload;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }

    let netTries = 0;
    let limitTries = 0;
    for (;;) {
      let outcome;
      try {
        outcome = await attemptOnce({ method, url, headers, body: payload, timeout: reqTimeout, signal });
      } catch (err) {
        if (!(err instanceof RelayError) || err.code === "ABORTED") throw err;
        if (idempotent && netTries < reqRetries) {
          netTries += 1;
          await sleep(Math.min(backoffMs * 2 ** (netTries - 1), maxBackoffMs), signal);
          continue;
        }
        throw err;
      }
      const { resp, json } = outcome;
      if (resp.ok && json && json.ok === true) return json.data;
      if (resp.ok && json && json.ok === false) {
        const e = json.error || {};
        throw new RelayError({ code: e.code || "ERROR", message: e.message || "请求失败了。", status: resp.status });
      }
      if (resp.ok) {
        throw new RelayError({ code: "BAD_RESPONSE", message: "中转返回的内容看不懂，确认中转地址是否正确。", status: resp.status });
      }
      const error = toError(resp, json);
      if (resp.status === 401) {
        if (auth && cookie) {
          error.authExpired = true;
          try {
            onAuthExpired(error, plat || "netease");
          } catch (_) {
            /* 回调异常不影响抛错 */
          }
        }
        throw error;
      }
      if (resp.status === 429) {
        if (limitTries < retries429) {
          limitTries += 1;
          const wait = Math.min(Math.max(error.retryAfterMs, backoffMs * 2 ** limitTries), maxBackoffMs);
          await sleep(wait, signal);
          continue;
        }
        throw error;
      }
      if (resp.status >= 500) {
        if (idempotent && netTries < reqRetries) {
          netTries += 1;
          await sleep(Math.min(backoffMs * 2 ** (netTries - 1), maxBackoffMs), signal);
          continue;
        }
        throw error;
      }
      throw error;
    }
  }

  const normId = (v) => {
    if (typeof v === "number") return v;
    const s = String(v ?? "").trim();
    return /^\d{1,16}$/.test(s) ? Number(s) : s;
  };
  const ids = (list) => (list || []).map(normId);

  return {
    request,
    setBaseUrl(url) {
      currentBase = url;
    },
    getBaseUrl: base,
    ping: (o) => request("/ping", { auth: false, ...o }),
    resolveLink: (input, { platform, ...o } = {}) =>
      request("/resolve", { query: { input, ...(platform ? { platform } : {}) }, auth: false, timeoutMs: 20000, platform, ...o }),
    searchTrack: ({ platform = "netease", title = "", artist = "", album = "" } = {}, o = {}) =>
      request("/search", { query: { title, artist, ...(album ? { album } : {}) }, auth: "optional", timeoutMs: 20000, platform, ...o }),
    getPlaylist: (id, o) => request("/playlist", { query: { id }, auth: "optional", timeoutMs: 40000, ...o }),
    getWiki: (idList, o) => request("/wiki", { query: { ids: idList.join(",") }, auth: false, timeoutMs: 40000, ...o }),
    qrCreate: ({ qrType, ...o } = {}) =>
      request("/auth/qr/create", {
        method: "POST",
        ...(qrType ? { body: { qr_type: qrType } } : {}),
        auth: false,
        idempotent: true,
        ...o,
      }),
    qrCheck: (unikey, o) => request("/auth/qr/check", { query: { unikey }, auth: false, ...o }),
    cookieLogin: (raw, o) => request("/auth/cookie", { method: "POST", body: { raw }, auth: false, idempotent: true, ...o }),
    getMe: (o) => request("/me", o),
    getMyPlaylists: (includeSubscribed = false, o) =>
      request("/me/playlists", { query: { include_subscribed: includeSubscribed ? 1 : 0 }, timeoutMs: 40000, ...o }),
    getPlaylistTracks: (id, o) => request("/playlist/tracks", { query: { id }, timeoutMs: 40000, ...o }),
    // 创建不是幂等的，网络失败不自动重试，避免重复建歌单
    createPlaylist: (name, privacy = true, o) =>
      request("/playlist/create", { method: "POST", body: { name, privacy: !!privacy }, idempotent: false, ...o }),
    // 加歌与删歌重复提交结果相同，可以安全重试
    addTracks: (pid, trackIds, { tracks, ...o } = {}) =>
      request("/playlist/add", {
        method: "POST",
        body: { pid: normId(pid), track_ids: ids(trackIds), ...(Array.isArray(tracks) && tracks.length ? { tracks } : {}) },
        idempotent: true,
        ...o,
      }),
    removeTracks: (pid, trackIds, { tracks, ...o } = {}) =>
      request("/playlist/remove", {
        method: "POST",
        body: { pid: normId(pid), track_ids: ids(trackIds), ...(Array.isArray(tracks) && tracks.length ? { tracks } : {}) },
        idempotent: true,
        ...o,
      }),
  };
}
