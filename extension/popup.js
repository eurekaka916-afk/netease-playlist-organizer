const PLATFORM_META = {
  netease: {
    label: "网易云音乐",
    homeUrl: "https://music.163.com/",
  },
  qq: {
    label: "QQ 音乐",
    homeUrl: "https://y.qq.com/",
  },
  kugou: {
    label: "酷狗音乐",
    homeUrl: "https://www.kugou.com/",
  },
};

const detectedCookies = {
  netease: "",
  qq: "",
  kugou: "",
};
let detectedBaseUrl = "";

function pickCookiesMap(cookieList) {
  const map = {};
  for (const c of cookieList || []) {
    if (c && c.name && c.value && !map[c.name]) {
      map[c.name] = c.value;
    }
  }
  return map;
}

async function detectNeteaseCookie() {
  const cookies = await chrome.cookies.getAll({ url: "https://music.163.com" });
  const map = pickCookiesMap(cookies);
  if (!map.MUSIC_U) return "";
  const parts = [`MUSIC_U=${map.MUSIC_U}`];
  if (map.__csrf) parts.push(`__csrf=${map.__csrf}`);
  return parts.join("; ");
}

async function detectQQCookie() {
  const [yCookies, qCookies] = await Promise.all([
    chrome.cookies.getAll({ url: "https://y.qq.com" }),
    chrome.cookies.getAll({ domain: "qq.com" }),
  ]);
  const map = pickCookiesMap([...yCookies, ...qCookies]);
  const key = map.qm_keyst || map.qqmusic_key || "";
  const uin = map.uin || map.wxuin || map.qqmusic_uin || map.p_uin || map.p_luin || "";
  if (!key || !uin) return "";
  const keepKeys = [
    "uin",
    "wxuin",
    "p_uin",
    "p_luin",
    "qqmusic_uin",
    "qm_keyst",
    "qqmusic_key",
    "euin",
    "login_type",
    "tmeLoginType",
  ];
  const parts = [];
  for (const k of keepKeys) {
    if (map[k]) parts.push(`${k}=${map[k]}`);
  }
  return parts.join("; ");
}

async function detectKugouCookie() {
  const [wCookies, dCookies] = await Promise.all([
    chrome.cookies.getAll({ url: "https://www.kugou.com" }),
    chrome.cookies.getAll({ domain: "kugou.com" }),
  ]);
  const map = pickCookiesMap([...wCookies, ...dCookies]);
  if (map.KuGoo && map.KuGoo.includes("=")) {
    for (const seg of map.KuGoo.split("&")) {
      const idx = seg.indexOf("=");
      if (idx > 0) {
        const sk = seg.slice(0, idx).trim();
        const sv = seg.slice(idx + 1).trim();
        if (sk && sv && !map[sk]) map[sk] = sv;
      }
    }
  }
  const uid = map.userid || map.KugooID || "";
  const tok = map.token || map.t || "";
  if (!uid || !tok) return "";
  const parts = [`userid=${uid}`, `token=${tok}`];
  if (map.NickName) parts.push(`NickName=${map.NickName}`);
  if (map.dfid) parts.push(`dfid=${map.dfid}`);
  if (map.kg_mid || map.mid) parts.push(`mid=${map.kg_mid || map.mid}`);
  return parts.join("; ");
}

async function detectLocalServer() {
  for (let port = 8765; port <= 8775; port++) {
    const base = `http://127.0.0.1:${port}`;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 450);
      const res = await fetch(`${base}/api/ping`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (data && data.app === "netease-playlist-organizer") {
          return base;
        }
      }
    } catch (_) {}
  }
  return "";
}

