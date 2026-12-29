import { Kysely, Transaction } from 'kysely';
import { Database } from './types';
import { withUserContext } from './client';
import type { SessionProof } from './session';

export interface ScopedDb {
  readonly session?: SessionProof;
  /**
   * Execute a callback within a transaction that has
   * SET LOCAL app.current_user_id = '<userId>'.
   * This is the default way to query the database from an authenticated route handler.
   * RLS policies are enforced for every query inside the callback.
   */
  execute<T>(fn: (db: Kysely<Database> | Transaction<Database>) => Promise<T>): Promise<T>;

  /** The user ID this scoped DB is bound to. */
  readonly userId: string;
  readonly auditContext?: { ipAddress?: string; userAgent?: string };
}

export function createScopedDb(userId: string, auditContext?: ScopedDb['auditContext'], session?: SessionProof): ScopedDb {
  return {
    session,
    userId,
    auditContext,
    execute: <T>(fn: (db: Kysely<Database> | Transaction<Database>) => Promise<T>): Promise<T> => {
      return withUserContext(userId, fn);
    },
  };
}
