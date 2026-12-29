import { documentAccess, lockAccessRevision, sql, withUserContext, type Database } from '@knowledge/database';
import type { Kysely } from 'kysely';
import { lockActiveSession, type SessionProof } from '@knowledge/database';

export class VersionDenied extends Error {
  constructor(readonly status: 401 | 403 = 403) {
    super('Version operation denied');
  }
}

export type VersionGuard = (publication?: Kysely<Database>) => Promise<void>;

// Only the authenticated private handler constructs this guard. No role or
// permission bit supplied by the API is trusted.
export async function assertVersionActor(userId: string, workspaceId: string, documentId: string,
  publication?: Kysely<Database>, session?: Partial<SessionProof>) {
  async function check(db: Kysely<Database>) {
    if (session && !await lockActiveSession(db, session)) throw new VersionDenied();
    const user = await db.selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst();
    if (!user) throw new VersionDenied(401);
    const rights = await documentAccess(db, workspaceId, [documentId]);
    if (!rights.get(documentId)?.capabilities.canEdit) throw new VersionDenied();
  }
  if (!publication) return withUserContext(userId, check);
  // The W1 writer needs system privileges, but document_access exclusively
  // evaluates the bound actor. Recheck in its transaction before the update.
  await sql`SELECT set_config('app.current_user_id', ${userId}, true)`.execute(publication);
  // The publisher already holds the document row. Serialize with membership
  // and override changes, then read rights in a fresh READ COMMITTED statement.
  if (!await lockAccessRevision(publication, workspaceId)) throw new VersionDenied();
  await check(publication);
}
