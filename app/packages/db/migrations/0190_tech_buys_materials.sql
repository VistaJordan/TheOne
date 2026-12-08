-- 0190 · Elise, 2026-12-02. "Technician buys the materials": a checkbox on
-- the work order's Parts tab (key `Tech Buys Materials`, TECH_BUYS_PARTS_KEY in
-- packages/shared/src/statusGates.ts; Overview section for permissions, beside
-- Parts Required). Ticked, Waiting for Parts may be entered with no parts
-- request (the technician is buying them); Please Order Parts still needs the
-- request. Not client-safe. seed.ts declares the same row — KEEP IN STEP.
INSERT INTO field_def (container_id, key, label, type, position, client_safe)
SELECT c.id,
       'Tech Buys Materials',
       'Technician buys the materials',
       'checkbox',
       (SELECT COALESCE(max(position), 0) + 1 FROM field_def WHERE container_id = c.id),
       false
  FROM container c
 WHERE c.kind = 'space'
ON CONFLICT (container_id, key) DO NOTHING;
