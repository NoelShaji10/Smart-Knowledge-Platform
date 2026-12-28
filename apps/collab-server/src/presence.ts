import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import type { ClientConnection, Room } from './room-manager';
import { sendProtected } from './access-dispatch';

type Entry = { id: number; clock: number; state: string; until: number };

function frame(entry: Entry) {
  const inner = encoding.createEncoder();
  encoding.writeVarUint(inner, 1);
  encoding.writeVarUint(inner, entry.id);
  encoding.writeVarUint(inner, entry.clock);
  encoding.writeVarString(inner, entry.state);
  const out = encoding.createEncoder();
  encoding.writeVarUint(out, 1);
  encoding.writeVarUint8Array(out, encoding.toUint8Array(inner));
  return encoding.toUint8Array(out);
}

// Transient and deliberately separate from the persisted Y.Doc.
export class Presence {
  private entries = new Map<string, Entry>();
  constructor(private room: Room, private publish: (key: string, entry: Entry) => void) {}

  read(conn: ClientConnection, bytes: Uint8Array) {
    if (bytes.length > 16384) return;
    const decoder = decoding.createDecoder(bytes);
    if (decoding.readVarUint(decoder) !== 1) return;
    const id = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    const state = decoding.readVarString(decoder);
    JSON.parse(state);
    const old = this.entries.get(conn.id);
    if (old && old.id !== id) return;
    this.accept(conn.id, { id, clock, state, until: Date.now() + 30000 }, conn);
  }

  accept(key: string, entry: Entry, sender?: ClientConnection) {
    const old = this.entries.get(key);
    if (old && old.clock > entry.clock) return;
    if (entry.state === 'null') this.entries.delete(key);
    else if (entry.until > Date.now()) this.entries.set(key,entry);
    else return;
    const message = frame(entry);
    for (const c of this.room.connections) if (c !== sender) sendProtected(c,message);
    if (sender) this.publish(key, entry);
  }

  leave(conn: ClientConnection) {
    const old = this.entries.get(conn.id);
    if (old) this.accept(conn.id, { ...old, state: 'null' }, conn);
  }

  replay(conn: ClientConnection) {
    for (const entry of this.entries.values()) if (entry.until > Date.now()) sendProtected(conn,frame(entry));
  }

  tick(refresh: boolean) {
    for (const [key, entry] of this.entries) {
      if (entry.until <= Date.now()) this.accept(key, { ...entry, state: 'null' });
      else if (refresh && [...this.room.connections].some(c => c.id === key)) this.publish(key,entry);
    }
  }
}
