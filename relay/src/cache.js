// 缓存抽象：cache.get(key) / cache.put(key, value, ttlSeconds)，值为可 JSON 序列化的对象。
// 这里提供内存 LRU 实现，供 Node 适配器、云函数适配器与测试使用。

export function createMemoryCache({ maxEntries = 20000, now = () => Date.now() } = {}) {
  /** @type {Map<string,{value:any,expires:number}>} */
  const store = new Map();
  return {
    async get(key) {
      const hit = store.get(key);
      if (!hit) return null;
      if (hit.expires <= now()) {
        store.delete(key);
        return null;
      }
      store.delete(key);
      store.set(key, hit); // 命中后移到末尾，淘汰时优先丢弃最久未用
      return hit.value;
    },
    async put(key, value, ttlSeconds) {
      store.delete(key);
      store.set(key, { value, expires: now() + ttlSeconds * 1000 });
      while (store.size > maxEntries) {
        const oldest = store.keys().next().value;
        store.delete(oldest);
      }
    },
    size: () => store.size,
  };
}
