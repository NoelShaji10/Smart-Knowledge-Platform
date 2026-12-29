import { observe } from '@knowledge/config';
import { lockAccessRevision, lockActiveSession, withUserContext } from '@knowledge/database';
import { ACCESS_CHANNEL, getRedisClient } from '@knowledge/redis';
import type { ClientConnection } from './room-manager';

type Task = { peer: ClientConnection; run: () => void; bytes: number };
type Batch = {
  key: string;
  peers: Set<ClientConnection>;
  queue: Task[];
  bytes: number;
  busy: boolean;
  locked: boolean;
};

const MAX_BYTES = 8 * 1024 * 1024;

// Every peer was checked with documentAccess while holding this revision.
// The trigger advances it for every change to the read/write predicate.
// Thus a single locked comparison revalidates all admissions in the batch.
export class AccessDispatch {
  private groups = new Map<string, Batch>();
  private subscriber?: ReturnType<typeof getRedisClient>;
  private sweep?: NodeJS.Timeout;

  start() {
    if (this.sweep) return;
    this.sweep = setInterval(() => this.check(), 5000);
    this.sweep.unref();
    const sub = this.subscriber = getRedisClient().duplicate();
    sub.on('error', () => { /* idle sweep remains active */ });
    sub.on('message', (channel, workspace) => {
      if (channel === ACCESS_CHANNEL) this.check(workspace);
    });
    void sub.subscribe(ACCESS_CHANNEL).catch(() => undefined);
  }

  private check(workspace?: string) {
    for (const group of this.groups.values()) {
      const peer = group.peers.values().next().value;
      if (peer && (!workspace || peer.workspaceId === workspace) && !group.busy) {
        peer.dispatch?.(() => {});
      }
    }
  }

  stop() {
    clearInterval(this.sweep);
    this.sweep = undefined;
    this.subscriber?.disconnect();
    this.subscriber = undefined;
    for (const group of this.groups.values()) this.reject(group);
    this.groups.clear();
  }

  private reject(group: Batch) {
    if (this.groups.get(group.key) === group) this.groups.delete(group.key);
    if (group.queue.length) observe('dispatchRejected', group.queue.length);
    group.queue.length = group.bytes = 0;
    for (const peer of group.peers) {
      peer.editHandle = undefined;
      peer.ws.terminate();
    }
    group.peers.clear();
  }

  attach(peer: ClientConnection, revision: string) {
    // Nested sends reuse a lock only within the same session and JWT deadline.
    const key = [peer.workspaceId, revision, peer.userId, peer.sessionId, peer.accessExpiresAt].join(':');
    const group: Batch = this.groups.get(key) ?? {
      key, peers: new Set(), queue: [], busy: false, locked: false, bytes: 0,
    };
    this.groups.set(key, group);
    group.peers.add(peer);
    peer.accessRevision = revision;
    peer.ws.once('close', () => {
      group.peers.delete(peer);
      if (!group.peers.size && this.groups.get(key) === group) this.groups.delete(key);
    });
    peer.dispatch = (run, bytes = 0) => {
      if (peer.ws.readyState !== 1 || !group.peers.has(peer)) return;
      if (peer.ws.bufferedAmount > MAX_BYTES || group.bytes + bytes > MAX_BYTES || group.queue.length >= 2048) {
        peer.ws.terminate();
        return;
      }
      // Only synchronous nested sends can reuse the active lock.
      if (group.locked) return run();
      group.queue.push({ peer, run, bytes });
      group.bytes += bytes;
      if (!group.busy) void this.pump(group, revision);
    };
  }

  private async pump(group: Batch, revision: string) {
    group.busy = true;
    try {
      while (group.queue.length) {
        const { peer } = group.queue[0];
        // Discard even a late successful query once the deadline expires.
        const started = performance.now();
        const timer = setTimeout(() => this.reject(group), 2000);
        try {
          await withUserContext(peer.userId, async db => {
            if (!await lockActiveSession(db, peer) || await lockAccessRevision(db, peer.workspaceId) !== revision) {
              this.reject(group);
              return;
            }
            group.locked = true;
            try {
              const start = performance.now();
              for (let n = 0; n < 32 && group.queue.length; n++) {
                if (Date.now() >= peer.accessExpiresAt!) return this.reject(group);
                const task = group.queue.shift()!;
                group.bytes -= task.bytes;
                if (group.peers.has(task.peer) && task.peer.ws.readyState === 1) task.run();
                if (performance.now() - start >= 5) break;
              }
            } finally { group.locked = false; }
          });
        } finally { clearTimeout(timer); observe('dispatchMs', performance.now() - started); }
      }
    } catch {
      this.reject(group);
    } finally {
      group.busy = false;
    }
  }
}

export function sendProtected(peer: ClientConnection, payload: Uint8Array) {
  const send = () => {
    if (peer.ws.readyState !== 1) return;
    if (peer.ws.bufferedAmount > 8 * 1024 * 1024) return peer.ws.terminate();
    try { peer.ws.send(payload, { binary: true }); }
    catch { peer.ws.terminate(); }
  };
  // Only in-memory protocol harnesses lack a transport dispatcher.
  if (peer.dispatch) peer.dispatch(send, payload.byteLength);
  else send();
}
