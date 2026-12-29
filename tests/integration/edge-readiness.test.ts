import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { getRedisClient } from '@knowledge/redis';
import { getEnv } from '@knowledge/config';
import { createApiApp } from '../../apps/api-server/src/app';
import { rateLimiter } from '../../apps/api-server/src/middleware/rate-limiter';
import { createCollabServer } from '../../apps/collab-server/src/server';

describe('local ingress', () => {
  it('rejects foreign browser origins and permits the configured one', async () => {
    const app = createApiApp();
    await request(app).get('/health/live').set('Origin', 'https://foreign.invalid').expect(403);
    const origin = new URL(getEnv().WEB_APP_URL).origin;
    await request(app).get('/health/live').set('Origin', origin)
      .expect('Access-Control-Allow-Origin', origin).expect(200);
  });

  it('trusts forwarding only from explicitly named hops', () => {
    vi.stubEnv('TRUSTED_PROXY_IP', '127.0.0.1');
    try {
      const trust = createApiApp().get('trust proxy fn');
      expect(trust('127.0.0.1', 0)).toBe(true);
      expect(trust('192.0.2.1', 0)).toBe(false);
    } finally { vi.unstubAllEnvs(); }
  });

  it('rejects oversized JSON before routing', async () => {
    await request(createApiApp()).post('/api/v1/auth/login').send({ value: 'x'.repeat(110000) }).expect(413);
  });

  it('repairs a missing TTL atomically and limits concurrent clients', async () => {
    const app = createApiApp();
    const prefix = randomUUID();
    const key = 'rate:' + prefix + ':fixture';
    const redis = getRedisClient();
    await redis.set(key, 1);
    try {
      const limited = rateLimiter({ keyPrefix: prefix, keyExtractor: () => 'fixture',
        windowSeconds: 30, maxRequests: 3 });
      const probe = createRequire(resolve('apps/api-server/package.json'))('express')();
      probe.use(limited, app);
      const responses = await Promise.all(Array.from({ length: 5 }, () => request(probe).get('/health/live')));
      expect(responses.filter(r => r.status === 429)).toHaveLength(3);
      expect(await redis.ttl(key)).toBeGreaterThan(0);
      expect(responses.find(r => r.status === 429)?.headers['retry-after']).toBeDefined();
    } finally { await redis.del(key); }
  });

  it('rejects foreign WS origins before tickets and bounds message size', async () => {
    const { server, drain, wss } = createCollabServer();
    try {
      await request(server).get('/ws/doc/fixture').set('Connection', 'Upgrade')
        .set('Upgrade', 'websocket').set('Origin', 'https://foreign.invalid').expect(403);
      expect(wss.options.maxPayload).toBeLessThanOrEqual(8 * 1024 * 1024);
    } finally { await drain(); }
  });
});
