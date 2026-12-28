import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { getMigrationPgPool, getSystemDb, runMigrations, sql, withSystemContext } from '@knowledge/database';
import { emitAuditEvent } from '../../apps/api-server/src/lib/audit';

describe('Security Invariant 5: Audit Completeness', () => {
  beforeAll(async () => { await runMigrations(); });

  it('rolls back the event when its transaction fails after insertion', async () => {
    const resourceId = randomUUID();
    await expect(withSystemContext(async db => {
      await emitAuditEvent(db, { workspaceId: null, actorId: resourceId,
        action: 'auth.login', resourceId, resourceType: 'user' });
      throw new Error('abort after event');
    })).rejects.toThrow('abort after event');
    const events = await withSystemContext(db => db.selectFrom('audit_events')
      .where('resource_id', '=', resourceId).select('id').execute());
    expect(events).toEqual([]);
  });

  it('allows runtime SELECT and INSERT only on the parent and no direct partition access', async () => {
    const { rows } = await sql<{ parent: boolean; privilege: string; allowed: boolean }>`
      SELECT level = 0 AS parent, privilege, has_table_privilege(current_user, relid, privilege) AS allowed
      FROM pg_partition_tree('public.audit_events'),
      unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS privilege
    `.execute(getSystemDb());
    expect(rows.length).toBeGreaterThan(7);
    for (const row of rows) {
      expect.soft(row.allowed).toBe(row.parent && ['SELECT','INSERT'].includes(row.privilege));
    }
  });

  it('does not grant direct privileges on future partitions created by the migration role', async () => {
    const client = await getMigrationPgPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '2s'");
      await client.query(`CREATE TABLE public.audit_events_future_test PARTITION OF public.audit_events
        FOR VALUES FROM ('2199-01-01') TO ('2199-02-01')`);
      const result = await client.query(`SELECT has_table_privilege('knowledge_app',
        'public.audit_events_future_test', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS allowed`);
      expect(result.rows[0].allowed).toBe(false);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
