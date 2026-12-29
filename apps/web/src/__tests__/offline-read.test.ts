import { authorizeRead, cacheConfirmed, canReadOffline, invalidate, readConfirmed, readKey } from '../lib/read-cache';
import { it, expect, vi, afterEach } from 'vitest';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import { createHash } from 'node:crypto';
import { CollabProvider } from '../lib/collab-provider';
import { api, registerEditSession, setAccessToken } from '../lib/api';

class Socket {
  static OPEN = 1;
  readyState = 1;
  sent: Uint8Array[] = [];
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (evt: { data: Uint8Array }) => void;
  send(bytes: Uint8Array) { this.sent.push(bytes); }
  close() { this.readyState = 3; this.onclose?.(); }
  receive(...bytes: number[]) { this.onmessage?.({ data: Uint8Array.from(bytes) }); }
}
const token = (sub: string) => 'x.' + btoa(JSON.stringify({ sub, exp: Date.now()/1000 + 600 })) + '.x';
afterEach(() => { setAccessToken(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function open(provider: CollabProvider) {
  await vi.waitFor(() => expect(provider['ws']).toBeTruthy());
  const socket = provider['ws'] as unknown as Socket;
  socket.onopen!();
  return socket;
}
function setup(onConfirmed?: (bytes: Uint8Array) => void) {
  vi.stubGlobal('WebSocket',Socket);
  vi.spyOn(api,'requestWsTicket').mockResolvedValue({ticket:'test'});
  const doc = new Y.Doc();
  return new CollabProvider({workspaceId:'ws',documentId:'doc',doc,onConfirmed});
}

it('never caches a live SyncStep2 alone, including a late viewer during a blocked save', async () => {
  const confirmed = vi.fn();
  const provider = setup(confirmed);
  const live = new Y.Doc();
  try {
    live.getText('body').insert(0, 'not yet committed');
    const bytes = Y.encodeStateAsUpdate(live);
    const socket = await open(provider);
    socket.receive(2, 1, 1);
    socket.receive(0, 1, bytes.length, ...Array.from(bytes));
    expect(provider.doc.getText('body').toString()).toBe('not yet committed');
    expect(confirmed).not.toHaveBeenCalled();
  } finally { provider.destroy(); live.destroy(); }
});

it('retains only proven bytes across a remote edit, delayed ACK and reordered proof', async () => {
  const confirmed = vi.fn();
  const provider = setup(confirmed);
  const remote = new Y.Doc();
  const digest = (bytes: Uint8Array) => Array.from(createHash('sha256').update(bytes).digest());
  try {
    const socket = await open(provider);
    remote.getText('body').insert(0, 'saved');
    const saved = Y.encodeStateAsUpdate(remote);
    socket.receive(0, 1, saved.length, ...Array.from(saved));
    socket.receive(2, 0, 1, 0, 1, 32, ...digest(saved));
    await vi.waitFor(() => expect(confirmed).toHaveBeenCalledWith(saved));
    confirmed.mockClear();
    remote.getText('body').delete(0, 1);
    const next = Y.encodeStateAsUpdate(remote);
    socket.receive(0, 2, next.length, ...Array.from(next));
    socket.receive(2, 0, 1, 0, 1, 32, ...digest(saved));
    socket.receive(2, 0, 1, 0, 1);
    socket.receive(2, 0, 2, 0, 2, 32, ...digest(next));
    socket.receive(2, 0, 1, 0, 1, 32, ...digest(saved));
    await vi.waitFor(() => expect(confirmed).toHaveBeenCalledWith(next));
    expect(confirmed).toHaveBeenCalledTimes(1);
  } finally { provider.destroy(); remote.destroy(); }
});

it('cannot carry edit proof into another account', async () => {
  setAccessToken(token('a'));
  registerEditSession('ws','doc','secret');
  setAccessToken(token('b'));
  const fetch = vi.fn().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch',fetch);
  await expect(api.updateDocument('ws','doc',{title:'new'})).rejects.toMatchObject({status:403});
  expect(fetch).not.toHaveBeenCalled();
});

it('never sends offline edits to a fresh server on reconnect', async () => {
  const provider = setup();
  try {
    const first = await open(provider);
    first.receive(0,1,2,0,0);
    first.close();
    const stale = provider.doc;
    stale.getText('body').insert(0,'offline');
    await provider.connect();
    const socket = await open(provider);
    socket.receive(0,0,1,0);
    const server = new Y.Doc();
    for (const bytes of socket.sent) {
      const decoder = decoding.createDecoder(bytes);
      if (decoding.readVarUint(decoder) !== 0 || decoding.readVarUint(decoder) === 0) continue;
      Y.applyUpdate(server,decoding.readVarUint8Array(decoder));
    }
    expect(server.getText('body').toString()).toBe('');
    expect(provider.doc).not.toBe(stale);
    server.destroy();
  } finally { provider.destroy(); }
});

it('blocks outbound edits and flushes before hydration and on downgrade', async () => {
  const provider = setup();
  try {
    const socket = await open(provider);
    const before = socket.sent.length;
    provider.requestPersistenceFlush();
    provider.doc.getText('body').insert(0,'before');
    expect(socket.sent.length).toBe(before);
    expect(provider.status).toBe('connecting');
    socket.receive(0,1,2,0,0);
    provider.requestPersistenceFlush();
    expect(socket.sent.length).toBe(before);
  } finally { provider.destroy(); }
});

const scope = { account: 'alice', workspace: 'ws', document: 'doc' };
it('locks each read grant at 15 minutes or earlier token expiry', async () => {
  vi.useFakeTimers();
  try {
    setAccessToken('x.' + btoa(JSON.stringify({sub:'alice',exp:Date.now()/1000+3600})) + '.x');
    authorizeRead(scope);
    await vi.advanceTimersByTimeAsync(899999);
    expect(canReadOffline(scope)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(canReadOffline(scope)).toBe(false);
    setAccessToken(token('alice'));
    authorizeRead(scope);
    await vi.advanceTimersByTimeAsync(600000);
    expect(canReadOffline(scope)).toBe(false);
  } finally { vi.useRealTimers(); }
});

it('purges inactive workspace entries while preserving other grants and detaches reads', async () => {
  setAccessToken(token('alice'));
  const other = { ...scope, workspace: 'two' };
  const inactive = { ...scope, document: 'second' };
  const source = new Y.Doc();
  source.getText().insert(0, 'confirmed');
  for (const item of [scope, other, inactive]) {
    authorizeRead(item);
    cacheConfirmed(item, Y.encodeStateAsUpdate(source));
  }
  const copy = await readConfirmed(scope);
  copy!.getText().insert(0, 'local');
  expect((await readConfirmed(scope))!.getText().toString()).toBe('confirmed');
  expect(readKey(other)).not.toEqual(readKey(scope));
  expect(readKey(scope)).not.toEqual(readKey({...scope,account:'bob'}));
  invalidate({account:'alice',workspace:'ws'});
  expect(await readConfirmed(scope)).toBeUndefined();
  expect(await readConfirmed(inactive)).toBeUndefined();
  expect(canReadOffline(other)).toBe(true);
  setAccessToken(token('bob'));
  expect(await readConfirmed(other)).toBeUndefined();
  copy?.destroy();
  source.destroy();
});

it('ignores a refresh that races an account switch', async () => {
  setAccessToken(token('alice'));
  let release!: (response: Response) => void;
  vi.stubGlobal('fetch', () => new Promise<Response>(resolve => { release = resolve; }));
  const pending = api.refresh();
  const bob = token('bob');
  setAccessToken(bob);
  release(new Response(JSON.stringify({accessToken:token('alice')})));
  await expect(pending).rejects.toMatchObject({status:401});
  authorizeRead({ ...scope,account:'bob' });
  expect(canReadOffline({ ...scope,account:'bob' })).toBe(true);
});

it('replaces unacknowledged state on reconnect and keeps the warning after an initial save frame', async () => {
  const provider = setup();
  try {
    const first = await open(provider);
    first.receive(0,1,2,0,0);
    first.receive(3,64,...Array(64).fill(97));
    provider.doc.getText('body').insert(0,'unsaved');
    first.close();
    await provider.connect();
    const second = await open(provider);
    second.receive(2,0,0,0,3);
    second.receive(0,1,2,0,0);
    expect(provider.canEdit).toBe(false);
    expect(provider.interrupted).toBe(true);
    expect(provider.persistenceState).not.toBe('persisted');
    expect(provider.doc.getText('body').toString()).toBe('');
    first.receive(3,64,...Array(64).fill(98));
    expect(provider.canEdit).toBe(false);
  } finally { provider.destroy(); }
});
