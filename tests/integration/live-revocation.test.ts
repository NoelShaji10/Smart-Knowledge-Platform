import { freemem } from 'node:os';
import { observe, signalSnapshot } from '@knowledge/config';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { fork, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import { registerUser, loginUser, verifyAccessToken } from '@knowledge/auth';
import { getRedisClient } from '@knowledge/redis';
import * as snapshots from '../../apps/collab-server/src/snapshot-service';
import { lockAccessRevision, getSystemDb, sql, withSystemContext, withUserContext } from '@knowledge/database';
import { createApiApp } from '../../apps/api-server/src/app';
import { createWorkspace } from '../../apps/api-server/src/lib/workspace-service';
import { createCollabServer } from '../../apps/collab-server/src/server';
import { Y, getRoom, getOrCreateRoom, flushRoomPersistence } from '../../apps/collab-server/src/room-manager';
import * as storage from '@knowledge/storage';
import { CollabProvider } from '../../apps/web/src/lib/collab-provider';
import { api as browserApi } from '../../apps/web/src/lib/api';
import { createDocumentCheckpoint, restoreDocument } from '../../apps/collab-server/src/room-manager';

// Simulate a separate client network for this fixture only. Other suites use
// the same Redis DB and localhost IP. Keep the full production rate limit.
const api = createApiApp();
api.set('trust proxy', 'loopback');
const clientIp = '2001:db8::' + randomUUID().slice(0, 4);
const ticketRequest = (ip = clientIp) => request(api).post('/api/v1/ws/ticket').set('X-Forwarded-For', ip);
const local = createCollabServer();
const fromCollab = createRequire(join(process.cwd(), 'apps/collab-server/package.json'));
const Socket = fromCollab('ws');
const encoding = fromCollab('lib0/encoding');
const users: { id: string; token: string; email: string }[] = [];
let child: ChildProcess;
let remote: number;
let port: number;

beforeAll(async () => {
  for (const displayName of ['owner','editor']) {
    const credentials = { email: randomUUID() + '@example.com', password: 'Password123!' };
    const user = await registerUser({ ...credentials, displayName });
    users.push({ id: user.id, token: (await loginUser(credentials)).accessToken, email: credentials.email });
  }
  local.server.listen(0, '127.0.0.1');
  await once(local.server, 'listening');
  port = (local.server.address() as { port: number }).port;
  const resolve = createRequire(join(process.cwd(), 'package.json')).resolve;
  const cli = resolve('vite-node/package.json', { paths: [dirname(resolve('vitest'))] });
  child = fork(join(dirname(cli), 'vite-node.mjs'), ['--config', 'vitest.config.ts',
    'tests/integration/fixtures/revocation-node.ts'], { execArgv: [] });
  remote = (await once(child, 'message'))[0].port;
}, 20000);

afterAll(async () => {
  if (child?.connected) {
    child.send('stop');
    const timeout = setTimeout(() => child.kill(), 10000);
    const [code] = await once(child, 'exit');
    clearTimeout(timeout);
    expect(code).toBe(0);
  }
  await local.drain();
}, 20000);

async function fixture(ip = clientIp) {
  const owner = users[0].id;
  const workspaceId = (await withSystemContext(db => createWorkspace(db, owner, 'Live access'))).id;
  const documentId = randomUUID();
  await withSystemContext(async db => {
    await db.insertInto('workspace_members').values({ workspace_id: workspaceId, user_id: users[1].id, role: 'editor' }).execute();
    await db.insertInto('documents').values({ workspace_id: workspaceId, id: documentId, created_by: owner,
      title: 'Protected', content_text: 'before' }).execute();
  });
  const secondId = randomUUID();
  await withSystemContext(db => db.insertInto('documents').values({ workspace_id: workspaceId,
    id: secondId, created_by: owner, title: 'Second', content_text: 'before' }).execute());
  const root = '/api/v1/workspaces/' + workspaceId;
  const doc = root + '/documents/' + documentId;
  const member = root + '/members/' + users[1].id;
  const acl = doc + '/permissions/' + users[1].id;
  const auth = { Authorization: 'Bearer ' + users[0].token };
  async function connect(target: number, index = 1, seed = false, joining = false, otherRoom = false) {
    const id = otherRoom ? secondId : documentId;
    const payload = { workspaceId, documentId: id };
    let ticket = randomUUID();
    if (seed) {
      // Load peers bypass only the HTTP per-IP issuance limit.
      const claims = verifyAccessToken(users[index].token);
      await getRedisClient().setex('ws_ticket:' + ticket, 30, JSON.stringify({
        sessionId: claims.sid, accessExpiresAt: claims.exp! * 1000,
        ...payload, userId: users[index].id,
        accessRevision: await withUserContext(users[index].id, db => lockAccessRevision(db, workspaceId)),
      }));
    } else {
      ticket = (await ticketRequest(ip).set('Authorization','Bearer ' + users[index].token)
        .send(payload).expect(200)).body.ticket;
    }
    const socket = new Socket('ws://127.0.0.1:' + target + '/ws/doc/' + id + '?ticket=' + ticket);
    const frames: Buffer[] = [];
    socket.on('message', (frame: Buffer) => frames.push(frame));
    await once(socket, 'open');
    if (joining) return { socket, frames };
    await vi.waitFor(() => expect(frames.length).toBeGreaterThanOrEqual(2), { timeout: 6000, interval: 5 });
    frames.length = 0;
    return { socket, frames };
  }
  return { connect, auth, member, acl, doc, documentId, workspaceId };
}

function update() {
  const doc = new Y.Doc();
  snapshots.importPlaintext(doc, 'peer-edit');
  const out = encoding.createEncoder();
  encoding.writeVarUint(out, 0);
  encoding.writeVarUint(out, 2);
  encoding.writeVarUint8Array(out, Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return encoding.toUint8Array(out);
}

it('persists the admitted draft, fences old sockets and replays a restore after a later checkpoint', async () => {
  const { workspaceId, documentId, connect } = await fixture('2001:db8:2::' + randomUUID().slice(0, 4));
  const active = await connect(port);
  const idle = await connect(port, 0);
  const actor = users[0].id;
  const room = getRoom(documentId)!;
  const target = await createDocumentCheckpoint(documentId, workspaceId, actor);
  const paragraph = room.doc.getXmlFragment('default').get(0) as Y.XmlElement;
  const text = paragraph.get(0) as Y.XmlText;
  text.delete(0, 1);
  text.insert(0, 'draft', { bold: true });
  const draft = Buffer.from(Y.encodeStateAsUpdate(room.doc));
  const seq = room.docSeq;
  const write = storage.saveVersionSnapshot;
  const staged = vi.spyOn(storage, 'saveVersionSnapshot').mockImplementationOnce(async (...args) => {
    const row = await snapshots.readMetadata(documentId);
    const saved = await storage.loadRecoverySnapshot(documentId, row!.snapshot_key!);
    expect.soft(Buffer.from(saved!).equals(draft)).toBe(true);
    active.socket.send(update());
    await vi.waitFor(() => expect(active.socket.readyState === 3 || room.docSeq !== seq).toBe(true));
    expect.soft(room.docSeq).toBe(seq);
    return write(...args);
  });
  const options = { operationId: randomUUID(), workspaceId };
  try {
    const restored = await restoreDocument(documentId, target.version_number, actor, options);
    expect(staged).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(idle.socket.readyState).toBe(3));
    expect(restored.document.content_text).toBe('before');
    expect(Number(restored.document.restore_epoch)).toBe(1);
    const later = await createDocumentCheckpoint(documentId, workspaceId, actor);
    const replay = await restoreDocument(documentId, target.version_number, actor, options);
    expect(replay.newVersion.id).toBe(restored.newVersion.id);
    expect(replay.document.snapshot_version).toBe(later.version_number);
    expect(Number(replay.document.restore_epoch)).toBe(1);
    const events = await withSystemContext(db => db.selectFrom('audit_events').select('id')
      .where('resource_id', '=', documentId).where('action', '=', 'document.version.restored').execute());
    expect(events).toHaveLength(1);
  } finally {
    staged.mockRestore();
    active.socket.terminate();
    idle.socket.terminate();
  }
}, 15000);

it('withholds uncommitted hydration from a viewer joining during blocked PUT', async () => {
  const { workspaceId, documentId, auth, member } = await fixture();
  await request(api).patch(member).set(auth).send({ role: 'viewer' }).expect(200);
  const room = await getOrCreateRoom(documentId);
  const text = room.doc.getText('concurrent');
  text.insert(0, 'captured');
  const put = storage.saveRecoverySnapshot;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const upload = vi.spyOn(storage, 'saveRecoverySnapshot').mockImplementationOnce(async (...args) => {
    await blocked;
    return put(...args);
  });
  // The late viewer uses a separate client network from the revocation cohort.
  const viewerIp = '2001:db8:1::' + randomUUID().slice(0, 4);
  const issue = vi.spyOn(browserApi, 'requestWsTicket').mockImplementation(async () =>
    (await request(api).post('/api/v1/ws/ticket').set('X-Forwarded-For', viewerIp)
      .set('Authorization', 'Bearer ' + users[1].token)
      .send({ workspaceId, documentId }).expect(200)).body);
  vi.stubGlobal('WebSocket', Socket);
  const confirmed = vi.fn();
  const saving = flushRoomPersistence(room);
  const doc = new Y.Doc();
  let viewer: CollabProvider | undefined;
  try {
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());
    viewer = new CollabProvider({ doc, workspaceId, documentId, onConfirmed: confirmed,
      collabUrl: 'http://127.0.0.1:' + port });
    await vi.waitFor(() => expect(issue).toHaveBeenCalledOnce());
    text.insert(0, 'later ');
    release();
    await saving;
    await vi.waitFor(() => expect(doc.getText('concurrent').toString()).toBe('later captured'));
    expect(confirmed).not.toHaveBeenCalled();
    await flushRoomPersistence(room);
    const row = await snapshots.readMetadata(documentId);
    const bytes = await storage.loadRecoverySnapshot(documentId, row!.snapshot_key!);
    await vi.waitFor(() => expect(confirmed).toHaveBeenCalled());
    for (const [copy] of confirmed.mock.calls) expect(Buffer.from(copy)).toEqual(Buffer.from(bytes!));
  } finally {
    release();
    await saving.catch(() => undefined);
    viewer?.destroy();
    doc.destroy();
    upload.mockRestore();
    issue.mockRestore();
    vi.unstubAllGlobals();
  }
}, 15000);

