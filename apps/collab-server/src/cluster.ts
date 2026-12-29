import { observe } from '@knowledge/config';
import { randomUUID, createHash, createHmac } from 'node:crypto';
import { getEnv, privateOrigin } from '@knowledge/config';
import { getDocChannel, getRedisClient } from '@knowledge/redis';
import { recoveryCandidates, saveCandidate } from '@knowledge/storage';
import {
  Y, type Room, type ClientConnection, installRoom, getOrCreateRoom, addConnectionToRoom,
  withDocumentLock, evictRoom, captureUpdates, acknowledge, broadcastPersistence, PERSISTENCE_STATUS_ERROR,
} from './room-manager';
import {
  adoptGeneration, recoveryGeneration, readMetadata, loadRoomSnapshot, publicationGuards,
  createVersionCheckpointOnSessionEnd, persistRecoverySnapshot, priorOperation,
} from './snapshot-service';
import { Presence } from './presence';

const inbound = Symbol('replicated');
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const decode = (s: string) => Buffer.from(s,'base64');
const digest = (r: Room) => createHash('sha256').update(Y.encodeStateAsUpdate(r.doc)).digest('hex');
const complete = (room: Room) => !room.doc.store.pendingDs && !room.doc.store.pendingStructs;
const key = (id: string) => 'collab:owner:' + id;
const leaseMs = 10000;
const ownerName = (token: string) => token.split(':')[0];
export class Unavailable extends Error {}
function requireState(value: unknown): asserts value {
  if (!value) throw new Unavailable('Collaboration ordering unavailable');
}
type State = {
  room: Room;
  epoch: number;
  owner: string;
  validUntil: number;
  paused?: string;
  presence: Presence;
  retryAt?: number;
  candidate?: string;
  finalId?: string;
  vectorAt: number;
  saveAt: number;
};
type PeerState = {
  data?: string; clients?: number; generation?: number; dirty?: boolean;
  writer?: string; epoch?: number;
};
type Wire = { id: string; epoch: number; node: string; op: string; kind: string; data: string; writer?: string };
type Command = { userId: string; workspaceId: string; operationId?: string; versionNumber?: number; handle?: string;
  session?: { sessionId: string } };

export function configuredCluster() {
  const { COLLAB_INSTANCE_ID: name, COLLAB_PEERS: json } = getEnv();
  if (!name && !json) return;
  requireState(name && json);
  const peers: Record<string,string> = JSON.parse(json);
  requireState(peers && !Array.isArray(peers) && Object.hasOwn(peers,name));
  const urls = new Set<string>();
  for (const [id, origin] of Object.entries(peers)) {
    requireState(/^[a-zA-Z0-9_-]{1,48}$/.test(id) && typeof origin === 'string' && privateOrigin(origin));
    urls.add(new URL(origin).origin);
  }
  requireState(urls.size === Object.keys(peers).length);
  return new Cluster(name,peers);
}

export class Cluster {
  private token: string;
  private secret = getEnv().INTERNAL_SERVICE_KEY;
  private debounce = getEnv().SNAPSHOT_DEBOUNCE_MS || 2000;
  private others: string[];
  private rooms = new Map<string,State>();
  private queues = new Map<string,Promise<unknown>>();
  private buffers = new Map<string,Wire[]>();
  private timer: NodeJS.Timeout;
  private busy = new Set<string>();
  readonly redis = getRedisClient().duplicate({enableOfflineQueue:false, commandTimeout:2500});
  readonly sub = this.redis.duplicate({ autoResubscribe:true });

  constructor(private name: string, private peers: Record<string,string>) {
    this.token = name + ':' + randomUUID();
    this.others = Object.keys(peers).filter(n => n !== name);
    this.sub.on('message', (channel, raw) => {
      try {
        const [mac,body] = JSON.parse(raw);
        if (this.mac(body) !== mac) return;
        const w: Wire = JSON.parse(body);
        if (channel !== getDocChannel(w.id) || w.node === name || !this.others.includes(w.node)) return;
        const pending = this.buffers.get(w.id);
        if (pending) {
          // A full buffer forces bootstrap to retry instead of silently
          // advertising readiness with an incomplete replay.
          if (pending.length <= 2048) pending.push(w);
        }
        else this.receive(w);
      } catch { /* malformed frames cannot affect readiness */ }
    });
    for (const client of [this.redis,this.sub]) {
      client.on('error', () => {});
      client.on('close', () => {
        for (const s of this.rooms.values()) this.pause(s);
      });
      client.on('ready', () => this.scan());
    }
    this.timer = setInterval(() => this.scan(), 500);
    this.timer.unref();
  }

