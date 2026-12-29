-- Legacy tokens have no session row. Require a fresh login without rewriting history.
ALTER TABLE public.users ADD COLUMN disabled boolean NOT NULL DEFAULT false;
REVOKE INSERT, UPDATE ON public.users FROM PUBLIC, knowledge_app;
GRANT INSERT (id,email,display_name,avatar_url,auth_provider,auth_subject,created_at,updated_at,password_hash,email_verified),
      UPDATE (id,email,display_name,avatar_url,auth_provider,auth_subject,created_at,updated_at,password_hash,email_verified)
  ON public.users TO knowledge_app;

CREATE TABLE public.auth_sessions (
  family_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX auth_sessions_active_user ON public.auth_sessions(user_id) WHERE revoked_at IS NULL;
ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY sessions_system ON public.auth_sessions FOR ALL TO knowledge_app
  USING (public.is_system_context()) WITH CHECK (public.is_system_context());
REVOKE ALL ON public.auth_sessions FROM PUBLIC, knowledge_app;
GRANT SELECT, INSERT, UPDATE (expires_at, revoked_at) ON public.auth_sessions TO knowledge_app;

-- Keep the row shared until protected admission completes. No user-scoped
-- access to other families, or direct session mutation, is needed.
CREATE FUNCTION public.lock_active_session(family uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM public.auth_sessions
    WHERE family_id = family AND user_id = public.get_current_user_id()
      AND revoked_at IS NULL AND expires_at > clock_timestamp()
    FOR SHARE
  )
$$;
REVOKE ALL ON FUNCTION public.lock_active_session(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lock_active_session(uuid) TO knowledge_app;

-- The operator owns the account update. Login and rotation lock this user
-- before touching a family. Re-enabling never revives old credentials.
CREATE FUNCTION public.disable_account_sessions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE previous_context text := current_setting('app.is_system', true);
BEGIN
  IF TG_RELID <> 'public.users'::regclass THEN
    RAISE EXCEPTION 'Invalid account trigger target';
  END IF;
  PERFORM set_config('app.is_system', 'true', true);
  UPDATE public.auth_sessions SET revoked_at = now()
    WHERE user_id = NEW.id AND revoked_at IS NULL;
  UPDATE public.refresh_tokens SET revoked_at = now()
    WHERE user_id = NEW.id AND revoked_at IS NULL;
  PERFORM set_config('app.is_system', coalesce(previous_context, 'false'), true);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.disable_account_sessions() FROM PUBLIC, knowledge_app;
CREATE TRIGGER disable_account_sessions AFTER UPDATE OF disabled ON public.users
  FOR EACH ROW WHEN (NEW.disabled AND NOT OLD.disabled)
  EXECUTE FUNCTION public.disable_account_sessions();
