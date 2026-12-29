import './runtime';
import { startWorkers } from './main';
import { stopPgBoss } from '@knowledge/jobs';
import { setWorkersInitialized } from './health';
import { samplePool } from '@knowledge/database';
import { logger, reportSignals } from '@knowledge/config';

startWorkers().then(() => {
  const finish = reportSignals('workers', samplePool);
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    setWorkersInitialized(false);
    finish();
    void stopPgBoss().then(() => process.exit(0), () => process.exit(1));
  }
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}).catch(() => {
  logger.error('Fatal: Failed to start background workers');
  process.exit(1);
});
