import { observe } from '@knowledge/config';
import { sendProtected } from './access-dispatch';
import type { VersionGuard } from './version-authority';
import { randomUUID } from 'node:crypto';
import { getHeapStatistics } from 'node:v8';
import type { WebSocket } from 'ws';
import * as Y from 'yjs';
export { Y };
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import type { WorkspaceRole, DocumentRole, VersionTrigger } from '@knowledge/types';
import { getEnv } from '@knowledge/config';
import { withSystemContext } from '@knowledge/database';
import { withDistributedLock, LockContext, LockOptions, StaleFencingTokenError, LockLostError } from '@knowledge/redis';
import { loadVersionSnapshot, loadRecoverySnapshotWithMetadata } from '@knowledge/storage';
import {
  loadRoomSnapshot,
  persistRecoverySnapshot,
  createVersionCheckpointOnSessionEnd,
  importPlaintext,
  publishSnapshot,
  priorOperation,
  readMetadata,
  recoveryGeneration,
  confirmedDigest,
  extractXmlText,
  getAuthoritativeDefaultType,
} from './snapshot-service';

export const MESSAGE_YJS_SYNC = 0;
export const MESSAGE_PERSISTENCE = 2;

export const PERSISTENCE_STATUS_PERSISTED = 0;
export const PERSISTENCE_STATUS_PERSISTING = 1;
export const PERSISTENCE_STATUS_ERROR = 2;

export interface ClientConnection {
  sessionId?: string;
  accessExpiresAt?: number;
  id: string;
  ws: WebSocket;
  userId: string;
  workspaceId: string;
  documentId: string;
  canEdit: boolean;
  accessRevision?: string;
  dispatch?: (run: () => void, bytes?: number) => void;
  revisionAcks?: boolean;
  sentSync?: boolean;
  receivedSync?: boolean;
  editHandle?: string;
  acceptedRevision?: number;
  committedRevision?: number;
  effectiveRole: WorkspaceRole | DocumentRole;
}

export interface Room {
  replica?: {
    update(bytes: Uint8Array, origin: unknown): void;
    flush(): Promise<void>;
    leave(conn: ClientConnection): void;
    awareness(conn: ClientConnection, bytes: Uint8Array): void;
    writable(): boolean;
  };
  documentId: string;
  doc: Y.Doc;
  connections: Set<ClientConnection>;
  unbindDocListener?: () => void;
  debounceTimer?: NodeJS.Timeout | null;
  dirtySince?: number;
  recoveryDueAt?: number;
  lastActiveUserId?: string;
  lastWriterId?: string;
  isClosing?: boolean;
  finalizing?: Promise<void>;
  finalOperation?: { id: string; seq: number; actor?: string };
  retryTimer?: NodeJS.Timeout;
  retryAttempt?: number;
  failed?: boolean;
  docSeq: number;
  lastPersistedSeq: number;
  inFlightPersistence: Promise<void> | null;
  queuedPersistenceSeq: number | null;
  fencingToken?: number;
  isRestoring?: boolean;
  persistenceGeneration?: number;
}

export function broadcastPersistence(
  room: Room,
  status: number,
  seq: number,
  errorMsg?: string
): void {
  for (const conn of room.connections) {
    sendPersistence(conn, status, seq, errorMsg, recoveryGeneration(room.doc), confirmedDigest(room.doc));
  }
}

export function sendPersistence(
  conn: ClientConnection,
  status: number,
  seq: number,
  errorMsg?: string,
  generation = 0,
  digest?: Uint8Array
): void {
  if (conn.ws.readyState === 1 /* WebSocket.OPEN */) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_PERSISTENCE);
    encoding.writeVarUint(encoder, status);
    encoding.writeVarUint(encoder, seq);
    if (status === PERSISTENCE_STATUS_ERROR && errorMsg) {
      encoding.writeVarString(encoder, errorMsg);
    }
    if (conn.revisionAcks && status === PERSISTENCE_STATUS_PERSISTED) {
      encoding.writeVarUint(encoder, conn.committedRevision ?? 0);
      encoding.writeVarUint(encoder, generation);
      if (digest) encoding.writeVarUint8Array(encoder, digest);
    }
    sendProtected(conn, encoding.toUint8Array(encoder));
  }
}

const rooms = new Map<string, Room>();

const isolated = new Set<Room>();
const finalizations = new Set<Promise<void>>();

export function persistenceHealth() {
  const active = [...rooms.values()];
  return {
    rooms: active.length,
    blocked: active.filter(room => room.failed).length,
    isolated: isolated.size,
  };
}