it.each([false, true])('enforces session cutoff on pending tickets and open peers (idle=%s)', async idle => {
  const { workspaceId, documentId, connect } = await fixture();
  const device = await loginUser({ email: users[1].email, password: 'Password123!' });
  const issue = async () => (await ticketRequest().set('Authorization', 'Bearer ' + device.accessToken)
    .send({ workspaceId, documentId }).expect(200)).body.ticket;
  const url = 'ws://127.0.0.1:' + port + '/ws/doc/' + documentId + '?ticket=';
  const other = await connect(port);
  const socket = new Socket(url + await issue());
  await once(socket, 'open');
  const pending = await issue();
  const room = getRoom(documentId)!;
  try {
    await vi.waitFor(() => expect(room.connections.size).toBe(2));
    const seq = room.docSeq;
    await request(api).post('/api/v1/auth/logout').set('Cookie', ['refreshToken=' + device.rawRefreshToken]).expect(200);
    if (!idle) socket.send(update());
    const attempt = new Socket(url + pending);
    const status = await new Promise<number>(resolve => {
      attempt.on('error', () => {});
      attempt.once('open', () => { resolve(101); attempt.terminate(); });
      attempt.once('unexpected-response', (_: unknown, response: import('http').IncomingMessage) => {
        response.resume();
        resolve(response.statusCode!);
      });
    });
    expect([401, 403]).toContain(status);
    await vi.waitFor(() => expect(socket.readyState).toBe(3), { timeout: idle ? 7000 : 1500 });
    expect(room.docSeq).toBe(seq);
    expect(other.socket.readyState).toBe(1);
  } finally { socket.terminate(); other.socket.terminate(); }
}, 15000);

