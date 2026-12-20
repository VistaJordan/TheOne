-- 0250 · Ops Completed is Managers only (Elise, 2026-12-20).
--
-- Done / BFI → Dispatcher Completed → Ops Completed move by themselves
-- (services/opsAuto.ts), so the dispatchers are no longer offered Ops Completed
-- in the status menu and cannot request it (Dispatcher Completed has been
-- Managers only since 0213). A manager may still pick either.
-- REQUEST_HIDDEN_STATUS_NAMES in packages/shared/src/workflow.ts lists
-- 'ops completed' too, so the seed agrees.

UPDATE status SET request_hidden = true WHERE lower(name) IN ('ops completed', 'dispatcher completed');