export function sampleRooms() {
  const now = performance.now();
  let oldest = 0, dirty = 0, retrying = 0;
  for (const room of rooms.values()) {
    if (room.retryTimer) retrying++;
    if (room.dirtySince === undefined) continue;
    dirty++;
    oldest = Math.max(oldest, now - room.dirtySince);
  }
  observe('dirty', dirty);
  observe('retrying', retrying);
  observe('oldestDirtyMs', oldest);
  observe('rooms', rooms.size);
  observe('blocked', persistenceHealth().blocked);
}

export function admissionBlocked() {
  const stats = persistenceHealth();
  return stats.isolated + stats.blocked >= 128 ||
    process.memoryUsage().heapUsed >= getHeapStatistics().heap_size_limit * 0.85;
}

function cancelRetry(room: Room) {
  if (room.retryTimer) clearTimeout(room.retryTimer);
  room.retryTimer = undefined;
}

function retry(room: Room) {
  if (room.retryTimer || rooms.get(room.documentId) !== room) return;
  // A dirty update during an unsuccessful PUT must not bypass retry backoff.
  if (room.debounceTimer) clearTimeout(room.debounceTimer);
  room.debounceTimer = null;
  observe('saveRetry');
  room.failed = true;
  const attempt = room.retryAttempt ?? 0;
  room.retryAttempt = Math.min(8, attempt + 1);
  const delay = Math.min(30000, 250 * 2 ** attempt) * (0.75 + Math.random() * 0.25);
  room.retryTimer = setTimeout(() => {
    room.retryTimer = undefined;
    if (rooms.get(room.documentId) !== room) return;
    const action = room.finalOperation && !room.connections.size
      ? removeRoomIfEmpty(room.documentId)
      : queueRoomPersistence(room);
    void action.catch(() => { /* The failed attempt owns the next retry. */ });
  }, delay);
}

// Only advances the revisions actually present when the corresponding bytes were encoded.
export function captureUpdates(room: Room) {
  return Array.from(room.connections, conn => [conn, conn.acceptedRevision ?? 0] as const);
}

export function acknowledge(room: Room, seq: number, updates: ReturnType<typeof captureUpdates>) {
  // An internal checkpoint must not cancel the last peer's outstanding finalization.
  if (!room.finalOperation || room.connections.size) {
    cancelRetry(room);
    room.failed = false;
    room.retryAttempt = 0;
  }
  if (room.dirtySince !== undefined && seq >= room.docSeq) {
    observe('saveAckMs', performance.now() - room.dirtySince);
    room.dirtySince = undefined;
  }
  room.lastPersistedSeq = seq;
  for (const [conn, revision] of updates) conn.committedRevision = revision;
  broadcastPersistence(room, PERSISTENCE_STATUS_PERSISTED, seq);
}

export function sendCurrentPersistence(room: Room, conn: ClientConnection) {
  const pending = room.inFlightPersistence || room.isClosing || room.docSeq > Math.max(0, room.lastPersistedSeq);
  const status = room.failed ? PERSISTENCE_STATUS_ERROR :
    pending ? PERSISTENCE_STATUS_PERSISTING : PERSISTENCE_STATUS_PERSISTED;
  sendPersistence(conn, status, room.docSeq, room.failed ? 'Persistence retry pending' : undefined,
    recoveryGeneration(room.doc), confirmedDigest(room.doc));
}

export function evictRoom(room: Room, reason = 'Document superseded'): void {
  if (rooms.get(room.documentId) !== room) return;
  rooms.delete(room.documentId);
  room.isClosing = true;
  cancelRetry(room);
  if (room.debounceTimer) clearTimeout(room.debounceTimer);
  room.unbindDocListener?.();
  for (const conn of room.connections) {
    try { conn.ws.close(4009, reason); } catch { /* already disconnected */ }
  }
  room.connections.clear();
  if (room.docSeq > Math.max(0, room.lastPersistedSeq) || room.finalOperation) {
    // Never publish an old owner's pending changes against a newer generation.
    observe('isolated');
    isolated.add(room);
    console.error('[collab-server] Dirty room isolated after ownership loss', room.documentId);
  } else {
    room.doc.destroy();
  }
}