it.each(['membership','role','override','archive','regrant'].flatMap(kind =>
  [false, true].map(onChild => ({ kind, onChild }))))('blocks stale sync and writes after $kind without Redis delivery (child=$onChild)', async ({ kind, onChild }) => {
  const { connect, auth, member, doc, acl, documentId } = await fixture();
  const target = onChild ? remote : port;
  const { socket, frames } = await connect(target);
  const publish = vi.spyOn(getRedisClient(), 'publish').mockResolvedValue(0);
  try {
    if (kind === 'membership') await request(api).delete(member).set(auth).expect(200);
    if (kind === 'role') await request(api).patch(member).set(auth).send({ role: 'viewer' }).expect(200);
    if (kind === 'archive') await request(api).post(doc + '/archive').set(auth).expect(200);
    if (kind === 'override' || kind === 'regrant') await request(api).put(acl).set(auth).send({ role: 'none' }).expect(200);
    if (kind === 'regrant') await request(api).delete(acl).set(auth).expect(200);
    const room = getRoom(documentId);
    const seq = room?.docSeq;
    socket.send(update());
    socket.send(Buffer.from([0,0,1,0]));
    await vi.waitFor(() => expect(socket.readyState).toBe(3), { timeout: 1200 });
    expect(frames).toEqual([]);
    expect(room?.docSeq).toBe(seq);
    await withSystemContext(async db => {
      const row = await db.selectFrom('documents').select('content_text').where('id','=',documentId).executeTakeFirstOrThrow();
      expect(row.content_text).toBe('before');
      expect(await db.selectFrom('document_versions').select('id').where('document_id','=',documentId).execute()).toEqual([]);
    });
  } finally { publish.mockRestore(); socket.terminate(); }
}, 10000);

