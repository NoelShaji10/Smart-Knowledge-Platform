-- Migration 0004 conferred DML on every future table in public, including
-- partitions. PostgreSQL has no partition-only default ACL. Require explicit
-- grants on newly created public tables. Existing unrelated grants, sequences
-- and the separate pgboss schema are unaffected.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM knowledge_app;

REVOKE ALL PRIVILEGES ON TABLE public.audit_events FROM PUBLIC, knowledge_app;
GRANT SELECT, INSERT ON TABLE public.audit_events TO knowledge_app;
DO $$
DECLARE child regclass;
BEGIN
  FOR child IN SELECT relid FROM pg_partition_tree('public.audit_events') WHERE level > 0 LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %s FROM PUBLIC, knowledge_app', child);
  END LOOP;
END $$;

-- Only the trusted system context can record account events. User-scoped
-- transactions may attribute workspace events only to their bound member.
ALTER POLICY audit_events_insert_policy ON public.audit_events WITH CHECK (
  public.is_system_context() OR (
    workspace_id IS NOT NULL AND actor_id = public.get_current_user_id()
    AND public.is_member_of_workspace(workspace_id)
  )
);
