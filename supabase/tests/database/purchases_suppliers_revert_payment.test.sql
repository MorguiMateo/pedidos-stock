begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

insert into auth.users(id, email) values
  ('e1000000-0000-4000-8000-000000000001', 'purchases-admin@invalid.test'),
  ('e1000000-0000-4000-8000-000000000002', 'purchases-mendieta@invalid.test'),
  ('e1000000-0000-4000-8000-000000000003', 'purchases-salta@invalid.test');
insert into public.app_members(id, role, location_id, display_name) values
  ('e1000000-0000-4000-8000-000000000001', 'admin', null, 'Purchases admin'),
  ('e1000000-0000-4000-8000-000000000002', 'responsable', 'mendieta', 'Responsable Mendieta'),
  ('e1000000-0000-4000-8000-000000000003', 'responsable', 'salta', 'Responsable Salta');

set local request.jwt.claim.sub = 'e1000000-0000-4000-8000-000000000001';

create temporary table p_fixture(key text primary key, id uuid);
create function pg_temp.cmd(op text, p jsonb, v integer default null) returns uuid language sql as $$
  select (app_command(gen_random_uuid(), op, p, v)->>'id')::uuid
$$;
create function pg_temp.id(k text) returns uuid language sql as $$
  select id from p_fixture where key = k
$$;
create function pg_temp.wed(weeks integer default 0) returns date language sql as $$
  select current_date + 1 + ((3 - extract(dow from current_date + 1)::int + 7) % 7) + 7 * weeks
$$;

-- =============================================================================
-- 1. Suppliers agenda: CRUD, CUIT normalization, duplicates and version checks
-- =============================================================================
insert into p_fixture values (
  'sup_a',
  pg_temp.cmd('save_supplier', '{"name":"  Frigorifico Andes  ","cuit":"30712345678","default_iva_rate":"10.5","notes":"Carnes"}')
);
select is((select name from public.suppliers where id = pg_temp.id('sup_a')), 'Frigorifico Andes', 'supplier name is trimmed');
select is((select cuit from public.suppliers where id = pg_temp.id('sup_a')), '30-71234567-8', 'supplier CUIT is normalized to XX-XXXXXXXX-X');
select is((select default_iva_rate from public.suppliers where id = pg_temp.id('sup_a')), 10.50::numeric, 'supplier default_iva_rate persists');

-- Invalid CUIT, duplicate name, duplicate CUIT
select throws_like(
  $$select pg_temp.cmd('save_supplier', '{"name":"Bad CUIT","cuit":"12345"}')$$,
  'VALIDATION_ERROR:%11 dígitos%',
  'invalid CUIT length is rejected'
);
select throws_like(
  $$select pg_temp.cmd('save_supplier', '{"name":"frigorifico andes","cuit":""}')$$,
  'VALIDATION_ERROR:%nombre%',
  'duplicate supplier name (case-insensitive) is rejected'
);
select throws_like(
  $$select pg_temp.cmd('save_supplier', '{"name":"Otro Proveedor","cuit":"30-71234567-8"}')$$,
  'VALIDATION_ERROR:%CUIT%',
  'duplicate supplier CUIT is rejected'
);

-- Update supplier with optimistic locking
select throws_like(
  $$select pg_temp.cmd('save_supplier', jsonb_build_object('id', pg_temp.id('sup_a'), 'name', 'Frigorifico Andes SA'), 99)$$,
  'VERSION_CONFLICT:%',
  'stale version on save_supplier is rejected'
);
do $$begin
  perform pg_temp.cmd('save_supplier', jsonb_build_object('id', pg_temp.id('sup_a'), 'name', 'Frigorifico Andes SA', 'cuit', '30-71234567-8', 'default_iva_rate', '21', 'active', true), 1);
end$$;
select is((select name from public.suppliers where id = pg_temp.id('sup_a')), 'Frigorifico Andes SA', 'supplier update persists');
select is((select version from public.suppliers where id = pg_temp.id('sup_a')), 2, 'supplier version increments on update');

-- Supplier without CUIT can be enriched when saving an invoice referencing supplier_id
insert into p_fixture values (
  'sup_nocuit',
  pg_temp.cmd('save_supplier', '{"name":"Verduleria Central","cuit":""}')
);
select is((select default_iva_rate from public.suppliers where id = pg_temp.id('sup_nocuit')), 21.00::numeric, 'supplier default_iva_rate defaults to 21.00');

