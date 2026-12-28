-- Private synchronization rows. A separate sequence prevents a deleted and
-- recreated workspace UUID from reviving old sessions. Gaps are harmless.
CREATE SEQUENCE public.workspace_access_seq;
REVOKE ALL ON SEQUENCE public.workspace_access_seq FROM PUBLIC, knowledge_app;
CREATE TABLE public.workspace_access_revisions (
  workspace_id uuid PRIMARY KEY REFERENCES public.workspaces(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT nextval('public.workspace_access_seq')
);
REVOKE ALL ON public.workspace_access_revisions FROM PUBLIC, knowledge_app;

CREATE FUNCTION public.advance_workspace_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  prior_ws uuid;
  next_ws uuid;
  target uuid;
BEGIN
  IF TG_TABLE_NAME = 'workspaces' THEN
    INSERT INTO public.workspace_access_revisions(workspace_id) VALUES (NEW.id);
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'document_permissions' THEN
    IF TG_OP = 'UPDATE' THEN
      IF (OLD.document_id, OLD.user_id, OLD.role) IS NOT DISTINCT FROM
         (NEW.document_id, NEW.user_id, NEW.role) THEN RETURN NEW; END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT workspace_id INTO prior_ws FROM public.documents WHERE id = OLD.document_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT workspace_id INTO next_ws FROM public.documents WHERE id = NEW.document_id;
    END IF;
  ELSE
    IF TG_OP = 'UPDATE' THEN
      IF TG_TABLE_NAME = 'workspace_members' THEN
        IF (OLD.workspace_id, OLD.user_id, OLD.role) IS NOT DISTINCT FROM
           (NEW.workspace_id, NEW.user_id, NEW.role) THEN RETURN NEW; END IF;
      ELSIF (OLD.workspace_id, OLD.id, OLD.is_archived) IS NOT DISTINCT FROM
            (NEW.workspace_id, NEW.id, NEW.is_archived) THEN RETURN NEW;
      END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN prior_ws := OLD.workspace_id; END IF;
    IF TG_OP <> 'DELETE' THEN next_ws := NEW.workspace_id; END IF;
  END IF;
  -- Deleting the workspace itself removes the synchronization row. A document
  -- deletion advances the revision even if its cascading ACL rows see no parent.
  FOR target IN SELECT DISTINCT ws FROM unnest(ARRAY[prior_ws,next_ws]) ws
                WHERE ws IS NOT NULL ORDER BY ws LOOP
    UPDATE public.workspace_access_revisions
      SET revision = nextval('public.workspace_access_seq') WHERE workspace_id = target;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER create_access_revision AFTER INSERT ON public.workspaces
  FOR EACH ROW EXECUTE FUNCTION public.advance_workspace_access();
INSERT INTO public.workspace_access_revisions(workspace_id) SELECT id FROM public.workspaces;

-- AFTER INSERT skips speculative inserts that lose ON CONFLICT. No change
-- becomes visible until its revision has taken the conflicting row lock.
CREATE TRIGGER membership_added AFTER INSERT ON public.workspace_members
  FOR EACH ROW EXECUTE FUNCTION public.advance_workspace_access();
CREATE TRIGGER membership_changed BEFORE UPDATE OR DELETE ON public.workspace_members
  FOR EACH ROW EXECUTE FUNCTION public.advance_workspace_access();
CREATE TRIGGER override_added AFTER INSERT ON public.document_permissions
  FOR EACH ROW EXECUTE FUNCTION public.advance_workspace_access();
CREATE TRIGGER override_changed BEFORE UPDATE OR DELETE ON public.document_permissions
  FOR EACH ROW EXECUTE FUNCTION public.advance_workspace_access();
CREATE TRIGGER document_access_changed BEFORE UPDATE OF id, workspace_id, is_archived OR DELETE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.advance_workspace_access();

CREATE FUNCTION public.lock_access_revision(ws uuid) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT revision::text FROM public.workspace_access_revisions
    WHERE workspace_id = ws AND public.is_member_of_workspace(ws) FOR SHARE
$$;
REVOKE ALL ON FUNCTION public.advance_workspace_access(), public.lock_access_revision(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lock_access_revision(uuid) TO knowledge_app;
