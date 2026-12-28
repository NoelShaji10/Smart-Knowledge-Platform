import { Kysely, Transaction } from 'kysely';
import type { Database } from './types';

export interface AuditEventParams {
  workspaceId: string | null;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  retryIdentity?: { id: string; created_at: Date };
}

export async function emitAuditEvent(
  db: Kysely<Database> | Transaction<Database>,
  params: AuditEventParams,
): Promise<void> {
  const insert = db
    .insertInto('audit_events')
    .values({
      ...params.retryIdentity,
      workspace_id: params.workspaceId,
      actor_id: params.actorId,
      action: params.action,
      resource_type: params.resourceType,
      resource_id: params.resourceId,
      metadata: JSON.stringify(params.metadata || {}),
      ip_address: params.ipAddress || null,
      user_agent: params.userAgent || null,
    });
  if (params.retryIdentity) await insert.onConflict(conflict => conflict.doNothing()).execute();
  else await insert.execute();
}
