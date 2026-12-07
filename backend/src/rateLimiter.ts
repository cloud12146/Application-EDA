import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  timestamps: number[];
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message?: string;
  keyExtractor?: (req: Request) => string;
}

export function createRateLimiter(options: RateLimitOptions) {
  const store = new Map<string, Bucket>();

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

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const rawIp =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
        : undefined) ||
      req.ip ||
      'unknown';
    const customPart = options.keyExtractor ? `:${options.keyExtractor(req)}` : '';
    const key = `${options.keyPrefix}:${rawIp}${customPart}`;

    const bucket = store.get(key) || { timestamps: [] };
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

    bucket.timestamps.push(now);
    store.set(key, bucket);
    next();
  };
}
