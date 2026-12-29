import { sql, type Kysely } from 'kysely';
import type { Database } from './types';

export interface SessionProof {
  sessionId: string;
  accessExpiresAt: number;
}

// The transaction must already be bound to the authenticated user.
export async function lockActiveSession(db: Kysely<Database>, proof: Partial<SessionProof>) {
  if (!db.isTransaction || !proof.sessionId || !Number.isSafeInteger(proof.accessExpiresAt) ||
      Number(proof.accessExpiresAt) <= Date.now()) return false;
  const result = await sql<{ active: boolean }>`
    SELECT public.lock_active_session(${proof.sessionId}::uuid) AS active
  `.execute(db);
  return result.rows[0]?.active === true && Number(proof.accessExpiresAt) > Date.now();
}
