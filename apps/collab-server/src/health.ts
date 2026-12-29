import { ready } from '@knowledge/config';
import { checkDatabaseHealth } from '@knowledge/database';
import { checkRedisHealth } from '@knowledge/redis';
import { checkStorageHealth } from '@knowledge/storage';

export async function checkCollabServerHealth() {
  return { healthy: await ready(checkRedisHealth, checkDatabaseHealth, checkStorageHealth) };
}
