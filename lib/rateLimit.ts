/**
 * 滑动窗口限流：
 * - 默认（未配置 REDIS_URL）：进程内 Map，适用于单实例本地/评审部署。
 * - 配置 REDIS_URL 后：Redis Sorted Set 共享计数，适用于多实例 / Serverless 部署。
 * Redis 异常时自动回落到内存窗口，保证限流链路不阻断主流程。
 */
import Redis from 'ioredis';

type LimitResult = { ok: boolean; retryAfterSec: number };

const buckets = new Map<string, number[]>();
let lastSweep = 0;
let redisClient: Redis | null | undefined;

function sweep(now: number, windowMs: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [k, arr] of buckets) {
    const alive = arr.filter((t) => now - t < windowMs);
    if (alive.length === 0) buckets.delete(k);
    else buckets.set(k, alive);
  }
}

/** 单实例内存窗口；保留同步签名供单元测试与 Redis 不可用时的兜底 */
export function rateLimit(key: string, limit: number, windowMs = 60_000): LimitResult {
  const now = Date.now();
  sweep(now, windowMs);
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
    buckets.set(key, arr);
    return { ok: false, retryAfterSec };
  }
  arr.push(now);
  buckets.set(key, arr);
  return { ok: true, retryAfterSec: 0 };
}

function getRedis(): Redis | null {
  if (redisClient !== undefined) return redisClient;
  const url = process.env.REDIS_URL;
  if (!url || url === 'off') {
    redisClient = null;
    return null;
  }
  try {
    const client = new Redis(url, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    // 避免 Redis 断连时 ioredis 的 error 事件变成未捕获异常
    client.on('error', () => {});
    redisClient = client;
  } catch {
    redisClient = null;
  }
  return redisClient;
}

/** 异步限流入口：优先 Redis 共享窗口，未配置或失败时回落内存 */
export async function rateLimitAsync(key: string, limit: number, windowMs = 60_000): Promise<LimitResult> {
  const client = getRedis();
  if (!client) return rateLimit(key, limit, windowMs);

  const now = Date.now();
  const member = `${now}-${Math.random().toString(36).slice(2)}`;
  try {
    // 清掉窗口外记录 → 写入本次请求 → 统计窗口内总数 → 设置过期时间
    await client.zremrangebyscore(key, 0, now - windowMs);
    await client.zadd(key, now, member);
    const count = await client.zcard(key);
    await client.expire(key, Math.ceil(windowMs / 1000) + 1);

    if (count <= limit) return { ok: true, retryAfterSec: 0 };

    // 超限请求本身不计入窗口；用最旧一条计算还需等待多久
    await client.zrem(key, member);
    const oldest = await client.zrange(key, 0, 0, 'WITHSCORES');
    const score = oldest.length >= 2 ? Number(oldest[1]) : now;
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((score + windowMs - now) / 1000)) };
  } catch {
    return rateLimit(key, limit, windowMs);
  }
}

/**
 * AI 接口限流入口：超限直接返回 429 JSON（含 Retry-After 头），
 * 前端 SSE 客户端的 !r.ok 分支会把 error 字段透出展示。
 */
export async function checkAiRateLimit(
  userId: string,
  route: string,
  limit: number,
  windowMs = 60_000,
): Promise<Response | null> {
  const { ok, retryAfterSec } = await rateLimitAsync(`${route}:${userId}`, limit, windowMs);
  if (ok) return null;
  return Response.json(
    { error: `请求过于频繁，请 ${retryAfterSec} 秒后再试` },
    { status: 429, headers: { 'Retry-After': String(retryAfterSec) } },
  );
}
