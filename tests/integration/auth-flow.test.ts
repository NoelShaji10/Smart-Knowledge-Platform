import { liveEdit } from './fixtures/live-edit';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import { createApiApp } from '../../apps/api-server/src/app';
import { runMigrations, getSystemDb, withSystemContext } from '@knowledge/database';
import { getRedisClient } from '@knowledge/redis';
import * as emailModule from '@knowledge/email';
import { loginUser, registerUser, rotateRefreshToken, verifyAccessToken, issueAccessToken } from '@knowledge/auth';
import * as database from '@knowledge/database';
import { randomUUID } from 'node:crypto';

describe('Auth Flow & Session Persistence Integration Tests', () => {
  const app = createApiApp();
  let isDbConnected = false;

  beforeAll(async () => {
    vi.spyOn(emailModule, 'getEmailTransport').mockReturnValue(new emailModule.MockEmailTransport());

    try {
      const redis = getRedisClient();
      const keys = await redis.keys('rate:register*');
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } catch {}

    try {
      await runMigrations();
      isDbConnected = true;
    } catch {
      isDbConnected = false;
    }
  });

  const testEmail = `auth_flow_${Date.now()}_${Math.floor(Math.random() * 10000)}@example.com`;
  const testPassword = 'Password123!';
  let refreshCookie: string;
  let accessToken: string;
  let userId: string;
  let createdWorkspaceId: string;
  let createdDocId: string;

  it('POST /api/v1/auth/register creates user and returns access token + cookie', async () => {
    if (!isDbConnected) return;

    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: testEmail,
        password: testPassword,
        displayName: 'Auth Flow User',
      });

    expect(res.status).toBe(201);
    expect(res.body.user).toBeDefined();
    expect(res.body.user.email).toBe(testEmail);
    expect(res.body.accessToken).toBeDefined();
    userId = res.body.user.id;
    accessToken = res.body.accessToken;

    const cookies = res.get('Set-Cookie');
    expect(cookies).toBeDefined();
    refreshCookie = cookies?.find((c: string) => c.startsWith('refreshToken=')) || '';
    expect(refreshCookie).toContain('HttpOnly');
  });

  it('GET /api/v1/auth/me with valid access token returns 200 and user profile using RLS context', async () => {
    if (!isDbConnected) return;

    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.user).toBeDefined();
    expect(res.body.user.id).toBe(userId);
    expect(res.body.user.email).toBe(testEmail);
    expect(res.body.user.displayName).toBe('Auth Flow User');
  });

  it('GET /api/v1/auth/me without Bearer token returns 401 Unauthorized', async () => {
    if (!isDbConnected) return;

    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
  });

  it('POST /api/v1/auth/refresh rotates token using cookie and enables subsequent GET /me calls', async () => {
    if (!isDbConnected) return;

    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [refreshCookie]);

    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeDefined();
    accessToken = res.body.accessToken;

    const cookies = res.get('Set-Cookie');
    refreshCookie = cookies?.find((c: string) => c.startsWith('refreshToken=')) || '';

    // Verify newly rotated token successfully hydrates /auth/me profile
    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body.user.id).toBe(userId);
  });

  it('POST /api/v1/workspaces creates workspace in PostgreSQL database', async () => {
    if (!isDbConnected) return;

    const res = await request(app)
      .post('/api/v1/workspaces')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'Persisted Test Workspace' });

    expect(res.status).toBe(201);
    expect(res.body.workspace).toBeDefined();
    expect(res.body.workspace.name).toBe('Persisted Test Workspace');
    createdWorkspaceId = res.body.workspace.id;

    // Direct DB assertion: check row exists in PostgreSQL
    const dbRow = await withSystemContext(async (sysDb) => {
      return sysDb
        .selectFrom('workspaces')
        .where('id', '=', createdWorkspaceId)
        .selectAll()
        .executeTakeFirst();
    });

    expect(dbRow).toBeDefined();
    expect(dbRow?.name).toBe('Persisted Test Workspace');
  });

  it('GET /api/v1/workspaces returns persisted workspaces after fresh session refresh', async () => {
    if (!isDbConnected) return;

    // Simulate session reload: refresh token -> get new access token -> fetch workspaces
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [refreshCookie]);

    expect(refreshRes.status).toBe(200);
    refreshCookie = refreshRes.get('Set-Cookie')?.find((c: string) => c.startsWith('refreshToken=')) || '';
    accessToken = refreshRes.body.accessToken;

    const wsRes = await request(app)
      .get('/api/v1/workspaces')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(wsRes.status).toBe(200);
    expect(wsRes.body.workspaces).toBeDefined();
    expect(wsRes.body.workspaces.length).toBeGreaterThan(0);

    const found = wsRes.body.workspaces.find((w: any) => w.id === createdWorkspaceId);
    expect(found).toBeDefined();
    expect(found.name).toBe('Persisted Test Workspace');
  });

  it('document creation, update, and retrieval persist in PostgreSQL across requests', async () => {
    if (!isDbConnected) return;

    // 1. Create document
    const createRes = await request(app)
      .post(`/api/v1/workspaces/${createdWorkspaceId}/documents`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ title: 'Persistent Doc Title', contentText: '<p>Initial Content</p>' });

    expect(createRes.status).toBe(201);
    createdDocId = createRes.body.document.id;

    // 2. Update document content
    const patchRes = await request(app)
      .patch(`/api/v1/workspaces/${createdWorkspaceId}/documents/${createdDocId}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .set('X-Edit-Session', (await liveEdit(app, accessToken, createdWorkspaceId, createdDocId)).handle)
      .send({ title: 'Updated Persistent Title', contentText: '<p>Updated Rich Text Content</p>' });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.document.title).toBe('Updated Persistent Title');
    expect(patchRes.body.document.content_text).toBe('<p>Updated Rich Text Content</p>');

    // 3. Direct DB assertion: inspect PostgreSQL document row
    const dbDocRow = await withSystemContext(async (sysDb) => {
      return sysDb
        .selectFrom('documents')
        .where('id', '=', createdDocId)
        .selectAll()
        .executeTakeFirst();
    });

    expect(dbDocRow).toBeDefined();
    expect(dbDocRow?.title).toBe('Updated Persistent Title');
    expect(dbDocRow?.content_text).toBe('<p>Updated Rich Text Content</p>');

    // 4. Simulate navigation away and return: GET document
    const getRes = await request(app)
      .get(`/api/v1/workspaces/${createdWorkspaceId}/documents/${createdDocId}`)
      .set('Authorization', `Bearer ${accessToken}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.document.title).toBe('Updated Persistent Title');
    expect(getRes.body.document.content_text).toBe('<p>Updated Rich Text Content</p>');
  });

  it('limits account disable to the operator and never restores terminated families', async () => {
    expect(isDbConnected).toBe(true);
    const credentials = { email: randomUUID() + '@example.com', password: testPassword };
    const user = await registerUser({ ...credentials, displayName: 'Disable test' });
    const sessions = await Promise.all([loginUser(credentials), loginUser(credentials)]);
    await expect(withSystemContext(db => db.updateTable('users').set({ disabled: true })
      .where('id', '=', user.id).execute())).rejects.toMatchObject({ code: '42501' });
    const operator = database.getMigrationPgPool();
    const setDisabled = (value: boolean) => operator.query('UPDATE users SET disabled=$1 WHERE id=$2', [value, user.id]);
    await setDisabled(true);
    try {
      await expect(loginUser(credentials)).rejects.toThrow('Invalid email or password');
      const state = await operator.query(`
        SELECT (SELECT count(*)::int FROM auth_sessions WHERE user_id=$1 AND revoked_at IS NULL) AS sessions,
               (SELECT count(*)::int FROM refresh_tokens WHERE user_id=$1 AND revoked_at IS NULL) AS tokens
      `, [user.id]);
      expect(state.rows[0]).toEqual({ sessions: 0, tokens: 0 });
    } finally { await setDisabled(false); }
    for (const session of sessions) {
      await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer ' + session.accessToken).expect(401);
      await expect(rotateRefreshToken(session.rawRefreshToken)).rejects.toThrow();
    }
    const fresh = await loginUser(credentials);
    await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer ' + fresh.accessToken).expect(200);
  });

  it('keeps one rolling family and fails closed on legacy credentials, expiry or an unavailable gate', async () => {
    expect(isDbConnected).toBe(true);
    const credentials = { email: randomUUID() + '@example.com', password: testPassword };
    const user = await registerUser({ ...credentials, displayName: 'Expiry test' });
    const first = await loginUser(credentials);
    const family = verifyAccessToken(first.accessToken).sid;
    const me = (token: string) => request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer ' + token);
    await me(issueAccessToken(user)).expect(401);
    const setExpiry = (expires_at: Date) => withSystemContext(db => db.updateTable('auth_sessions')
      .set({ expires_at }).where('family_id', '=', family).execute());
    await setExpiry(new Date(Date.now() + 60000));
    const rotated = await rotateRefreshToken(first.rawRefreshToken);
    expect(verifyAccessToken(rotated.accessToken).sid).toBe(family);
    const row = await withSystemContext(db => db.selectFrom('auth_sessions').select('expires_at')
      .where('family_id', '=', family).executeTakeFirstOrThrow());
    expect(row.expires_at).toEqual(rotated.expiresAt);
    expect(row.expires_at.getTime()).toBeGreaterThan(Date.now() + 60000);
    const unavailable = vi.spyOn(database, 'lockActiveSession').mockRejectedValueOnce(new Error('unavailable'));
    try { await me(rotated.accessToken).expect(503); } finally { unavailable.mockRestore(); }
    await setExpiry(new Date(0));
    await me(rotated.accessToken).expect(401);
    await expect(rotateRefreshToken(rotated.rawRefreshToken)).rejects.toThrow('Expired');
  });

  it.each(['logout', 'logout-all', 'reuse'])('enforces %s on issued access tokens across two devices', async action => {
    expect(isDbConnected).toBe(true);
    const credentials = { email: randomUUID() + '@example.com', password: testPassword };
    await registerUser({ ...credentials, displayName: 'Session cutoff' });
    const first = await loginUser(credentials);
    const second = await loginUser(credentials);
    const me = (token: string) => request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer ' + token);
    const rotated = await rotateRefreshToken(first.rawRefreshToken);
    await me(rotated.accessToken).expect(200);
    if (action === 'reuse') {
      await expect(rotateRefreshToken(first.rawRefreshToken)).rejects.toThrow('reuse');
    } else {
      await request(app).post('/api/v1/auth/' + action)
        .set('Cookie', ['refreshToken=' + rotated.rawRefreshToken]).expect(200);
    }
    await me(second.accessToken).expect(action === 'logout-all' ? 401 : 200);
    await me(first.accessToken).expect(401);
    await me(rotated.accessToken).expect(401);
  });

  it('POST /api/v1/auth/logout succeeds and invalidates refresh token', async () => {
    if (!isDbConnected) return;

    const res = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', [refreshCookie]);

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [refreshCookie]);

    expect(refreshRes.status).toBe(401);
  });
});
