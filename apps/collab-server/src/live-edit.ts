import { emitAuditEvent, sql, lockAccessRevision, documentAccess, withUserContext, type Database } from '@knowledge/database';
import type { Kysely } from 'kysely';
import { lockActiveSession, type SessionProof } from '@knowledge/database';
import { getRoom, withDocumentLock, Y } from './room-manager';
import { applyPlaintextCheckpoint, publishSnapshot } from './snapshot-service';

export class EditDenied extends Error {}
export class EditConflict extends Error {}

interface Edit {
  session: SessionProof;
  userId: string;
  workspaceId: string;
  handle: string;
  title?: string;
  contentText?: string;
}

export async function applyLiveEdit(id: string, edit: Edit, proof?: () => Promise<string | undefined>) {
  const { userId, workspaceId, handle, contentText } = edit;
  const title = edit.title === undefined ? undefined : edit.title.trim() || 'Untitled';
  const room = getRoom(id);
  if (!room) throw new EditDenied();
  const connection = [...room.connections].find(c => c.editHandle === handle &&
    c.sessionId === edit.session.sessionId &&
    c.userId === userId && c.workspaceId === workspaceId && c.documentId === id);
  async function checkConnection() {
    if (proof) {
      const revision = await proof();
      if (!revision) throw new EditDenied();
      return revision;
    }
    if (!room || room !== getRoom(id) || room.isClosing || room.isRestoring || !connection?.canEdit ||
        !connection.accessExpiresAt || connection.accessExpiresAt <= Date.now() ||
        !room.connections.has(connection) || connection.ws.readyState !== 1) throw new EditDenied();
    return connection.accessRevision;
  }
  async function authorize(db: Kysely<Database>) {
    const revision = await checkConnection();
    if (!revision || !await lockActiveSession(db, edit.session) || await lockAccessRevision(db, workspaceId) !== revision) {
      throw new EditDenied();
    }
    const access = await documentAccess(db, workspaceId, [id]);
    if (!access.get(id)?.capabilities.canEdit) throw new EditDenied();
    await checkConnection();
  }

  await checkConnection();
  if (contentText === undefined) {
    return withUserContext(userId, async db => {
      // Match archive and publication lock order (document, then revision).
      await db.selectFrom('documents').select('id').where('id', '=', id)
        .where('workspace_id', '=', workspaceId).forUpdate().executeTakeFirst();
      await authorize(db);
      const row = await db.updateTable('documents').set({ title, updated_at: new Date() })
        .where('workspace_id', '=', workspaceId).where('id', '=', id).where('is_archived', '=', false)
        .returningAll().executeTakeFirst();
      if (!row) throw new EditDenied();
      await emitAuditEvent(db, {
        workspaceId, actorId: userId, action: 'document.updated', resourceType: 'document',
        resourceId: id, metadata: { titleUpdated: true, contentUpdated: false },
      });
      await checkConnection();
      return row;
    });
  }

  await withUserContext(userId, authorize);
  return withDocumentLock(id, async lock => {
    await checkConnection();
    const seq = room.docSeq;
    const staged = new Y.Doc();
    try {
      Y.applyUpdate(staged, Y.encodeStateAsUpdate(room.doc));
      try { applyPlaintextCheckpoint(staged, contentText); }
      catch { throw new EditConflict(); }
      const delta = Y.encodeStateAsUpdate(staged, Y.encodeStateVector(room.doc));
      const result = await publishSnapshot(id, staged, lock, undefined, lock.fencingToken, room.doc, {
        title, actor: userId,
        authorize: async db => {
          // Snapshot publication owns the system transaction. The predicate always
          // reads the bound actor, even here, and rechecks before publication.
          await sql`SELECT set_config('app.current_user_id', ${userId}, true)`.execute(db);
          await authorize(db);
          if (room.docSeq !== seq) throw new EditConflict();
        },
      });
      const unchanged = room.docSeq === seq;
      Y.applyUpdate(room.doc, delta);
      if (unchanged) {
        room.lastWriterId = userId;
        room.lastPersistedSeq = room.docSeq;
      }
      return result.document;
    } finally {
      staged.destroy();
    }
  });
}
