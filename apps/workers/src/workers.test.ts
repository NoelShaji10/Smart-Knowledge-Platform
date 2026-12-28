import { describe, it, expect, vi, afterEach } from 'vitest';
import * as database from '@knowledge/database';
import { handleIndexDocument, isCurrentIndexVersion } from './handlers/index-document';

describe('worker handler idempotency stubs', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('compares index jobs to the committed generation, falling back only on legacy rows', () => {
    expect(isCurrentIndexVersion({ recovery_generation: 8, snapshot_version: 2 }, 2)).toBe(false);
    expect(isCurrentIndexVersion({ recovery_generation: 8, snapshot_version: 2 }, 8)).toBe(true);
    expect(isCurrentIndexVersion({ recovery_generation: null, snapshot_version: 2 }, 2)).toBe(true);
  });

  it('handles index.document payload idempotently', async () => {
    const read = vi.spyOn(database, 'withSystemContext').mockResolvedValue({
      recovery_generation: 1, snapshot_version: 0,
    });
    const payload = {
      documentId: 'doc-1',
      version: 1,
      workspaceId: 'ws-1',
    };
    await expect(handleIndexDocument(payload)).resolves.not.toThrow();
    await handleIndexDocument(payload);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