  private serial<T>(id: string, work: () => Promise<T>) {
    const next = (this.queues.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    this.queues.set(id,next);
    const clear = () => { if (this.queues.get(id) === next) this.queues.delete(id); };
    next.then(clear,clear);
    return next;
  }
  private mac(body: string) { return createHmac('sha256',this.secret).update(body).digest('hex'); }
  private send(s: State, kind: string, data: string) {
    const id = s.room.documentId;
    const body = JSON.stringify({id,node:this.name,op:randomUUID(),epoch:s.epoch,kind,data,writer:s.room.lastWriterId});
    void this.redis.publish(getDocChannel(id),JSON.stringify([this.mac(body),body])).catch(() => this.pause(s));
  }
  private receive(w: Wire) {
    const s = this.rooms.get(w.id);
    if (!s || s.epoch !== w.epoch || !this.writable(s)) return;
    if (w.kind === 'update') {
      const seq = s.room.docSeq;
      Y.applyUpdate(s.room.doc,decode(w.data),inbound);
      if (seq !== s.room.docSeq && w.writer) s.room.lastWriterId = w.writer;
    } else if (w.kind === 'vector') {
      // Even equal vectors can differ in their delete sets.
      this.send(s,'update',encode(Y.encodeStateAsUpdate(s.room.doc,decode(w.data))));
    } else if (w.kind === 'presence') {
      const [client,entry] = JSON.parse(w.data);
      s.presence.accept(client,entry);
    } else if (w.kind === 'commit' && w.node === ownerName(s.owner)) {
      const [hash,generation,owner] = JSON.parse(w.data);
      if (owner === s.owner && generation >= recoveryGeneration(s.room.doc) && hash === digest(s.room) && complete(s.room)) {
        adoptGeneration(s.room.doc,generation);
        acknowledge(s.room,s.room.docSeq,captureUpdates(s.room));
      }
    }
  }
  private writable(s: State) {
    return !s.paused && !s.retryAt && s.validUntil > Date.now() && this.rooms.get(s.room.documentId) === s;
  }
  private pause(s: State) {
    if (!s.retryAt) {
      s.retryAt = Date.now();
      s.room.failed = true;
      broadcastPersistence(s.room,PERSISTENCE_STATUS_ERROR,s.room.docSeq,'Ordering unavailable. Changes unconfirmed.');
    }
  }
  private async owner(id: string) {
    requireState(this.redis.status === 'ready' && this.sub.status === 'ready');
    observe('leaseCheck');
    const value = await this.redis.eval(
      "local v=redis.call('get',KEYS[1]); if not v or v==ARGV[1] then redis.call('psetex',KEYS[1],ARGV[2],ARGV[1]); return ARGV[1] end return v",
      1,key(id),this.token,leaseMs).catch(() => { observe('leaseError'); throw new Unavailable(); }) as string;
    requireState(value === this.token || this.others.includes(ownerName(value)));
    return value;
  }
  private async check(s: State, epoch = s.epoch) {
    requireState(s.epoch === epoch && s.owner === this.token && this.rooms.get(s.room.documentId) === s &&
      await this.redis.get(key(s.room.documentId)) === this.token);
  }
  private async post(node: string,id: string,action: string,body: unknown) {
    requireState(this.others.includes(node));
    try {
      const res = await fetch(new URL('/internal/documents/' + id + '/' + action,this.peers[node]),{
        method:'POST', redirect:'error',signal:AbortSignal.timeout(action === 'replica' ? 3000 : 9000),
        headers:{'content-type':'application/json','x-internal-key':this.secret,'x-collab-from':this.name},
        body:body === undefined ? undefined : JSON.stringify(body),
      });
      return { status:res.status, data:await res.json() as Record<string, unknown> };
    } catch { throw new Unavailable(); }
  }
  private async rpc(node: string,id: string,body: unknown) {
    const result = await this.post(node,id,'replica',body);
    requireState(result.status === 200);
    return result.data;
  }

  private snapshot(s: State): PeerState {
    const r = s.room;
    return { data:encode(Y.encodeStateAsUpdate(r.doc)), clients:r.connections.size, epoch:s.epoch,
      generation:recoveryGeneration(r.doc),writer:r.lastWriterId,dirty:r.docSeq > r.lastPersistedSeq };
  }

  async peer(id: string, from: string, request: { kind:string; owner:string; epoch:number; barrier?:string; edit?:Command }) {
    requireState(this.others.includes(from) && await this.redis.get(key(id)) === request.owner);
    const s = this.rooms.get(id);
    if (request.kind === 'barrier') {
      requireState(request.owner === this.token);
      return { paused:s?.paused === request.barrier };
    }
    if (request.kind === 'join') {
      requireState(request.owner === this.token);
      return this.serial(id, async () => {
        const leader = await this.open(id,this.token);
        requireState(this.writable(leader));
        return this.snapshot(leader);
      });
    }
    requireState(from === ownerName(request.owner));
    // A follower may have received a join snapshot but not installed it yet.
    // A restore cannot count that follower as an empty room.
    if (request.kind === 'pause') requireState(!this.buffers.has(id));
    if (!s) return {};
    if (s.epoch !== request.epoch) {
      observe('epochDrop');
      const row = await readMetadata(id);
      requireState(Number(row?.restore_epoch) > s.epoch);
      await this.dispose(s);
      return {};
    }
    if (request.kind === 'proof') return { revision:this.proof(s,request.edit!) };
    if (request.kind === 'pause') {
      requireState(request.barrier && !s.retryAt && s.owner === request.owner && !s.paused);
      s.paused = request.barrier;
    }
    if (request.kind === 'resume' && request.barrier === s.paused) s.paused = undefined;
    return this.snapshot(s);
  }

  private proof(s: State, edit: Command) {
    if (!this.writable(s) || !edit.handle) return;
    return [...s.room.connections].find(c => c.canEdit && c.editHandle === edit.handle &&
      c.sessionId === edit.session?.sessionId && c.accessExpiresAt && c.accessExpiresAt > Date.now() &&
      c.userId === edit.userId && c.workspaceId === edit.workspaceId && c.ws.readyState === 1)?.accessRevision;
  }

  private async collect(s: State,kind = 'state') {
    const states: PeerState[] = await Promise.all(this.others.map(n => this.rpc(n,s.room.documentId,{
      kind,epoch:s.epoch,owner:this.token,barrier:s.paused,
    })));
    for (const state of states) {
      if (!state.data) continue;
      requireState(state.epoch === s.epoch);
      const before = s.room.docSeq;
      Y.applyUpdate(s.room.doc,decode(state.data),inbound);
      if (before !== s.room.docSeq && state.writer) s.room.lastWriterId = state.writer;
    }
    return states;
  }

  private async reconcile(s: State) {
    const r = s.room;
    const base = new Y.Doc();
    try {
      await this.check(s);
      // Serialize promotion with any in-flight publication by the last owner.
      // Never reuse a replica's cached fencing token for its first write.
      r.fencingToken = undefined;
      await withDocumentLock(r.documentId, async lock => {
        await this.check(s,Number((await readMetadata(r.documentId))?.restore_epoch));
        await loadRoomSnapshot(r.documentId,base);
        await lock.verifyOwnership();
      });
      if (recoveryGeneration(base)) Y.applyUpdate(r.doc,Y.encodeStateAsUpdate(base),inbound);
      adoptGeneration(r.doc,recoveryGeneration(base));
      for await (const bytes of recoveryCandidates(r.documentId,s.epoch)) Y.applyUpdate(r.doc,bytes,inbound);
      await this.collect(s);
      requireState(complete(r));
      await this.check(s,Number((await readMetadata(r.documentId))?.restore_epoch));
      if (!recoveryGeneration(base) || digest(r) !== createHash('sha256').update(Y.encodeStateAsUpdate(base)).digest('hex')) {
        await this.save(s);
      } else {
        acknowledge(r,r.docSeq,captureUpdates(r));
        this.commit(s);
      }
    } finally { base.destroy(); }
  }

  private async open(id: string,owner: string): Promise<State> {
    const old = this.rooms.get(id);
    if (old) {
      requireState(old.owner === owner && this.writable(old));
      return old;
    }
    const pending: Wire[] = [];
    this.buffers.set(id,pending);
    try {
      await this.sub.subscribe(getDocChannel(id));
      const row = await readMetadata(id);
      requireState(row);
      const epoch = Number(row.restore_epoch);
      let room: Room;
      if (owner === this.token) {
        requireState(await this.redis.get(key(id)) === owner);
        room = await getOrCreateRoom(id);
      } else {
        const state: PeerState = await this.rpc(ownerName(owner),id,{kind:'join',owner,epoch});
        requireState(state.data && state.epoch === epoch);
        const doc = new Y.Doc();
        Y.applyUpdate(doc,decode(state.data));
        adoptGeneration(doc,state.generation!);
        room = installRoom(id,doc);
        if (state.dirty) room.docSeq++;
      }
      const presence = new Presence(room,(client,entry) => {
        const payload = JSON.stringify([client,entry]);
        const presenceKey = 'awareness:' + id + ':' + epoch + ':' + client;
        const write = entry.state === 'null' ? this.redis.del(presenceKey) :
          this.redis.set(presenceKey,payload,'PX',Math.max(1,entry.until - Date.now()));
        void write.catch(() => this.pause(s));
        this.send(s,'presence',payload);
      });
      const s: State = {room,epoch,owner,presence,validUntil:0,vectorAt:0,saveAt:0};
      this.rooms.set(id,s);
      publicationGuards.set(room.doc,e => this.check(s,e));
      room.replica = {
        writable:() => this.writable(s),
        update:(bytes,origin) => {
          s.finalId = undefined;
          if (origin !== inbound) this.send(s,'update',encode(bytes));
          if (!s.saveAt) s.saveAt = Date.now() + this.debounce;
        },
        flush:() => this.flush(id).then(() => {}),
        leave:c => presence.leave(c),
        awareness:(c,b) => presence.read(c,b),
      };
      if (owner === this.token) await this.reconcile(s);
      requireState(await this.redis.get(key(id)) === owner && Number((await readMetadata(id))?.restore_epoch) === epoch);
      s.validUntil = Date.now() + 3000;
      requireState(pending.length <= 2048);
      for (const w of pending) this.receive(w);
      this.send(s,'vector',encode(Y.encodeStateVector(room.doc)));
      return s;
    } catch (err) {
      const s = this.rooms.get(id);
      if (s) this.pause(s);
      else await this.sub.unsubscribe(getDocChannel(id)).catch(() => {});
      throw err;
    } finally { this.buffers.delete(id); }
  }

  join(c: ClientConnection) {
    const id = c.documentId;
    return this.serial(id,async () => {
      const s = await this.open(id,await this.owner(id));
      requireState(this.writable(s));
      addConnectionToRoom(s.room,c);
      return s.room;
    });
  }

  replay(c: ClientConnection) { this.rooms.get(c.documentId)?.presence.replay(c); }

  private commit(s: State) {
    const r = s.room;
    if (r.docSeq !== r.lastPersistedSeq || !complete(r)) return;
    s.saveAt = 0;
    this.send(s,'commit',JSON.stringify([digest(r),recoveryGeneration(r.doc),this.token]));
  }
  private async save(s: State,final = false) {
    const r = s.room;
    requireState(complete(r));
    await this.check(s);
    await withDocumentLock(r.documentId,async lock => {
      const seq = r.docSeq;
      const updates = captureUpdates(r);
      if (final) {
        s.finalId ??= randomUUID();
        await createVersionCheckpointOnSessionEnd(r.documentId,r.doc,r.lastWriterId,lock,s.finalId);
      } else {
        await persistRecoverySnapshot(r.documentId,r.doc,lock,undefined,r.lastWriterId);
      }
      await this.check(s);
      acknowledge(r,seq,updates);
      if (seq !== r.docSeq) s.finalId = undefined;
      this.commit(s);
    });
  }

  async flush(id: string, from?: string) {
    return this.command(id,'flush',undefined,from,async () => {
      const s = this.rooms.get(id)!;
      if (s.room.docSeq !== s.room.lastPersistedSeq) await this.save(s);
      return {status:200,data:{active:true,persistedSeq:s.room.lastPersistedSeq}};
    });
  }

  async command(id: string,action: string,body: Command | undefined,from: string | undefined,
      run: (proof?: () => Promise<string | undefined>) => Promise<{status:number;data:unknown}>) {
    const owner = await this.owner(id);
    if (owner !== this.token) {
      requireState(!from);
      return this.post(ownerName(owner),id,action,body);
    }
    return this.serial(id,async () => {
      requireState(!from || this.others.includes(from));
      const s = await this.open(id,owner);
      await this.check(s);
      const restore = action === 'restore' && body;
      if (restore && await priorOperation(id,{actor:body.userId,workspaceId:body.workspaceId,
        trigger:'restore',operationId:body.operationId,restoredFrom:body.versionNumber})) return run();
      if (restore) s.paused = randomUUID();
      try {
        await this.collect(s,restore ? 'pause' : 'state');
        requireState(complete(s.room));
        if (restore && s.room.docSeq !== s.room.lastPersistedSeq) await this.save(s);
        const result = await run(action === 'edit' && body ? async () => {
          const local = this.proof(s,body);
          if (local) return local;
          for (const peer of this.others) {
            const proof = await this.rpc(peer,id,{kind:'proof',owner,epoch:s.epoch,edit:body});
            if (proof.revision) return proof.revision as string;
          }
        } : undefined);
        if (!restore) this.commit(s);
        return result;
      } finally {
        if (restore) {
          const epoch = Number((await readMetadata(id))?.restore_epoch);
          await this.check(s);
          const barrier = s.paused;
          if (epoch === s.epoch) s.paused = undefined;
          try {
            await Promise.all(this.others.map(n => this.rpc(n,id,{kind:'resume',owner,epoch,barrier})));
          } finally {
            if (epoch > s.epoch) await this.dispose(s);
          }
        }
      }
    });
  }

  private async dispose(s: State) {
    const r = s.room;
    const id = r.documentId;
    if (this.rooms.get(id) !== s) return;
    this.rooms.delete(id);
    r.lastPersistedSeq = r.docSeq;
    evictRoom(r,'Document superseded. Unconfirmed edits discarded');
    await this.sub.unsubscribe(getDocChannel(id)).catch(() => {});
    if (s.owner === this.token) await this.redis.eval(
      "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end",1,key(id),this.token
    ).catch(() => {});
  }

  private scan() {
    for (const [id,s] of this.rooms) {
      if (this.busy.has(id) || this.queues.has(id) || this.buffers.has(id)) continue;
      this.busy.add(id);
      void this.serial(id,async () => {
        try { await this.tick(s); }
        catch {
          this.pause(s);
          if (s.retryAt && Date.now()-s.retryAt >= 30000 && digest(s.room) !== s.candidate) {
            const bytes = Y.encodeStateAsUpdate(s.room.doc);
            await saveCandidate(id,s.epoch,this.name,bytes);
            observe('candidateSaved');
            s.candidate = createHash('sha256').update(bytes).digest('hex');
          }
        }
      }).catch(() => { observe('candidateFailed'); console.error('[collab-server] Candidate upload failed'); })
        .finally(() => this.busy.delete(id));
    }
  }

  private async tick(s: State) {
    const r = s.room;
    const id = r.documentId;
    s.presence.tick(false);
    const owner = await this.owner(id);
    const epoch = Number((await readMetadata(id))?.restore_epoch);
    if (epoch > s.epoch) return this.dispose(s);
    requireState(epoch === s.epoch);
    if (s.paused) {
      // The owner runs commands in this same serial queue. A surviving
      // replica queries the barrier if the resume response was lost.
      if (owner === s.owner && owner !== this.token) {
        const result = await this.rpc(ownerName(owner),id,{kind:'barrier',owner,barrier:s.paused});
        if (result.paused) return;
        requireState(Number((await readMetadata(id))?.restore_epoch) === epoch);
      }
      s.paused = undefined;
    }
    const changed = s.owner !== owner || !!s.retryAt || s.validUntil <= Date.now();
    s.owner = owner;
    if (changed) {
      this.pause(s);
      if (owner === this.token) await this.reconcile(s);
      else {
        const base: PeerState = await this.rpc(ownerName(owner),id,{kind:'join',owner,epoch});
        requireState(base.epoch === epoch && base.data);
        Y.applyUpdate(r.doc,decode(base.data),inbound);
      }
      s.retryAt = undefined;
      s.vectorAt = 0;
      s.saveAt = Date.now();
    }
    if (s.paused || this.rooms.get(id) !== s) return;
    s.validUntil = Date.now() + 3000;
    if (Date.now() >= s.vectorAt) {
      s.vectorAt = Date.now() + 5000;
      this.send(s,'vector',encode(Y.encodeStateVector(r.doc)));
      s.presence.tick(true);
      if (owner === this.token) this.commit(s);
    }
    if (owner !== this.token) {
      if (!r.connections.size && r.docSeq === r.lastPersistedSeq && !s.paused) await this.dispose(s);
      return;
    }
    if (r.connections.size && (!s.saveAt || s.saveAt > Date.now())) return;
    const peers = await this.collect(s);
    const empty = !r.connections.size && peers.every(p => !p.clients);
    if (empty && r.docSeq) await this.save(s,true);
    else if (r.docSeq !== r.lastPersistedSeq) await this.save(s);
    else this.commit(s);
    if (empty && r.docSeq === r.lastPersistedSeq) await this.dispose(s);
  }

  async drain() {
    for (const s of this.rooms.values()) {
      for (const conn of s.room.connections) conn.ws.close(1012,'Server draining');
    }
    while (this.rooms.size) await new Promise(resolve => setTimeout(resolve,100));
    clearInterval(this.timer);
    this.sub.disconnect();
    this.redis.disconnect();
  }
}