it.each([false, true])('orders outbound updates and presence after a committed ACL change (child=%s)', async onChild => {
  const { connect, auth, acl, documentId } = await fixture();
  const target = onChild ? remote : port;
  const revoked = await connect(target);
  const publish = vi.spyOn(getRedisClient(), 'publish').mockResolvedValue(0);
  try {
    await request(api).put(acl).set(auth).send({ role: 'none' }).expect(200);
    const dispatch = onChild ? undefined : vi.spyOn([...getRoom(documentId)!.connections][0].ws,'send');
    const owner = await connect(target,0);
    const fresh = await connect(target,0);
    owner.socket.send(Buffer.from([1,1,0]));
    owner.socket.send(update());
    await vi.waitFor(() => expect(fresh.frames.some(x => x[0] === 0 && x[1] === 2)).toBe(true));
    expect(fresh.frames.some(x => x[0] === 1)).toBe(true);
    if (dispatch) expect(dispatch).not.toHaveBeenCalled();
    expect(revoked.frames).toEqual([]);
    owner.socket.close();
    fresh.socket.close();
  } finally { publish.mockRestore(); revoked.socket.terminate(); }
}, 10000);

it('leaves revision unchanged on no-op and rollback', async () => {
  const { workspaceId } = await fixture();
  const revision = () => withUserContext(users[0].id, async db =>
    (await sql`select public.lock_access_revision(${workspaceId}) as rev`.execute(db)).rows[0]);
  const before = await revision();
  const change = (rollback: boolean) => withSystemContext(async db => {
    await db.updateTable('workspace_members').set({ role: rollback ? 'viewer' : 'editor' })
      .where('workspace_id','=',workspaceId).where('user_id','=',users[1].id).execute();
    if (rollback) throw new Error('cancel');
  });
  await change(false);
  await expect(change(true)).rejects.toThrow('cancel');
  expect(await revision()).toEqual(before);
});

