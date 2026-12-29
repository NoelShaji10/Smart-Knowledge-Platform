import { signalSnapshot } from '@knowledge/config';
import { getS3Client } from '@knowledge/storage';
import { started } from '../../../apps/collab-server/src/index';
import { getOrCreateRoom } from '../../../apps/collab-server/src/room-manager';

async function exerciseDrain() {
  const { server, internalServer } = await started;
  const privateAddress = internalServer.address();
  if (!privateAddress || typeof privateAddress === 'string' || privateAddress.address !== '127.0.0.1') {
    throw new Error('Expected loopback listener');
  }
  const address = server.address();
  const id = process.env.DOCUMENT_ID;
  if (!address || typeof address === 'string' || !id) throw new Error('Missing drain fixture');
  const privateBase = 'http://127.0.0.1:' + privateAddress.port;
  const path = '/internal/documents/' + id + '/flush';
  const publicResponse = await fetch('http://127.0.0.1:' + address.port + path, { method: 'POST' });
  const privateResponse = await fetch(privateBase + path, { method: 'POST' });
  if (publicResponse.status !== 404 || privateResponse.status !== 401) throw new Error('Listener boundary failed');
  const room = await getOrCreateRoom(id);
  let blocked = true;
  let attempts = 0;
  // Intercept only this child's outgoing PUTs, leaving shared MinIO online.
  getS3Client().middlewareStack.add((next, context) => async args => {
    if (blocked && context.commandName === 'PutObjectCommand') {
      attempts++;
      throw new Error('Simulated storage outage');
    }
    return next(args);
  }, { step: 'initialize' });
  room.doc.getText('default').insert(0, 'Pending before shutdown');
  // Windows terminates a process on child.kill('SIGTERM'). Dispatch the Node
  // signal event here to exercise the registered production listener instead.
  process.emit('SIGTERM', 'SIGTERM');
  while (attempts < 2) await new Promise(resolve => setTimeout(resolve, 30));
  const base = 'http://127.0.0.1:' + address.port;
  const health = await fetch(base + '/health');
  const state = await health.json();
  if (health.status !== 503 || !state.draining || state.blocked !== 1) {
    throw new Error('Drain did not report blocked persistence');
  }
  const request = await fetch(privateBase + path, { method: 'POST' });
  if (request.status !== 503) throw new Error('Drain accepted mutation');
  if (!signalSnapshot().saveRetry || !signalSnapshot().publishFailed) throw Error('Missing blocked save signals');
  console.log('BLOCKED_DRAIN_VERIFIED');
  blocked = false;
}

exerciseDrain().catch(error => {
  console.error(error);
  process.exit(1);
});
