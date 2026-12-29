import * as Y from 'yjs';

import { ScopedDb } from '@knowledge/database';
import { VersionTrigger } from '@knowledge/types';
import { getEnv } from '@knowledge/config';
import { loadVersionSnapshot } from '@knowledge/storage';
import { AppError } from '../middleware/error-handler';

/**
 * Create a manual (or system-triggered) version checkpoint for a document.
 * Validates document belongs to workspaceId and is not archived.
 * Delegates to Collab Server under unified per-document distributed lock (Option A),
 * guaranteeing that live room state flush and version allocation occur atomically without race conditions.
 */
export async function createVersionCheckpoint(
  scopedDb: ScopedDb,
  workspaceId: string,
  documentId: string,
  userId: string,
  trigger: VersionTrigger = 'manual',
  operationId?: string,
) {
  if (userId !== scopedDb.userId) throw new AppError('Version operation denied', 403);
  // Pre-flight check: ensure document exists in workspace and is not archived
  const doc = await scopedDb.execute(async (db) => {
    return await db
      .selectFrom('documents')
      .where('id', '=', documentId)
      .where('workspace_id', '=', workspaceId)
      .select(['id', 'is_archived'])
      .executeTakeFirst();
  });

  if (!doc) {
    throw new AppError('Document not found', 404);
  }

  if (doc.is_archived) {
    throw new AppError('Cannot create version checkpoint for an archived document', 400);
  }

  const env = getEnv();
  const checkpointController = new AbortController();
  const checkpointTimeout = setTimeout(() => checkpointController.abort(), 10000);

  try {
    const res = await fetch(`${env.COLLAB_INTERNAL_URL}/internal/documents/${documentId}/checkpoint`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-key': env.INTERNAL_SERVICE_KEY,
      },
      body: JSON.stringify({
        session: scopedDb.session,
        workspaceId,
        userId,
        trigger,
        operationId,
      }),
      signal: checkpointController.signal,
    });

    if (res.status === 201 || res.status === 200) {
      const body = (await res.json()) as { version: Record<string, unknown> };
      return body.version;
    } else if (res.status === 401) {
      throw new AppError('Collab server authentication failed', 401);
    } else if (res.status === 404) {
      throw new AppError('Document not found', 404);
    } else if (res.status === 400) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new AppError(errBody.error || 'Cannot create version checkpoint for an archived document', 400);
    } else if (res.status === 409) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new AppError(errBody.error || 'Conflict: document state has changed', 409);
    } else {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new AppError(
        `Collab server checkpoint failed with status ${res.status}${errBody.error ? ': ' + errBody.error : ''}`,
        res.status >= 400 && res.status < 600 ? res.status : 500,
      );
    }
  } catch (cause) {
    const err = cause instanceof Error ? cause : new Error(String(cause));
    if (err instanceof AppError) {
      throw err;
    }
    if (err.name === 'AbortError') {
      throw new AppError('Collab server timed out during version checkpoint', 504);
    }
    if (
      err.message.startsWith('Collab server') ||
      err.message === 'Document not found' ||
      err.message === 'Cannot create version checkpoint for an archived document'
    ) {
      throw err;
    }
    throw new AppError(`Collab server is unreachable for version checkpoint: ${err.message}`, 503);
  } finally {
    clearTimeout(checkpointTimeout);
  }
}

/**
 * List document versions ordered newest first (version_number DESC).
 */
export async function listDocumentVersions(
  scopedDb: ScopedDb,
  workspaceId: string,
  documentId: string,
) {
  return scopedDb.execute(async (db) => {
    const doc = await db
      .selectFrom('documents')
      .where('id', '=', documentId)
      .where('workspace_id', '=', workspaceId)
      .select(['id'])
      .executeTakeFirst();

    if (!doc) {
      throw new Error('Document not found');
    }

    return db
      .selectFrom('document_versions')
      .leftJoin('users', 'users.id', 'document_versions.created_by')
      .where('document_versions.document_id', '=', documentId)
      .select([
        'document_versions.id',
        'document_versions.document_id',
        'document_versions.version_number',
        'document_versions.snapshot_key',
        'document_versions.title',
        'document_versions.content_text',
        'document_versions.trigger',
        'document_versions.created_by',
        'document_versions.created_at',
        'users.display_name as creator_name',
        'users.email as creator_email',
      ])
      .orderBy('document_versions.version_number', 'desc')
      .execute();
  });
}

/**
 * Get a specific version of a document by versionNumber.
 * Validates workspaceId + documentId + versionNumber.
 */
