-- 0286 · The dispatchers change the Trade and the Sub Category again
-- (Elise, 2026-12-30).
--
-- OM and Senior OM edit both; OM Under Probation only views them. The code
-- list (TRADE_EDIT_ROLES in shared tradeRules.ts) now names all three tiers,
-- so these rows decide: ticking Trade for OM Under Probation in Admin > Roles
-- or a per-person Adjust opens it, with no deploy.
--
-- Raising a work order still takes both (CREATE_FILLABLE_FIELD_KEYS). Roles
-- are not truncated by the seed, so there is no seed twin.

UPDATE role r
   SET permissions = COALESCE(r.permissions, '{}'::jsonb) || (
         SELECT jsonb_object_agg(f.path, COALESCE(r.permissions -> f.path, '{}'::jsonb)
                  || jsonb_build_object('edit', r.code <> 'om_probation'))
           FROM unnest(ARRAY[
             'work_orders/fields/overview/fields.Trade',
             'work_orders/fields/overview/fields.Sub Category'
           ]) AS f(path))
 WHERE r.code IN ('om_probation', 'om', 'senior_om');
