import { sql, type Kysely } from 'kysely';
import type { WorkspaceRole, DocumentRole } from '@knowledge/types';
import type { Database } from './types';

interface AccessRow {
  document_id: string;
  workspace_role: WorkspaceRole;
  override_role: DocumentRole | null;
  can_read: boolean;
  can_edit: boolean;
  can_move: boolean;
  can_archive: boolean;
  can_manage: boolean;
}

/** Run inside a user-scoped transaction. Missing IDs and absent memberships confer no rights. */
export async function documentAccess(db: Kysely<Database>, workspaceId: string, ids: readonly string[]) {
  const result = await sql<AccessRow>`SELECT * FROM public.document_access(
    ${workspaceId}::uuid, ${ids}::uuid[])`.execute(db);
  return new Map(result.rows.map(row => [row.document_id, {
    workspaceRole: row.workspace_role,
    documentOverrideRole: row.override_role,
    effectiveRole: row.workspace_role === 'owner' ? row.workspace_role : row.override_role ?? row.workspace_role,
    isDenied: !row.can_read,
    capabilities: {
      canRead: row.can_read, canEdit: row.can_edit, canMove: row.can_move,
      canArchive: row.can_archive, canManagePermissions: row.can_manage,
    },
  }]));
}

/** Hold until this transaction finishes. Use text to preserve the full int8. */
export async function lockAccessRevision(db: Kysely<Database>, workspaceId: string) {
  if (!db.isTransaction) throw new Error('Access revision requires a transaction');
  const result = await sql<{ revision: string | null }>`SELECT public.lock_access_revision(${workspaceId}::uuid) AS revision`.execute(db);
  return result.rows[0]?.revision ?? null;
}