async function syncSinglePlatform(plat, openTabAfter = false) {
  const msgEl = document.getElementById("msg");
  const cookieStr = detectedCookies[plat];
  if (!cookieStr || !detectedBaseUrl) return null;

  msgEl.textContent = `正在同步 ${PLATFORM_META[plat].label} 登录态...`;
  const res = await fetch(`${detectedBaseUrl}/api/auth/${plat}/cookie_login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cookie: cookieStr }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `${PLATFORM_META[plat].label} 验证失败`);
  }
  const nick = (data.account && data.account.nickname) || "已连接";
  msgEl.textContent = `${PLATFORM_META[plat].label} 同步成功（${nick}）`;
  if (openTabAfter) {
    chrome.tabs.create({ url: `${detectedBaseUrl}/` });
  }
  return nick;
}

function renderPlatformRow(plat) {
  const stEl = document.getElementById(`st-${plat}`);
  const actEl = document.getElementById(`act-${plat}`);
  const cookieStr = detectedCookies[plat];
  actEl.innerHTML = "";

  if (cookieStr) {
    stEl.textContent = "网页已登录";
    stEl.className = "status ok";

    const syncOneBtn = document.createElement("button");
    syncOneBtn.className = "mini-btn";
    syncOneBtn.textContent = "同步";
    syncOneBtn.disabled = !detectedBaseUrl;
    syncOneBtn.onclick = async () => {
      syncOneBtn.disabled = true;
      try {
        await syncSinglePlatform(plat, false);
      } catch (e) {
        document.getElementById("msg").textContent = "同步失败：" + e.message;
      } finally {
        syncOneBtn.disabled = !detectedBaseUrl;
      }
    };

    const copyBtn = document.createElement("button");
    copyBtn.className = "mini-btn";
    copyBtn.textContent = "复制";
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(cookieStr);
        document.getElementById("msg").textContent = `已复制 ${PLATFORM_META[plat].label} 凭证，可粘贴至控制台。`;
      } catch (e) {
        document.getElementById("msg").textContent = "复制失败：" + e.message;
      }
    };

    actEl.appendChild(syncOneBtn);
    actEl.appendChild(copyBtn);
  } else {
    stEl.textContent = "未登录";
    stEl.className = "status warn";

    const openBtn = document.createElement("button");
    openBtn.className = "mini-btn";
    openBtn.textContent = "去网页登录";
    openBtn.onclick = () => {
      chrome.tabs.create({ url: PLATFORM_META[plat].homeUrl });
    };
    actEl.appendChild(openBtn);
  }
}

async function init() {
  const loEl = document.getElementById("localStatus");
  const syncAllBtn = document.getElementById("syncAllBtn");
  const msgEl = document.getElementById("msg");

  const [neCookie, qqCookie, kgCookie, baseUrl] = await Promise.all([
    detectNeteaseCookie(),
    detectQQCookie(),
    detectKugouCookie(),
    detectLocalServer(),
  ]);

  detectedCookies.netease = neCookie;
  detectedCookies.qq = qqCookie;
  detectedCookies.kugou = kgCookie;
  detectedBaseUrl = baseUrl;

  if (baseUrl) {
    loEl.textContent = baseUrl.replace("http://", "");
    loEl.className = "status ok";
  } else {
    loEl.textContent = "未启动";
    loEl.className = "status warn";
    msgEl.textContent = "请先启动本地歌单整理程序（start.bat / .exe / start.sh）。";
  }

  ["netease", "qq", "kugou"].forEach(renderPlatformRow);

  const readyPlats = ["netease", "qq", "kugou"].filter((p) => !!detectedCookies[p]);
  if (readyPlats.length > 0 && baseUrl) {
    syncAllBtn.disabled = false;
    syncAllBtn.textContent = `一键同步 ${readyPlats.length} 个已登录平台并打开控制台`;
  }

  syncAllBtn.onclick = async () => {
    syncAllBtn.disabled = true;
    const okList = [];
    const errList = [];
    for (const plat of readyPlats) {
      try {
        const nick = await syncSinglePlatform(plat, false);
        if (nick) okList.push(`${PLATFORM_META[plat].label}(${nick})`);
      } catch (e) {
        errList.push(`${PLATFORM_META[plat].label}: ${e.message}`);
      }
    }
    if (okList.length > 0) {
      msgEl.textContent = `已同步：${okList.join(" / ")}${errList.length ? "；部分失败：" + errList.join("；") : ""}`;
      chrome.tabs.create({ url: `${detectedBaseUrl}/` });
    } else {
      msgEl.textContent = "同步失败：" + errList.join("；");
    }
    syncAllBtn.disabled = false;
  };
}

init();
