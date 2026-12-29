import * as authority from '../version-authority';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { StaleFencingTokenError } from '@knowledge/redis';
import { getEnv } from '@knowledge/config';
import * as database from '@knowledge/database';
import { createCollabServer } from '../server';
import * as roomManager from '../room-manager';
import * as snapshots from '../snapshot-service';

describe('W2 final disconnect', () => {
  const id = '11111111-1111-1111-1111-111111111112';

  it('queues a bounded capture behind a slow save without starting a second writer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const room = roomManager.installRoom(id, new roomManager.Y.Doc());
    const active = new Promise<void>(() => {});
    room.inFlightPersistence = active;
    try {
      for (let i = 0; i < 40; i++) {
        room.doc.getText('default').insert(0, 'x');
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(room.queuedPersistenceSeq).toBe(room.docSeq);
      expect(room.inFlightPersistence).toBe(active);
      expect(room.lastPersistedSeq).toBeLessThan(room.docSeq);
    } finally {
      roomManager.clearAllRooms();
      vi.useRealTimers();
    }
  });

  it('retains the dirty room through a MinIO outage and retries one final commit without another edit', async () => {
    vi.spyOn(database, 'withSystemContext').mockResolvedValue({ fencing_token: 0, content_text: '' });
    vi.spyOn(snapshots, 'loadRoomSnapshot').mockResolvedValue(false);
    const failure = new Error('MinIO unavailable');
    const checkpoint = vi.spyOn(snapshots, 'createVersionCheckpointOnSessionEnd')
      .mockRejectedValueOnce(failure).mockResolvedValue();
    vi.spyOn(snapshots, 'persistRecoverySnapshot').mockResolvedValue();
    try {
      const room = await roomManager.getOrCreateRoom(id);
      room.doc.getText('default').insert(0, 'Keep this');
      await expect(roomManager.removeRoomIfEmpty(id)).rejects.toThrow(failure);
      expect(roomManager.getRoom(id)).toBe(room);
      expect(room.doc.getText('default').toString()).toBe('Keep this');
      await vi.waitFor(() => expect(roomManager.getRoom(id)).toBeUndefined(), { timeout: 3000 });
      expect(checkpoint).toHaveBeenCalledTimes(2);
      expect(checkpoint.mock.calls[0][4]).toBeTruthy();
      expect(checkpoint.mock.calls[1][4]).toBe(checkpoint.mock.calls[0][4]);
    } finally {
      roomManager.clearAllRooms();
      vi.restoreAllMocks();
    }
  });
});

describe('Task 6: Collaboration and Persistence Failure Semantics', () => {
  const docId = '11111111-1111-1111-1111-111111111111';
  const workspaceId = '22222222-2222-2222-2222-222222222222';
  const userId = '33333333-3333-3333-3333-333333333333';
  const internalKey = getEnv().INTERNAL_SERVICE_KEY;

  beforeEach(() => {
    vi.restoreAllMocks();

    vi.spyOn(authority, 'assertVersionActor').mockResolvedValue();
  });

  it.each(['flush', 'restore', 'checkpoint', 'edit'])('isolates and bounds private %s', async action => {
    const { server, internalServer } = createCollabServer();
    const path = '/internal/documents/' + docId + '/' + action;
    await request(server).post(path).set('x-internal-key', internalKey).expect(404);
    await request(internalServer).post(path).expect(401);
    await request(internalServer).post(path).set('x-internal-key', 'incorrect').expect(401);
    await request(internalServer).post(path).set('x-internal-key', internalKey)
      .send({ padding: 'a'.repeat(65536) }).expect(413);
    await request(internalServer).post(path).set('x-internal-key', internalKey)
      .send({ userId, workspaceId, versionNumber: -1, operationId: 'invalid' }).expect(400);
  });

  it('restore endpoint returns HTTP 404 when version is not found', async () => {
    vi.spyOn(roomManager, 'restoreDocument').mockRejectedValue(
      new Error('Version not found'),
    );

    const { internalServer: server } = createCollabServer();

    const res = await request(server)
      .post(`/internal/documents/${docId}/restore`)
      .set('x-internal-key', internalKey)
      .send({ workspaceId, versionNumber: 999, userId });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Version not found');
  });

  it('restore endpoint returns HTTP 409 when StaleFencingTokenError occurs', async () => {
    vi.spyOn(roomManager, 'restoreDocument').mockRejectedValue(
      new StaleFencingTokenError('Stale token: generation superseded'),
    );

    const { internalServer: server } = createCollabServer();

    const res = await request(server)
      .post(`/internal/documents/${docId}/restore`)
      .set('x-internal-key', internalKey)
      .send({ workspaceId, versionNumber: 2, userId });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('Stale token');
  });

  it('restore endpoint redacts raw SQL/database error to HTTP 500 Internal server error', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.spyOn(roomManager, 'restoreDocument').mockRejectedValue(
      new Error('raw postgres error: syntax error at or near SELECT pg_sleep(10) in table "documents"'),
    );

    const { internalServer: server } = createCollabServer();

    const res = await request(server)
      .post(`/internal/documents/${docId}/restore`)
      .set('x-internal-key', internalKey)
      .send({ workspaceId, versionNumber: 1, userId });

    expect(res.status).toBe(500);
    // Security check: client receives safe message, no SQL/postgres leakage
    expect(res.body.error).toBe('Internal server error');
    expect(res.body.error).not.toContain('postgres');
    expect(res.body.error).not.toContain('SELECT');

    consoleSpy.mockRestore();
  });

  it('checkpoint endpoint returns HTTP 400 for archived document', async () => {
    vi.spyOn(roomManager, 'createDocumentCheckpoint').mockRejectedValue(
      new Error('Cannot create version checkpoint for an archived document'),
    );

    const { internalServer: server } = createCollabServer();

    const res = await request(server)
      .post(`/internal/documents/${docId}/checkpoint`)
      .set('x-internal-key', internalKey)
      .send({ workspaceId, userId });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Cannot create version checkpoint for an archived document');
  });

  it('checkpoint endpoint returns HTTP 409 for StaleFencingTokenError', async () => {
    vi.spyOn(roomManager, 'createDocumentCheckpoint').mockRejectedValue(
      new StaleFencingTokenError('Stale token: superseded checkpoint'),
    );

    const { internalServer: server } = createCollabServer();

    const res = await request(server)
      .post(`/internal/documents/${docId}/checkpoint`)
      .set('x-internal-key', internalKey)
      .send({ workspaceId, userId });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('Stale token');
  });

  it('checkpoint endpoint redacts raw server exceptions to HTTP 500 Internal server error', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.spyOn(roomManager, 'createDocumentCheckpoint').mockRejectedValue(
      new Error('MinIO connection refused on s3.internal:9000 secretKey=abc123xyz'),
    );

    const { internalServer: server } = createCollabServer();

    const res = await request(server)
      .post(`/internal/documents/${docId}/checkpoint`)
      .set('x-internal-key', internalKey)
      .send({ workspaceId, userId });

    expect(res.status).toBe(500);
    // Security check: MinIO connection/secret details redacted from client
    expect(res.body.error).toBe('Internal server error');
    expect(res.body.error).not.toContain('MinIO');
    expect(res.body.error).not.toContain('secretKey');

    consoleSpy.mockRestore();
  });
});
