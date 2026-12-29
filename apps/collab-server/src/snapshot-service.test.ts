import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as Y from 'yjs';
import {
  extractSearchableText,
  loadRoomSnapshot,
} from './snapshot-service';
import * as snapshotService from './snapshot-service';
import { getOrCreateRoom, clearAllRooms, removeRoomIfEmpty, getRoom } from './room-manager';
import * as storage from '@knowledge/storage';
import * as database from '@knowledge/database';

describe('T2: Snapshot Service & Persistence', () => {
  beforeEach(() => {
    clearAllRooms();
    vi.restoreAllMocks();

    vi.spyOn(database, 'withSystemContext').mockResolvedValue({ fencing_token: 0, content_text: '' });
    vi.spyOn(storage, 'loadVersionSnapshot').mockImplementation(async () => null);
    vi.spyOn(storage, 'loadRecoverySnapshotWithMetadata').mockImplementation(async (docId) => {
      const data = await storage.loadRecoverySnapshot(docId);
      if (!data) return null;
      return { data, fencingToken: 0 };
    });
  });

  afterEach(() => {
    clearAllRooms();
    vi.restoreAllMocks();
  });

  it('rejects a private session_end checkpoint on an archive before staging', async () => {
    vi.mocked(database.withSystemContext).mockResolvedValue({
      recovery_generation: 1, workspace_id: 'ws', is_archived: true, fencing_token: 1,
    });
    const save = vi.spyOn(storage, 'saveRecoverySnapshot').mockRejectedValue(new Error('unexpected staging'));
    const lock = { fencingToken: 2, assertLockValid: vi.fn(), verifyOwnership: vi.fn() } as unknown as Parameters<typeof snapshotService.publishSnapshot>[2];
    await expect(snapshotService.publishSnapshot('doc', new Y.Doc(), lock, {
      trigger: 'session_end', actor: 'actor', workspaceId: 'ws', authorize: vi.fn(),
    })).rejects.toThrow('archived document');
    expect(save).not.toHaveBeenCalled();
  });

  describe('extractSearchableText', () => {
    it('extracts text from Y.Text objects in Y.Doc', () => {
      const doc = new Y.Doc();
      const text = doc.getText('content');
      text.insert(0, 'Searchable Document Plaintext');

      const extracted = extractSearchableText(doc);
      expect(extracted).toBe('Searchable Document Plaintext');
    });

    it('extracts text from Y.XmlFragment objects in Y.Doc', () => {
      const doc = new Y.Doc();
      const xmlFrag = doc.getXmlFragment('default');
      const p1 = new Y.XmlElement('p');
      const t1 = new Y.XmlText('Paragraph 1 text');
      p1.insert(0, [t1]);
      xmlFrag.insert(0, [p1]);

      const extracted = extractSearchableText(doc);
      expect(extracted).toContain('Paragraph 1 text');
    });

    it('returns empty string for fresh empty Y.Doc', () => {
      const doc = new Y.Doc();
      expect(extractSearchableText(doc)).toBe('');
    });
  });

  describe('Snapshot Loading & Fail-Closed Behavior', () => {
    it('does not fall back to mutable storage when a committed object GET fails', async () => {
      vi.mocked(database.withSystemContext).mockResolvedValue({
        recovery_generation: 7, snapshot_key: 'committed', fencing_token: 91,
      });
      const read = vi.spyOn(storage, 'loadRecoverySnapshot').mockRejectedValue(new Error('GET interrupted'));
      await expect(loadRoomSnapshot('doc', new Y.Doc())).rejects.toThrow('GET interrupted');
      expect(read).toHaveBeenCalledWith('doc', 'committed');
      expect(storage.loadRecoverySnapshotWithMetadata).not.toHaveBeenCalled();
      expect(storage.loadVersionSnapshot).not.toHaveBeenCalled();
    });

    it('returns false and starts empty room if loadRecoverySnapshot returns null (missing snapshot)', async () => {
      vi.spyOn(storage, 'loadRecoverySnapshot').mockResolvedValue(null);

      const doc = new Y.Doc();
      const loaded = await loadRoomSnapshot('00000000-0000-0000-0000-000000000101', doc);
      expect(loaded).toBe(false);
      expect(extractSearchableText(doc)).toBe('');
    });

    it('hydrates Y.Doc when valid snapshot binary is loaded', async () => {
      const sourceDoc = new Y.Doc();
      sourceDoc.getText('content').insert(0, 'Persisted State Content');
      const snapshotBytes = Y.encodeStateAsUpdate(sourceDoc);

      vi.spyOn(storage, 'loadRecoverySnapshot').mockResolvedValue(snapshotBytes);

      const targetDoc = new Y.Doc();
      const loaded = await loadRoomSnapshot('00000000-0000-0000-0000-000000000102', targetDoc);
      expect(loaded).toBe(true);
      expect(targetDoc.getText('content').toString()).toBe('Persisted State Content');
    });

    it('throws error and fails closed when snapshot loading encounters storage outage / error', async () => {
      vi.spyOn(storage, 'loadRecoverySnapshot').mockRejectedValue(new Error('MinIO connection refused'));

      const doc = new Y.Doc();
      await expect(loadRoomSnapshot('00000000-0000-0000-0000-000000000103', doc)).rejects.toThrow('MinIO connection refused');
    });

    it('throws error when persisted snapshot binary is corrupted', async () => {
      const corruptBytes = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
      vi.spyOn(storage, 'loadRecoverySnapshot').mockResolvedValue(corruptBytes);

      const doc = new Y.Doc();
      await expect(loadRoomSnapshot('00000000-0000-0000-0000-000000000104', doc)).rejects.toThrow();
    });
  });

  describe('Debounced Snapshot & Room Shutdown Lifecycle', () => {
    it('triggers snapshot persistence and session-end version checkpoint on room shutdown', async () => {
      vi.spyOn(storage, 'loadRecoverySnapshot').mockResolvedValue(null);
      const persistSpy = vi.spyOn(snapshotService, 'persistRecoverySnapshot').mockResolvedValue();
      const checkpointSpy = vi.spyOn(snapshotService, 'createVersionCheckpointOnSessionEnd').mockResolvedValue();

      const docId = '00000000-0000-0000-0000-000000000105';
      const room = await getOrCreateRoom(docId);
      room.doc.getText('content').insert(0, 'Shutdown Content');

      // A different participant disconnects last. Only the known writer gets credit.
      room.lastWriterId = '00000000-0000-0000-0000-000000000201';
      await removeRoomIfEmpty(docId, '00000000-0000-0000-0000-000000000202');

      // Session end already publishes recovery and history atomically.
      expect(persistSpy).not.toHaveBeenCalled();
      expect(checkpointSpy).toHaveBeenCalledWith(
        docId,
        expect.any(Y.Doc),
        '00000000-0000-0000-0000-000000000201',
        expect.anything(),
        expect.any(String)
      );
      expect(getRoom(docId)).toBeUndefined();
    });
  });
});
