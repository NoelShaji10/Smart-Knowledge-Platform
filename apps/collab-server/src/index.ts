import './runtime';
import { samplePool } from '@knowledge/database';
import { sampleRooms } from './room-manager';
import { getEnv, observe, reportSignals } from '@knowledge/config';
import { startPgBoss, stopPgBoss } from '@knowledge/jobs';
import { ensureBucketsExist } from '@knowledge/storage';
import { createCollabServer } from './server';

async function main() {
  const env = getEnv();
  const port = parseInt(env.COLLAB_PORT || '3001', 10);

  // Initialize required storage buckets before accepting traffic
  try {
    await ensureBucketsExist();
    console.log('[collab-server] Required storage buckets verified');
  } catch {
    console.error('[collab-server] Fatal: Failed to initialize storage buckets');
    process.exit(1);
  }

  await startPgBoss('producer');
  const { server, internalServer, drain, wss } = createCollabServer();
  const finish = reportSignals('collab', () => {
    samplePool();
    sampleRooms();
    observe('openSockets', wss.clients.size);
  });
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    console.log('[collab-server] Draining pending snapshots');
    void drain().then(stopPgBoss).then(() => {
      finish();
      console.log('[collab-server] Drain complete');
      process.exit(0);
    }).catch(() => {
      console.error('[collab-server] Drain failed, retaining process');
    });
  }
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  await new Promise<void>((resolve, reject) => {
    internalServer.once('error', reject);
    internalServer.listen(env.COLLAB_INTERNAL_PORT, env.COLLAB_INTERNAL_HOST, () => {
      internalServer.off('error', reject);
      resolve();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  console.log('[collab-server] Listening on port', typeof address === 'object' ? address?.port : port);
  return { server, internalServer };
}

export const started = main().catch(() => {
  console.error('[collab-server] Unhandled startup error');
  process.exit(1);
});
