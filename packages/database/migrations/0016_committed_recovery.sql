-- Null generation preserves legacy snapshot_key interpretation until verified.
ALTER TABLE documents ADD COLUMN recovery_generation bigint
  CHECK (recovery_generation IS NULL OR
    (recovery_generation BETWEEN 1 AND 9007199254740991 AND snapshot_key IS NOT NULL));

ALTER TABLE document_versions ADD COLUMN operation_id uuid,
  ADD CONSTRAINT document_version_operation UNIQUE (document_id, operation_id);
