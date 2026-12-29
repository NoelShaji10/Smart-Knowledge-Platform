import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loginUser, logoutSession, registerUser, rotateRefreshToken, verifyAccessToken } from '@knowledge/auth';
import { lockActiveSession, runMigrations, sql, withUserContext } from '@knowledge/database';

describe('authoritative session admission', () => {
  it('isolates users, honors access expiry and holds the family lock through admission', async () => {
    await runMigrations();
    const credentials = { email: randomUUID() + '@example.com', password: 'Password123!' };
    const user = await registerUser({ ...credentials, displayName: 'Admission' });
    const login = await loginUser(credentials);
    const claims = verifyAccessToken(login.accessToken);
    const proof = { sessionId: claims.sid, accessExpiresAt: claims.exp! * 1000 };
    expect(await withUserContext(randomUUID(), db => lockActiveSession(db, proof))).toBe(false);
    await withUserContext(user.id, async db => {
      expect(await lockActiveSession(db, { ...proof, accessExpiresAt: Date.now() - 1 })).toBe(false);
      expect(await lockActiveSession(db, proof)).toBe(true);
      const rows = await db.selectFrom('auth_sessions').select('family_id').execute();
      expect(rows).toEqual([]);
      const result = await sql<{ held: boolean }>`
        SELECT EXISTS(SELECT FROM pg_locks WHERE pid = pg_backend_pid()
          AND relation = 'public.auth_sessions'::regclass AND mode = 'RowShareLock' AND granted) AS held
      `.execute(db);
      expect(result.rows[0].held).toBe(true);
    });
    await logoutSession(login.rawRefreshToken, 'current', {});
    expect(await withUserContext(user.id, db => lockActiveSession(db, proof))).toBe(false);
  });

  it('leaves no usable family after logout races a refresh', async () => {
    await runMigrations();
    const credentials = { email: randomUUID() + '@example.com', password: 'Password123!' };
    const user = await registerUser({ ...credentials, displayName: 'Concurrent cutoff' });
    const login = await loginUser(credentials);
    const [rotation, logout] = await Promise.allSettled([
      rotateRefreshToken(login.rawRefreshToken), logoutSession(login.rawRefreshToken, 'current', {}),
    ]);
    expect(logout.status).toBe('fulfilled');
    if (rotation.status === 'rejected') expect(rotation.reason.message).toMatch(/reuse|Invalid refresh/);
    else await expect(rotateRefreshToken(rotation.value.rawRefreshToken)).rejects.toThrow('reuse');
    const claims = verifyAccessToken(login.accessToken);
    expect(await withUserContext(user.id, db => lockActiveSession(db, {
      sessionId: claims.sid, accessExpiresAt: claims.exp! * 1000,
    }))).toBe(false);
  });
});
