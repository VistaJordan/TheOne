-- 0200 · more than one technician on a visit (Elise, 2026-12-03).
--
-- The first technician stays where they are (tech_name / tech_phone, mirrored
-- to the Tech Name field); the others are a list of {name, phone, vendor_id}.
ALTER TABLE wo_visit ADD COLUMN extra_techs jsonb NOT NULL DEFAULT '[]'::jsonb;
