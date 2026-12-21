// 每 IP 令牌桶限流（纯内存、每个实例独立）。
// 桶容量 = 每分钟额度的一半（至少 1），匀速补充。

const MAX_BUCKETS = 20000;
const IDLE_MS = 10 * 60 * 1000;

export function createRateLimiter({ limits, now = () => Date.now() }) {
  /** @type {Map<string, {tokens:number,last:number}>} */
  const buckets = new Map();

  function sweep(t) {
    for (const [k, b] of buckets) {
      if (t - b.last > IDLE_MS) buckets.delete(k);
    }
    if (buckets.size > MAX_BUCKETS) {
      // 仍然过多时丢弃最早的四分之一，保证内存有界
      let drop = Math.floor(buckets.size / 4);
      for (const k of buckets.keys()) {
        if (drop-- <= 0) break;
        buckets.delete(k);
      }
    }
  }

  /**
   * @returns {{allowed:boolean, retryAfterSec:number}}
   */
  function take(ip, cls) {
    const perMin = limits[cls] ?? limits.read;
    const capacity = Math.max(1, Math.ceil(perMin / 2));
    const ratePerMs = perMin / 60000;
    const t = now();
    const key = `${cls}|${ip}`;
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= MAX_BUCKETS) sweep(t);
      b = { tokens: capacity, last: t };
    } else {
      b.tokens = Math.min(capacity, b.tokens + (t - b.last) * ratePerMs);
      b.last = t;
      buckets.delete(key); // 重新插入以保持近似 LRU 顺序
    }
    buckets.set(key, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { allowed: true, retryAfterSec: 0 };
    }
    const waitMs = (1 - b.tokens) / ratePerMs;
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) };
  }

  return { take, size: () => buckets.size };
}
