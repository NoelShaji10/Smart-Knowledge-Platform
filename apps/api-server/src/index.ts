import './runtime';
import { reportSignals } from '@knowledge/config';
import { samplePool } from '@knowledge/database';
import { startPgBoss, stopPgBoss } from '@knowledge/jobs';
import { startApiServer } from './server';

async function main() {
  await startPgBoss('producer');
  const server = startApiServer();
  const finish = reportSignals('api', samplePool);
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    server.close(() => {
      finish();
      void stopPgBoss().then(() => process.exit(0), () => process.exit(1));
    });
  }
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

void main().catch(() => {
  console.error('API startup failed');
  process.exit(1);
});