-- =============================================================================
-- 2. Purchase invoices: existing/inline supplier, IVA math, receipt photo & soft-delete
-- =============================================================================
insert into p_fixture values (
  'inv_existing',
  pg_temp.cmd('save_purchase_invoice', jsonb_build_object(
    'supplier_id', pg_temp.id('sup_nocuit'),
    'supplier_cuit', '20334455667',
    'purchase_date', '2026-11-15',
    'invoice_number', 'A-0001-00000123',
    'payment_method', 'transferencia',
    'total_amount', '1210.00',
    'iva_rate', '21',
    'iva_amount', '210.00',
    'receipt_photo_data_url', 'data:image/jpeg;base64,/9j/AA==',
    'notes', 'Compra semanal'
  ))
);
select is((select cuit from public.suppliers where id = pg_temp.id('sup_nocuit')), '20-33445566-7', 'saving invoice fills empty CUIT on referenced supplier');
select is((select net_amount from public.purchase_invoices where id = pg_temp.id('inv_existing')), 1000.00::numeric, 'net_amount is computed as total_amount - iva_amount');
select is((select supplier_cuit from public.purchase_invoices where id = pg_temp.id('inv_existing')), '20-33445566-7', 'invoice snapshots normalized supplier CUIT');

-- Snapshot hides raw base64 photo, exposes has_receipt_photo and feature flags
select is(
  (select x ? 'receipt_photo_data_url' from jsonb_array_elements(app_snapshot()->'purchase_invoices') x where x->>'id' = pg_temp.id('inv_existing')::text),
  false,
  'app_snapshot omits receipt_photo_data_url from purchase_invoices'
);
select is(
  (select (x->>'has_receipt_photo')::boolean from jsonb_array_elements(app_snapshot()->'purchase_invoices') x where x->>'id' = pg_temp.id('inv_existing')::text),
  true,
  'app_snapshot exposes has_receipt_photo = true'
);
select is(
  (select (app_snapshot()->'features'->>'purchases_invoices')::boolean),
  true,
  'app_snapshot exposes purchases_invoices feature flag'
);
select is(
  (select (app_snapshot()->'features'->>'revert_order_payment')::boolean),
  true,
  'app_snapshot exposes revert_order_payment feature flag'
);
select is(
  public.app_purchase_invoice_photo(pg_temp.id('inv_existing')),
  'data:image/jpeg;base64,/9j/AA==',
  'app_purchase_invoice_photo returns receipt photo to admin'
);
select is(
  (select request_data->>'receipt_photo_data_url' from public.audit_events where operation = 'save_purchase_invoice' and entity_id = pg_temp.id('inv_existing')::text order by occurred_at desc limit 1),
  '[photo omitted]',
  'audit_events redacts base64 receipt photo payload'
);

-- Export includes suppliers and purchase_invoices with stringified decimals and full receipt photo
select is(
  (select x->>'default_iva_rate' from jsonb_array_elements(app_export()->'raw_tables'->'suppliers') x where x->>'id' = pg_temp.id('sup_a')::text),
  '21.00',
  'app_export stringifies supplier default_iva_rate'
);
select is(
  (select x->>'total_amount' from jsonb_array_elements(app_export()->'raw_tables'->'purchase_invoices') x where x->>'id' = pg_temp.id('inv_existing')::text),
  '1210.00',
  'app_export stringifies purchase_invoice total_amount'
);
select is(
  (select x->>'receipt_photo_data_url' from jsonb_array_elements(app_export()->'raw_tables'->'purchase_invoices') x where x->>'id' = pg_temp.id('inv_existing')::text),
  'data:image/jpeg;base64,/9j/AA==',
  'app_export preserves receipt_photo_data_url for backup/restore'
);

-- Editing invoice without receipt_photo_data_url preserves existing photo; clear_receipt_photo removes it
do $$begin
  perform pg_temp.cmd('save_purchase_invoice', jsonb_build_object(
    'id', pg_temp.id('inv_existing'),
    'supplier_id', pg_temp.id('sup_nocuit'),
    'purchase_date', '2026-11-16',
    'total_amount', '1210.00',
    'iva_rate', '21',
    'iva_amount', '210.00',
    'net_amount', '1000.00',
    'notes', 'Actualizada sin foto'
  ), 1);
end$$;
select is(
  public.app_purchase_invoice_photo(pg_temp.id('inv_existing')),
  'data:image/jpeg;base64,/9j/AA==',
  'editing invoice without photo field preserves existing receipt photo'
);

do $$begin
  perform pg_temp.cmd('save_purchase_invoice', jsonb_build_object(
    'id', pg_temp.id('inv_existing'),
    'supplier_id', pg_temp.id('sup_nocuit'),
    'purchase_date', '2026-11-16',
    'total_amount', '1210.00',
    'iva_rate', '21',
    'iva_amount', '210.00',
    'clear_receipt_photo', true
  ), 2);