it('persists accepted edits on archive without publishing archived history', async () => {
  const { connect, auth, doc, documentId } = await fixture();
  const peer = await connect(port);
  peer.socket.send(update());
  await vi.waitFor(() => expect(getRoom(documentId)?.docSeq).toBe(1));
  await request(api).post(doc + '/archive').set(auth).expect(200);
  peer.socket.close();
  try {
    await vi.waitFor(() => expect(!!getRoom(documentId)).toBe(false), { timeout: 2500 });
    await withSystemContext(async db => {
      const row = await db.selectFrom('documents').select(['content_text','snapshot_key','snapshot_version'])
        .where('id','=',documentId).executeTakeFirstOrThrow();
      expect(row.content_text).toContain('peer-edit');
      expect(row.snapshot_key).toBeTruthy();
      expect(Number(row.snapshot_version)).toBe(0);
    });
  } finally {
    if (getRoom(documentId)) await request(api).post(doc + '/restore').set(auth);
  }
}, 8000);

it('rechecks after hydration before initial delivery', async () => {
  const { connect, acl, auth } = await fixture();
  const original = snapshots.loadRoomSnapshot;
  const load = vi.spyOn(snapshots, 'loadRoomSnapshot').mockImplementationOnce(async (...args) => {
    const result = await original(...args);
    await request(api).put(acl).set(auth).send({ role: 'none' }).expect(200);
    return result;
  });
  try {
    const peer = await connect(port, 1, false, true);
    await vi.waitFor(() => expect(peer.socket.readyState).toBe(3));
    expect(peer.frames).toEqual([]);
  } finally { load.mockRestore(); }
});

it('fails closed when dispatch cannot open a database transaction', async () => {
  const { connect, documentId } = await fixture();
  const peer = await connect(port);
  const room = getRoom(documentId)!;
  const fail = vi.spyOn(getSystemDb(),'transaction').mockImplementationOnce(() => { throw new Error('offline'); });
  try {
    peer.socket.send(update());
    await vi.waitFor(() => expect(peer.socket.readyState).toBe(3));
    expect(room.docSeq).toBe(0);
    expect(fail).toHaveBeenCalled();
  } finally { fail.mockRestore(); peer.socket.terminate(); }
});

it('invalidates idle sockets on both processes and rejects pre-change tickets after regrant', async () => {
  const { connect, auth, member, workspaceId, documentId } = await fixture();
  const first = await connect(port);
  const second = await connect(remote, 1, false, false, true);
  const res = await ticketRequest().set('Authorization','Bearer ' + users[1].token)
    .send({ workspaceId, documentId }).expect(200);
  await request(api).patch(member).set(auth).send({ role: 'viewer' }).expect(200);
  await vi.waitFor(() => expect([first.socket.readyState, second.socket.readyState]).toEqual([3,3]), { timeout: 6500 });
  await request(api).patch(member).set(auth).send({ role: 'editor' }).expect(200);
  await request(local.server).get('/ws/doc/' + documentId + '?ticket=' + res.body.ticket)
    .set('Connection','Upgrade').set('Upgrade','websocket').expect(403);
  await request(local.server).get('/ws/doc/' + documentId + '?ticket=' + res.body.ticket)
    .set('Connection','Upgrade').set('Upgrade','websocket').expect(401);
  const expiring = await ticketRequest().set('Authorization', 'Bearer ' + users[1].token)
    .send({ workspaceId, documentId }).expect(200);
  const key = 'ws_ticket:' + expiring.body.ticket;
  const ttl = await getRedisClient().ttl(key);
  expect(ttl).toBeGreaterThan(0);
  expect(ttl).toBeLessThanOrEqual(30);
  await getRedisClient().pexpire(key, 1);
  await vi.waitFor(async () => expect(await getRedisClient().exists(key)).toBe(0));
  await request(local.server).get('/ws/doc/' + documentId + '?ticket=' + expiring.body.ticket)
    .set('Connection','Upgrade').set('Upgrade','websocket').expect(401);
  const renewed = await connect(port);
  renewed.socket.close();
}, 12000);

