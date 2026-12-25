-- 0263 · Six duplicate technicians merged, six test records removed (Elise, 2026-12-25).
--
-- The Yoda file (0179) held six phone numbers twice, so each had two technician
-- records. Kept <- merged, by Yoda id:
--
--   (256) 442-8056  Dallas Plumbing services    2739 <- 2740
--   (570) 974-4132  Strong arms moving llc      2914 <- 2915
--   (618) 635-2104  Total mechanical service    8006 <- 8007
--   (419) 967-2984  Dennis Georgiev             55   <- 54
--   (785) 845-7356  Michael baum                80   <- 65
--   (843) 906-4265  Aaron Spidey                38   <- 37 ("X")
--
-- A pair is merged only when both records are live and both still answer on that
-- number (a NOTICE says how many were). Everything hung on the merged record
-- (payments, visits, hires, dispatchers, notes, documents) moves to the kept
-- one; a row the kept record already has (the same phone, the same dispatcher)
-- stays behind on the merged one. The merged record is then removed the way
-- Vendors › Remove does it: deleted_at, nothing is erased.
--
-- The test records are matched by id AND name, and removed the same way:
-- payments that name one keep it. "pet" stays (Elise).

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'Vendor merge', 'service', 'VM'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'Vendor merge');

CREATE TEMP TABLE vm_actor ON COMMIT DROP AS
SELECT id FROM principal WHERE kind = 'service' AND display_name = 'Vendor merge' LIMIT 1;

CREATE TEMP TABLE vm_pair ON COMMIT DROP AS
SELECT k.id AS keep_id, k.name AS keep_name, d.id AS drop_id, d.name AS drop_name, p.digits
  FROM (VALUES ('2739', '2740', '12564428056'),
               ('2914', '2915', '15709744132'),
               ('8006', '8007', '16186352104'),
               ('55',   '54',   '14199672984'),
               ('80',   '65',   '17858457356'),
               ('38',   '37',   '18439064265')) AS p(keep_yid, drop_yid, digits)
  JOIN vendor k ON k.yoda_tech_id = p.keep_yid AND k.deleted_at IS NULL
  JOIN vendor d ON d.yoda_tech_id = p.drop_yid AND d.deleted_at IS NULL
 WHERE EXISTS (SELECT 1 FROM vendor_phone x WHERE x.vendor_id = k.id AND x.digits = p.digits)
   AND EXISTS (SELECT 1 FROM vendor_phone x WHERE x.vendor_id = d.id AND x.digits = p.digits);

CREATE TEMP TABLE vm_test ON COMMIT DROP AS
SELECT v.id, v.name
  FROM (VALUES ('5a67db88-0bf2-4ef1-a4d8-95bc492a9322'::uuid, 'sadsad'),
               ('b27cd04b-6715-4b09-a829-cc99285b4c13'::uuid, 'test10'),
               ('6b523a95-d5e4-4b6c-b22d-d7efa5c8e086'::uuid, 'kuytfvytvb7ty'),
               ('e28f1b0b-e420-4fdf-b966-5d7004a2f0d9'::uuid, 'abdulla'),
               ('6db258bd-284a-4cc0-b82e-0102d6fc9b72'::uuid, 'georges123'),
               ('1471c371-3981-43e8-a667-581ad87d95b5'::uuid, 'DEVTESTINGDONOTPROCESS')) AS t(id, name)
  JOIN vendor v ON v.id = t.id AND btrim(v.name) = t.name AND v.deleted_at IS NULL;

DO $$
DECLARE n int; m int;
BEGIN
  SELECT count(*) INTO n FROM vm_pair;
  SELECT count(*) INTO m FROM vm_test;
  RAISE NOTICE '0263: % of 6 duplicate pairs and % of 6 test records found', n, m;
END $$;

-- Every column that points at a vendor, read off the catalogue so none is
-- missed, one row at a time: a row the kept record already has is left behind.
DO $$
DECLARE fk record; pr record; r record;
BEGIN
  FOR fk IN
    SELECT c.conrelid::regclass::text AS tbl, quote_ident(a.attname) AS col
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f' AND c.confrelid = 'vendor'::regclass AND cardinality(c.conkey) = 1
       AND c.conrelid <> 'vendor'::regclass
  LOOP
    FOR pr IN SELECT * FROM vm_pair LOOP
      FOR r IN EXECUTE format('SELECT ctid AS row_at FROM %s WHERE %s = $1', fk.tbl, fk.col) USING pr.drop_id LOOP
        BEGIN
          EXECUTE format('UPDATE %s SET %s = $1 WHERE ctid = $2', fk.tbl, fk.col) USING pr.keep_id, r.row_at;
        EXCEPTION WHEN unique_violation THEN
          NULL;
        END;
      END LOOP;
    END LOOP;
  END LOOP;
