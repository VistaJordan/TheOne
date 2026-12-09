-- 0227 · BFI can be requested (Elise, 2026-12-09).
--
-- 0213 made BFI "Managers only" (request_hidden): the dispatchers did not see
-- it in the status menu and could not ask for it. Now they request it like any
-- other status, and a manager approves the request. Dispatcher Completed stays
-- Managers only (it moves by itself). REQUEST_HIDDEN_STATUS_NAMES in
-- packages/shared/src/workflow.ts no longer lists BFI, so the seed agrees.

UPDATE status SET request_hidden = false WHERE lower(name) = 'bfi';