end$$;
select is(
  public.app_purchase_invoice_photo(pg_temp.id('inv_existing')),
  null,
  'clear_receipt_photo = true removes receipt photo'
);

-- Inline supplier auto-creation and reuse
insert into p_fixture values (
  'inv_inline_1',
  pg_temp.cmd('save_purchase_invoice', '{
    "supplier_name": "Distribuidora Nueva",
    "supplier_cuit": "27-98765432-1",
    "purchase_date": "2026-11-20",
    "payment_method": "efectivo",
    "total_amount": "500.00",
    "iva_rate": "0",
    "iva_amount": "0.00"
  }')
);
select is(
  (select count(*) from public.suppliers where lower(name) = 'distribuidora nueva'),
  1::bigint,
  'inline supplier is auto-created in public.suppliers'
);
insert into p_fixture values (
  'inv_inline_2',
  pg_temp.cmd('save_purchase_invoice', '{
    "supplier_name": "distribuidora nueva",
    "purchase_date": "2026-11-21",
    "payment_method": "efectivo",
    "total_amount": "250.00",
    "iva_amount": "0.00"
  }')
);
select is(
  (select supplier_id from public.purchase_invoices where id = pg_temp.id('inv_inline_2')),
  (select supplier_id from public.purchase_invoices where id = pg_temp.id('inv_inline_1')),
  'second inline invoice reuses existing supplier by name'
);

-- Validation checks on purchase_invoices
select throws_like(
  $$select pg_temp.cmd('save_purchase_invoice', jsonb_build_object(
    'supplier_id', pg_temp.id('sup_a'),
    'purchase_date', '2026-11-20',
    'total_amount', '1000.00',
    'iva_amount', '210.00',
    'net_amount', '700.00'
  ))$$,
  'VALIDATION_ERROR:%neto más IVA%',
  'mismatched net_amount + iva_amount vs total_amount is rejected'
);
select throws_like(
  $$select pg_temp.cmd('save_purchase_invoice', jsonb_build_object(
    'supplier_id', pg_temp.id('sup_a'),
    'purchase_date', '2026-11-20',
    'total_amount', '100.00',
    'iva_amount', '150.00'
  ))$$,
  'VALIDATION_ERROR:%IVA%',
  'iva_amount exceeding total_amount is rejected'
);
select throws_like(
  $$select pg_temp.cmd('save_purchase_invoice', jsonb_build_object(
    'supplier_id', pg_temp.id('sup_a'),
    'purchase_date', '2026-11-20',
    'total_amount', '100.00',
    'iva_amount', '0',
    'receipt_photo_data_url', 'data:image/png;base64,iVBORw0KGgo='
  ))$$,
  'VALIDATION_ERROR:%JPEG%',
  'non-JPEG receipt photo is rejected'
);

-- Soft delete purchase invoice
select throws_like(
  $$select pg_temp.cmd('delete_purchase_invoice', jsonb_build_object('id', pg_temp.id('inv_inline_2')), 99)$$,
  'VERSION_CONFLICT:%',
  'delete_purchase_invoice checks expected_version'
);
do $$begin
  perform pg_temp.cmd('delete_purchase_invoice', jsonb_build_object('id', pg_temp.id('inv_inline_2')), 1);
end$$;
select isnt((select deleted_at from public.purchase_invoices where id = pg_temp.id('inv_inline_2')), null, 'soft delete stamps deleted_at');
select is(
  (select count(*) from jsonb_array_elements(app_snapshot()->'purchase_invoices') x where x->>'id' = pg_temp.id('inv_inline_2')::text),
  0::bigint,
  'soft-deleted invoice is excluded from app_snapshot'
);
select throws_like(
  $$select pg_temp.cmd('delete_purchase_invoice', jsonb_build_object('id', pg_temp.id('inv_inline_2')), 2)$$,
  'INVALID_TRANSITION:%eliminada%',
  'cannot delete an already deleted invoice'
);