END $$;

-- The second and third technicians of a visit are a list, not a column (0200).
UPDATE wo_visit w
   SET extra_techs = (SELECT jsonb_agg(CASE WHEN p.keep_id IS NULL THEN e.x
                                            ELSE jsonb_set(e.x, '{vendor_id}', to_jsonb(p.keep_id::text)) END ORDER BY e.n)
                        FROM jsonb_array_elements(w.extra_techs) WITH ORDINALITY AS e(x, n)
                        LEFT JOIN vm_pair p ON p.drop_id::text = e.x ->> 'vendor_id')
 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(w.extra_techs) e(x)
                 JOIN vm_pair p ON p.drop_id::text = e.x ->> 'vendor_id');

-- The kept record takes what it lacked, the latest payment, and the job count.
-- A blacklisted twin blacklists the kept record.
UPDATE vendor k
   SET last_payment_method = CASE WHEN d.last_payment_at > COALESCE(k.last_payment_at, '-infinity')
                                  THEN COALESCE(d.last_payment_method, k.last_payment_method)
                                  ELSE COALESCE(k.last_payment_method, d.last_payment_method) END,
       last_payment_at     = GREATEST(k.last_payment_at, d.last_payment_at),
       work_orders_count   = k.work_orders_count + d.work_orders_count,
       email               = COALESCE(k.email, d.email),
       city                = COALESCE(k.city, d.city),
       state               = COALESCE(k.state, d.state),
       primary_trade       = COALESCE(k.primary_trade, d.primary_trade),
       owner_id            = COALESCE(k.owner_id, d.owner_id),
       notes               = COALESCE(k.notes, d.notes),
       w9_received         = CASE WHEN 'YES' IN (k.w9_received, d.w9_received) THEN 'YES' ELSE k.w9_received END,
       blacklisted_at      = CASE WHEN k.blacklisted THEN k.blacklisted_at ELSE d.blacklisted_at END,
       blacklisted_by      = CASE WHEN k.blacklisted THEN k.blacklisted_by ELSE d.blacklisted_by END,
       blacklist_reason    = CASE WHEN k.blacklisted THEN k.blacklist_reason ELSE d.blacklist_reason END,
       blacklisted         = k.blacklisted OR d.blacklisted
  FROM vm_pair p JOIN vendor d ON d.id = p.drop_id
 WHERE k.id = p.keep_id;

-- ── Removed, as Vendors › Remove does ───────────────────────────────────────

CREATE TEMP TABLE vm_gone ON COMMIT DROP AS
SELECT drop_id AS id FROM vm_pair UNION SELECT id FROM vm_test;

UPDATE vendor SET deleted_at = now() WHERE id IN (SELECT id FROM vm_gone);
UPDATE vendor SET flagged_duplicate = false, duplicate_of = NULL WHERE duplicate_of IN (SELECT id FROM vm_gone);
UPDATE vendor_task SET status = 'DONE', outcome = 'auto', completed_at = now()
 WHERE vendor_id IN (SELECT id FROM vm_gone) AND status = 'OPEN';

INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM vm_actor), 'vendor', p.drop_id::text, 'vendor_merged', NULL,
       jsonb_build_object('name', p.drop_name),
       jsonb_build_object('merged_into', p.keep_name, 'merged_into_id', p.keep_id, 'via', 'migration')
  FROM vm_pair p
UNION ALL
SELECT (SELECT id FROM vm_actor), 'vendor', p.keep_id::text, 'vendor_merged', NULL,
       jsonb_build_object('name', p.keep_name),
       jsonb_build_object('merged_from', p.drop_name, 'merged_from_id', p.drop_id, 'via', 'migration')
  FROM vm_pair p
UNION ALL
SELECT (SELECT id FROM vm_actor), 'vendor', t.id::text, 'vendor_deleted', NULL,
       jsonb_build_object('name', t.name),
       jsonb_build_object('reason', 'Test record', 'via', 'migration')
  FROM vm_test t;
