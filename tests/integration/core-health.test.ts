import { signalSnapshot, observe, reportSignals } from '@knowledge/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';
import * as database from '@knowledge/database';
import * as storage from '@knowledge/storage';
import * as rooms from '../../apps/collab-server/src/room-manager';
import { createApiApp } from '../../apps/api-server/src/app';
import { createCollabServer } from '../../apps/collab-server/src/server';
import { checkWorkersHealth } from '../../apps/workers/src/health';
import { startPgBoss, stopPgBoss } from '@knowledge/jobs';

describe('core readiness', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('reports bounded internal samples and recovers from pool contention', async () => {
    const pool = database.getPgPool();
    const clients = [];
    const log = vi.spyOn(console,'log').mockImplementation(()=>{});
    try {
      for (let i = 0; i < 20; i++) clients.push(await pool.connect());
      const pending = database.withSystemContext(async () => true);
      await new Promise(resolve => setTimeout(resolve, 55));
      database.samplePool();
      clients.pop()!.release();
      await pending;
      expect(signalSnapshot().poolWaiting?.last).toBeGreaterThan(0);
      expect(signalSnapshot().transactionStartMs?.last).toBeGreaterThanOrEqual(50);
      database.samplePool();
      expect(signalSnapshot().poolWaiting?.last).toBe(0);
      observe('CANARY' as never);
      observe('workerMs', NaN);
      const stop = reportSignals('api', database.samplePool);
      stop();
      const output = JSON.stringify(log.mock.calls);
      expect(output).toContain('transactionStartMs');
      expect(output).not.toMatch(/CANARY|NaN|workerMs/);
      expect(signalSnapshot()).toEqual({});
    } finally {
      for (const client of clients) client.release();
    }
  }, 15000);

  it('serves real core health without optional services', async () => {
    const app = createApiApp();
    const result = await request(app).get('/health');
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ healthy: true });
    await request(app).get('/health/optional').expect(404);
  });

  it('reports dependency failure without private errors', async () => {
    vi.spyOn(database, 'checkDatabaseHealth').mockResolvedValue({ healthy: false, error: 'private-address' });
    const response = await request(createApiApp()).get('/health').expect(503);
    expect(response.text).not.toContain('private-address');
  });

  it('bounds stalled dependencies while liveness stays available', async () => {
    vi.spyOn(storage, 'checkStorageHealth').mockImplementation(() => new Promise(() => {}));
    const app = createApiApp();
    await request(app).get('/health/live').expect(200);
    await request(app).get('/health').timeout(3000).expect(503);
  });

  it('fails on inaccessible recovery or version buckets', async () => {
    const send = vi.spyOn(storage.getS3Client(), 'send').mockImplementation(async (command: any) => {
      if (command.input.Bucket === storage.BUCKET_VERSIONS) throw new Error('inaccessible');
      return {};
    });
    expect((await storage.checkStorageHealth()).healthy).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('blocks unsafe writer admission without failing process liveness', async () => {
    const { server, drain } = createCollabServer();
    try {
      await request(server).get('/health').expect(200);
      vi.spyOn(rooms, 'admissionBlocked').mockReturnValue(true);
      await request(server).get('/health').expect(503);
      await request(server).get('/health/live').expect(200);
    } finally {
      await drain();
    }
  });

  it('runs the local shell probe and fails when the API goes away', async () => {
    const api = createApiApp().listen(0, '127.0.0.1');
    const { server, drain } = createCollabServer();
    const listening = Promise.all([once(api, 'listening'), once(server, 'listening')]);
    server.listen(0, '127.0.0.1');
    try {
      await listening;
      const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
      const run = () => promisify(execFile)(bash, ['scripts/health-check.sh'], {
        env: { ...process.env, API_PORT: String((api.address() as AddressInfo).port),
          COLLAB_PORT: String((server.address() as AddressInfo).port) },
        timeout: 12000,
      });
      expect((await run()).stdout).toContain('Collaboration ready');
      vi.spyOn(database, 'checkDatabaseHealth').mockResolvedValue({ healthy: false });
      await expect(run()).rejects.toMatchObject({ code: 22 });
    } finally {
      api.close();
      await drain();
    }
  }, 30000);

  it('keeps liveness available during drain and refuses readiness', async () => {
    const { server, drain } = createCollabServer();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(rooms, 'drainRooms').mockReturnValue(hold);
    const shutdown = drain();
    try {
      await request(server).get('/health/live').expect(200);
      await request(server).get('/health').expect(503);
    } finally {
      release();
      await shutdown;
    }
  });

  it('does not mistake a producer for initialized workers', async () => {
    await startPgBoss('producer');
    try {
      expect((await checkWorkersHealth()).healthy).toBe(false);
    } finally {
      await stopPgBoss();
    }
  });
});
