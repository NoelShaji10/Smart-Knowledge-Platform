import { verifyAccessToken } from '@knowledge/auth';
import { createScopedDb } from '@knowledge/database';

export function sessionScope(token: string) {
  const claims = verifyAccessToken(token);
  if (!claims.sub || !claims.sid || !claims.exp) throw new Error('Missing test session');
  return createScopedDb(claims.sub, undefined, {
    sessionId: claims.sid, accessExpiresAt: claims.exp * 1000,
  });
}
