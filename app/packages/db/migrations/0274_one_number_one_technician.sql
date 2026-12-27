-- 0274 · One phone number is one technician (Elise, 2026-12-27).
--
-- vendor_phone (0057) let two technicians hold the same number; only the
-- screens warned, and some let it through. The database refuses it now.
--
-- live_tech says the number belongs to a technician who has not been removed.
-- A row cannot know that by itself (the kind and the removal are on vendor), so
-- two triggers keep it: one as the number is written, one as the vendor changes
-- kind, is removed or is brought back. A company (kind 'vendor') may share a
-- number with a technician or another company, as before.
--
-- If two technicians share a number when this runs, the index is refused and
-- nothing is applied: they are merged first (as 0263 did).

ALTER TABLE vendor_phone ADD COLUMN live_tech boolean NOT NULL DEFAULT false;

UPDATE vendor_phone p
   SET live_tech = true
  FROM vendor v
 WHERE v.id = p.vendor_id AND v.kind = 'tech' AND v.deleted_at IS NULL;

CREATE UNIQUE INDEX vendor_phone_one_technician ON vendor_phone (digits) WHERE live_tech;

CREATE FUNCTION vendor_phone_set_live_tech() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.live_tech := EXISTS (
    SELECT 1 FROM vendor v WHERE v.id = NEW.vendor_id AND v.kind = 'tech' AND v.deleted_at IS NULL
  );
  RETURN NEW;
END $$;

CREATE TRIGGER vendor_phone_live_tech
  BEFORE INSERT OR UPDATE ON vendor_phone
  FOR EACH ROW EXECUTE FUNCTION vendor_phone_set_live_tech();

CREATE FUNCTION vendor_follow_live_tech() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE vendor_phone SET live_tech = (NEW.kind = 'tech' AND NEW.deleted_at IS NULL)
   WHERE vendor_id = NEW.id;
  RETURN NULL;
END $$;

CREATE TRIGGER vendor_live_tech
  AFTER UPDATE OF kind, deleted_at ON vendor
  FOR EACH ROW
  WHEN (OLD.kind IS DISTINCT FROM NEW.kind OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION vendor_follow_live_tech();
