-- 0245 · What a client's quotes are taxed on (Elise, 2026-12-16).
--
-- Clients › Edit has a box, "Tax material and equipment only". Ticked, the
-- quote's sales tax % is charged on its Material lines only (equipment is
-- entered as Material); not ticked, on every line, as until now.
--
-- 1. client.tax_materials_only, ticked for 7-Eleven alone.
-- 2. quote.tax_basis: the rule a quote is held to. NULL = it follows its
--    client's box. Send to client writes it, so a quote the client has seen
--    never changes its tax, whatever round or correction comes after.
-- 3. Every quote already on file is held to the old rule, every line (Elise,
--    2026-12-16: "make the change live for new quotes"; she names later which
--    older ones follow the box: those get tax_basis = NULL). Only quotes
--    created from now on follow their client's box.
-- The seed truncates neither client nor needs a twin: both columns default.

ALTER TABLE client ADD COLUMN tax_materials_only boolean NOT NULL DEFAULT false;

-- The default fills every quote on file without an UPDATE (quote_touch would
-- stamp them all as just changed); dropped at once, so a new quote starts NULL.
ALTER TABLE quote ADD COLUMN tax_basis text DEFAULT 'all'
  CONSTRAINT quote_tax_basis_check CHECK (tax_basis IN ('all', 'material'));

ALTER TABLE quote ALTER COLUMN tax_basis DROP DEFAULT;

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Client merge', 'service', 'CM'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Client merge');

WITH ticked AS (
  UPDATE client SET tax_materials_only = true
   WHERE deleted_at IS NULL
     AND regexp_replace(lower(name), '[^a-z0-9]', '', 'g') IN ('711', '7eleven')
  RETURNING id, name
)
INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Client merge' LIMIT 1),
       'client', id::text, 'client_updated', NULL,
       jsonb_build_object('name', name, 'tax_materials_only', false),
       jsonb_build_object('name', name, 'tax_materials_only', true, 'via', 'migration')
  FROM ticked;

DO $$
DECLARE c int; held int;
BEGIN
  SELECT count(*) INTO c FROM client WHERE tax_materials_only;
  SELECT count(*) INTO held FROM quote WHERE tax_basis = 'all';
  RAISE NOTICE '0245: % client(s) ticked; % quote(s) on file keep the tax on every line', c, held;
END $$;
