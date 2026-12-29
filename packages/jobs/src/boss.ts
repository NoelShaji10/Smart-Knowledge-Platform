import PgBoss from 'pg-boss';
export { PgBoss };
import { getEnv, logger } from '@knowledge/config';

let instance: PgBoss | undefined;
let startup: Promise<PgBoss> | undefined;

export function getPgBoss(): PgBoss {
  if (!instance) throw new Error('Queue has not started');
  return instance;
}

export function startPgBoss(mode: 'producer' | 'worker' = 'worker'): Promise<PgBoss> {
  if (startup) return startup;
  const producer = mode === 'producer';
  const boss = new PgBoss({
    connectionString: getEnv().DATABASE_URL,
    noScheduling: producer,
    noSupervisor: producer,
  });
  boss.on('error', () => logger.warn('pg-boss background operation failed'));
  startup = boss.start().then(() => {
    instance = boss;
    return boss;
  }).catch(async error => {
    startup = undefined;
    await boss.stop({ graceful: false, destroy: true });
    throw error;
  });
  return startup;
}

export async function stopPgBoss(): Promise<void> {
  if (!startup) return;
  const boss = await startup;
  // In pg-boss 9 graceful stop schedules shutdown. Wait for pool destruction.
  const closed = new Promise<void>(resolve => boss.on('stopped', resolve));
  await boss.stop({ destroy: true });
  await closed;
  instance = undefined;
  startup = undefined;
}