export function queueRoomPersistence(room: Room): Promise<void> {
  if (room.replica) return room.replica.flush();
  if (room.finalOperation && !room.connections.size && rooms.get(room.documentId) === room) {
    return removeRoomIfEmpty(room.documentId);
  }
  if (room.isClosing) {
    return room.finalizing ?? Promise.resolve();
  }

  if (room.debounceTimer) {
    clearTimeout(room.debounceTimer);
    room.debounceTimer = null;
  }

  cancelRetry(room);
  const targetSeq = room.docSeq || 0;

  // If already persisted up to or past targetSeq, and no in-flight persistence:
  if (room.lastPersistedSeq >= targetSeq && !room.inFlightPersistence) {
    broadcastPersistence(room, PERSISTENCE_STATUS_PERSISTED, targetSeq);
    return Promise.resolve();
  }

  // If another persistence operation is currently in-flight, serialize!
  if (room.inFlightPersistence) {
    room.queuedPersistenceSeq = Math.max(room.queuedPersistenceSeq || 0, targetSeq);
    return room.inFlightPersistence.then(() => {
      if ((room.lastPersistedSeq || 0) >= targetSeq || room.isClosing) {
        return;
      }
      return queueRoomPersistence(room);
    });
  }

  let seqToPersist = room.docSeq || 0;
  const persistenceGen = room.persistenceGeneration || 0;
  broadcastPersistence(room, PERSISTENCE_STATUS_PERSISTING, seqToPersist);

  const promise = (async () => {
    try {
      await withDocumentLock(room.documentId, async (lockContext) => {
        lockContext?.assertLockValid();
        await lockContext?.verifyOwnership();

        // 1. Update room fencing token if lock provided a valid fencing token
        if (lockContext?.fencingToken && lockContext.fencingToken > 0) {
          room.fencingToken = lockContext.fencingToken;
        }

        // 2. Pre-mutation checks under lock:
        if (room.isClosing || rooms.get(room.documentId) !== room) {
          return;
        }

        if (room.persistenceGeneration !== undefined && room.persistenceGeneration > persistenceGen) {
          return;
        }

        // Check if already persisted up to or past seqToPersist
        // (e.g. manual checkpoint or restore ran while we were waiting for the lock!)
        if (room.lastPersistedSeq >= seqToPersist) {
          broadcastPersistence(room, PERSISTENCE_STATUS_PERSISTED, room.lastPersistedSeq);
          return;
        }

        // 3. Persist recovery snapshot passing our acquired lockContext
        seqToPersist = room.docSeq;
        const updates = captureUpdates(room);
        await persistRecoverySnapshot(room.documentId, room.doc, lockContext, undefined, room.lastWriterId);

        lockContext?.assertLockValid();
        await lockContext?.verifyOwnership();

        acknowledge(room, seqToPersist, updates);
      });
    } catch (err) {
      console.error('[collab-server] Snapshot failed');
      const errorMsg = err instanceof Error ? err.message : 'Snapshot error';
      broadcastPersistence(room, PERSISTENCE_STATUS_ERROR, seqToPersist, errorMsg);

      // Blocker 3 & Finding 4: Handle snapshot persistence failures
      const isStaleToken =
        err instanceof StaleFencingTokenError || (err as { name?: string })?.name === 'StaleFencingTokenError';
      const isLockLost = err instanceof LockLostError || (err as { name?: string })?.name === 'LockLostError';

      if (isStaleToken || isLockLost) {
        // Only suppress room eviction for StaleFencingTokenError if the room itself advanced its generation/token
        // (i.e. restore superseded pre-restore background persistence).
        // LockLostError MUST ALWAYS evict the room!
        const isPreRestoreSuperseded =
          isStaleToken &&
          !isLockLost &&
          (room.isRestoring ||
            (room.persistenceGeneration !== undefined && room.persistenceGeneration > persistenceGen));

        if (isPreRestoreSuperseded) {
          console.info(
            `[collab-server] Pre-restore persistence for ${room.documentId} superseded gracefully without room eviction.`
          );
        } else {
          evictRoom(room, 'Document superseded');
        }
      } else {
        retry(room);
      }
      throw err;
    } finally {
      room.inFlightPersistence = null;
      if (room.isClosing || room.isRestoring || room.retryTimer) {
        room.queuedPersistenceSeq = null;
      } else if (room.queuedPersistenceSeq !== null && room.queuedPersistenceSeq !== undefined) {
        const nextSeq = room.queuedPersistenceSeq;
        room.queuedPersistenceSeq = null;
        if (nextSeq > room.lastPersistedSeq) {
          queueRoomPersistence(room).catch(() => {
            // Already broadcast and logged
          });
        }
      }
    }
  })();

  room.inFlightPersistence = promise;
  return promise;
}

export async function flushRoomPersistence(room: Room): Promise<void> {
  return queueRoomPersistence(room);
}

