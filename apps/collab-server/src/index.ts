import { getEnv } from '@knowledge/config';
import { ensureBucketsExist } from '@knowledge/storage';
import { createCollabServer } from './server';

async function main() {
  const env = getEnv();
  const port = parseInt(env.COLLAB_PORT || '3001', 10);

  // Initialize required storage buckets before accepting traffic
  try {
    await ensureBucketsExist();
    console.log('[collab-server] Required storage buckets verified');
  } catch (err) {
    console.error('[collab-server] Fatal: Failed to initialize storage buckets:', err);
    process.exit(1);
  }

  const { server, internalServer, drain } = createCollabServer();
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    console.log('[collab-server] Draining pending snapshots');
    void drain().then(() => {
      console.log('[collab-server] Drain complete');
      process.exit(0);
    }).catch(error => {
      console.error('[collab-server] Drain failed, retaining process', error);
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

export const started = main().catch((err) => {
  console.error('[collab-server] Unhandled startup error:', err);
  process.exit(1);
});