-- =============================================================================
-- 3. Responsable access boundaries for suppliers & purchase_invoices
-- =============================================================================
set local request.jwt.claim.sub = 'e1000000-0000-4000-8000-000000000002';
select is(app_snapshot()->'suppliers', '[]'::jsonb, 'responsable sees empty suppliers in snapshot');
select is(app_snapshot()->'purchase_invoices', '[]'::jsonb, 'responsable sees empty purchase_invoices in snapshot');
select throws_like(
  $$select pg_temp.cmd('save_supplier', '{"name":"Forbidden Supplier"}')$$,
  'FORBIDDEN:%',
  'responsable cannot save_supplier'
);
select throws_like(
  $$select pg_temp.cmd('save_purchase_invoice', jsonb_build_object('supplier_name','X','purchase_date','2026-11-20','total_amount','100','iva_amount','0'))$$,
  'FORBIDDEN:%',
  'responsable cannot save_purchase_invoice'
);
select throws_like(
  $$select pg_temp.cmd('delete_purchase_invoice', jsonb_build_object('id', pg_temp.id('inv_existing')), 3)$$,
  'FORBIDDEN:%',
  'responsable cannot delete_purchase_invoice'
);
select throws_like(
  $$select public.app_purchase_invoice_photo(pg_temp.id('inv_existing'))$$,
  'FORBIDDEN:%',
  'responsable cannot call app_purchase_invoice_photo'
);

-- =============================================================================
-- 4. revert_order_payment: admin, responsable, edge cases & location scoping
-- =============================================================================
set local request.jwt.claim.sub = 'e1000000-0000-4000-8000-000000000001';
insert into p_fixture values
  ('food', pg_temp.cmd('save_item', '{"kind":"product","name":"Barf Test","unit":"unidad","price":"150","minimum":"0","active":true}')),
  ('client', pg_temp.cmd('save_client', '{"name":"Cliente Pagos"}'));
do $$begin
  perform pg_temp.cmd('adjust_stock', jsonb_build_object('item_id', pg_temp.id('food'), 'location_id', 'mendieta', 'quantity', '30', 'reason', 'Stock inicial'));
  perform pg_temp.cmd('adjust_stock', jsonb_build_object('item_id', pg_temp.id('food'), 'location_id', 'salta', 'quantity', '30', 'reason', 'Stock inicial'));
end$$;

-- 4a) Admin reverts efectivo paid order
insert into p_fixture values (
  'ord_cash',
  pg_temp.cmd('save_order', jsonb_build_object(
    'client_id', pg_temp.id('client'),
    'pickup_date', pg_temp.wed(0),
    'location_id', 'mendieta',
    'payment_method', 'efectivo',
    'payment_status', 'pagado',
    'lines', jsonb_build_array(jsonb_build_object('product_id', pg_temp.id('food'), 'quantity', '2'))
  ))
);
select is((select coalesce(sum(amount), 0) from public.financial_movements where order_id = pg_temp.id('ord_cash')), 300.00::numeric, 'cash order starts paid');
select isnt((select payment_confirmed_at from public.orders where id = pg_temp.id('ord_cash')), null, 'payment_confirmed_at is set when paid');
select throws_like(
  $$select pg_temp.cmd('revert_order_payment', jsonb_build_object('id', pg_temp.id('ord_cash'), 'reason', 'Error'), 99)$$,
  'VERSION_CONFLICT:%',
  'revert_order_payment rejects stale version'
);
do $$begin
  perform pg_temp.cmd('revert_order_payment', jsonb_build_object('id', pg_temp.id('ord_cash'), 'reason', 'Se cobró por error'), 1);
end$$;
select is((select coalesce(sum(amount), 0) from public.financial_movements where order_id = pg_temp.id('ord_cash')), 0.00::numeric, 'net financial movements drops to 0 after revert_order_payment');
select is((select payment_confirmed_at from public.orders where id = pg_temp.id('ord_cash')), null, 'payment_confirmed_at is cleared after revert_order_payment');
select is((select payment_confirmed_by from public.orders where id = pg_temp.id('ord_cash')), null, 'payment_confirmed_by is cleared after revert_order_payment');
select is((select version from public.orders where id = pg_temp.id('ord_cash')), 2, 'order version increments after revert_order_payment');
select throws_like(
  $$select pg_temp.cmd('revert_order_payment', jsonb_build_object('id', pg_temp.id('ord_cash')), 2)$$,
  'INVALID_TRANSITION:%no tiene pagos vigentes%',
  'cannot revert payment on an unpaid order'
);

-- Re-pay, deliver, revert payment, then cancel via revert_delivery
do $$begin
  perform pg_temp.cmd('deliver_order', jsonb_build_object('id', pg_temp.id('ord_cash'), 'payment_status', 'pagado'), 2);
end$$;
select is((select coalesce(sum(amount), 0) from public.financial_movements where order_id = pg_temp.id('ord_cash')), 300.00::numeric, 'order can be paid again after payment reversal');
do $$begin
  perform pg_temp.cmd('revert_order_payment', jsonb_build_object('id', pg_temp.id('ord_cash')), 3);
  perform pg_temp.cmd('revert_delivery', jsonb_build_object('id', pg_temp.id('ord_cash'), 'target', 'cancelado'), 4);
