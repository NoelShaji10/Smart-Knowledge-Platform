-- The bound principal is never a function argument. Read the membership and
-- override outside recursive policies. Accept NEW fields for INSERT RETURNING.
CREATE FUNCTION public.document_rights(doc uuid, ws uuid, creator uuid, archived boolean)
RETURNS TABLE (workspace_role text, override_role text, can_read boolean,
               can_edit boolean, can_move boolean, can_archive boolean, can_manage boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH permissions AS (
    SELECT m.role AS membership, p.role AS restriction,
           m.role = 'owner' OR coalesce(p.role, 'viewer') <> 'none' AS readable,
           m.role = 'owner' OR coalesce(p.role = 'editor', m.role IN ('admin','editor')) AS editable
    FROM public.workspace_members m
    LEFT JOIN public.document_permissions p ON p.user_id = m.user_id AND p.document_id = doc
      AND EXISTS (SELECT FROM public.documents d WHERE d.id = doc AND d.workspace_id = ws)
    WHERE m.workspace_id = ws AND m.user_id = public.get_current_user_id()
  )
  SELECT membership, restriction, readable, editable AND NOT archived,
         editable AND NOT archived AND membership <> 'viewer',
         editable AND membership IN ('owner','admin'),
         editable AND (membership IN ('owner','admin') OR
            (membership = 'editor' AND creator = public.get_current_user_id() AND NOT archived))
  FROM permissions
$$;

-- Join to actual rows for batches, dependent tables and denied-document metadata.
CREATE FUNCTION public.document_access(ws uuid, ids uuid[])
RETURNS TABLE (document_id uuid, workspace_role text, override_role text,
               can_read boolean, can_edit boolean, can_move boolean, can_archive boolean, can_manage boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT d.id, r.* FROM public.documents d
  CROSS JOIN LATERAL public.document_rights(d.id, d.workspace_id, d.created_by, d.is_archived) r
  WHERE d.id = ANY(ids) AND (ws IS NULL OR d.workspace_id = ws)
$$;

CREATE FUNCTION public.may_set_document_role(doc uuid, target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM public.documents d
    JOIN public.workspace_members t ON t.workspace_id = d.workspace_id AND t.user_id = target
    CROSS JOIN LATERAL public.document_rights(d.id, d.workspace_id, d.created_by, d.is_archived) a
    WHERE d.id = doc AND a.can_manage AND
      (a.workspace_role = 'owner' OR
       (t.role NOT IN ('owner','admin') AND target <> public.get_current_user_id()))
  )
$$;

CREATE FUNCTION public.may_manage_member(ws uuid, target uuid, target_role text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT target <> public.get_current_user_id() AND target_role <> 'owner' AND EXISTS (
    SELECT FROM public.workspace_members m WHERE m.workspace_id = ws
      AND m.user_id = public.get_current_user_id()
      AND (m.role = 'owner' OR (m.role = 'admin' AND target_role <> 'admin'))
  )
$$;

REVOKE ALL ON FUNCTION public.document_rights, public.document_access,
  public.may_set_document_role, public.may_manage_member FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.document_rights, public.document_access,
  public.may_set_document_role, public.may_manage_member TO knowledge_app;
REVOKE EXECUTE ON FUNCTION public.get_document_workspace_id(uuid) FROM PUBLIC, knowledge_app;

ALTER POLICY workspace_members_insert_policy ON workspace_members
  WITH CHECK (is_system_context() OR may_manage_member(workspace_id, user_id, role));
ALTER POLICY workspace_members_update_policy ON workspace_members
  USING (is_system_context() OR may_manage_member(workspace_id, user_id, role))
  WITH CHECK (is_system_context() OR may_manage_member(workspace_id, user_id, role));
ALTER POLICY workspace_members_delete_policy ON workspace_members
  USING (is_system_context() OR may_manage_member(workspace_id, user_id, role)
         OR (user_id = get_current_user_id() AND role <> 'owner'));

ALTER POLICY documents_select_policy ON documents USING (is_system_context() OR
  (SELECT can_read FROM document_rights(id, workspace_id, created_by, is_archived)));
ALTER POLICY documents_insert_policy ON documents WITH CHECK (is_system_context() OR (
  created_by = get_current_user_id() AND NOT is_archived AND snapshot_key IS NULL
  AND snapshot_version = 0 AND recovery_generation IS NULL AND fencing_token = 0
  AND EXISTS (SELECT FROM workspace_members m WHERE m.workspace_id = documents.workspace_id
    AND m.user_id = get_current_user_id() AND m.role IN ('owner','admin','editor'))
  AND (parent_id IS NULL OR (SELECT can_read FROM document_access(workspace_id, ARRAY[parent_id])))));
ALTER POLICY documents_update_policy ON documents
  USING (is_system_context() OR (SELECT can_edit OR can_archive
    FROM document_rights(id, workspace_id, created_by, is_archived)))
  WITH CHECK (is_system_context() OR (SELECT can_edit OR can_archive
    FROM document_rights(id, workspace_id, created_by, is_archived)));
ALTER POLICY documents_delete_policy ON documents USING (is_system_context());

-- RLS controls the set of rows. These checks constrain transitions within a row.
CREATE FUNCTION public.guard_document_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE rights record;
BEGIN
  IF public.is_system_context() THEN RETURN NEW; END IF;
  SELECT * INTO rights FROM public.document_rights(OLD.id, OLD.workspace_id, OLD.created_by, OLD.is_archived);
  IF (NEW.id, NEW.workspace_id, NEW.created_by, NEW.created_at, NEW.snapshot_key,
      NEW.snapshot_version, NEW.recovery_generation, NEW.fencing_token) IS DISTINCT FROM
     (OLD.id, OLD.workspace_id, OLD.created_by, OLD.created_at, OLD.snapshot_key,
      OLD.snapshot_version, OLD.recovery_generation, OLD.fencing_token)
     OR (NEW.is_archived <> OLD.is_archived AND rights.can_archive IS NOT TRUE)
     OR ((OLD.is_archived OR NEW.is_archived) AND
         (NEW.title, NEW.content_text, NEW.parent_id) IS DISTINCT FROM (OLD.title, OLD.content_text, OLD.parent_id))
     OR (NEW.parent_id IS DISTINCT FROM OLD.parent_id AND (rights.can_move IS NOT TRUE OR
         (NEW.parent_id IS NOT NULL AND NOT EXISTS (
           SELECT FROM public.document_access(OLD.workspace_id, ARRAY[NEW.parent_id]) WHERE can_read)))) THEN
    RAISE EXCEPTION 'Document transition denied' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_document_change FROM PUBLIC;
CREATE TRIGGER guard_document_change BEFORE UPDATE ON documents
  FOR EACH ROW EXECUTE FUNCTION public.guard_document_change();

ALTER POLICY document_versions_select_policy ON document_versions
  USING (is_system_context() OR (SELECT can_read FROM document_access(NULL, ARRAY[document_versions.document_id])));
ALTER POLICY document_versions_insert_policy ON document_versions WITH CHECK (is_system_context());
ALTER POLICY document_permissions_select_policy ON document_permissions
  USING (is_system_context() OR (SELECT can_manage FROM document_access(NULL, ARRAY[document_permissions.document_id])));
ALTER POLICY document_permissions_insert_policy ON document_permissions
  WITH CHECK (is_system_context() OR (granted_by = get_current_user_id() AND may_set_document_role(document_id, user_id)));
ALTER POLICY document_permissions_update_policy ON document_permissions
  USING (is_system_context() OR may_set_document_role(document_id, user_id))
  WITH CHECK (is_system_context() OR (granted_by = get_current_user_id() AND may_set_document_role(document_id, user_id)));
ALTER POLICY document_permissions_delete_policy ON document_permissions
  USING (is_system_context() OR may_set_document_role(document_id, user_id));

ALTER POLICY comments_select_policy ON comments USING (is_system_context() OR
  (SELECT can_read FROM document_access(workspace_id, ARRAY[comments.document_id])));
ALTER POLICY comments_insert_policy ON comments WITH CHECK (is_system_context() OR
  (author_id = get_current_user_id() AND (SELECT can_edit FROM document_access(workspace_id, ARRAY[comments.document_id]))));
ALTER POLICY comments_update_policy ON comments USING (is_system_context() OR
  (author_id = get_current_user_id() AND (SELECT can_edit FROM document_access(workspace_id, ARRAY[comments.document_id]))))
  WITH CHECK (is_system_context() OR (author_id = get_current_user_id() AND
    (SELECT can_edit FROM document_access(workspace_id, ARRAY[comments.document_id]))));
ALTER POLICY comments_delete_policy ON comments USING (is_system_context() OR
  (author_id = get_current_user_id() AND (SELECT can_edit FROM document_access(workspace_id, ARRAY[comments.document_id]))));
ALTER POLICY ai_suggestions_select_policy ON ai_suggestions USING (is_system_context() OR
  (SELECT can_read FROM document_access(workspace_id, ARRAY[ai_suggestions.document_id])));
ALTER POLICY ai_suggestions_insert_policy ON ai_suggestions WITH CHECK (is_system_context());
ALTER POLICY ai_suggestions_update_policy ON ai_suggestions USING (is_system_context() OR
  (SELECT can_edit FROM document_access(workspace_id, ARRAY[ai_suggestions.document_id])))
  WITH CHECK (is_system_context() OR (resolved_by = get_current_user_id() AND
    (SELECT can_edit FROM document_access(workspace_id, ARRAY[ai_suggestions.document_id]))));

-- A comment thread cannot cross document boundaries, including through a hidden parent.
CREATE FUNCTION public.guard_comment_parent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.comments p WHERE p.id = NEW.parent_id
      AND p.workspace_id = NEW.workspace_id AND p.document_id = NEW.document_id
  ) THEN
    RAISE EXCEPTION 'Invalid comment parent' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_comment_parent FROM PUBLIC;
CREATE TRIGGER guard_comment_parent BEFORE INSERT OR UPDATE OF parent_id ON comments
  FOR EACH ROW EXECUTE FUNCTION public.guard_comment_parent();

-- Prevent changing a relationship's identity to transfer data or privileges.
CREATE FUNCTION public.guard_relationship() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE col text;
BEGIN
  IF public.is_system_context() THEN RETURN NEW; END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF to_jsonb(OLD)->col IS DISTINCT FROM to_jsonb(NEW)->col THEN
      RAISE EXCEPTION 'Relationship change denied' USING ERRCODE = '42501';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_relationship FROM PUBLIC;
CREATE TRIGGER guard_membership BEFORE UPDATE ON workspace_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_relationship('workspace_id','user_id');
CREATE TRIGGER guard_permission BEFORE UPDATE ON document_permissions
  FOR EACH ROW EXECUTE FUNCTION public.guard_relationship('document_id','user_id');
CREATE TRIGGER guard_comment BEFORE UPDATE ON comments
  FOR EACH ROW EXECUTE FUNCTION public.guard_relationship('document_id','workspace_id','author_id','id');
CREATE TRIGGER guard_suggestion BEFORE UPDATE ON ai_suggestions
  FOR EACH ROW EXECUTE FUNCTION public.guard_relationship('document_id','workspace_id','id','content');
