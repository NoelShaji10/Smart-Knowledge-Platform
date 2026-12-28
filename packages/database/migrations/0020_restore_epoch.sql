-- A restore invalidates all previous live replicas, even if the writer stays the same.
ALTER TABLE documents ADD COLUMN restore_epoch bigint NOT NULL DEFAULT 0
  CHECK (restore_epoch >= 0);