// Lease acquisition must not change the content timestamp or the committed pointer.
export async function syncDocumentFencingToken(documentId: string, fencingToken: number): Promise<void> {
  if (!Number.isSafeInteger(fencingToken) || fencingToken <= 0) throw new Error('Invalid fencing token');
  await withSystemContext(async db => {
    const update = await db.updateTable('documents').set({ fencing_token: fencingToken })
      .where('id', '=', documentId).where('fencing_token', '<', fencingToken).executeTakeFirst();
    if (update.numUpdatedRows === 0n) throw new StaleFencingTokenError('Stale document lease');
  });
}

export async function withDocumentLock<T>(
  documentId: string,
  fn: (lockContext: LockContext) => Promise<T>,
  options?: LockOptions & { authorize?: VersionGuard }
): Promise<T> {
  const floor = Number((await readMetadata(documentId))?.fencing_token ?? 0);
  return await withDistributedLock(
    `document:${documentId}`,
    async (lockContext) => {
      // Revalidate queued requests before even advancing the database fence.
      await options?.authorize?.();
      if (lockContext?.fencingToken && lockContext.fencingToken > 0) {
        const row = await readMetadata(documentId);
        const room = rooms.get(documentId);
        if (row && (Number(row.fencing_token) >= lockContext.fencingToken ||
            (room?.fencingToken && Number(row.fencing_token) > room.fencingToken))) {
          if (room && !room.replica) evictRoom(room);
          throw new StaleFencingTokenError('Stale document lease');
        }
        // Convert a verified legacy mutable object before advancing its only provenance marker.
        if (!room && row && row.recovery_generation == null &&
            (row.snapshot_key?.endsWith('/latest.yjs') ||
             (!row.snapshot_key && !Number(row.snapshot_version) && await loadRecoverySnapshotWithMetadata(documentId)))) {
          const legacy = new Y.Doc();
          try {
            await loadRoomSnapshot(documentId, legacy);
            await publishSnapshot(documentId, legacy, lockContext);
          } finally {
            legacy.destroy();
          }
        } else {
          await syncDocumentFencingToken(documentId, lockContext.fencingToken);
        }
        await lockContext.verifyOwnership();
        if (room) room.fencingToken = lockContext.fencingToken;
      }
      return await fn(lockContext);
    },
    { ...options, minFencingToken: Math.max(floor, options?.minFencingToken ?? 0) }
  );
}

export async function getOrCreateRoom(documentId: string, joining?: ClientConnection): Promise<Room> {
  return await withDocumentLock(documentId, async (lockContext) => {
    const room = rooms.get(documentId);
    if (room) {
      if (joining) addConnectionToRoom(room, joining);
      return room;
    }
    if (admissionBlocked()) throw new Error('Room admission paused');

    lockContext?.assertLockValid();
    const doc = new Y.Doc();

    // Hydrate from MinIO recovery snapshot before serving sync requests
    try {
      await loadRoomSnapshot(documentId, doc);
      await lockContext.verifyOwnership();
    } catch (error) {
      doc.destroy();
      throw error;
    }

    lockContext.assertLockValid();
    return installRoom(documentId, doc, lockContext.fencingToken, joining);
  });
}

export function installRoom(documentId: string, doc: Y.Doc, fencingToken?: number, joining?: ClientConnection) {
  const connections = new Set<ClientConnection>();
  const newRoom: Room = {
    documentId,
    doc,
    connections,
    debounceTimer: null,
    docSeq: 0,
    lastPersistedSeq: recoveryGeneration(doc) ? 0 : -1,
    inFlightPersistence: null,
    queuedPersistenceSeq: null,
    fencingToken,
  };

  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (connections.has(origin as ClientConnection)) newRoom.lastWriterId = (origin as ClientConnection).userId;
    newRoom.dirtySince ??= performance.now();
    newRoom.docSeq = (newRoom.docSeq || 0) + 1;

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_YJS_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const message = encoding.toUint8Array(encoder);

    for (const conn of connections) {
      if (conn !== origin && conn.ws.readyState === 1 /* WebSocket.OPEN */) {
        sendProtected(conn, message);
      }
    }

    if (newRoom.replica) return newRoom.replica.update(update, origin);
    // Each burst gets one monotonic deadline. Reserve one second of the
    // healthy five-second capture target for the lease and metadata reads.
    if (newRoom.retryTimer) return;
    const now = performance.now();
    if (newRoom.debounceTimer) {
      if (now >= newRoom.recoveryDueAt!) return;
      clearTimeout(newRoom.debounceTimer);
    } else {
      newRoom.recoveryDueAt = now + 4000;
    }
    const env = getEnv();
    const debounceMs = env.SNAPSHOT_DEBOUNCE_MS || 2000;
    newRoom.debounceTimer = setTimeout(() => {
      newRoom.debounceTimer = null;
      queueRoomPersistence(newRoom).catch(() => {
        // Error already broadcast and logged
      });
    }, Math.min(debounceMs, newRoom.recoveryDueAt! - now));
  };

  doc.on('update', onDocUpdate);

  newRoom.unbindDocListener = () => {
    doc.off('update', onDocUpdate);
  };

  rooms.set(documentId, newRoom);
  if (joining) addConnectionToRoom(newRoom, joining);
  return newRoom;
}

