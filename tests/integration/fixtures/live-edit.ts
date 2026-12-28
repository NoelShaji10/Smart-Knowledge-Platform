import { createRequire } from 'node:module';
import { join } from 'node:path';
import { once } from 'node:events';
import { afterAll } from 'vitest';
import request from 'supertest';
import { createCollabServer } from '../../../apps/collab-server/src/server';
import { Y } from '../../../apps/collab-server/src/room-manager';

const fromCollab = createRequire(join(process.cwd(), 'apps/collab-server/package.json'));
const WebSocket = fromCollab('ws');
const encoding = fromCollab('lib0/encoding');
const decoding = fromCollab('lib0/decoding');

const collab = createCollabServer();
let previous: string | undefined;

afterAll(async () => {
  if (!collab.server.listening) return;
  if (previous === undefined) delete process.env.COLLAB_INTERNAL_URL;
  else process.env.COLLAB_INTERNAL_URL = previous;
  await collab.drain();
});

export async function liveEdit(app: Parameters<typeof request>[0], token: string, workspaceId: string, documentId: string) {
  if (!collab.server.listening) {
    previous = process.env.COLLAB_INTERNAL_URL;
    for (const listener of [collab.server, collab.internalServer]) {
      listener.listen(0, '127.0.0.1');
      await once(listener, 'listening');
    }
    const address = collab.internalServer.address();
    if (!address || typeof address === 'string') throw new Error('Missing private listener');
    process.env.COLLAB_INTERNAL_URL = 'http://127.0.0.1:' + address.port;
  }
  const { body } = await request(app).post('/api/v1/ws/ticket').set('Authorization', 'Bearer ' + token)
    .send({ workspaceId, documentId }).expect(200);
  const address = collab.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing public listener');
  const socket = new WebSocket('ws://127.0.0.1:' + address.port + '/ws/doc/' + documentId + '?ticket=' + body.ticket);
  const doc = new Y.Doc();
  const handle = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No synchronized edit handle')), 3000);
    socket.once('error', reject);
    socket.on('open', () => {
      const frame = encoding.createEncoder();
      encoding.writeVarUint(frame, 0);
      encoding.writeVarUint(frame, 0);
      encoding.writeVarUint8Array(frame, Y.encodeStateVector(doc));
      socket.send(encoding.toUint8Array(frame));
    });
    let synced = false;
    socket.on('message', (frame: Buffer) => {
      const decoder = decoding.createDecoder(frame);
      const type = decoding.readVarUint(decoder);
      if (type === 0) {
        const step = decoding.readVarUint(decoder);
        const data = decoding.readVarUint8Array(decoder);
        if (step === 0) {
          const reply = encoding.createEncoder();
          encoding.writeVarUint(reply, 0);
          encoding.writeVarUint(reply, 1);
          encoding.writeVarUint8Array(reply, Y.encodeStateAsUpdate(doc, data));
          socket.send(encoding.toUint8Array(reply));
        } else {
          Y.applyUpdate(doc, data);
          if (step === 1) synced = true;
        }
      }
      if (type === 3) {
        clearTimeout(timer);
        if (!synced) return reject(new Error('Premature edit handle'));
        resolve(decoding.readVarString(decoder));
      }
    });
  });
  return { handle, doc, close: async () => {
    if (socket.readyState !== WebSocket.CLOSED) {
      socket.close();
      await once(socket, 'close');
    }
    doc.destroy();
  } };
}