export async function getDocumentVersion(
  scopedDb: ScopedDb,
  workspaceId: string,
  documentId: string,
  versionNumber: number,
) {
  return scopedDb.execute(async (db) => {
    const doc = await db
      .selectFrom('documents')
      .where('id', '=', documentId)
      .where('workspace_id', '=', workspaceId)
      .select(['id'])
      .executeTakeFirst();

    if (!doc) {
      return null;
    }

    const versionRow = await db
      .selectFrom('document_versions')
      .leftJoin('users', 'users.id', 'document_versions.created_by')
      .where('document_versions.document_id', '=', documentId)
      .where('document_versions.version_number', '=', versionNumber)
      .select([
        'document_versions.id',
        'document_versions.document_id',
        'document_versions.version_number',
        'document_versions.snapshot_key',
        'document_versions.title',
        'document_versions.content_text',
        'document_versions.trigger',
        'document_versions.created_by',
        'document_versions.created_at',
        'users.display_name as creator_name',
        'users.email as creator_email',
      ])
      .executeTakeFirst();

    if (!versionRow) {
      return null;
    }

    // If snapshot exists and content_text is missing, extract preview from snapshot
    if (!versionRow.content_text && versionRow.snapshot_key) {
      try {
        const bytes = await loadVersionSnapshot(documentId, versionNumber, versionRow.snapshot_key);
        if (bytes && bytes.length > 0) {
          const tempDoc = new Y.Doc();
          Y.applyUpdate(tempDoc, bytes);
          const frag = tempDoc.getXmlFragment('default');
          const extracted = frag.toString();
          if (extracted) {
            versionRow.content_text = extracted;
          }
        }
      } catch {
        // Safe fallback
      }
    }

    return versionRow;
  });
}

/**
 * Restore a historical version.
 * Restores canonical live Yjs document for active room or updates recovery snapshot for room-less restore.
 * Creates a NEW version checkpoint with trigger = 'restore'.
 * Rejects restoration if document is archived.
 */
export async function restoreVersion(
  scopedDb: ScopedDb,
  workspaceId: string,
  documentId: string,
  versionNumber: number,
  userId: string,
  operationId?: string,
) {
  if (userId !== scopedDb.userId) throw new AppError('Version operation denied', 403);
  // Pre-flight read-only checks: ensure document exists and is not archived (WITHOUT holding a transaction or row lock)
  const doc = await scopedDb.execute(async (db) => {
    return db
      .selectFrom('documents')
      .where('id', '=', documentId)
      .where('workspace_id', '=', workspaceId)
      .select(['id', 'title', 'content_text', 'parent_id', 'is_archived'])
      .executeTakeFirst();
  });

  if (!doc) {
    throw new AppError('Document not found', 404);
  }

  // Invariant: Restoring into an archived document is rejected
  if (doc.is_archived) {
    throw new AppError('Cannot restore version for an archived document', 400);
  }

  const versionRow = await getDocumentVersion(scopedDb, workspaceId, documentId, versionNumber);
  if (!versionRow) {
    throw new AppError('Version not found', 404);
  }

  // Step A: Delegate to Collab Server under unified per-document lock
  // NO DB lock or transaction is held during this internal HTTP call
  const env = getEnv();

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let res: Response;
    try {
      res = await fetch(`${env.COLLAB_INTERNAL_URL}/internal/documents/${documentId}/restore`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-key': env.INTERNAL_SERVICE_KEY,
        },
        body: JSON.stringify({
          session: scopedDb.session,
          workspaceId,
          versionNumber,
          userId,
          operationId,
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (res.status === 200) {
      const body = (await res.json()) as { document: Record<string, unknown>; newVersion: Record<string, unknown> };
      // The epoch belongs to the private replication protocol.
      if (body.document) delete body.document.restore_epoch;
      return {
        document: body.document,
        newVersion: body.newVersion,
      };
    } else if (res.status === 401) {
      throw new Error('Collab server authentication failed');
    } else if (res.status === 503) {
      throw new AppError('Collaboration ordering unavailable', 503);
    } else if (res.status === 403) {
      throw new AppError('Version operation denied', 403);
    } else if (res.status === 404) {
      throw new Error('Document or version not found');
    } else {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || `Collab server error: ${res.statusText}`);
    }
  } catch (cause) {
    const err = cause instanceof Error ? cause : new Error(String(cause));
    if (err instanceof AppError) throw err;
    if (err.name === 'AbortError') {
      throw new Error('Collab server timed out during version restore');
    }
    // Re-throw authoritative errors from collab server
    if (
      err.message.startsWith('Collab server') ||
      err.message.startsWith('Forbidden') ||
      err.message.startsWith('Document or version not found')
    ) {
      throw err;
    }
    // Fail closed: Collab server unreachable must throw, never silently proceed to room-less restore
    throw new Error(`Collab server is unreachable: ${err.message}`);
  }
}
