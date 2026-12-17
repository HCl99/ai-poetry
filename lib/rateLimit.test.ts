import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { rateLimit, rateLimitAsync, checkAiRateLimit } from './rateLimit';

describe('rateLimit 内存滑动窗口限流', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('窗口内未超限时逐次放行，第 limit+1 次拒绝', () => {
    vi.setSystemTime(0);
    for (let i = 0; i < 5; i++) expect(rateLimit('k1', 5, 60_000).ok).toBe(true);
    const r = rateLimit('k1', 5, 60_000);
    expect(r.ok).toBe(false);
    expect(r.retryAfterSec).toBeGreaterThan(0);
  });

  it('窗口滑过最旧请求后恢复放行', () => {
    vi.setSystemTime(0);
    expect(rateLimit('k2', 1, 1000).ok).toBe(true);
    expect(rateLimit('k2', 1, 1000).ok).toBe(false);
    vi.setSystemTime(1001);
    expect(rateLimit('k2', 1, 1000).ok).toBe(true);
  });

  it('超限返回的等待秒数不超过窗口长度', () => {
    vi.setSystemTime(0);
    rateLimit('k3', 1, 10_000);
    const r = rateLimit('k3', 1, 10_000);
    expect(r.ok).toBe(false);
    expect(r.retryAfterSec).toBeLessThanOrEqual(10);
  });

  it('部分请求滑出后按剩余容量放行', () => {
    vi.setSystemTime(0);
    rateLimit('k4', 3, 10_000);
    vi.setSystemTime(2000);
    rateLimit('k4', 3, 10_000);
    rateLimit('k4', 3, 10_000);
    // 窗口内仍有 3 条（0s/2s/2s），拒绝
    expect(rateLimit('k4', 3, 10_000).ok).toBe(false);
    // 0s 的滑出窗口后腾出容量
    vi.setSystemTime(10_001);
    expect(rateLimit('k4', 3, 10_000).ok).toBe(true);
  });

  it('不同键相互隔离', () => {
    vi.setSystemTime(0);
    expect(rateLimit('a', 1, 60_000).ok).toBe(true);
    expect(rateLimit('b', 1, 60_000).ok).toBe(true);
    expect(rateLimit('a', 1, 60_000).ok).toBe(false);
  });
});

describe('Redis 可选 / 内存回退', () => {
  it('未配置 REDIS_URL 时异步限流走内存窗口', async () => {
    process.env.REDIS_URL = 'off';
    const first = await rateLimitAsync('fallback-key', 1, 60_000);
    const second = await rateLimitAsync('fallback-key', 1, 60_000);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
  });

  it('checkAiRateLimit 超限返回 429 与 Retry-After', async () => {
    process.env.REDIS_URL = 'off';
    expect(await checkAiRateLimit('fallback-user', 'test-route', 1, 60_000)).toBeNull();
    const res = await checkAiRateLimit('fallback-user', 'test-route', 1, 60_000);
    expect(res?.status).toBe(429);
    expect(res?.headers.get('Retry-After')).toBeTruthy();
  });
});
