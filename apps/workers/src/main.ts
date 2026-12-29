import { startPgBoss } from '@knowledge/jobs';
import {
  QUEUE_INDEX_DOCUMENT,
  QUEUE_PERMISSIONS_SYNC,
  QUEUE_SNAPSHOT_COMPACT,
  QUEUE_SEND_INVITATION_EMAIL,
  QUEUE_RECONCILE_INVITATIONS,
} from '@knowledge/jobs';
import { logger, observe } from '@knowledge/config';
import { setWorkersInitialized } from './health';
import { handleIndexDocument } from './handlers/index-document';
import { handlePermissionsSync } from './handlers/permissions-sync';
import { handleSnapshotCompact } from './handlers/snapshot-compact';
import { handleSendInvitationEmail } from './handlers/send-invitation-email';
import { reconcilePendingInvitationEmails } from './handlers/reconcile-invitations';

export async function processWorkerJob<T>(
  queue: string,
  job: { id?: string; data: T },
  handler: (data: T) => Promise<unknown>,
): Promise<void> {
  const meta = job?.data as { documentId?: string; workspaceId?: string; invitationId?: string };
  const documentId = meta?.documentId;
  const workspaceId = meta?.workspaceId;
  const invitationId = meta?.invitationId;

  const start = performance.now();
  try {
    await handler(job?.data);
    observe('workerOk');
  } catch (err) {
    observe('workerFailed');
    logger.error(`Worker job execution failed on queue "${queue}"`, err, {
      queue,
      jobId: job?.id,
      documentId,
      workspaceId,
      invitationId,
    });
    // Rethrow to allow pg-boss to handle retry / terminal failure tracking
    throw err;
  } finally {
    observe('workerMs', performance.now() - start);
  }
}

export async function startWorkers() {
  const boss = await startPgBoss();

  await boss.work<Parameters<typeof handleIndexDocument>[0]>(QUEUE_INDEX_DOCUMENT, async (job) => {
    await processWorkerJob(QUEUE_INDEX_DOCUMENT, job, handleIndexDocument);
  });

  await boss.work<Parameters<typeof handlePermissionsSync>[0]>(QUEUE_PERMISSIONS_SYNC, async (job) => {
    await processWorkerJob(QUEUE_PERMISSIONS_SYNC, job, handlePermissionsSync);
  });

  await boss.work<Parameters<typeof handleSnapshotCompact>[0]>(QUEUE_SNAPSHOT_COMPACT, async (job) => {
    await processWorkerJob(QUEUE_SNAPSHOT_COMPACT, job, handleSnapshotCompact);
  });

  await boss.work<Parameters<typeof handleSendInvitationEmail>[0]>(QUEUE_SEND_INVITATION_EMAIL, async (job) => {
    await processWorkerJob(QUEUE_SEND_INVITATION_EMAIL, job, handleSendInvitationEmail);
  });

  await boss.work(QUEUE_RECONCILE_INVITATIONS, async (job) => {
    await processWorkerJob(QUEUE_RECONCILE_INVITATIONS, job, async () => {
      await reconcilePendingInvitationEmails(boss);
    });
  });

  await boss.schedule(QUEUE_RECONCILE_INVITATIONS, '* * * * *', {});
  setWorkersInitialized(true);
  boss.on('stopped', () => setWorkersInitialized(false));
  logger.info('Background workers ready, invitation reconciliation scheduled');

  // Trigger an initial sweep on startup to pick up any stranded jobs
  try {
    await reconcilePendingInvitationEmails(boss);
  } catch {
    observe('queueUnconfirmed');
    logger.warn('Initial reconciliation sweep encountered an issue');
  }

  return boss;
}

export { reconcilePendingInvitationEmails };
