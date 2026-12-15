-- 0240 · AR edits Invoices Not Paid Comment too (Elise, 2026-12-15).
--
-- Role `ar` only views work orders, so the field is also one of
-- VIEW_LEVEL_FIELD_KEYS (shared managerFlags.ts): a save of only this field
-- needs `work_orders` view, and the field's own grant decides who writes it.
-- Role is not truncated by the seed, so no seed twin.
UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
                     || jsonb_build_object(
                          'work_orders/fields/ar/fields.Invoices Not Paid Comment',
                          COALESCE(permissions -> 'work_orders/fields/ar/fields.Invoices Not Paid Comment', '{}'::jsonb)
                            || '{"view": true, "edit": true}'::jsonb)
 WHERE code = 'ar';
