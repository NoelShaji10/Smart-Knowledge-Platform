import { observe } from '@knowledge/config';
import { getRedisClient } from './client';

export async function checkRedisHealth(): Promise<{ healthy: boolean; error?: string }> {
  const start = performance.now();
  try {
    const client = getRedisClient();
    const res = await client.ping();
    return { healthy: res === 'PONG' };
  } catch (err: any) {
    observe('redisFailed');
    return { healthy: false, error: err?.message || 'Redis ping failed' };
  } finally { observe('redisMs', performance.now() - start); }
}
