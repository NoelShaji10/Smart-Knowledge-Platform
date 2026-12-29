import { createDocument } from '../../apps/api-server/src/lib/document-service';
import { createScopedDb } from '@knowledge/database';
import { getRedisClient } from '@knowledge/redis';
import { vi } from 'vitest';
import * as audit from '../../apps/api-server/src/lib/audit';
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApiApp } from '../../apps/api-server/src/app';
import { runMigrations, getSystemDb, withSystemContext } from '@knowledge/database';
import { registerUser, loginUser } from '@knowledge/auth';
import { createWorkspace } from '../../apps/api-server/src/lib/workspace-service';
import { getOrCreateRoom, removeRoomIfEmpty } from '../../apps/collab-server/src/room-manager';

describe('LOW 7: Audit Coverage (Workspace Deletion & Refresh Events)', () => {
  const app = createApiApp();
  let isDbConnected = false;

  let ownerUser: any;
  let ownerToken: string;
  let workspaceId: string;
  let refreshCookie: string;

  beforeAll(async () => {
    try {
      await runMigrations();
      isDbConnected = true;

      const systemDb = getSystemDb();

      ownerUser = await registerUser(systemDb, {
        email: `audit_cov_owner_${Date.now()}@example.com`,
        password: 'Password123!',
        displayName: 'Audit Cov Owner',
      });

      const ws = await withSystemContext(async (db) => createWorkspace(db, ownerUser.id, 'Audit Cov Workspace'));
      workspaceId = ws.id;

      const loginRes = await loginUser(systemDb, { email: ownerUser.email, password: 'Password123!' });
      ownerToken = loginRes.accessToken;
      refreshCookie = `refreshToken=${loginRes.rawRefreshToken}`;
    } catch {
      isDbConnected = false;
    }
  });

  it.each([false, true])('does not invent an actor for system session history (disconnect hint %s)', async hint => {
    expect(isDbConnected).toBe(true);
    const { id } = await createDocument(createScopedDb(ownerUser.id), {
      workspaceId, createdBy: ownerUser.id, title: 'Maintenance', contentText: '',
    });
    const room = await getOrCreateRoom(id);
    room.doc.getText('default').insert(0, 'System update');
    await removeRoomIfEmpty(id, hint ? ownerUser.id : undefined);
    await withSystemContext(async db => {
      const events = await db.selectFrom('audit_events').select('actor_id')
        .where('resource_id', '=', id).where('action', '=', 'document.version.created').execute();
      expect(events).toEqual([{ actor_id: null }]);
      const versions = await db.selectFrom('document_versions').select('created_by')
        .where('document_id', '=', id).where('trigger', '=', 'session_end').execute();
      expect(versions).toEqual([{ created_by: null }]);
    });
  });

  it('rolls back document creation on failure before or after audit insert', async () => {
    expect(isDbConnected).toBe(true);
    for (const after of [false, true]) {
      const emit = audit.emitAuditEvent;
      let id: string | undefined;
      const spy = vi.spyOn(audit, 'emitAuditEvent').mockImplementationOnce(async (db, event) => {
        id = event.resourceId;
        if (after) await emit(db, event);
        throw new Error('injected audit failure');
      });
      try {
        await request(app).post('/api/v1/workspaces/' + workspaceId + '/documents')
          .set('Authorization', 'Bearer ' + ownerToken).send({ title: 'rollback' }).expect(500);
        expect(id).toBeTruthy();
        await withSystemContext(async db => {
          expect.soft(await db.selectFrom('documents').where('id', '=', id!).select('id').execute()).toEqual([]);
          expect.soft(await db.selectFrom('audit_events').where('resource_id', '=', id!).select('id').execute()).toEqual([]);
        });
      } finally { spy.mockRestore(); }
    }
  });

  it('retries ticket audit with one event after a transient error', async () => {
    const doc = await createDocument(createScopedDb(ownerUser.id), {
      title: 'ticket', createdBy: ownerUser.id, workspaceId,
    });
    const spy = vi.spyOn(audit, 'emitAuditEvent').mockRejectedValueOnce(new Error('audit unavailable'));
    try {
      const ticket = await request(app).post('/api/v1/ws/ticket').set('Authorization', 'Bearer ' + ownerToken)
        .send({ workspaceId, documentId: doc.id }).expect(200);
      expect(spy).toHaveBeenCalledTimes(2);
      const events = await withSystemContext(db => db.selectFrom('audit_events').selectAll()
        .where('resource_id', '=', doc.id).where('action', '=', 'ws.ticket.issued').execute());
      expect(events).toHaveLength(1);
      expect(JSON.stringify(events)).not.toContain(ticket.body.ticket);
      await getRedisClient().del('ws_ticket:' + ticket.body.ticket);
    } finally { spy.mockRestore(); }
  });

  it('emits auth.token.refreshed audit event on token refresh', async () => {
    if (!isDbConnected) return;

    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [refreshCookie]);

    expect(res.status).toBe(200);

    const systemDb = getSystemDb();
    const auditEvents = await withSystemContext(async (db) => {
      return db
        .selectFrom('audit_events')
        .where('action', '=', 'auth.token.refreshed')
        .where('actor_id', '=', ownerUser.id)
        .selectAll()
        .execute();
    });

    expect(auditEvents).toHaveLength(1);
  });

  it('emits workspace.deleted audit event on workspace deletion', async () => {
    if (!isDbConnected) return;

    const res = await request(app)
      .delete(`/api/v1/workspaces/${workspaceId}`)
      .set('Authorization', `Bearer ${ownerToken}`);

    expect(res.status).toBe(200);

    const systemDb = getSystemDb();
    const auditEvents = await withSystemContext(async (db) => {
      return db
        .selectFrom('audit_events')
        .where('workspace_id', '=', workspaceId)
        .where('action', '=', 'workspace.deleted')
        .selectAll()
        .execute();
    });

    expect(auditEvents.length).toBe(1);
    expect(auditEvents[0].actor_id).toBe(ownerUser.id);
  });
});