export function addConnectionToRoom(room: Room, conn: ClientConnection): void {
  if (room.finalOperation && !room.connections.size) {
    cancelRetry(room);
    if (room.docSeq > room.lastPersistedSeq) {
      // Keep the same operation identity for an unchanged session that closes again.
      retry(room);
    } else {
      room.failed = false;
    }
  }
  room.connections.add(conn);
  if (conn.canEdit) room.lastActiveUserId = conn.userId;
}

export function removeConnectionFromRoom(room: Room, conn: ClientConnection): void {
  room.connections.delete(conn);
  room.replica?.leave(conn);
}

export function removeRoomIfEmpty(documentId: string, lastUserId?: string): Promise<void> {
  const room = rooms.get(documentId);
  if (!room || room.replica || room.connections.size || room.isRestoring) return Promise.resolve();
  if (room.finalizing) return room.finalizing;
  if (lastUserId) room.lastActiveUserId = lastUserId;
  cancelRetry(room);
  const attempt = finalizeRoom(room).finally(() => {
    finalizations.delete(attempt);
    room.finalizing = undefined;
  });
  finalizations.add(attempt);
  room.finalizing = attempt;
  return attempt;
}

async function finalizeRoom(room: Room) {
  const id = room.documentId;
  await room.inFlightPersistence?.catch(() => undefined);
  if (rooms.get(id) !== room || room.connections.size) return;
  try {
    await withDocumentLock(id, async lock => {
      if (rooms.get(id) !== room || room.connections.size) return;
      room.isClosing = true;
      cancelRetry(room);
      if (room.debounceTimer) clearTimeout(room.debounceTimer);
      room.debounceTimer = null;
      const seq = room.docSeq;
      // A hydrated but untouched room has no session changes. In particular,
      // a read-only visit to an archived document cannot create history.
      if (seq === 0) {
        rooms.delete(id);
        room.unbindDocListener?.();
        room.doc.destroy();
        return;
      }
      if (room.finalOperation?.seq !== seq) {
        room.finalOperation = { id: randomUUID(), seq, actor: room.lastWriterId };
      }
      const operation = room.finalOperation;
      // W1 publishes the recovery object and history in this single transaction.
      await createVersionCheckpointOnSessionEnd(id, room.doc, operation.actor, lock, operation.id);
      await lock.verifyOwnership();
      if (room.docSeq !== seq) throw new Error('Room changed during finalization');
      room.lastPersistedSeq = seq;
      room.failed = false;
      if (!room.connections.size && rooms.get(id) === room) {
        rooms.delete(id);
        room.unbindDocListener?.();
        room.doc.destroy();
      }
    });
  } catch (error) {
    if (error instanceof StaleFencingTokenError || error instanceof LockLostError) {
      evictRoom(room);
    } else if (rooms.get(id) === room) {
      // Even a lease acquisition failure needs a final retry, not a background-only save.
      room.finalOperation ??= { id: randomUUID(), seq: room.docSeq, actor: room.lastWriterId };
      retry(room);
      console.error('[collab-server] Final persistence blocked, retry scheduled', id);
    }
    throw error;
  } finally {
    if (rooms.get(id) === room) room.isClosing = false;
  }
}