it('orders a concurrent downgrade behind the active shared lock', async () => {
  const { workspaceId, member, auth } = await fixture();
  let finished = false;
  let pending!: Promise<unknown>;
  await withUserContext(users[1].id, async db => {
    expect(await lockAccessRevision(db, workspaceId)).toBeTruthy();
    pending = request(api).patch(member).set(auth).send({ role: 'viewer' }).expect(200).then(() => { finished = true; });
    await vi.waitFor(async () => {
      const result = await sql<{ waiting: boolean }>`select exists(
        select from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))
      ) as waiting`.execute(db);
      expect(result.rows[0].waiting).toBe(true);
    });
    expect(finished).toBe(false);
  });
  await pending;
  expect(finished).toBe(true);
});

it('delivers below 150ms p95 to an observing peer with 101 live editors', async () => {
  const availableMiB = Math.round(freemem() / 1048576);
  const ip = '2001:db8:3::' + randomUUID().slice(0,4);
  const { connect, documentId, workspaceId, auth } = await fixture(ip);
  const other = await fixture(ip);
  const unrelated = await other.connect(port, 0);
  const peers: Awaited<ReturnType<typeof connect>>[] = [];
  const lag = monitorEventLoopDelay({ resolution: 5 });
  const mirror = new Y.Doc();
  try {
    await ticketRequest(ip).set(auth).send({workspaceId,documentId:other.documentId}).expect(403);
    // Observer uses a real HTTP-issued ticket. Seed only the editor cohort.
    peers.push(await connect(port, 0));
    for (let n = 0; n < 101; n++) peers.push(await connect(port, 1, true));
    const room = getRoom(documentId)!;
    Y.applyUpdate(mirror,Y.encodeStateAsUpdate(room.doc));
    const starts = new Map<number, number>();
    const samples: number[] = [];
    const decoding = fromCollab('lib0/decoding');
    const receivedUpdates: Uint8Array[] = [];
    let unmatched = 0;
    const receive = (frame: Buffer) => {
      if (frame[0] !== 0 || frame[1] !== 2) return;
      const received = performance.now();
      const bytes = decoding.readVarUint8Array(decoding.createDecoder(frame.subarray(2)));
      const id = Y.decodeUpdate(bytes).structs[0].id.client;
      const start = starts.get(id);
      if (start === undefined) { unmatched++; return; }
      receivedUpdates.push(bytes);
      samples.push(received - start);
      observe('propagationMs', received - start);
      starts.delete(id);
    };
    peers[0].socket.on('message', receive);
    lag.enable();
    for (const peer of peers.slice(1)) {
      const frame = update();
      const bytes = decoding.readVarUint8Array(decoding.createDecoder(frame.subarray(2)));
      starts.set(Y.decodeUpdate(bytes).structs[0].id.client, performance.now());
      peer.socket.send(frame);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await vi.waitFor(() => expect(samples).toHaveLength(101), { timeout: 4000 });
    lag.disable();
    peers[0].socket.off('message', receive);
    expect(unmatched).toBe(0);
    expect(starts.size).toBe(0);
    const p95 = samples.sort((a,b) => a-b)[Math.ceil(samples.length * 0.95) - 1];
    console.log('W3a local 101 editor sockets p95=' + p95.toFixed(2) +
      'ms p50=' + samples[50].toFixed(2) + 'ms p99=' + samples[99].toFixed(2) +
      'ms peak event loop delay=' + (lag.max / 1e6).toFixed(2) + 'ms availableMiB=' + availableMiB);
    expect(p95).toBeLessThan(150);
    expect(signalSnapshot().propagationMs?.count).toBe(101);

    // Follow the timed inserts with a delete-only update, formatting and presence.
    for (const bytes of receivedUpdates) Y.applyUpdate(mirror,bytes);
    const root = mirror.getXmlFragment('default');
    expect(root.length).toBe(102);
    const paragraph = root.toArray().find(node => node.toString().includes('before')) as Y.XmlElement;
    const text = paragraph.get(0) as Y.XmlText;
    for (const edit of [() => text.delete(0,1), () => text.format(0,2,{bold:true})]) {
      peers[0].frames.length = 0;
      mirror.once('update', (delta: Uint8Array) => {
        const out = encoding.createEncoder();
        encoding.writeVarUint(out,0);
        encoding.writeVarUint(out,2);
        encoding.writeVarUint8Array(out,delta);
        peers[1].socket.send(encoding.toUint8Array(out));
      });
      edit();
      await vi.waitFor(() => expect(peers[0].frames.some(f=>f[0]===0 && f[1]===2)).toBe(true));
      expect(room.doc.getXmlFragment('default').toString()).toBe(root.toString());
    }
    expect(text.toDelta()).toEqual([{insert:'ef',attributes:{bold:true}},{insert:'ore'}]);
    const presence = encoding.createEncoder();
    encoding.writeVarUint(presence,1);
    encoding.writeVarUint(presence,mirror.clientID);
    encoding.writeVarUint(presence,1);
    encoding.writeVarString(presence,JSON.stringify({active:true}));
    const frame = encoding.createEncoder();
    encoding.writeVarUint(frame,1);
    encoding.writeVarUint8Array(frame,encoding.toUint8Array(presence));
    const awareness = Buffer.from(encoding.toUint8Array(frame));
    peers[1].socket.send(awareness);
    await vi.waitFor(() => expect(peers[0].frames.some(f=>f.equals(awareness))).toBe(true));

    await flushRoomPersistence(room);
    expect(room.lastPersistedSeq).toBe(103);
    await vi.waitFor(() => expect(peers[0].frames.some(f=>f[0]===2 && f[1]===0 && f[2]===103)).toBe(true));
    const acknowledged = await snapshots.readMetadata(documentId);
    expect(acknowledged?.content_text).toBe(snapshots.extractSearchableText(mirror));
    const saved = await storage.loadRecoverySnapshot(documentId,acknowledged!.snapshot_key!);
    const decoded = new Y.Doc();
    Y.applyUpdate(decoded,saved!);
    expect(decoded.getXmlFragment('default').toString()).toBe(root.toString());
    decoded.destroy();
    for (const peer of peers) peer.socket.close();
    await vi.waitFor(()=>expect(getRoom(documentId)).toBeUndefined(),{timeout:6000});
    // The child has never seen this room. Hydrate independently from final SQL and MinIO.
    const cold = await connect(remote,0);
    try {
      cold.socket.send(Buffer.from([0,0,1,0]));
      const response = await vi.waitFor(()=>{
        const sync = cold.frames.find(f=>f[0]===0 && f[1]===1);
        if (!sync) throw Error('Missing sync response');
        return sync;
      });
      const reopened = new Y.Doc();
      Y.applyUpdate(reopened,decoding.readVarUint8Array(decoding.createDecoder(response.subarray(2))));
      const final = await snapshots.readMetadata(documentId);
      expect(final?.content_text).toBe(acknowledged?.content_text);
      expect(reopened.getXmlFragment('default').toString()).toBe(root.toString());
      expect(unrelated.frames).toEqual([]);
      expect(unrelated.socket.readyState).toBe(1);
      console.log('W3a matched=101 dropped=0 acknowledged=103 coldGeneration=' + final?.recovery_generation +
        ' saveAckMs=' + signalSnapshot().saveAckMs?.last.toFixed(2));
      reopened.destroy();
    } finally { cold.socket.close(); }
  } finally {
    lag.disable();
    mirror.destroy();
    unrelated.socket.close();
    for (const peer of peers) peer.socket.close();
  }
}, 45000);
