import { getSystemDb, lockAccessRevision, withUserContext } from '@knowledge/database';
import { issueRefreshToken } from '@knowledge/auth';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { once } from 'node:events';
import { getRedisClient } from '@knowledge/redis';
import { createCollabServer } from '../../../apps/collab-server/src/server';
import { createDocumentCheckpoint, MESSAGE_PERSISTENCE, PERSISTENCE_STATUS_PERSISTED, Y }
  from '../../../apps/collab-server/src/room-manager';

const fromCollab = createRequire(join(process.cwd(), 'apps/collab-server/package.json'));
const WebSocket = fromCollab('ws');
const encoding = fromCollab('lib0/encoding');
const decoding = fromCollab('lib0/decoding');

// The parent kills this process on receipt of STATE. Keep the socket open so
// neither a graceful shutdown nor a last-disconnect save can mask the failure.
async function writeAndWait() {
  const { DOCUMENT_ID, WORKSPACE_ID, ACTOR_ID, WITH_HISTORY } = process.env;
  if (!DOCUMENT_ID || !WORKSPACE_ID || !ACTOR_ID) throw new Error('Missing restart fixture');
  const { server } = createCollabServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const ticket = crypto.randomUUID();
  const family = await issueRefreshToken(getSystemDb(), ACTOR_ID);
  await getRedisClient().setex('ws_ticket:' + ticket, 30, JSON.stringify({
    sessionId: family.familyId, accessExpiresAt: Date.now() + 60000,
    accessRevision: await withUserContext(ACTOR_ID, db => lockAccessRevision(db, WORKSPACE_ID)),
    userId: ACTOR_ID, workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID,
  }));
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws/doc/${DOCUMENT_ID}?ticket=${ticket}&persistence=1`);
  const client = new Y.Doc();
  function confirmed(seq: number) {
    return new Promise<void>(resolve => {
      function onFrame(frame: Buffer) {
        const decoder = decoding.createDecoder(frame);
        if (decoding.readVarUint(decoder) !== MESSAGE_PERSISTENCE) return;
        const status = decoding.readVarUint(decoder);
        if (status !== PERSISTENCE_STATUS_PERSISTED || decoding.readVarUint(decoder) !== seq) return;
        if (decoding.readVarUint(decoder) !== seq) throw new Error('Wrong acknowledged client revision');
        const generation = decoding.readVarUint(decoder);
        if (seq && generation < seq) throw new Error('Missing committed generation');
        socket.off('message', onFrame);
        resolve();
      }
      socket.on('message', onFrame);
    });
  }
  async function send(seq: number) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // sync
    encoding.writeVarUint(encoder, 2); // update
    encoding.writeVarUint8Array(encoder, Y.encodeStateAsUpdate(client));
    encoding.writeVarUint(encoder, seq);
    socket.send(encoding.toUint8Array(encoder));
    socket.send(Uint8Array.of(MESSAGE_PERSISTENCE));
    await confirmed(seq);
  }
  await confirmed(0);
  const paragraph = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  client.getXmlFragment('default').push([paragraph]);
  paragraph.push([text]);
  if (WITH_HISTORY === 'true') {
    text.insert(0, 'Earlier ');
    await send(1);
    await createDocumentCheckpoint(DOCUMENT_ID, WORKSPACE_ID, ACTOR_ID);
  }
  text.insert(text.length, 'Acknowledged', { bold: {} });
  await send(WITH_HISTORY === 'true' ? 2 : 1);
  const state = Buffer.from(Y.encodeStateAsUpdate(client)).toString('base64');
  process.stdout.write('STATE=' + state + '\n');
}

writeAndWait().catch((error) => {
  console.error(error);
  process.exit(1);
});