export async function drainRooms() {
  while (rooms.size || isolated.size || finalizations.size) {
    const attempts = [...rooms.values()].map(room => {
      for (const conn of room.connections) {
        conn.ws.close(1001, 'Server draining');
      }
      room.connections.clear();
      if (room.finalizing) return room.finalizing;
      if (!room.retryTimer || !room.finalOperation) return removeRoomIfEmpty(room.documentId);
    });
    await Promise.allSettled([...attempts, ...finalizations]);
    if (rooms.size || isolated.size) await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export function getRoom(documentId: string): Room | undefined {
  return rooms.get(documentId);
}

export function getRoomCount(): number {
  return rooms.size;
}

export function clearAllRooms(): void {
  for (const room of [...rooms.values(), ...isolated]) {
    cancelRetry(room);
    if (room.debounceTimer) {
      clearTimeout(room.debounceTimer);
    }
    if (room.unbindDocListener) {
      room.unbindDocListener();
    }
    room.inFlightPersistence = null;
    room.queuedPersistenceSeq = null;
    room.doc.destroy();
  }
  rooms.clear();
  isolated.clear();
}

function cloneXmlNode(node: Y.XmlElement | Y.XmlText | Y.XmlHook): Y.XmlElement | Y.XmlText {
  if (node instanceof Y.XmlText || node?.constructor?.name === 'XmlText' || !('nodeName' in node)) {
    const cloned = new Y.XmlText();
    if ('toDelta' in node && typeof node.toDelta === 'function') {
      const delta = node.toDelta();
      if (Array.isArray(delta) && delta.length > 0) {
        cloned.applyDelta(delta);
      }
    } else {
      const str = typeof node.toString === 'function' ? node.toString() : String(node ?? '');
      if (str.length > 0) {
        cloned.insert(0, str);
      }
    }
    return cloned;
  }
  const el = new Y.XmlElement(node.nodeName);
  const attrs = typeof node.getAttributes === 'function' ? node.getAttributes() : {};
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v as string);
  }
  const children: (Y.XmlElement | Y.XmlText)[] = [];
  const childNodes = typeof node.toArray === 'function'
    ? node.toArray()
    : (typeof node.length === 'number' ? Array.from({ length: node.length }, (_, i) => node.get(i)) : []);
  for (const child of childNodes) {
    children.push(cloneXmlNode(child));
  }
  if (children.length > 0) {
    el.insert(0, children);
  }
  return el;
}

/**
 * Apply historical Y.Doc state onto an active target Y.Doc inside an atomic transaction.
 * Clones shared types (XmlFragment, Text, Array, Map) into targetDoc so Yjs emits standard CRDT delta updates.
 */
export function applyHistoricalDocToRoomDoc(targetDoc: Y.Doc, sourceDoc: Y.Doc): void {
  // 1. Primary document fragment or text ('default')
  const sourceDef = getAuthoritativeDefaultType(sourceDoc);
  let targetDef = targetDoc.share.has('default') ? getAuthoritativeDefaultType(targetDoc) : null;

  if (!targetDef) {
    if (sourceDef instanceof Y.Text) {
      targetDef = targetDoc.getText('default');
    } else {
      targetDef = targetDoc.getXmlFragment('default');
    }
  }

  if (targetDef instanceof Y.XmlFragment && sourceDef instanceof Y.Text) {
    // Target is rich text XmlFragment, source is plain Text: wrap in <p><text></p>
    const targetFrag = targetDoc.getXmlFragment('default');
    targetFrag.delete(0, targetFrag.length);
    const p = new Y.XmlElement('p');
    const text = new Y.XmlText();
    if (typeof sourceDef.toDelta === 'function') {
      const delta = sourceDef.toDelta();
      if (Array.isArray(delta) && delta.length > 0) {
        text.applyDelta(delta);
      }
    } else {
      const str = sourceDef.toString();
      if (str.length > 0) text.insert(0, str);
    }
    p.insert(0, [text]);
    targetFrag.insert(0, [p]);
  } else if (targetDef instanceof Y.Text && sourceDef instanceof Y.XmlFragment) {
    // Target is plain Text, source is rich text XmlFragment
    const targetText = targetDoc.getText('default');
    targetText.delete(0, targetText.length);
    targetText.insert(0, extractXmlText(sourceDef));
  } else if (sourceDef instanceof Y.Text) {
    const targetText = targetDoc.getText('default');
    targetText.delete(0, targetText.length);
    if (typeof sourceDef.toDelta === 'function') {
      const delta = sourceDef.toDelta();
      if (Array.isArray(delta) && delta.length > 0) {
        targetText.applyDelta(delta);
      }
    } else {
      const str = sourceDef.toString();
      if (str.length > 0) {
        targetText.insert(0, str);
      }
    }
  } else {
    const targetFrag = targetDoc.getXmlFragment('default');
    const sourceFrag = sourceDoc.getXmlFragment('default');

    targetFrag.delete(0, targetFrag.length);
    const clonedChildren: (Y.XmlElement | Y.XmlText)[] = [];
    for (let i = 0; i < sourceFrag.length; i++) {
      const child = sourceFrag.get(i);
      clonedChildren.push(cloneXmlNode(child));
    }
    if (clonedChildren.length > 0) {
      targetFrag.insert(0, clonedChildren);
    }
  }

  // 2. Handle any additional shared types
  const otherNames = new Set<string>();
  for (const name of targetDoc.share.keys()) {
    if (name !== 'default') otherNames.add(name);
  }
  for (const name of sourceDoc.share.keys()) {
    if (name !== 'default') otherNames.add(name);
  }

  for (const name of otherNames) {
    const targetType = targetDoc.share.get(name);
    if (targetType instanceof Y.Text) {
      const s = sourceDoc.getText(name);
      targetType.delete(0, targetType.length);
      if (typeof s.toDelta === 'function') {
        const delta = s.toDelta();
        if (Array.isArray(delta) && delta.length > 0) {
          targetType.applyDelta(delta);
        }
      } else {
        const str = s.toString();
        if (str.length > 0) {
          targetType.insert(0, str);
        }
      }
    } else if (targetType instanceof Y.Array) {
      const s = sourceDoc.getArray(name);
      targetType.delete(0, targetType.length);
      const items: unknown[] = [];
      for (let i = 0; i < s.length; i++) {
        const item = s.get(i) as { clone?: () => unknown } | null;
        items.push(typeof item?.clone === 'function' ? item.clone() : item);
      }
      if (items.length > 0) {
        targetType.insert(0, items);
      }
    } else if (targetType instanceof Y.Map) {
      const s = sourceDoc.getMap(name);
      for (const k of targetType.keys()) {
        targetType.delete(k);
      }
      for (const [k, v] of s.entries()) {
        const val = v as { clone?: () => unknown } | null;
        targetType.set(k, typeof val?.clone === 'function' ? val.clone() : val);
      }
    } else if (targetType instanceof Y.XmlFragment) {
      const s = sourceDoc.getXmlFragment(name);
      targetType.delete(0, targetType.length);
      const children: (Y.XmlElement | Y.XmlText)[] = [];
      for (let i = 0; i < s.length; i++) {
        const child = s.get(i);
        children.push(cloneXmlNode(child));
      }
      if (children.length > 0) {
        targetType.insert(0, children);
      }
    }
  }
}

