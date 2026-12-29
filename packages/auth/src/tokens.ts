import crypto from 'crypto';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { Kysely, sql } from 'kysely';
import { getEnv } from '@knowledge/config';
import { Database, withSystemContext, emitAuditEvent } from '@knowledge/database';

export class TokenReuseError extends Error {
  constructor(message = 'Refresh token reuse detected') {
    super(message);
    this.name = 'TokenReuseError';
  }
}

export function logoutSession(
  rawToken: string,
  scope: 'current' | 'all',
  context: { ipAddress?: string; userAgent?: string },
) {
  return withSystemContext(async db => {
    const info = await revokeRefreshTokenByRaw(db, rawToken);
    if (!info) return false;
    if (scope === 'all') await revokeAllUserTokens(db, info.userId);
    await emitAuditEvent(db, {
      workspaceId: null, actorId: info.userId, action: 'auth.logout',
      resourceType: 'session', resourceId: scope === 'all' ? info.userId : info.familyId,
      metadata: scope === 'all' ? { scope } : undefined,
      ipAddress: context.ipAddress, userAgent: context.userAgent,
    });
    return true;
  });
}

export interface WorkspaceClaim {
  id: string;
  role: string;
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function issueAccessToken(
  user: { id: string; email: string; emailVerified?: boolean },
  workspaces: WorkspaceClaim[] = [],
  sessionId?: string,
): string {
  const env = getEnv();
  return jwt.sign(
    {
      sub: user.id,
      sid: sessionId,
      email: user.email,
      email_verified: Boolean(user.emailVerified),
      workspaces,
    },
    env.JWT_SECRET,
    {
      expiresIn: env.JWT_ACCESS_EXPIRY as jwt.SignOptions['expiresIn'],
    },
  );
}

export function verifyAccessToken(token: string): JwtPayload {
  const env = getEnv();
  return jwt.verify(token, env.JWT_SECRET) as JwtPayload;
}

export async function issueRefreshToken(
  db: Kysely<Database>,
  userId: string,
  existingFamilyId?: string,
): Promise<{ rawToken: string; familyId: string; expiresAt: Date }> {
  const env = getEnv();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const familyId = existingFamilyId || crypto.randomUUID();

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + env.JWT_REFRESH_EXPIRY_DAYS);

  await withSystemContext(async (sysDb) => {
    const account = await sysDb.selectFrom('users').select('disabled')
      .where('id', '=', userId).forUpdate().executeTakeFirst();
    if (!account || account.disabled) throw new Error('Invalid email or password');
    await sysDb.insertInto('auth_sessions').values({
      user_id: userId, family_id: familyId, expires_at: expiresAt, revoked_at: null,
    }).execute();
    await sysDb
      .insertInto('refresh_tokens')
      .values({
        user_id: userId,
        family_id: familyId,
        token_hash: tokenHash,
        expires_at: expiresAt,
      })
      .execute();
  }, db);

  return { rawToken, familyId, expiresAt };
}

// Discover the immutable identity first, then serialize all mutations in
// account → family → refresh row order, including concurrent logout-all.
async function lockFamily(db: Kysely<Database>, tokenHash: string) {
  const identity = await db.selectFrom('refresh_tokens').select(['user_id', 'family_id'])
    .where('token_hash', '=', tokenHash).executeTakeFirst();
  if (!identity) return;
  const user = await db.selectFrom('users').select('disabled').where('id', '=', identity.user_id)
    .forUpdate().executeTakeFirst();
  if (!user || user.disabled) return;
  return db.selectFrom('auth_sessions').selectAll().where('family_id', '=', identity.family_id)
    .where('user_id', '=', identity.user_id).forUpdate().executeTakeFirst();
}

