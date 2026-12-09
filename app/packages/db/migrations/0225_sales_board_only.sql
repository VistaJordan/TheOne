-- 0225 · Sales opens the Sales board, and only it (Elise, 2026-12-09)
--
-- 0206 gave every role the Main Dashboard and nothing else, which took the
-- Sales board away from the Sales role; and the role sees no work-order
-- field, so every card that names one (Received on, Client, Status, …)
-- answered "not available" (widgetFieldsVisible). Elise: "only the Sales
-- board for them".
--
-- So the role opens the Sales board, not the Main Dashboard, and may SEE the
-- three fields that board reads (SALES_WIDGETS: date_received, client,
-- status_group). Seeing a field does not open the Work Orders page or any
-- work order: that is `work_orders` view, which the role still does not have.
-- Which rows the cards count is still the role's "Which work orders" scope.
-- Admin › Roles (and Adjust per person) can change any of it afterwards.

UPDATE role
   SET permissions = permissions || jsonb_build_object(
         'dashboard/boards/sales',                     jsonb_build_object('view', true),
         'dashboard/boards/main',                      jsonb_build_object('view', false),
         'work_orders/fields/header/date_received',    jsonb_build_object('view', true),
         'work_orders/fields/header/client',           jsonb_build_object('view', true),
         'work_orders/fields/header/status_group',     jsonb_build_object('view', true)
       )
 WHERE code = 'sales';