export interface RestoreDocumentOptions extends LockOptions {
  workspaceId?: string;
  authorize?: VersionGuard;
  operationId?: string;
  /**
   * Optional controlled test hook invoked after loading historical snapshot and prior to
   * entering the protected mutation boundary (PostgreSQL / MinIO / active room state).
   * Allows deterministic simulation of distributed interleavings where a stale owner's async
   * operation continues executing while a newer instance acquires the lock and commits state.
   */
  beforeMutationHook?: (lockContext?: LockContext) => Promise<void>;
}

/**
 * Restore a document to a historical version.
 * Unified under withDocumentLock:
 * - Pause local edits, save admitted changes, publish the selected version,
 *   then retire old sockets. Clients hydrate on a fresh connection.
 * - If room is not active: updates MinIO recovery snapshot (so any future/waiting getOrCreateRoom hydrates
 *   the restored state), updates PostgreSQL, and records the new checkpoint.
 * Any client attempting to create/hydrate the room during restore is blocked on withDocumentLock until
 * restore finishes, guaranteeing that stale state is never hydrated.
 */
export async function restoreDocument(
  documentId: string,
  versionNumber: number,
  userId: string,
  options?: RestoreDocumentOptions
) {
  // Await any in-flight persistence before acquiring document lock to prevent distributed deadlocks
  const preRoom = rooms.get(documentId);
  if (preRoom?.inFlightPersistence) {
    try {
      await preRoom.inFlightPersistence;
    } catch {
      // Pre-restore in-flight persistence errors are safely ignored
    }
  }

  return await withDocumentLock(documentId, async (lockContext) => {
    lockContext?.assertLockValid();

    // 1. Fetch historical version row from database
    const history = {
      trigger: 'restore' as const, actor: userId, restoredFrom: versionNumber,
      operationId: options?.operationId, workspaceId: options?.workspaceId, authorize: options?.authorize,
    };
    const replay = await priorOperation(documentId, history);
    if (replay) return replay;
    const versionRow = await withSystemContext(async (systemDb) => {
      lockContext?.assertLockValid();
      return systemDb
        .selectFrom('document_versions')
        .where('document_id', '=', documentId)
        .where('version_number', '=', versionNumber)
        .selectAll()
        .executeTakeFirst();
    });

    lockContext?.assertLockValid();

    if (!versionRow) {
      throw new Error('Version not found');
    }

    const bytes = versionRow.snapshot_key
      ? await loadVersionSnapshot(documentId, versionNumber, versionRow.snapshot_key)
      : null;
    const historical = new Y.Doc();
    const candidate = new Y.Doc();
    const room = rooms.get(documentId);
    let committed = false;
    let hadPeers = false;
    let priorEpoch: number | undefined;
    try {
      if (bytes?.length) {
        try {
          Y.applyUpdate(historical, bytes);
        } catch {
          throw new Error('Historical version snapshot is corrupt or invalid');
        }
      } else if (versionRow.snapshot_key) {
        throw new Error(`Historical version snapshot is missing or unavailable for version ${versionNumber}`);
      } else {
        importPlaintext(historical, versionRow.content_text ?? '');
      }
      await options?.beforeMutationHook?.(lockContext);
      await options?.authorize?.();
      lockContext.assertLockValid();
      const capturedSeq = room?.docSeq;
      if (room && !room.replica) {
        hadPeers = room.connections.size > 0;
        room.isRestoring = true;
        room.persistenceGeneration = (room.persistenceGeneration ?? 0) + 1;
        if (room.debounceTimer) clearTimeout(room.debounceTimer);
        room.debounceTimer = null;
        // Reuse the lease. Waiting for another queued save here would deadlock.
        if (room.docSeq > Math.max(0, room.lastPersistedSeq)) {
          const updates = captureUpdates(room);
          await persistRecoverySnapshot(documentId, room.doc, lockContext, undefined, room.lastWriterId);
          await lockContext.verifyOwnership();
          acknowledge(room, capturedSeq!, updates);
          if (room.docSeq !== capturedSeq) throw new Error('Room changed while preparing restore');
        }
        // Build the exact live CRDT transaction off-room. Apply the same structs only after commit.
        Y.applyUpdate(candidate, Y.encodeStateAsUpdate(room.doc));
        candidate.transact(() => applyHistoricalDocToRoomDoc(candidate, historical));
        const before = await readMetadata(documentId);
        if (!before) throw new Error('Document not found');
        priorEpoch = Number(before.restore_epoch ?? 0);
      }
      const restored = room && !room.replica ? candidate : historical;
      const result = await publishSnapshot(documentId, restored, lockContext, {
        ...history, title: versionRow.title || 'Untitled',
        authorize: async db => {
          await history.authorize?.(db);
          if (room && !room.replica && room.docSeq !== capturedSeq) {
            throw new Error('Room changed while preparing restore');
          }
        },
      }, lockContext.fencingToken, room?.doc ?? restored);
      committed = true;
      await lockContext.verifyOwnership();
      if (room && !room.replica) {
        if (room.docSeq !== capturedSeq) throw new Error('Room changed during restore commit');
        Y.applyUpdate(room.doc, Y.encodeStateAsUpdate(candidate));
        room.queuedPersistenceSeq = null;
        acknowledge(room, room.docSeq, []);
        for (const peer of room.connections) peer.editHandle = undefined;
        evictRoom(room);
      }
      return result;
    } catch (err) {
      if (room && !room.replica) {
        // COMMIT can succeed even if its response is lost. Do not resume
        // the old room unless PostgreSQL still confirms its epoch.
        let retire = committed || err instanceof StaleFencingTokenError || err instanceof LockLostError;
        if (!retire && priorEpoch !== undefined) {
          const current = await readMetadata(documentId).catch(() => undefined);
          retire = !current || Number(current.restore_epoch ?? 0) !== priorEpoch;
        }
        if (retire) evictRoom(room);
      }
      throw err;
    } finally {
      if (room?.isRestoring && !room.replica) {
        room.isRestoring = false;
        if (rooms.get(documentId) === room && !committed) {
          if (hadPeers && !room.connections.size && !room.finalizing) {
            void removeRoomIfEmpty(documentId).catch(() => { /* finalization owns retries */ });
          } else if (room.docSeq > room.lastPersistedSeq) retry(room);
        }
      }
      historical.destroy();
      candidate.destroy();
    }
  }, options);
}

export const restoreActiveRoom = restoreDocument;

export async function createDocumentCheckpoint(
  documentId: string,
  workspaceId: string,
  userId: string,
  trigger: VersionTrigger = 'manual',
  options?: LockOptions & { operationId?: string; authorize?: VersionGuard }
) {
  await rooms.get(documentId)?.inFlightPersistence?.catch(() => undefined);
  return withDocumentLock(documentId, async lock => {
    const history = { trigger, actor: userId, workspaceId, operationId: options?.operationId, authorize: options?.authorize };
    const replay = await priorOperation(documentId, history);
    if (replay) return replay.newVersion;
    const room = rooms.get(documentId);
    const doc = room?.doc ?? new Y.Doc();
    try {
      if (!room) await loadRoomSnapshot(documentId, doc, trigger === 'manual');
      const seq = room?.docSeq ?? 0;
      const updates = room ? captureUpdates(room) : [];
      const result = await publishSnapshot(documentId, doc, lock, history);
      if (room) {
        acknowledge(room, seq, updates);
      }
      return result.newVersion!;
    } finally {
      if (!room) doc.destroy();
    }
  }, options);
}
