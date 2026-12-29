import { Router } from 'express';
import { ready } from '@knowledge/config';
import { checkDatabaseHealth } from '@knowledge/database';
import { checkRedisHealth } from '@knowledge/redis';
import { checkStorageHealth } from '@knowledge/storage';

export const healthRouter: Router = Router();

healthRouter.get('/health/live', (_req, res) => {
  res.json({ healthy: true });
});

healthRouter.get('/health', async (_req, res) => {
  const healthy = await ready(checkDatabaseHealth, checkRedisHealth, checkStorageHealth);
  res.status(healthy ? 200 : 503).json({ healthy });
});
