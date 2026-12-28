import { executeIdempotentJob } from '@knowledge/jobs';
import { withSystemContext } from '@knowledge/database';

export interface IndexDocumentJobPayload {
  documentId: string;
  version: number;
  workspaceId: string;
}

export function isCurrentIndexVersion(
  row: { recovery_generation: number | null; snapshot_version: number }, version: number
) {
  return (row.recovery_generation ?? row.snapshot_version) === version;
}

export async function handleIndexDocument(payload: IndexDocumentJobPayload): Promise<void> {
  const idempotencyKey = `index.document:${payload.documentId}:${payload.version}`;
  await executeIdempotentJob(idempotencyKey, async () => {
    const row = await withSystemContext(db => db.selectFrom('documents')
      .where('id', '=', payload.documentId).where('workspace_id', '=', payload.workspaceId)
      .select(['recovery_generation', 'snapshot_version']).executeTakeFirst());
    if (!row || !isCurrentIndexVersion(row, payload.version)) return { indexed: false };
    // Phase 0 handler stub
    return { indexed: true };
  });
}
