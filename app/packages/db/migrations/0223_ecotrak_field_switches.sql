-- 0223 · Ecotrak → OBI, a switch per field (Elise, 2026-12-09).
--
-- Admin › Integrations › Ecotrak lists every field the sync writes
-- (ECOTRAK_FIELDS in packages/shared/src/ecotrakFieldSwitches.ts) with its own
-- on / off switch. A row here is a switch someone flipped; no row = the field's
-- default (every field on, OBI's Status off — the 2026-12-02 rule). Read by the
-- ingest before it writes; off = the field is left as it stands.
--
-- Configuration: no FK (updated_by is a plain uuid), not truncated by the seed,
-- so no seed twin.

CREATE TABLE IF NOT EXISTS ecotrak_field_setting (
  key        text PRIMARY KEY,
  enabled    boolean NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
