-- 0004 granted runtime access to the runner's pre-existing ledger.
-- Backup identities receive SELECT separately during provisioning.
DO $$
DECLARE
  ledger regclass := 'public.schema_migrations'::regclass;
  ledger_owner oid;
BEGIN
  SELECT relowner INTO STRICT ledger_owner FROM pg_class WHERE oid = ledger;
  IF ledger_owner <> current_user::regrole::oid
     OR pg_has_role('knowledge_app', ledger_owner, 'MEMBER') THEN
    RAISE EXCEPTION 'Unexpected migration ledger owner or runtime membership';
  END IF;

  REVOKE ALL PRIVILEGES ON TABLE public.schema_migrations FROM PUBLIC, knowledge_app;

  IF has_table_privilege('knowledge_app', ledger, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
     OR has_any_column_privilege('knowledge_app', ledger, 'SELECT,INSERT,UPDATE,REFERENCES') THEN
    RAISE EXCEPTION 'Residual migration ledger access for runtime role';
  END IF;
END $$;
