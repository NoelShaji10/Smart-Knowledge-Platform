import { observe } from '@knowledge/config';
import type { VersionGuard } from './version-authority';
import { createHash, randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { Database } from '@knowledge/database';
import type { VersionTrigger } from '@knowledge/types';
import * as Y from 'yjs';
import { sql } from 'kysely';
import { withSystemContext, emitAuditEvent } from '@knowledge/database';
import {
  saveRecoverySnapshot,
  loadRecoverySnapshot,
  loadRecoverySnapshotWithMetadata,
  loadVersionSnapshot,
  saveVersionSnapshot,
} from '@knowledge/storage';
import { withDistributedLock, LockContext, StaleFencingTokenError } from '@knowledge/redis';
import { getPgBoss, QUEUE_INDEX_DOCUMENT } from '@knowledge/jobs';

/**
 * Safely inspect and resolve the 'default' shared type on a Y.Doc without
 * accidentally creating an incompatible constructor in doc.share.
 */
export function getAuthoritativeDefaultType(doc: Y.Doc): Y.XmlFragment | Y.Text {
  const shared = doc.share.get('default');
  if (shared instanceof Y.XmlFragment) return shared;
  if (shared instanceof Y.Text) return shared;

  if (shared && shared._start) {
    // A restored text root can start with deleted structs. Infer the type
    // from its first surviving item when hydrating a fresh connection.
    let item: Y.Item | null = shared._start;
    while (item?.deleted) item = item.right;
    if (!item) return doc.getXmlFragment('default');
    if (
      (item.content as { type?: unknown }).type instanceof Y.XmlElement ||
      (item.content as { type?: unknown }).type instanceof Y.XmlText ||
      (item.content as { type?: unknown }).type instanceof Y.XmlFragment ||
      item?.content?.constructor?.name === 'ContentType'
    ) {
      return doc.getXmlFragment('default');
    }
    if (
      (item.content as { str?: unknown }).str !== undefined ||
      item?.content?.constructor?.name === 'ContentString' ||
      item?.content?.constructor?.name === 'ContentFormat'
    ) {
      return doc.getText('default');
    }
  }

  return doc.getXmlFragment('default');
}

export function extractSearchableText(doc: Y.Doc): string {
  const parts: string[] = [];

  // Check 'default' shared type safely without corrupting constructor binding
  try {
    const defaultType = getAuthoritativeDefaultType(doc);
    if (defaultType instanceof Y.Text) {
      const txt = defaultType.toString().trim();
      if (txt) parts.push(txt);
    } else if (defaultType instanceof Y.XmlFragment) {
      const txt = extractXmlText(defaultType).trim();
      if (txt) parts.push(txt);
    }
  } catch { /* Best effort only. */ }

  for (const [name, type] of doc.share.entries()) {
    if (name === 'default') continue;
    if (type instanceof Y.Text) {
      const txt = type.toString().trim();
      if (txt && !parts.includes(txt)) parts.push(txt);
    } else if (type instanceof Y.XmlFragment || type instanceof Y.XmlElement) {
      const txt = extractXmlText(type).trim();
      if (txt && !parts.includes(txt)) parts.push(txt);
    }
  }

  return parts.join('\n') || '';
}

export function extractXmlText(node: Y.XmlFragment | Y.XmlElement | Y.XmlText): string {
  if (node instanceof Y.XmlText) {
    return node.toString();
  }
  let str = '';
  if (node.length > 0) {
    for (let i = 0; i < node.length; i++) {
      const child = node.get(i);
      if (child instanceof Y.XmlText) {
        str += child.toString();
      } else if (child instanceof Y.XmlElement) {
        str += extractXmlText(child) + '\n';
      }
    }
  }
  return str;
}

export const publicationGuards = new WeakMap<Y.Doc, (epoch: number) => Promise<void>>();
export function adoptGeneration(doc: Y.Doc, generation: number) {
  if (generation !== recoveryGeneration(doc)) confirmedDigests.delete(doc);
  generations.set(doc, generation);
}

const generations = new WeakMap<Y.Doc, number>();
const confirmedDigests = new WeakMap<Y.Doc, Uint8Array>();

export function confirmedDigest(doc: Y.Doc) {
  return confirmedDigests.get(doc);
}

function recordDigest(doc: Y.Doc, bytes: Uint8Array) {
  confirmedDigests.set(doc, createHash('sha256').update(bytes).digest());
}

export function recoveryGeneration(doc: Y.Doc): number {
  return generations.get(doc) ?? 0;
}

export function readMetadata(documentId: string) {
  return withSystemContext(db => db.selectFrom('documents').where('id', '=', documentId)
    .select(['restore_epoch', 'snapshot_key', 'snapshot_version', 'recovery_generation', 'fencing_token',
      'content_text', 'title', 'workspace_id', 'created_by', 'is_archived'])
    .executeTakeFirst());
}

export function importPlaintext(doc: Y.Doc, text: string) {
  const paragraph = new Y.XmlElement('paragraph');
  doc.getXmlFragment('default').push([paragraph]);
  if (text) paragraph.push([new Y.XmlText(text)]);
}

// Legacy REST clients can PATCH content_text between room-less manual checkpoints.
// Only replace text in the unformatted, single-paragraph shape we import above.
export function applyPlaintextCheckpoint(doc: Y.Doc, value: string) {
  if (extractSearchableText(doc) === value) return;
  const root = getAuthoritativeDefaultType(doc);
  if (root instanceof Y.XmlFragment && !root.length && doc.share.size === 1) {
    importPlaintext(doc, value);
    return;
  }
  const paragraph = root instanceof Y.XmlFragment && root.length === 1 ? root.get(0) : null;
  if (doc.share.size !== 1 || !(paragraph instanceof Y.XmlElement) ||
      paragraph.nodeName !== 'paragraph' || Object.keys(paragraph.getAttributes()).length ||
      paragraph.length > 1) throw new Error('Conflicting plaintext and structured snapshot');
  const text = paragraph.length ? paragraph.get(0) : null;
  if (!text) {
    paragraph.push([new Y.XmlText(value)]);
  } else if (text instanceof Y.XmlText && text.toDelta().every(
    (part: { insert: unknown; attributes?: object }) =>
      typeof part.insert === 'string' && !Object.keys(part.attributes ?? {}).length
  )) {
    text.delete(0, text.length);
    text.insert(0, value);
  } else {
    throw new Error('Conflicting plaintext and formatted snapshot');
  }
}

export async function loadRoomSnapshot(documentId: string, doc: Y.Doc, manual = false): Promise<boolean> {
  confirmedDigests.delete(doc);
  const empty = doc.store.clients.size === 0 && !doc.store.pendingDs && !doc.store.pendingStructs;
  const loaded = await hydrate(documentId, doc, manual);
  // Generation zero may represent authoritative SQL plaintext or a legacy import.
  if (empty && !manual && !recoveryGeneration(doc)) recordDigest(doc, Y.encodeStateAsUpdate(doc));
  return loaded;
}

async function hydrate(documentId: string, doc: Y.Doc, manual: boolean): Promise<boolean> {
  const row = await readMetadata(documentId);
  if (!row) throw new Error('Document not found');
  generations.set(doc, Number(row.recovery_generation ?? 0));
  if (row.recovery_generation != null) {
    if (!row.snapshot_key) throw new Error('Missing committed recovery reference');
    const bytes = await loadRecoverySnapshot(documentId, row.snapshot_key);
    if (!bytes?.length) throw new Error('Missing committed recovery snapshot');
    Y.applyUpdate(doc, bytes);
    recordDigest(doc, bytes);
    if (manual) applyPlaintextCheckpoint(doc, row.content_text);
    return true;
  }

  // A numbered legacy pointer takes precedence over an unrelated mutable upload.
  const version = Number(row.snapshot_version ?? 0);
  const key = row.snapshot_key;
  if ((key && !key.endsWith('/latest.yjs')) || (!key && version > 0)) {
    const history = await withSystemContext(db => db.selectFrom('document_versions')
      .where('document_id', '=', documentId).where('version_number', '=', version)
      .selectAll().executeTakeFirst());
    if (history && history.snapshot_key === null) {
      if (key || row.content_text !== (history.content_text ?? '')) {
        throw new Error('Ambiguous plaintext recovery snapshot');
      }
      importPlaintext(doc, history.content_text ?? '');
      return true;
    }
    if (!history && !key) throw new Error('Missing legacy version reference');
    const bytes = await loadVersionSnapshot(documentId, version, history?.snapshot_key ?? key);
    if (!bytes?.length) throw new Error('Missing numbered recovery snapshot');
    Y.applyUpdate(doc, bytes);
    return true;
  }

  const legacy = await loadRecoverySnapshotWithMetadata(documentId);
  if (legacy) {
    if (legacy.fencingToken !== Number(row.fencing_token) ||
        (key && key !== documentId + '/latest.yjs' && key !== 'snapshots/' + documentId + '/latest.yjs')) {
      throw new Error('Ambiguous legacy recovery snapshot');
    }
    Y.applyUpdate(doc, legacy.data);
    if (extractSearchableText(doc) !== row.content_text) {
      throw new Error('Ambiguous legacy recovery plaintext');
    }
    return true;
  }
  if (key) throw new Error('Missing legacy recovery snapshot');
  if (row.content_text) {
    importPlaintext(doc, row.content_text);
    return true;
  }
  return false;
}

interface History {
  finalDisconnect?: boolean;
  authorize?: VersionGuard;
  trigger: VersionTrigger;
  actor?: string;
  workspaceId?: string;
  restoredFrom?: number;
  title?: string;
  operationId?: string;
}

// Called under the document lease. A replay must not apply old bytes to an
// already newer room or acknowledge newer edits against the earlier commit.
export async function priorOperation(id: string, history: History) {
  const operationId = history.operationId;
  if (!operationId) return;
  return withSystemContext(async db => {
    const newVersion = await db.selectFrom('document_versions').where('document_id', '=', id)
      .where('operation_id', '=', operationId).selectAll().executeTakeFirst();
    if (!newVersion) return;
    // Take the document lock before the revision lock, as on first publication.
    const document = await db.selectFrom('documents').where('id', '=', id)
      .selectAll().forShare().executeTakeFirstOrThrow();
    if (newVersion.trigger !== history.trigger || newVersion.created_by !== (history.actor ?? null) ||
        (history.workspaceId && history.workspaceId !== document.workspace_id) || document.is_archived) {
      throw new Error('Conflicting snapshot operation');
    }
    if (history.restoredFrom) {
      const event = await db.selectFrom('audit_events').where('resource_id', '=', id)
        .where('action', '=', 'document.version.restored')
        .where(sql<boolean>`metadata->>'operationId' = ${newVersion.operation_id}`)
        .select('metadata').executeTakeFirst();
      if (event?.metadata.restoredVersionNumber !== history.restoredFrom) {
        throw new Error('Conflicting restore operation');
      }
    }
    await history.authorize?.(db);
    return { document, newVersion };
  });
}

function maxVersion(db: Kysely<Database>, id: string) {
  return db.selectFrom('document_versions').where('document_id', '=', id)
    .select(sql<string | number>`COALESCE(MAX(version_number), 0)`.as('max_ver')).executeTakeFirst()
    .then(row => Number(row?.max_ver ?? 0));
}

// Capture bytes and text before yielding. The room may receive more edits during storage I/O.
export async function publishSnapshot(...args: Parameters<typeof publish>) {
  const start = performance.now();
  try {
    const result = await publish(...args);
    observe('publishOk');
    return result;
  } catch (error) {
    observe('publishFailed');
    throw error;
  } finally {
    observe('publishMs', performance.now() - start);
  }
}

async function publish(
  id: string, doc: Y.Doc, lock: LockContext, history?: History,
  token = lock.fencingToken, source = doc,
  edit?: { actor?: string; title?: string; authorize?: (db: Kysely<Database>) => Promise<void> },
) {
  const bytes = Y.encodeStateAsUpdate(doc);
  const content = extractSearchableText(doc);
  const expected = generations.get(source);
  lock.assertLockValid();
  await lock.verifyOwnership();
  const before = await readMetadata(id);
  if (!before || (history?.workspaceId && before.workspace_id !== history.workspaceId)) {
    throw new Error('Document not found');
  }
  // Revocation closes the last editor even when archive just committed.
  // Save previously admitted state without adding history to the archive.
  if (before.is_archived && history?.finalDisconnect && history.trigger === 'session_end' && !history.authorize && !history.workspaceId) {
    edit = { actor: history.actor };
    history = undefined;
  }
  if (history && before.is_archived) throw new Error('Cannot create version checkpoint for an archived document');
  const previous = Number(before.recovery_generation ?? 0);
  if (Number(before.fencing_token) > token || (expected !== undefined && expected !== previous)) {
    throw new StaleFencingTokenError('Stale snapshot writer or recovery generation');
  }
  const last = history || !previous ? await withSystemContext(db => maxVersion(db, id)) : 0;
  const generation = (previous || Math.max(last, Number(before.snapshot_version ?? 0))) + 1;
  if (!Number.isSafeInteger(generation)) throw new Error('Recovery generation out of range');
  const operationId = history?.operationId ?? randomUUID();
  const next = last + 1;
  await history?.authorize?.();
  const versionKey = history ? await saveVersionSnapshot(id, next, bytes, true) : null;
  lock.assertLockValid();
  const key = await saveRecoverySnapshot(id, bytes, token, true);
  await lock.verifyOwnership();

  const result = await withSystemContext(async db => {
    const current = await db.selectFrom('documents').where('id', '=', id)
      .select(['restore_epoch', 'fencing_token', 'recovery_generation', 'workspace_id', 'title', 'is_archived', 'content_text'])
      .forUpdate().executeTakeFirst();
    if (!current || Number(current.fencing_token) > token ||
        Number(current.recovery_generation ?? 0) !== previous) {
      throw new StaleFencingTokenError('Stale snapshot publication');
    }
    if (current.content_text !== before.content_text) throw new Error('Concurrent plaintext update');
    if (history && current.is_archived) throw new Error('Cannot create version checkpoint for an archived document');
    if (history && await maxVersion(db, id) !== last) throw new Error('Version divergence detected during publication');
    await history?.authorize?.(db);
    await edit?.authorize?.(db);
    await publicationGuards.get(source)?.(Number(current.restore_epoch));
    lock.assertLockValid();
    const document = await db.updateTable('documents').set({
      ...(history?.trigger === 'restore' ? { restore_epoch: sql<number>`restore_epoch + 1` } : {}),
      snapshot_key: key, recovery_generation: generation, content_text: content,
      fencing_token: token, updated_at: new Date(),
      ...(history ? { snapshot_version: next } : {}),
      ...(edit?.title ? { title: edit.title } : {}),
      ...(history?.title ? { title: history.title } : {}),
    }).where('id', '=', id).where('fencing_token', '<=', token).returningAll().executeTakeFirst();
    if (!document) throw new StaleFencingTokenError('Stale snapshot publication');
    if (!history) {
      await emitAuditEvent(db, {
        workspaceId: current.workspace_id, actorId: edit?.actor ?? null,
        action: 'document.updated', resourceType: 'document', resourceId: id,
        metadata: { generation, titleUpdated: edit?.title !== undefined, contentUpdated: true },
      });
      lock.assertLockValid();
      return { document, newVersion: undefined };
    }
    const actor = history.actor ?? null;
    const newVersion = await db.insertInto('document_versions').values({
      document_id: id, version_number: next, snapshot_key: versionKey, operation_id: operationId,
      title: history.title ?? current.title, content_text: content, created_by: actor,
      trigger: history.trigger, fencing_token: token,
    }).returningAll().executeTakeFirstOrThrow();
    await emitAuditEvent(db, {
      workspaceId: current.workspace_id, actorId: actor, resourceId: id, resourceType: 'document',
      action: history.restoredFrom ? 'document.version.restored' : 'document.version.created',
      metadata: history.restoredFrom
        ? { operationId: newVersion.operation_id, restoredVersionNumber: history.restoredFrom, newVersionNumber: next }
        : { operationId: newVersion.operation_id, version_number: next, trigger: history.trigger },
    });
    lock.assertLockValid();
    return { document, newVersion };
  });
  generations.set(source, generation);
  // The live document may already contain later edits.
  recordDigest(source, bytes);
  // Queue availability must not delay a durable acknowledgement.
  void enqueueIndex(id, generation, before.workspace_id);
  return result;
}

async function enqueueIndex(documentId: string, version: number, workspaceId: string) {
  try {
    const job = await getPgBoss().send(QUEUE_INDEX_DOCUMENT, { documentId, version, workspaceId },
      { singletonKey: documentId + ':' + version });
    if (!job) {
      observe('queueUnconfirmed');
      console.warn('[collab-server] Index job unconfirmed', documentId, version);
    }
  } catch {
    observe('queueUnconfirmed');
    console.warn('[collab-server] Index enqueue failed', documentId, version);
  }
}

async function persist(id: string, doc: Y.Doc, context?: LockContext | number, history?: History) {
  if (typeof context === 'object') {
    if (history && await priorOperation(id, history)) return;
    await publishSnapshot(id, doc, context, history);
    return;
  }
  const row = await readMetadata(id);
  await withDistributedLock(`document:${id}`, async lock => {
    if (history && await priorOperation(id, history)) return;
    await publishSnapshot(id, doc, lock, history, context ?? lock.fencingToken);
  }, { minFencingToken: Number(row?.fencing_token ?? 0) });
}

export async function persistRecoverySnapshot(
  id: string, doc: Y.Doc, context?: number | LockContext, lock?: LockContext, actor?: string
): Promise<void> {
  const lease = lock ?? context;
  if (typeof lease === 'object' && actor) {
    await publishSnapshot(id, doc, lease, undefined, lease.fencingToken, doc, { actor });
    return;
  }
  await persist(id, doc, lease);
}

export async function createVersionCheckpointOnSessionEnd(
  id: string, doc: Y.Doc, actor?: string, context?: LockContext | number, operationId?: string
): Promise<void> {
  await persist(id, doc, context, { trigger: 'session_end', actor, operationId, finalDisconnect: true });
}
