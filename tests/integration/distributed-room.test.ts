import { recoveryCandidates } from '@knowledge/storage';
import { sessionScope } from './fixtures/session';
import { createServer } from 'node:net';
import { fork, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import { registerUser, loginUser } from '@knowledge/auth';
import { getRedisClient, getDocChannel } from '@knowledge/redis';
import { getEnv } from '@knowledge/config';
import * as snapshots from '../../apps/collab-server/src/snapshot-service';
import { withSystemContext } from '@knowledge/database';
import { createApiApp } from '../../apps/api-server/src/app';
import { createWorkspace } from '../../apps/api-server/src/lib/workspace-service';

import { Y } from '../../apps/collab-server/src/room-manager';

// Simulate a separate client network for this fixture only. Other suites use
// the same Redis DB and localhost IP. Keep the full production rate limit.
const api = createApiApp();
api.set('trust proxy', 'loopback');
const clientIp = '2001:db8::' + randomUUID().slice(0, 4);
const ticketRequest = () => request(api).post('/api/v1/ws/ticket').set('X-Forwarded-For', clientIp);

const fromCollab = createRequire(join(process.cwd(), 'apps/collab-server/package.json'));
const Socket = fromCollab('ws');
const encoding = fromCollab('lib0/encoding');
const users: { id: string; token: string }[] = [];

const decoding = fromCollab('lib0/decoding');
const children: ChildProcess[] = [];
const ports: number[] = [];
const peers: Record<string,string> = {};
async function start(name: string) {
  const resolve = createRequire(join(process.cwd(), 'package.json')).resolve;
  const cli = resolve('vite-node/package.json', { paths: [dirname(resolve('vitest'))] });
  const child = fork(join(dirname(cli), 'vite-node.mjs'), ['--config', 'vitest.config.ts',
    'tests/integration/fixtures/cluster-node.ts'], { execArgv: [], env: { ...process.env, COLLAB_INSTANCE_ID: name, COLLAB_PEERS: JSON.stringify(peers), COLLAB_INTERNAL_PORT: new URL(peers[name]).port } });

  const index = name === 'one' ? 0 : 1;
  children[index] = child;
  ports[index] = (await once(child,'message'))[0].port;
}
beforeAll(async () => {
  for (const displayName of ['owner','editor']) {
    const credentials = { email: randomUUID() + '@example.com', password: 'Password123!' };
    const user = await registerUser({ ...credentials, displayName });
    users.push({ id: user.id, token: (await loginUser(credentials)).accessToken });
  }

  for (const name of ['one','two']) {
    const server = createServer().listen(0,'127.0.0.1');
    await once(server,'listening');
    peers[name] = 'http://127.0.0.1:' + (server.address() as { port:number }).port;
    server.close();
  }
  await start('one');
  await start('two');
},30000);

afterAll(async () => {
  try {
    await eventually(async () => {
      for (const [i,c] of children.entries()) if (c.connected) expect(await control(i,'count')).toBe(0);
    });
  } finally {
    await Promise.all(children.filter(c => c.connected).map(async c => {
      const timer = setTimeout(() => c.kill(),10000);
      c.send('stop');
      const [code] = await once(c,'exit');
      clearTimeout(timer);
      expect(code).toBe(0);
    }));
  }
},24000);

async function fixture() {
  const owner = users[0].id;
  const workspaceId = (await withSystemContext(db => createWorkspace(db, owner, 'Live access'))).id;
  const documentId = randomUUID();
  await withSystemContext(async db => {
    await db.insertInto('workspace_members').values({ workspace_id: workspaceId, user_id: users[1].id, role: 'editor' }).execute();
    await db.insertInto('documents').values({ workspace_id: workspaceId, id: documentId, created_by: owner,
      title: 'Protected', content_text: 'before' }).execute();
  });

  async function connect(node: number, index = 0) {
    const { ticket } = (await ticketRequest().set('Authorization','Bearer ' + users[index].token)
      .send({ workspaceId, documentId }).expect(200)).body;
    const socket = new Socket('ws://127.0.0.1:' + ports[node] + '/ws/doc/' + documentId + '?ticket=' + ticket);
    const doc = new Y.Doc();
    const text = doc.getText('probe');
    const frames: Buffer[] = [];
    let synced = false;
    socket.on('message', (frame: Buffer) => {
      frames.push(frame);
      if (frame[0] !== 0 || !frame[1]) return;
      const input = decoding.createDecoder(frame.subarray(2));
      Y.applyUpdate(doc, decoding.readVarUint8Array(input), socket);
      if (frame[1] === 1) synced = true;
    });
    doc.on('update',(update, origin) => {
      if (origin === socket) return;
      const out = encoding.createEncoder();
      encoding.writeVarUint(out,0);
      encoding.writeVarUint(out,2);
      encoding.writeVarUint8Array(out,update);
      socket.send(encoding.toUint8Array(out));
    });
    await once(socket,'open');
    socket.send(Buffer.from([0,0,1,0]));
    await eventually(() => expect(synced).toBe(true));
    return { socket, doc, text, frames };
  }
  return { connect, workspaceId, documentId };
}

const eventually = (check: () => unknown) => vi.waitFor(check,{ timeout: 8500, interval: 40 });

it('bootstraps a late join, converges concurrent edits and deletions without echoes and releases rooms',async () => {
  const { connect,documentId } = await fixture();
  const a = await connect(0);
  a.text.insert(0,'first');
  const b = await connect(1);
  await eventually(() => expect(b.text.toString()).toBe('first'));
  a.text.insert(0,'A');
  b.text.insert(5,'B');
  await eventually(() => expect([a,b].map(c => c.text.toString())).toEqual(['AfirstB','AfirstB']));
  b.text.delete(1,5);
  await eventually(() => expect(a.text.toString()).toBe('AB'));
  expect(a.frames.filter(f => f[0] === 0 && f[1] === 2)).toHaveLength(2);
  a.socket.close();
  b.socket.close();
  for (const child of children) await eventually(async () => {
    child.send('count');
    expect((await once(child,'message'))[0]).toBe(0);
  });
  const subscribers = await getRedisClient().pubsub('NUMSUB',getDocChannel(documentId));
  expect(Number(subscribers[1])).toBe(0);
},35000);

async function control(node: number, command: string) {
  children[node].send(command);
  return (await once(children[node],'message'))[0];
}

async function command(id: string, action: string, body: object, target = 'two') {
  return fetch(peers[target] + '/internal/documents/' + id + '/' + action, {
    method:'POST', headers: { 'x-internal-key': getEnv().INTERNAL_SERVICE_KEY, 'Content-Type':'application/json' },
    body: JSON.stringify({ ...body, session: sessionScope(users[0].token).session }),
  });
}

it('routes checkpoint once, orders a missed edit before restore and rejects delayed old state', async () => {
  const { connect, documentId, workspaceId } = await fixture();
  const a = await connect(0);
  const b = await connect(1);
  a.text.insert(0,'saved');
  await eventually(() => expect(b.text.toString()).toBe('saved'));
  const body = { userId:users[0].id, workspaceId, operationId:randomUUID() };
  expect((await command(documentId,'checkpoint',body)).status).toBe(201);
  expect((await command(documentId,'checkpoint',body)).status).toBe(201);
  await control(0,'delay');
  b.text.insert(0,'prior');
  const watcher = await connect(1);
  await eventually(() => expect(watcher.text.toString()).toBe('priorsaved'));
  const restore = { ...body, operationId:randomUUID(), versionNumber:1 };
  const before = await snapshots.readMetadata(documentId);
  await control(1,'hold-pause');
  const paused = once(children[1],'message');
  const restoring = command(documentId,'restore',restore);
  expect((await paused)[0]).toBe('paused');
  try {
    // A write dispatched after the prepare boundary must close the
    // superseded socket without being admitted to the old or new head.
    b.text.insert(0,'too-late');
    await eventually(() => expect(b.socket.readyState).toBe(3));
    expect(watcher.text.toString()).toBe('priorsaved');
  } finally {
    await control(1,'resume-pause');
  }
  expect((await restoring).status).toBe(200);
  await eventually(() => expect([a,b,watcher].every(c => c.socket.readyState === 3)).toBe(true));
  const fresh = await connect(0);
  await control(0,'release');
  expect((await command(documentId,'restore',restore)).status).toBe(200);
  expect(fresh.text.toString()).toBe('saved');
  const row = await snapshots.readMetadata(documentId);
  expect(Number(row?.restore_epoch)).toBe(1);
  expect(row?.snapshot_key).not.toBe(before?.snapshot_key);
  expect(Number(row?.recovery_generation)).toBeGreaterThanOrEqual(Number(before?.recovery_generation) + 2);
  const doc = new Y.Doc();
  await snapshots.loadRoomSnapshot(documentId, doc);
  expect(doc.getText('probe').toString()).toBe('saved');
  expect(Y.encodeStateAsUpdate(doc)).toEqual(Y.encodeStateAsUpdate(fresh.doc));
  await withSystemContext(async db => {
    const versions = await db.selectFrom('document_versions').where('document_id','=',documentId)
      .selectAll().orderBy('version_number').execute();
    expect(versions.filter(v => v.operation_id === body.operationId)).toHaveLength(1);
    expect(versions.at(-1)?.operation_id).toBe(restore.operationId);
    const events = await db.selectFrom('audit_events').where('resource_id','=',documentId)
      .where('action','=','document.version.restored').selectAll().execute();
    expect(events).toHaveLength(1);
  });
  fresh.socket.close();
},30000);

function presence(socket: any) {
  const state = encoding.createEncoder();
  for (const n of [1,42,1]) encoding.writeVarUint(state,n);
  encoding.writeVarString(state,'{"name":"Alice"}');
  const out = encoding.createEncoder();
  encoding.writeVarUint(out,1);
  encoding.writeVarUint8Array(out,encoding.toUint8Array(state));
  socket.send(encoding.toUint8Array(out));
}

it('clears presence on disconnect and invalidates both nodes on revocation', async () => {
  const { connect,workspaceId } = await fixture();
  const a = await connect(0);
  const b = await connect(1,1);
  presence(b.socket);
  await eventually(() => expect(a.frames.some(f => f[0]===1 && f.includes('Alice'))).toBe(true));
  b.socket.close();
  await eventually(() => expect(a.frames.some(f => f[0]===1 && f.includes('null'))).toBe(true));
  const rejoined = await connect(1,1);
  await request(api).delete('/api/v1/workspaces/' + workspaceId + '/members/' + users[1].id)
    .set('Authorization','Bearer ' + users[0].token).expect(200);
  await eventually(() => expect([a,rejoined].map(c => c.socket.readyState)).toEqual([3,3]));
},18000);


it('repairs a dropped deletion through state vectors and pauses on a short partition', async () => {
  const {connect,documentId,workspaceId} = await fixture();
  const a = await connect(0);
  const b = await connect(1);
  a.text.insert(0,'abc');
  await eventually(() => expect(b.text.toString()).toBe('abc'));
  await control(1,'drop');
  a.text.delete(0,2);
  await eventually(() => expect(b.text.toString()).toBe('c'));
  await control(1,'offline');
  try {
    const result = await command(documentId,'restore',{workspaceId,userId:users[0].id,versionNumber:1},'one');
    expect(result.status).toBe(503);
  } finally { await control(1,'online'); }
  await eventually(async () => expect((await command(documentId,'checkpoint',{
    userId:users[0].id,workspaceId,operationId:documentId
  },'one')).status).toBe(201));
  a.text.insert(0,'post');
  await eventually(() => expect(b.text.toString()).toBe('postc'));
  a.socket.close();
  b.socket.close();
},25000);
it('requires a current replica edit handle at the owner and commits the same content on both nodes',async () => {
  const {connect,documentId,workspaceId} = await fixture();
  const a = await connect(0);
  const b = await connect(1);
  b.socket.send(Buffer.from([0,1,2,0,0]));
  await eventually(() => expect(b.frames.some(f => f[0] === 3)).toBe(true));
  const proof = b.frames.find(f => f[0] === 3)!;
  const handle = decoding.readVarString(decoding.createDecoder(proof.subarray(1)));
  const body = {userId:users[0].id, workspaceId, handle, contentText:'routed text'};
  expect((await command(documentId,'edit',body)).status).toBe(200);
  await eventually(() => expect([a,b].map(c => snapshots.extractSearchableText(c.doc))).toEqual(['routed text','routed text']));
  b.socket.close();
  await once(b.socket,'close');
  await eventually(async () => expect((await command(documentId,'edit',{...body,title:'closed'},'one')).status).toBe(403));
  const head = new Y.Doc();
  await snapshots.loadRoomSnapshot(documentId,head);
  expect(snapshots.extractSearchableText(head)).toBe('routed text');
  expect((await snapshots.readMetadata(documentId))?.title).toBe('Protected');
  a.socket.close();
},20000);

it('survives owner exit after commit before response and retries exactly once',async () => {
  const {connect,documentId,workspaceId} = await fixture();
  const a = await connect(0);
  const b = await connect(1);
  b.text.insert(0,'committed');
  await eventually(() => expect(a.text.toString()).toBe('committed'));
  const body = { workspaceId,userId:users[0].id,operationId:randomUUID() };
  await control(0,'lose-response');
  const exited = once(children[0],'exit');
  expect((await command(documentId,'checkpoint',body)).status).toBe(503);
  expect((await exited)[0]).toBe(73);
  b.text.insert(0,'survivor-');
  await start('one');
  await vi.waitFor(async () => {
    expect((await command(documentId,'checkpoint',body)).status).toBe(201);
  },{timeout:17000,interval:500});
  const versions = await withSystemContext(db => db.selectFrom('document_versions')
    .where('document_id','=',documentId).selectAll().execute());
  expect(versions.map(v => v.operation_id)).toEqual([body.operationId]);
  const fresh = await connect(0);
  await eventually(() => expect(fresh.text.toString()).toBe('survivor-committed'));
  const head = new Y.Doc();
  await snapshots.loadRoomSnapshot(documentId,head);
  expect(head.getText('probe').toString()).toBe(fresh.text.toString());
  fresh.socket.close();
  b.socket.close();
},40000);

it('retains partition candidates after 30s, expires presence and merges before committing',async () => {
  await eventually(async () => expect([await control(0,'count'),await control(1,'count')]).toEqual([0,0]));
  const {connect,documentId} = await fixture();
  const a = await connect(0);
  const b = await connect(1);
  presence(b.socket);
  await eventually(() => expect(a.frames.some(f => f.includes('Alice'))).toBe(true));
  const previous = await snapshots.readMetadata(documentId);
  await control(0,'delay');
  b.text.insert(0,'partition');
  const observer = await connect(1);
  expect(observer.text.toString()).toBe('partition');
  await Promise.all([control(0,'offline'),control(1,'offline')]);
  try {
    await vi.waitFor(async () => {
      const values = [];
      for await (const bytes of recoveryCandidates(documentId,0)) {
        const doc = new Y.Doc();
        Y.applyUpdate(doc,bytes);
        values.push(doc.getText('probe').toString());
      }
      expect(values.sort()).toEqual(['','partition']);
    }, {timeout:39000,interval:1000});
    expect(a.frames.some(f => f[0] === 1 && f.includes('null'))).toBe(true);
    expect((await snapshots.readMetadata(documentId))?.snapshot_key).toBe(previous?.snapshot_key);
  } finally {
    await control(0,'release');
    await Promise.all([control(0,'online'),control(1,'online')]);
  }
  await eventually(async () => {
    const doc = new Y.Doc();
    await snapshots.loadRoomSnapshot(documentId,doc);
    expect(doc.getText('probe').toString()).toBe('partition');
    expect(a.text.toString()).toBe('partition');
  });
  for (const c of [a,b,observer]) c.socket.close();
},65000);
