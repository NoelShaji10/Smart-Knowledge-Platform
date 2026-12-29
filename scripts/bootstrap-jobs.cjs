// Run only in the provisioning process after application migrations.
// pg-boss 9 issues CREATE SCHEMA even when migration 0014 created it.
const { PgBoss } = require('@knowledge/jobs');
async function bootstrap() {
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString || new URL(connectionString).username === 'knowledge_app') {
    throw new Error('A separate migration connection is required');
  }
  const boss = new PgBoss({ connectionString, noSupervisor: true, noScheduling: true });
  try {
    await boss.start();
  } finally {
    await boss.stop({ destroy: true, graceful: false });
  }
}
bootstrap().catch(() => {
  console.error('Queue provisioning failed');
  process.exitCode = 1;
});
