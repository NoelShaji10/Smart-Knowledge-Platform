import { emitAuditEvent } from './audit';
import { AppError } from '../middleware/error-handler';
import { ScopedDb, documentAccess } from '@knowledge/database';
import { sql } from 'kysely';
import { WorkspaceRole, DocumentRole } from '@knowledge/types';

export interface DocumentCapabilities {
  canRead: boolean;
  canEdit: boolean;
  canMove: boolean;
  canArchive: boolean;
  canManagePermissions: boolean;
}

export interface EffectiveDocumentRoleResult {
  workspaceRole: WorkspaceRole;
  documentOverrideRole: DocumentRole | null;
  effectiveRole: WorkspaceRole | DocumentRole;
  isDenied: boolean;
  capabilities: DocumentCapabilities;
}

/**
  * Resolve authoritatively the effective document role and capabilities for a user in a workspace.
  * Validates workspaceId + documentId match and queries PostgreSQL DB via ScopedDb.
  */
export async function getEffectiveDocumentRole(
  scopedDb: ScopedDb,
  workspaceId: string,
  documentId: string,
  userId: string,
): Promise<EffectiveDocumentRoleResult | null> {
  if (scopedDb.userId !== userId) return null;
  return scopedDb.execute(async db =>
    (await documentAccess(db, workspaceId, [documentId])).get(documentId) ?? null);
}

/**
  * Set or update a document-level permission override.
  * Authorization is rechecked by RLS at the write.
  */
export async function setDocumentPermission(
  scopedDb: ScopedDb,
  workspaceId: string,
  documentId: string,
  targetUserId: string,
  role: DocumentRole,
  actorUserId: string,
) {
  return scopedDb.execute(async (db) => {
    const actorRole = (await documentAccess(db, workspaceId, [documentId])).get(documentId);
    if (actorUserId !== scopedDb.userId || !actorRole?.capabilities.canManagePermissions) {
      throw new AppError('Document permission management denied', 403);
    }
    const allowed = await sql<{ ok: boolean }>`SELECT public.may_set_document_role(
      ${documentId}::uuid, ${targetUserId}::uuid) AS ok`.execute(db);
    if (!allowed.rows[0]?.ok) throw new AppError('Document permission target denied', 403);

    // Upsert document_permissions
    const existing = await db
      .selectFrom('document_permissions')
      .where('document_id', '=', documentId)
      .where('user_id', '=', targetUserId)
      .select(['role'])
      .executeTakeFirst();

    await emitAuditEvent(db, {
      ...scopedDb.auditContext, workspaceId, actorId: actorUserId,
      action: existing ? 'permission.changed' : 'permission.granted',
      resourceType: 'document', resourceId: documentId, metadata: { targetUserId, role },
    });

    if (existing) {
      return db
        .updateTable('document_permissions')
        .set({
          role,
          granted_by: actorUserId,
          created_at: new Date(),
        })
        .where('document_id', '=', documentId)
        .where('user_id', '=', targetUserId)
        .returningAll()
        .executeTakeFirstOrThrow();
    }

    return db
      .insertInto('document_permissions')
      .values({
        document_id: documentId,
        user_id: targetUserId,
        role,
        granted_by: actorUserId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  });
}

/**
  * Remove a document-level permission override.
  * Authorization is rechecked by RLS at the write.
  */
export async function removeDocumentPermission(
  scopedDb: ScopedDb,
  workspaceId: string,
  documentId: string,
  targetUserId: string,
  actorUserId: string,
) {
  return scopedDb.execute(async (db) => {
    const actorRole = (await documentAccess(db, workspaceId, [documentId])).get(documentId);
    if (actorUserId !== scopedDb.userId || !actorRole?.capabilities.canManagePermissions) {
      throw new AppError('Document permission management denied', 403);
    }
    const allowed = await sql<{ ok: boolean }>`SELECT public.may_set_document_role(
      ${documentId}::uuid, ${targetUserId}::uuid) AS ok`.execute(db);
    if (!allowed.rows[0]?.ok) throw new AppError('Document permission target denied', 403);

    // 2. Delete override
    const deleted = await db
      .deleteFrom('document_permissions')
      .where('document_id', '=', documentId)
      .where('user_id', '=', targetUserId)
      .executeTakeFirst();

    if (deleted.numDeletedRows > 0n) {
      await emitAuditEvent(db, {
        ...scopedDb.auditContext, workspaceId, actorId: actorUserId, action: 'permission.revoked',
        resourceType: 'document', resourceId: documentId, metadata: { targetUserId },
      });
    }
    return { ok: true };
  });
}

/**
  * List document-level permission overrides for a document.
  */
export async function getDocumentPermissions(
  scopedDb: ScopedDb,
  workspaceId: string,
  documentId: string,
  actorUserId: string,
) {
  return scopedDb.execute(async (db) => {
    const actorRole = (await documentAccess(db, workspaceId, [documentId])).get(documentId);
    if (scopedDb.userId !== actorUserId || !actorRole?.capabilities.canManagePermissions) {
      throw new Error('Access denied to document');
    }

    return db
      .selectFrom('document_permissions')
      .innerJoin('users', 'users.id', 'document_permissions.user_id')
      .leftJoin('workspace_members', (join) =>
        join
          .onRef('workspace_members.user_id', '=', 'document_permissions.user_id')
          .on('workspace_members.workspace_id', '=', workspaceId),
      )
      .where('document_permissions.document_id', '=', documentId)
      .select([
        'users.id',
        'users.email',
        'users.display_name',
        'document_permissions.role',
        'document_permissions.granted_by',
        'document_permissions.created_at',
        'workspace_members.role as workspace_role',
      ])
      .execute();
  });
}