end$$;
select is((select status from public.orders where id = pg_temp.id('ord_cash')), 'cancelado', 'reverting payment unblocks cancelling a delivered order');

-- 4b) Cannot revert gratis, cancelled, or returned orders
insert into p_fixture values (
  'ord_gratis',
  pg_temp.cmd('save_order', jsonb_build_object(
    'client_id', pg_temp.id('client'),
    'pickup_date', pg_temp.wed(0),
    'location_id', 'mendieta',
    'payment_method', 'gratis',
    'lines', jsonb_build_array(jsonb_build_object('product_id', pg_temp.id('food'), 'quantity', '1'))
  ))
);
select throws_like(
  $$select pg_temp.cmd('revert_order_payment', jsonb_build_object('id', pg_temp.id('ord_gratis')), 1)$$,
  'INVALID_TRANSITION:%gratis%',
  'cannot revert payment on a gratis order'
);

select throws_like(
  $$select pg_temp.cmd('revert_order_payment', jsonb_build_object('id', pg_temp.id('ord_cash')), (select version from public.orders where id = pg_temp.id('ord_cash')))$$,
  'INVALID_TRANSITION:%cancelado o devuelto%',
  'cannot revert payment on a cancelled order'
);

insert into p_fixture values (
  'ord_returned',
  pg_temp.cmd('save_order', jsonb_build_object(
    'client_id', pg_temp.id('client'),
    'pickup_date', pg_temp.wed(0),
    'location_id', 'mendieta',
    'payment_method', 'efectivo',
    'payment_status', 'pagado',
    'lines', jsonb_build_array(jsonb_build_object('product_id', pg_temp.id('food'), 'quantity', '1'))
  ))
);
do $$begin
  perform pg_temp.cmd('deliver_order', jsonb_build_object('id', pg_temp.id('ord_returned'), 'payment_status', 'pagado'), 1);
  perform pg_temp.cmd('return_order', jsonb_build_object('id', pg_temp.id('ord_returned'), 'reason', 'Producto dañado', 'restock', false, 'refund_amount', '0'), 2);
end$$;
select throws_like(
  $$select pg_temp.cmd('revert_order_payment', jsonb_build_object('id', pg_temp.id('ord_returned')), 3)$$,
  'INVALID_TRANSITION:%cancelado o devuelto%',
  'cannot revert payment on a returned order'
);

-- 4c) Responsable reverts transferencia paid order at their own location, blocked at another location
insert into p_fixture values (
  'ord_mendieta_trf',
  pg_temp.cmd('save_order', jsonb_build_object(
    'client_id', pg_temp.id('client'),
    'pickup_date', pg_temp.wed(0),
    'location_id', 'mendieta',
    'payment_method', 'transferencia',
    'transfer_name', 'Juan Perez',
    'payment_status', 'pagado',
    'lines', jsonb_build_array(jsonb_build_object('product_id', pg_temp.id('food'), 'quantity', '2'))
  ))
),
(
  'ord_salta_trf',
  pg_temp.cmd('save_order', jsonb_build_object(
    'client_id', pg_temp.id('client'),
    'pickup_date', pg_temp.wed(0),
    'location_id', 'salta',
    'payment_method', 'transferencia',
    'transfer_name', 'Maria Lopez',
    'payment_status', 'pagado',
    'lines', jsonb_build_array(jsonb_build_object('product_id', pg_temp.id('food'), 'quantity', '2'))
  ))
);

set local request.jwt.claim.sub = 'e1000000-0000-4000-8000-000000000002';
do $$begin
  perform pg_temp.cmd('revert_order_payment', jsonb_build_object('id', pg_temp.id('ord_mendieta_trf'), 'reason', 'Transferencia rechazada'), 1);
end$$;
select is((select coalesce(sum(amount), 0) from public.financial_movements where order_id = pg_temp.id('ord_mendieta_trf')), 0.00::numeric, 'responsable reverts transfer payment on own location order');
select is((select payment_confirmed_at from public.orders where id = pg_temp.id('ord_mendieta_trf')), null, 'responsable payment reversal clears payment_confirmed_at');
select is((select transfer_name from public.financial_movements where order_id = pg_temp.id('ord_mendieta_trf') and kind = 'reversal' limit 1), 'Juan Perez', 'reversal preserves transfer_name');

select throws_like(
  $$select pg_temp.cmd('revert_order_payment', jsonb_build_object('id', pg_temp.id('ord_salta_trf')), 1)$$,
  'FORBIDDEN:%fuera de alcance%',
  'responsable cannot revert payment on another location order'
);

select * from finish();
rollback;
