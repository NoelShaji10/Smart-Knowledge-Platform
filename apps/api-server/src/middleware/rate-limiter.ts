import { Request, Response, NextFunction } from 'express';
import { getRedisClient } from '@knowledge/redis';

export interface RateLimiterOptions {
  keyPrefix: string;
  windowSeconds: number;
  maxRequests: number;
  failClosed?: boolean;
  keyExtractor?: (req: Request) => string;
}

export function rateLimiter(opts: RateLimiterOptions) {
  const failClosed = opts.failClosed ?? true;

  return async (req: Request, res: Response, next: NextFunction) => {
    const identifier = opts.keyExtractor?.(req) || req.ip || 'unknown';
    const key = `rate:${opts.keyPrefix}:${identifier}`;

    try {
      const redis = getRedisClient();
      const [count, ttl] = await redis.eval(`
        local count = redis.call('INCR', KEYS[1])
        local ttl = redis.call('TTL', KEYS[1])
        if count == 1 or ttl < 0 then
          redis.call('EXPIRE', KEYS[1], ARGV[1])
          ttl = tonumber(ARGV[1])
        end
        return {count, ttl}
      `, 1, key, opts.windowSeconds) as [number, number];

      if (count > opts.maxRequests) {
        res.setHeader('Retry-After', String(Math.max(1, ttl)));
        res.status(429).json({
          error: 'Too many requests',
          retryAfter: Math.max(1, ttl),
        });
        return;
      }

      next();
    } catch {
      if (failClosed) {
        res.status(503).json({ error: 'Rate limiter unavailable' });
        return;
      }
      next();
    }
  };
}
