import { observe } from '@knowledge/config';
import { configuredCluster, Unavailable } from './cluster';
import { AccessDispatch, sendProtected } from './access-dispatch';
import { assertVersionActor, VersionDenied, type VersionGuard } from './version-authority';
import { applyLiveEdit, EditConflict, EditDenied } from './live-edit';
import http from 'http';
import crypto from 'crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { parse as parseUrl } from 'url';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import type { WorkspaceRole, DocumentRole } from '@knowledge/types';

import { getEnv } from '@knowledge/config';
import { documentAccess, lockAccessRevision, lockActiveSession, withUserContext } from '@knowledge/database';
import { verifyAndConsumeTicket, TicketData } from './ticket-verifier';
import { checkCollabServerHealth } from './health';
import {
  getOrCreateRoom,
  getRoom,
  restoreDocument,
  createDocumentCheckpoint,
  admissionBlocked,
  drainRooms,
  persistenceHealth,
  Y,
  removeConnectionFromRoom,
  removeRoomIfEmpty,
  ClientConnection,
  Room,
  MESSAGE_YJS_SYNC,
  MESSAGE_PERSISTENCE,
  sendCurrentPersistence,
  flushRoomPersistence,
} from './room-manager';

export function sendSyncStep1(conn: ClientConnection, room: Room): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_YJS_SYNC);
  syncProtocol.writeSyncStep1(encoder, room.doc);
  sendProtected(conn, encoding.toUint8Array(encoder));
}

export function handleIncomingMessage(
  client: ClientConnection,
  room: Room,
  data: WebSocket.RawData,
): void {
  if (room.isRestoring || room.isClosing) {
    client.editHandle = undefined;
    client.ws.close(4009, 'Restore in progress. Reconnect to reload the document.');
    return;
  }
  let buf: Uint8Array;
  if (Buffer.isBuffer(data)) {
    buf = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  } else if (data instanceof ArrayBuffer) {
    buf = new Uint8Array(data);
  } else if (Array.isArray(data)) {
    buf = new Uint8Array(Buffer.concat(data));
  } else {
    // Unsupported text frame format — ignore safely
    return;
  }

  if (buf.length === 0) return;

  try {
    const decoder = decoding.createDecoder(buf);
    const messageType = decoding.readVarUint(decoder);

    switch (messageType) {
      case MESSAGE_YJS_SYNC: {
        const syncMessageType = decoding.readVarUint(decoder);
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_YJS_SYNC);

        if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
          // SyncStep1: Read client state vector and reply with server SyncStep2 (so viewer receives room state)
          syncProtocol.readSyncStep1(decoder, encoder, room.doc);
          client.sentSync = true;
          if (encoding.length(encoder) > 1) {
            sendProtected(client, encoding.toUint8Array(encoder));
            // Viewers need the proof after hydration even when they never send an update.
            if (client.revisionAcks) sendCurrentPersistence(room, client);
          }
        } else if (
          syncMessageType === syncProtocol.messageYjsSyncStep2 ||
          syncMessageType === syncProtocol.messageYjsUpdate
        ) {
          // SyncStep2 or Update: Document mutation requested!
          if (!client.canEdit) {
            observe('frameDenied');
            // VIEWER WRITE ENFORCEMENT: Client does not have write permission on this document.
            // Server DROPS update. Do NOT call readSyncStep2 or readUpdate.
            // Do NOT mutate room.doc.
            // Do NOT trigger snapshot debounce, indexing, versioning, or broadcast.
            return;
          }

          if (client.revisionAcks) {
            const update = decoding.readVarUint8Array(decoder);
            const revision = decoding.readVarUint(decoder);
            if (!Number.isSafeInteger(revision) || revision < (client.acceptedRevision ?? 0)) return;
            // A sequence covers delete sets as well as inserted structs. A state
            // vector alone cannot prove that a deletion was committed.
            const before = room.docSeq;
            Y.applyUpdate(room.doc, update, client);
            if (room.doc.store.pendingStructs || room.doc.store.pendingDs) return;
            client.acceptedRevision = revision;
            if (before === room.docSeq && room.lastPersistedSeq >= room.docSeq) {
              client.committedRevision = revision;
              sendCurrentPersistence(room, client);
            }
          } else if (syncMessageType === syncProtocol.messageYjsSyncStep2) {
            syncProtocol.readSyncStep2(decoder, room.doc, client);
          } else {
            syncProtocol.readUpdate(decoder, room.doc, client);
          }
          if (syncMessageType === syncProtocol.messageYjsSyncStep2) client.receivedSync = true;
        }
        if (client.canEdit && client.sentSync && client.receivedSync && !client.editHandle) {
          client.editHandle = crypto.randomBytes(32).toString('hex');
          const proof = encoding.createEncoder();
          encoding.writeVarUint(proof, 3);
          encoding.writeVarString(proof, client.editHandle);
          sendProtected(client, encoding.toUint8Array(proof));
        }
        break;
      }
      case 1: {
        if (room.replica) {
          room.replica.awareness(client, decoding.readVarUint8Array(decoder));
          return;
        }
        // Awareness message — broadcast to other connections in room
        for (const conn of room.connections) {
          if (conn !== client && conn.ws.readyState === WebSocket.OPEN) {
            sendProtected(conn, buf);
          }
        }
        break;
      }
      case MESSAGE_PERSISTENCE: {
        // Client requested persistence flush (e.g. manual Ctrl+S)
        if (!client.canEdit) {
          observe('frameDenied');
          return;
        }
        flushRoomPersistence(room).catch(() => {
          console.error('[collab-server] Room flush failed');
        });
        break;
      }
      default: {
        // Unknown message type — ignore safely
        break;
      }
    }
  } catch {
    // Malformed/unparseable Yjs packet — catch safely without crashing process
  }
}