export async function rotateRefreshToken(
  dbOrToken: Kysely<Database> | string,
  oldRawToken?: string,
  auditContext?: { ipAddress?: string; userAgent?: string },
): Promise<{ accessToken: string; rawRefreshToken: string; expiresAt: Date }> {
  const tokenToUse = typeof dbOrToken === 'string' ? dbOrToken : oldRawToken!;
  const oldHash = hashToken(tokenToUse);

  const res = await withSystemContext(async (systemDb) => {
    const family = await lockFamily(systemDb, oldHash);
    if (!family) return { error: new Error('Invalid refresh token') };
    const tokenRow = await systemDb
      .selectFrom('refresh_tokens')
      .where('token_hash', '=', oldHash)
      .where('family_id', '=', family.family_id)
      .where('user_id', '=', family.user_id)
      .selectAll()
      .forUpdate()
      .executeTakeFirst();

    if (!tokenRow) {
      return { error: new Error('Invalid refresh token') };
    }

    // 2. Reuse detection: if revoked_at IS NOT NULL, revoke entire family!
    if (tokenRow.revoked_at !== null) {
      await revokeTokenFamily(systemDb, tokenRow.family_id);

      await emitAuditEvent(systemDb, {
        ...auditContext, workspaceId: null, actorId: tokenRow.user_id, action: 'auth.token.reuse_detected',
        resourceType: 'session', resourceId: tokenRow.family_id,
      });
      return { reuse: true };
    }

    // 3. Expiration check
    if (family.revoked_at || family.expires_at <= new Date() || tokenRow.expires_at <= new Date()) {
      return { error: new Error('Expired refresh token') };
    }

    // 4. Revoke current token
    const now = new Date();
    await systemDb
      .updateTable('refresh_tokens')
      .set({ revoked_at: now })
      .where('id', '=', tokenRow.id)
      .execute();

    // 5. Fetch user & workspaces for new access token
    const user = await systemDb
      .selectFrom('users')
      .where('id', '=', tokenRow.user_id)
      .select(['id', 'email', 'email_verified'])
      .executeTakeFirst();

    if (!user) {
      return { error: new Error('User not found') };
    }

    const memberships = await systemDb
      .selectFrom('workspace_members')
      .where('user_id', '=', user.id)
      .select(['workspace_id as id', 'role'])
      .execute();

    // 6. Issue replacement token with same family_id
    const env = getEnv();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const newHash = hashToken(rawToken);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + env.JWT_REFRESH_EXPIRY_DAYS);

    await systemDb.updateTable('auth_sessions').set({ expires_at: expiresAt })
      .where('family_id', '=', family.family_id).execute();
    await systemDb
      .insertInto('refresh_tokens')
      .values({
        user_id: user.id,
        family_id: tokenRow.family_id,
        token_hash: newHash,
        expires_at: expiresAt,
      })
      .execute();

    const accessToken = issueAccessToken(
      { id: user.id, email: user.email, emailVerified: user.email_verified },
      memberships,
      family.family_id,
    );

    await emitAuditEvent(systemDb, {
      ...auditContext, workspaceId: null, actorId: user.id, action: 'auth.token.refreshed',
      resourceType: 'session', resourceId: tokenRow.family_id,
    });
    return {
      accessToken,
      rawRefreshToken: rawToken,
      expiresAt,
    };
  });

  if ('reuse' in res) {
    throw new TokenReuseError();
  }
  if ('error' in res) {
    throw res.error;
  }
  return res;
}

export async function revokeTokenFamily(dbOrFamilyId: Kysely<Database> | string, familyId?: string): Promise<void> {
  const targetFamilyId = typeof dbOrFamilyId === 'string' ? dbOrFamilyId : familyId!;
  return withSystemContext(async (systemDb) => {
    await systemDb.updateTable('auth_sessions').set({ revoked_at: new Date() })
      .where('family_id', '=', targetFamilyId).where('revoked_at', 'is', null).execute();
    await systemDb
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date() })
      .where('family_id', '=', targetFamilyId)
      .where('revoked_at', 'is', null)
      .execute();
  }, typeof dbOrFamilyId === 'string' ? undefined : dbOrFamilyId);
}

export async function revokeAllUserTokens(dbOrUserId: Kysely<Database> | string, userId?: string): Promise<void> {
  const targetUserId = typeof dbOrUserId === 'string' ? dbOrUserId : userId!;
  return withSystemContext(async (systemDb) => {
    await systemDb.selectFrom('users').select('id').where('id', '=', targetUserId).forUpdate().execute();
    await systemDb.updateTable('auth_sessions').set({ revoked_at: new Date() })
      .where('user_id', '=', targetUserId).where('revoked_at', 'is', null).execute();
    await systemDb
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date() })
      .where('user_id', '=', targetUserId)
      .where('revoked_at', 'is', null)
      .execute();
  }, typeof dbOrUserId === 'string' ? undefined : dbOrUserId);
}

export async function revokeRefreshTokenByRaw(
  dbOrToken: Kysely<Database> | string,
  rawToken?: string,
): Promise<{ userId: string; familyId: string } | null> {
  const tokenToUse = typeof dbOrToken === 'string' ? dbOrToken : rawToken!;
  const tokenHash = hashToken(tokenToUse);

  return withSystemContext(async (systemDb) => {
    const family = await lockFamily(systemDb, tokenHash);
    if (!family || family.revoked_at || family.expires_at <= new Date()) return null;
    const tokenRow = await systemDb
      .selectFrom('refresh_tokens')
      .where('token_hash', '=', tokenHash)
      .where('family_id', '=', family.family_id)
      .where('user_id', '=', family.user_id)
      .select(['id', 'user_id', 'family_id', 'revoked_at', 'expires_at'])
      .forUpdate()
      .executeTakeFirst();

    if (!tokenRow) return null;

    await revokeTokenFamily(systemDb, tokenRow.family_id);
    if (tokenRow.revoked_at || tokenRow.expires_at <= new Date()) return null;

    return { userId: tokenRow.user_id, familyId: tokenRow.family_id };
  }, typeof dbOrToken === 'string' ? undefined : dbOrToken);
}
