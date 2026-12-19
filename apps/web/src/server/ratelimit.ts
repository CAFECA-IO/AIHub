/**
 * Info: (20261219 - Luphia) 簡單的固定視窗限流，存在程序記憶體。web 只有一個實例時有效；重新啟動會歸零。
 * 用途是擋下猜優惠券代碼之類的暴力嘗試，不是精確的配額。
 */
const buckets = new Map<string, { start: number; n: number }>();

export function hit(key: string, limit: number, windowMs: number, now = Date.now()): { ok: boolean; retryAfterSec: number } {
  const b = buckets.get(key);
  if (!b || now - b.start >= windowMs) {
    buckets.set(key, { start: now, n: 1 });
    if (buckets.size > 10_000) for (const [k, v] of buckets) if (now - v.start >= windowMs) buckets.delete(k);
    return { ok: true, retryAfterSec: 0 };
  }
  b.n += 1;
  return b.n <= limit ? { ok: true, retryAfterSec: 0 } : { ok: false, retryAfterSec: Math.ceil((b.start + windowMs - now) / 1000) };
}
