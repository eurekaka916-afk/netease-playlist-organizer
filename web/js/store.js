// 本地存储：IndexedDB 为主，不可用时（隐私模式、被禁用）退回内存，并给出提示而不是崩溃。
// 库名 npo，对象仓库见 STORE_NAMES，结构遵循 docs/mobile-architecture.md 第 6 节。

export const DB_NAME = "npo";
export const DB_VERSION = 1;
export const STORE_NAMES = ["workspace", "classifications", "wiki", "settings", "session"];

const OPEN_TIMEOUT_MS = 4000;

function clone(value) {
  if (value === undefined) return undefined;
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

/** 内存后端：行为与 IndexedDB 后端保持一致（读写都做深拷贝，避免共享引用）。 */
class MemoryBackend {
  constructor() {
    this.mode = "memory";
    this.maps = {};
    for (const name of STORE_NAMES) this.maps[name] = new Map();
  }

  _map(store) {
    const m = this.maps[store];
    if (!m) throw new Error(`未知的存储仓库：${store}`);
    return m;
  }

  async get(store, key) {
    const m = this._map(store);
    return m.has(String(key)) ? clone(m.get(String(key))) : undefined;
  }

  async put(store, key, value) {
    this._map(store).set(String(key), clone(value));
  }

  async putMany(store, entries) {
    const m = this._map(store);
    for (const [k, v] of Object.entries(entries)) m.set(String(k), clone(v));
  }

  async del(store, key) {
    this._map(store).delete(String(key));
  }

  async getAll(store) {
    const out = {};
    for (const [k, v] of this._map(store)) out[k] = clone(v);
    return out;
  }

  async count(store) {
    return this._map(store).size;
  }

  async clear(store) {
    this._map(store).clear();
  }

  close() {}
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB 请求失败"));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB 事务失败"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB 事务中止"));
  });
}

class IdbBackend {
  constructor(db) {
    this.mode = "indexeddb";
    this.db = db;
  }

  async get(store, key) {
    const tx = this.db.transaction(store, "readonly");
    return reqToPromise(tx.objectStore(store).get(String(key)));
  }

  async put(store, key, value) {
    const tx = this.db.transaction(store, "readwrite");
    tx.objectStore(store).put(clone(value), String(key));
    await txDone(tx);
  }

  async putMany(store, entries) {
    const tx = this.db.transaction(store, "readwrite");
    const os = tx.objectStore(store);
    for (const [k, v] of Object.entries(entries)) os.put(clone(v), String(k));
    await txDone(tx);
  }

  async del(store, key) {
    const tx = this.db.transaction(store, "readwrite");
    tx.objectStore(store).delete(String(key));
    await txDone(tx);
  }

  async getAll(store) {
    const tx = this.db.transaction(store, "readonly");
    const os = tx.objectStore(store);
    const out = {};
    await new Promise((resolve, reject) => {
      const cursorReq = os.openCursor();
      cursorReq.onsuccess = () => {
        const cur = cursorReq.result;
        if (!cur) return resolve();
        out[cur.key] = cur.value;
        cur.continue();
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });
    return out;
  }

  async count(store) {
    const tx = this.db.transaction(store, "readonly");
    return reqToPromise(tx.objectStore(store).count());
  }

  async clear(store) {
    const tx = this.db.transaction(store, "readwrite");
    tx.objectStore(store).clear();
    await txDone(tx);
  }

  close() {
    try {
      this.db.close();
    } catch (_) {
      /* 忽略关闭失败 */
    }
  }
}

function openIdb(idb, name) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error("打开本地数据库超时"));
      }
    }, OPEN_TIMEOUT_MS);
    let req;
    try {
      req = idb.open(name, DB_VERSION);
    } catch (err) {
      clearTimeout(timer);
      settled = true;
      reject(err);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORE_NAMES) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      }
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      if (settled) {
        req.result.close();
        return;
      }
      settled = true;
      resolve(req.result);
    };
    req.onerror = () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(req.error || new Error("打开本地数据库失败"));
    };
    req.onblocked = () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(new Error("本地数据库被其他页面占用"));
    };
  });
}

/**
 * 打开存储。indexedDB 不可用或打开失败时自动退回内存，并在 store.warning 里给出中文提示。
 * 参数 indexedDB 可注入，便于测试。
 */
export async function openStore({ indexedDB: idb = globalThis.indexedDB, name = DB_NAME } = {}) {
  let backend;
  let warning = "";
  if (!idb) {
    backend = new MemoryBackend();
    warning = "当前浏览器不支持本地数据库（可能开了隐私模式），数据只在这次打开期间有效，关掉页面就没了。";
  } else {
    try {
      backend = new IdbBackend(await openIdb(idb, name));
    } catch (err) {
      backend = new MemoryBackend();
      warning = `本地数据库打不开（${err && err.message ? err.message : "未知原因"}），数据只在这次打开期间有效，关掉页面就没了。`;
    }
  }
  return wrapBackend(backend, warning);
}

/** 对外暴露的简化接口，所有读写失败都转成可读的中文错误，不让界面崩溃。 */
function wrapBackend(backend, warning) {
  const guard = async (fn, fallback) => {
    try {
      return await fn();
    } catch (err) {
      store.lastError = err;
      return fallback;
    }
  };
  const store = {
    mode: backend.mode,
    warning,
    lastError: null,
    get: (s, k) => guard(() => backend.get(s, k), undefined),
    put: (s, k, v) => guard(() => backend.put(s, k, v).then(() => true), false),
    putMany: (s, entries) => guard(() => backend.putMany(s, entries).then(() => true), false),
    del: (s, k) => guard(() => backend.del(s, k).then(() => true), false),
    getAll: (s) => guard(() => backend.getAll(s), {}),
    count: (s) => guard(() => backend.count(s), 0),
    clear: (s) => guard(() => backend.clear(s).then(() => true), false),
    /** 退出单个平台登录（若为 netease 同步清理旧版 current 键）。 */
    async clearPlatformSession(platform) {
      let ok = await store.del("session", String(platform));
      if (platform === "netease") {
        if (!(await store.del("session", "current"))) ok = false;
      }
      return ok;
    },
    /** 退出全部登录：只清 session 仓库。 */
    clearSession: () => guard(() => backend.clear("session").then(() => true), false),
    /** 清除全部本地数据。 */
    async clearAll() {
      let ok = true;
      for (const s of STORE_NAMES) {
        if (!(await store.clear(s))) ok = false;
      }
      return ok;
    },
    close: () => backend.close(),
  };
  return store;
}
