import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  timestamps: number[];
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message?: string;
  maxBuckets?: number;
  keyExtractor?: (req: Request) => string;
}

/**
 * Sliding-window in-memory rate limiter for single-instance protection.
 * NOTE: For multi-instance Cloud Run autoscaling, pair with Google Cloud Armor
 * or replace the Map with a shared distributed store (Redis/Memorystore).
 *
 * Uses Express `req.ip` (computed safely from `trust proxy: 1`) rather than
 * blindly reading attacker-controlled `X-Forwarded-For` leftmost entries.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const store = new Map<string, Bucket>();
  const maxBuckets = Math.max(100, options.maxBuckets ?? 10_000);

  // Periodic sweep of stale buckets so memory stays bounded
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [key, bucket] of store.entries()) {
      bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
      if (bucket.timestamps.length === 0) {
        store.delete(key);
      }
    }
  }, Math.max(30_000, Math.min(options.windowMs, 300_000)));
  cleanupTimer.unref?.();

  const evictStaleIfNeeded = (cutoff: number) => {
    if (store.size < maxBuckets) return;
    for (const [key, bucket] of store.entries()) {
      bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
      if (bucket.timestamps.length === 0) {
        store.delete(key);
      }
    }
    // If still full with active buckets, evict oldest insertion to cap memory
    while (store.size >= maxBuckets) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    // Rely strictly on Express req.ip (respects configured trust proxy hops)
    const clientIp = (req.ip || req.socket?.remoteAddress || 'unknown').trim();
    const customPart = options.keyExtractor ? `:${options.keyExtractor(req).slice(0, 64)}` : '';
    const key = `${options.keyPrefix}:${clientIp}${customPart}`;

    const existing = store.get(key);
    const bucket = existing || { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

    if (bucket.timestamps.length >= options.maxRequests) {
      const oldest = bucket.timestamps[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error:
          options.message ||
          `Too many requests. Please wait ${retryAfterSec} seconds before retrying.`,
      });
      return;
    }

    if (!existing) {
      evictStaleIfNeeded(cutoff);
    }
    bucket.timestamps.push(now);
    store.set(key, bucket);
    next();
  };
}
