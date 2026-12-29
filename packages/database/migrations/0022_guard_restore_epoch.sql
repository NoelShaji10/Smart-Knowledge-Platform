-- Preserve 0017's access and transition checks. Only trusted publication
-- can advance the epoch introduced by 0020.
CREATE FUNCTION public.guard_restore_epoch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF public.is_system_context() IS NOT TRUE AND
     NEW.restore_epoch IS DISTINCT FROM
       (CASE WHEN TG_OP = 'INSERT' THEN 0 ELSE OLD.restore_epoch END) THEN
    RAISE EXCEPTION 'Restore epoch change denied' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.guard_restore_epoch() FROM PUBLIC, knowledge_app;
CREATE TRIGGER guard_restore_epoch BEFORE INSERT OR UPDATE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.guard_restore_epoch();