export interface CollabAuthContext extends TicketData {
  canEdit: boolean;
  effectiveRole: WorkspaceRole | DocumentRole;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
}

function keyDigest(key: string) {
  return crypto.createHash('sha256').update(key).digest();
}

export function createCollabServer() {
  const cluster = configuredCluster();
  let draining = false;
  let shutdown: Promise<void> | undefined;
  const active = new Set<Promise<unknown>>();
  async function track<T>(work: () => Promise<T>): Promise<T> {
    if (draining) throw new Error('Server draining');
    const operation = work();
    active.add(operation);
    try { return await operation; } finally { active.delete(operation); }
  }
  const server = http.createServer(async (req, res) => {
    if (req.url === '/health/live') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ healthy: true }));
      return;
    }
    if (draining) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ draining, ...persistenceHealth() }));
      return;
    }
    if (req.url === '/health') {
      const healthy = (await checkCollabServerHealth()).healthy && !draining && !admissionBlocked();
      res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ healthy, persistence: persistenceHealth() }));
      return;
    }

    res.writeHead(404).end();
  });

  const expected = keyDigest(getEnv().INTERNAL_SERVICE_KEY);
  const internalServer = http.createServer({ requestTimeout: 15000 }, async (req, res) => {
    function reply(status: number, data: unknown) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    }
    const match = req.url?.match(/^\/internal\/documents\/([^/]+)\/(flush|restore|checkpoint|edit|replica)$/);
    if (draining && (!cluster || match?.[2] !== 'replica')) return reply(503,{draining});
    if (req.method !== 'POST' || !match) return reply(404, { error: 'Not found' });
    const key = req.headers['x-internal-key'];
    if (typeof key !== 'string' || !crypto.timingSafeEqual(keyDigest(key), expected)) {
      return reply(401, { error: 'Unauthorized internal service request' });
    }
    const [, documentId, action] = match;
    const invalid = () => reply(400, { error: 'Invalid internal request' });
    if (!isId(documentId)) return invalid();

    const chunks: Buffer[] = [];
    let length = 0;
    req.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length <= 65536) chunks.push(chunk);
      else if (!res.headersSent) {
        res.setHeader('Connection', 'close');
        reply(413, { error: 'Payload Too Large' });
      }
    });
    req.on('end', async () => {
      if (res.headersSent) return;
      if (draining && action !== 'replica') return reply(503, { draining });
      const sender = req.headers['x-collab-from'];
      const from = typeof sender === 'string' ? sender : undefined;
      try {
        if (action === 'flush') {
          if (length) return invalid();
          if (cluster) {
            const result = await track(() => cluster.flush(documentId,from));
            return reply(result.status,result.data);
          }
          const room = getRoom(documentId);
          if (!room) return reply(200, { active: false });
          await track(() => flushRoomPersistence(room));
          return reply(200, { active: true, persistedSeq: room.lastPersistedSeq });
        }
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return invalid();
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return invalid(); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid();
        if (action === 'replica') {
          if (!cluster || !from) return invalid();
          if (draining && body.kind === 'join') return reply(503,{draining});
          return reply(200,await cluster.peer(documentId,from,body));
        }
        const execute = async (run: (proof?: () => Promise<string | undefined>) => Promise<{status:number;data:unknown}>) => {
          const result = await track(() => cluster ? cluster.command(documentId,action,body,from,run) : run());
          reply(result.status,result.data);
        };
        const { userId, workspaceId, operationId, versionNumber, trigger = 'manual', session } = body;
        if (session !== undefined && (!session || !isId(session.sessionId) ||
            !Number.isSafeInteger(session.accessExpiresAt))) return invalid();
        if (action === 'edit') {
          const { title, contentText, handle } = body;
          if (!isId(userId) || !isId(workspaceId) || typeof handle !== 'string' || !/^[a-f0-9]{64}$/.test(handle) ||
              (title === undefined && contentText === undefined) ||
              (title !== undefined && (typeof title !== 'string' || !title.length || title.length > 200)) ||
              (contentText !== undefined && typeof contentText !== 'string') ||
              Object.keys(body).some(k => !['userId','workspaceId','handle','title','contentText','session'].includes(k))) return invalid();
          if (!session) throw new EditDenied();
          return await execute(async proof => ({ status:200, data:{ document:
            await applyLiveEdit(documentId, { userId, workspaceId, handle, title, contentText, session },proof) } }));
        }
        const fields = ['userId', 'workspaceId', 'session', 'operationId', action === 'restore' ? 'versionNumber' : 'trigger'];
        if (Object.keys(body).some(k => !fields.includes(k)) || !isId(userId) ||
            (operationId !== undefined && !isId(operationId))) return invalid();

        if (!isId(workspaceId)) return invalid();
        if (action === 'restore' ? !Number.isSafeInteger(versionNumber) || versionNumber < 1 :
            !['manual', 'auto_interval', 'session_end'].includes(trigger)) return invalid();

        const authorize: VersionGuard = db => assertVersionActor(userId, workspaceId, documentId, db, session ?? {});
        await authorize();
        if (draining) return reply(503, { draining });
        if (action === 'restore') {
          return await execute(async () => ({status:200,data:await restoreDocument(documentId,versionNumber,userId,{
            operationId, workspaceId, authorize,
          })}));
        }
        await execute(async () => ({status:201,data:{version:await createDocumentCheckpoint(
          documentId,workspaceId,userId,trigger,{operationId,authorize})}}));
      } catch (err: unknown) {
        if (err instanceof Unavailable || (cluster && action === 'replica')) return reply(503,{error:'Ordering unavailable'});
        if (err instanceof VersionDenied) return reply(err.status, { error: 'Version operation denied' });
        if (err instanceof EditDenied) return reply(403, { error: 'Live edit denied' });
        if (err instanceof EditConflict) return reply(409, { error: 'Live document conflict' });
        if (err instanceof Error) {
          if (err.name === 'StaleFencingTokenError') return reply(409, { error: 'Stale token' });
          if (err.name === 'LockLostError' || err.message.includes('Lock ownership lost')) {
            return reply(500, { error: 'Lock ownership lost' });
          }
          if (err.message === 'Version not found' || err.message === 'Document not found') return reply(404, { error: err.message });
          if (err.message === 'Cannot create version checkpoint for an archived document') return reply(400, { error: err.message });
        }
        console.error('[collab-server] Internal operation failed', action, documentId);
        reply(500, { error: 'Internal server error' });
      }
    });
  });

  const dispatch = new AccessDispatch();
  server.on('listening', () => dispatch.start());
  server.on('close', () => dispatch.stop());
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

  server.on('upgrade', async (request, socket, head) => {
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== new URL(getEnv().WEB_APP_URL).origin) {
      observe('wsRejected');
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    if (draining || admissionBlocked() || wss.clients.size >= 1024) {
      observe('wsRejected');
      socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      return;
    }
    const { pathname, query } = parseUrl(request.url || '', true);

    // Expect route: /ws/doc/:documentId?ticket=:opaqueTicket
    const match = pathname?.match(/^\/ws\/doc\/([^/]+)$/);
    if (!match) {
      observe('wsRejected');
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const documentId = match[1];
    const ticket = query.ticket as string;

    // 1. Verify ticket before upgrade — handshake rejection if invalid
    const ticketData = await verifyAndConsumeTicket(ticket, documentId);
    if (!ticketData) {
      observe('wsRejected');
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    // 2. Full Authorization Revalidation & Effective Role Resolution (Fail-Closed)
    try {
      const authResult = await withUserContext(ticketData.userId, async db => {
        if (!await lockActiveSession(db, ticketData)) return;
        const revision = await lockAccessRevision(db, ticketData.workspaceId);
        if (!revision || revision !== ticketData.accessRevision) return;
        const access = await documentAccess(db, ticketData.workspaceId, [ticketData.documentId]);
        return access.get(ticketData.documentId);
      });
      if (!authResult?.capabilities.canRead) {
        observe('wsRejected');
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }

      const authContext: CollabAuthContext = {
        ...ticketData,
        canEdit: authResult.capabilities.canEdit,
        effectiveRole: authResult.effectiveRole,
      };

      if (draining || admissionBlocked() || wss.clients.size >= 1024) {
        observe('wsRejected');
        socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        observe('wsOpened');
        ws.once('close', () => observe('wsClosed'));
        wss.emit('connection', ws, request, authContext);
      });
    } catch {
      // FAIL CLOSED: Database error during connection authorization MUST reject connection
      observe('wsRejected');
      socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
      socket.destroy();
      return;
    }
  });

  wss.on('connection', async (ws: WebSocket, request: http.IncomingMessage, authContext: CollabAuthContext) => {
    // A browser can send SyncStep1 immediately after upgrade. Apply TCP
    // backpressure while hydrating instead of dropping that first frame.
    ws.pause();
    const connectionId = crypto.randomUUID();
    const clientConn: ClientConnection = {
      id: connectionId,
      revisionAcks: parseUrl(request.url || '', true).query.persistence === '1',
      ws,
      userId: authContext.userId,
      sessionId: authContext.sessionId,
      accessExpiresAt: authContext.accessExpiresAt,
      workspaceId: authContext.workspaceId,
      documentId: authContext.documentId,
      canEdit: authContext.canEdit,
      effectiveRole: authContext.effectiveRole,
    };

    dispatch.attach(clientConn, authContext.accessRevision);
    ws.on('error', () => ws.terminate());
    let room: Room;
    try {
      room = await track(() => cluster ? cluster.join(clientConn) : getOrCreateRoom(authContext.documentId, clientConn));
    } catch {
      console.error('[collab-server] Room load failed');
      ws.resume();
      ws.close(1011, 'Internal Server Error loading document room');
      return;
    }

    ws.on('message', (data: WebSocket.RawData) => {
      const bytes = Array.isArray(data) ? data.reduce((n, part) => n + part.byteLength, 0) : data.byteLength;
      clientConn.dispatch!(() => {
        if (room.replica && !room.replica.writable()) {
          ws.close(4009,'Editing paused. Unconfirmed edits discarded');
          return;
        }
        if (!draining && !room.isClosing && room.connections.has(clientConn)) handleIncomingMessage(clientConn, room, data);
      }, bytes);
    });

    const handleCleanup = () => {
      if (!room.connections.has(clientConn)) return;
      removeConnectionFromRoom(room, clientConn);
      if (draining) return;
      removeRoomIfEmpty(authContext.documentId, clientConn.canEdit ? authContext.userId : undefined).catch(() => {
        console.error('[collab-server] Room cleanup failed');
      });
    };

    ws.onclose = handleCleanup;
    ws.onerror = handleCleanup;
    if (ws.readyState !== WebSocket.OPEN || draining) return handleCleanup();
    clientConn.dispatch!(() => {
      if (draining || !room.connections.has(clientConn)) return;
      cluster?.replay(clientConn);
      sendSyncStep1(clientConn, room);
      sendCurrentPersistence(room, clientConn);
      ws.resume();
    });
  });

  function drain(): Promise<void> {
    if (shutdown) return shutdown;
    draining = true;
    dispatch.stop();
    shutdown = (async () => {
      const started = performance.now();
      const report = setInterval(() => {
        observe('drainBlocked');
        console.warn('[collab-server] Drain blocked', persistenceHealth());
      }, 5000);
      try {
        await Promise.allSettled([...active]);
        if (cluster) await cluster.drain();
        else await drainRooms();
        for (const client of wss.clients) client.terminate();
        wss.close();
        for (const listener of [internalServer, server]) {
          if (!listener.listening) continue;
          await new Promise<void>(resolve => {
            listener.close(() => resolve());
            listener.closeAllConnections();
          });
        }
      } finally {
        observe('drainMs', performance.now() - started);
        clearInterval(report);
      }
    })();
    return shutdown;
  }

  return { server, internalServer, wss, drain, cluster };
}
