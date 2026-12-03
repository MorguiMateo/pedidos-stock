-- 1) Suppliers agenda (public.suppliers) and purchase invoices with IVA breakdown & receipt photo (public.purchase_invoices).
-- 2) Order payment reversal (revert_order_payment) for both admin and assigned pickup responsables.
-- 3) On-demand receipt photo RPC (public.app_purchase_invoice_photo), snapshot/export integration and audit payload sanitization.

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0 and length(name) <= 160),
  cuit text not null default '' check (length(cuit) <= 32),
  default_iva_rate numeric(5,2) not null default 21.00 check (default_iva_rate >= 0 and default_iva_rate <= 100),
  notes text not null default '' check (length(notes) <= 500),
  active boolean not null default true,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create unique index suppliers_name_lower_uidx on public.suppliers (lower(trim(name)));
create unique index suppliers_cuit_digits_uidx on public.suppliers (regexp_replace(cuit, '[^0-9]', '', 'g'))
  where length(regexp_replace(cuit, '[^0-9]', '', 'g')) > 0;

create table public.purchase_invoices (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.suppliers(id),
  supplier_name text not null check (length(trim(supplier_name)) > 0 and length(supplier_name) <= 160),
  supplier_cuit text not null default '' check (length(supplier_cuit) <= 32),
  purchase_date date not null,
  invoice_number text not null default '' check (length(invoice_number) <= 80),
  payment_method text not null default 'transferencia' check (payment_method in ('efectivo','transferencia','desconocido')),
  total_amount numeric(24,2) not null check (total_amount > 0),
  iva_rate numeric(5,2) check (iva_rate is null or (iva_rate >= 0 and iva_rate <= 100)),
  iva_amount numeric(24,2) not null check (iva_amount >= 0 and iva_amount <= total_amount),
  net_amount numeric(24,2) not null check (net_amount >= 0),
  receipt_photo_data_url text check (receipt_photo_data_url is null or (length(receipt_photo_data_url) <= 950000 and receipt_photo_data_url ~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]*={0,2}$')),
  notes text not null default '' check (length(notes) <= 1000),
  deleted_at timestamptz,
  deleted_by uuid,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint purchase_invoices_amounts_sum check (net_amount + iva_amount = total_amount)
);
create index purchase_invoices_active_date_idx on public.purchase_invoices (purchase_date desc, created_at desc) where deleted_at is null;
create index purchase_invoices_supplier_idx on public.purchase_invoices (supplier_id);

revoke all on public.suppliers, public.purchase_invoices from public, anon, authenticated;
alter table public.suppliers enable row level security;
alter table public.purchase_invoices enable row level security;
create policy backend_access on public.suppliers for all to pedidos_stock_backend using(true) with check(true);
create policy backend_access on public.purchase_invoices for all to pedidos_stock_backend using(true) with check(true);
grant select, insert, update, delete on public.suppliers, public.purchase_invoices to pedidos_stock_backend;

create function app_private.normalize_cuit(raw text) returns text
language plpgsql immutable set search_path = pg_catalog as $$
declare d text;
begin
  if raw is null or length(trim(raw)) = 0 then
    return '';
  end if;
  d := regexp_replace(trim(raw), '[^0-9]', '', 'g');
  if length(d) <> 11 then
    raise exception 'VALIDATION_ERROR: el CUIT debe tener 11 dígitos';
  end if;
  return substr(d, 1, 2) || '-' || substr(d, 3, 8) || '-' || substr(d, 11, 1);
end$$;

create function app_private.save_supplier(entity uuid, p jsonb, expected_version integer) returns void
language plpgsql set search_path = pg_catalog, public, app_private as $$
declare
  old public.suppliers%rowtype;
  v_is_update boolean;
  v_name text;
  v_cuit text;
  v_iva_rate numeric;
  v_notes text;
  v_active boolean;
begin
  v_is_update := (p ? 'id' and nullif(trim(coalesce(p->>'id', '')), '') is not null);
  if v_is_update then
    select * into old from public.suppliers where id = entity for update;
    if not found then
      raise exception 'VALIDATION_ERROR: proveedor inexistente';
    end if;
    perform app_private.version(old.version, expected_version);
  end if;

  if p ? 'name' and jsonb_typeof(p->'name') is distinct from 'string' then
    raise exception 'VALIDATION_ERROR: nombre de proveedor inválido';
  end if;
  v_name := trim(coalesce(p->>'name', ''));
  if length(v_name) = 0 or length(v_name) > 160 then
    raise exception 'VALIDATION_ERROR: nombre de proveedor requerido';
  end if;

  if p ? 'cuit' and jsonb_typeof(p->'cuit') not in ('string', 'null') then
    raise exception 'VALIDATION_ERROR: CUIT inválido';
  end if;
  if p ? 'cuit' then
    v_cuit := app_private.normalize_cuit(coalesce(p->>'cuit', ''));
  else
    v_cuit := coalesce(old.cuit, '');
  end if;

  if p ? 'default_iva_rate' and nullif(trim(coalesce(p->>'default_iva_rate', '')), '') is not null then
    if jsonb_typeof(p->'default_iva_rate') not in ('string', 'number') then
      raise exception 'VALIDATION_ERROR: alícuota de IVA inválida';
    end if;
    v_iva_rate := app_private.decimal(trim(p->>'default_iva_rate'));
    if v_iva_rate < 0 or v_iva_rate > 100 or v_iva_rate <> round(v_iva_rate, 2) then
      raise exception 'VALIDATION_ERROR: alícuota de IVA debe estar entre 0 y 100 con hasta 2 decimales';
    end if;
  elsif v_is_update then
    v_iva_rate := old.default_iva_rate;
  else
    v_iva_rate := 21.00;
  end if;

  if p ? 'notes' and jsonb_typeof(p->'notes') not in ('string', 'null') then
    raise exception 'VALIDATION_ERROR: notas inválidas';
  end if;
  v_notes := case when p ? 'notes' then coalesce(p->>'notes', '') else coalesce(old.notes, '') end;
  if length(v_notes) > 500 then
    raise exception 'VALIDATION_ERROR: notas demasiado largas';
  end if;

  if p ? 'active' and jsonb_typeof(p->'active') is distinct from 'boolean' then
    raise exception 'VALIDATION_ERROR: estado activo inválido';
  end if;
  v_active := case when p ? 'active' then (p->>'active')::boolean else coalesce(old.active, true) end;

  if exists (select 1 from public.suppliers s where lower(trim(s.name)) = lower(v_name) and s.id <> entity) then
    raise exception 'VALIDATION_ERROR: ya existe un proveedor con ese nombre';
  end if;
  if v_cuit <> '' and exists (select 1 from public.suppliers s where regexp_replace(s.cuit, '[^0-9]', '', 'g') = regexp_replace(v_cuit, '[^0-9]', '', 'g') and s.id <> entity) then
    raise exception 'VALIDATION_ERROR: ya existe un proveedor con ese CUIT';
  end if;

  if v_is_update then
    update public.suppliers
    set name = v_name,
        cuit = v_cuit,
        default_iva_rate = v_iva_rate,
        notes = v_notes,
        active = v_active,
        updated_at = now(),
        updated_by = app_private.actor_id(),
        version = version + 1
    where id = entity;
  else
    insert into public.suppliers(id, name, cuit, default_iva_rate, notes, active, created_by, updated_by)
    values (entity, v_name, v_cuit, v_iva_rate, v_notes, v_active, app_private.actor_id(), app_private.actor_id());
  end if;
end$$;

create function app_private.save_purchase_invoice(entity uuid, p jsonb, expected_version integer) returns void
language plpgsql set search_path = pg_catalog, public, app_private as $$
declare
  old public.purchase_invoices%rowtype;
  sup public.suppliers%rowtype;
  v_is_update boolean;
  v_purchase_date date;
  v_payment_method text;
  v_invoice_number text;
  v_notes text;
  v_total numeric;
  v_iva_rate numeric;
  v_iva_amount numeric;
  v_net_amount numeric;
  v_provided_net numeric;
  v_payload_cuit text;
  v_inline_name text;
  v_supplier_id uuid;
  v_supplier_name text;
  v_supplier_cuit text;
  v_clear_photo boolean;
  v_incoming_photo text;
  v_photo text;
begin
  v_is_update := (p ? 'id' and nullif(trim(coalesce(p->>'id', '')), '') is not null);
  if v_is_update then
    select * into old from public.purchase_invoices where id = entity for update;
    if not found then
      raise exception 'VALIDATION_ERROR: factura de compra inexistente';
    end if;
    if old.deleted_at is not null then
      raise exception 'INVALID_TRANSITION: factura de compra eliminada';
    end if;
    perform app_private.version(old.version, expected_version);
  end if;

  if not (p ? 'purchase_date') or jsonb_typeof(p->'purchase_date') is distinct from 'string' or p->>'purchase_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'VALIDATION_ERROR: fecha de compra inválida';
  end if;
  v_purchase_date := (p->>'purchase_date')::date;

  if p ? 'payment_method' and jsonb_typeof(p->'payment_method') not in ('string', 'null') then
    raise exception 'VALIDATION_ERROR: medio de pago inválido';
  end if;
  v_payment_method := coalesce(nullif(trim(p->>'payment_method'), ''), old.payment_method, 'transferencia');
  if v_payment_method not in ('efectivo', 'transferencia', 'desconocido') then
    raise exception 'VALIDATION_ERROR: medio de pago inválido';
  end if;

  if p ? 'invoice_number' and jsonb_typeof(p->'invoice_number') not in ('string', 'null') then
    raise exception 'VALIDATION_ERROR: número de comprobante inválido';
  end if;
  v_invoice_number := case when p ? 'invoice_number' then trim(coalesce(p->>'invoice_number', '')) else coalesce(old.invoice_number, '') end;
  if length(v_invoice_number) > 80 then
    raise exception 'VALIDATION_ERROR: número de comprobante demasiado largo';
  end if;

  if p ? 'notes' and jsonb_typeof(p->'notes') not in ('string', 'null') then
    raise exception 'VALIDATION_ERROR: notas inválidas';
  end if;
  v_notes := case when p ? 'notes' then coalesce(p->>'notes', '') else coalesce(old.notes, '') end;
  if length(v_notes) > 1000 then
    raise exception 'VALIDATION_ERROR: notas demasiado largas';
  end if;

  if not (p ? 'total_amount') or jsonb_typeof(p->'total_amount') not in ('string', 'number') then
    raise exception 'VALIDATION_ERROR: importe total requerido';
  end if;
  v_total := app_private.decimal(trim(p->>'total_amount'), true);
  if v_total <> round(v_total, 2) then
    raise exception 'VALIDATION_ERROR: importe total admite hasta 2 decimales';
  end if;

  if p ? 'iva_rate' then
    if nullif(trim(coalesce(p->>'iva_rate', '')), '') is null then
      v_iva_rate := null;
    else
      if jsonb_typeof(p->'iva_rate') not in ('string', 'number') then
        raise exception 'VALIDATION_ERROR: alícuota de IVA inválida';
      end if;
      v_iva_rate := app_private.decimal(trim(p->>'iva_rate'));
      if v_iva_rate < 0 or v_iva_rate > 100 or v_iva_rate <> round(v_iva_rate, 2) then
        raise exception 'VALIDATION_ERROR: alícuota de IVA debe estar entre 0 y 100 con hasta 2 decimales';
      end if;
    end if;
  elsif v_is_update then
    v_iva_rate := old.iva_rate;
  else
    v_iva_rate := null;
  end if;

  if p ? 'iva_amount' and jsonb_typeof(p->'iva_amount') not in ('string', 'number', 'null') then
    raise exception 'VALIDATION_ERROR: importe de IVA inválido';
  end if;
  if p ? 'iva_amount' and nullif(trim(coalesce(p->>'iva_amount', '')), '') is not null then
    v_iva_amount := app_private.decimal(trim(p->>'iva_amount'));
  else
    v_iva_amount := 0;
  end if;
  if v_iva_amount < 0 or v_iva_amount > v_total or v_iva_amount <> round(v_iva_amount, 2) then
    raise exception 'VALIDATION_ERROR: el IVA debe estar entre 0 y el total con hasta 2 decimales';
  end if;

  v_net_amount := round(v_total - v_iva_amount, 2);
  if p ? 'net_amount' and nullif(trim(coalesce(p->>'net_amount', '')), '') is not null then
    if jsonb_typeof(p->'net_amount') not in ('string', 'number') then
      raise exception 'VALIDATION_ERROR: importe neto inválido';
    end if;
    v_provided_net := app_private.decimal(trim(p->>'net_amount'));
    if v_provided_net <> round(v_provided_net, 2) or v_provided_net <> v_net_amount then
      raise exception 'VALIDATION_ERROR: neto más IVA debe coincidir con el importe total';
    end if;
  end if;

  if p ? 'supplier_cuit' and jsonb_typeof(p->'supplier_cuit') not in ('string', 'null') then
    raise exception 'VALIDATION_ERROR: CUIT de proveedor inválido';
  end if;
  v_payload_cuit := app_private.normalize_cuit(coalesce(p->>'supplier_cuit', ''));

  sup := null;
  if p ? 'supplier_id' and nullif(trim(coalesce(p->>'supplier_id', '')), '') is not null then
    select * into sup from public.suppliers where id = (p->>'supplier_id')::uuid for update;
    if sup.id is null then
      raise exception 'VALIDATION_ERROR: proveedor inexistente';
    end if;
    if p ? 'supplier_cuit' and sup.cuit = '' and v_payload_cuit <> '' then
      if exists (select 1 from public.suppliers s where regexp_replace(s.cuit, '[^0-9]', '', 'g') = regexp_replace(v_payload_cuit, '[^0-9]', '', 'g') and s.id <> sup.id) then
        raise exception 'VALIDATION_ERROR: ya existe un proveedor con ese CUIT';
      end if;
      update public.suppliers
      set cuit = v_payload_cuit,
          updated_at = now(),
          updated_by = app_private.actor_id(),
          version = version + 1
      where id = sup.id;
      sup.cuit := v_payload_cuit;
    end if;
  else
    if p ? 'supplier_name' and jsonb_typeof(p->'supplier_name') is distinct from 'string' then
      raise exception 'VALIDATION_ERROR: nombre de proveedor inválido';
    end if;
    v_inline_name := trim(coalesce(p->>'supplier_name', ''));
    if length(v_inline_name) = 0 or length(v_inline_name) > 160 then
      raise exception 'VALIDATION_ERROR: proveedor requerido';
    end if;

    if v_payload_cuit <> '' then
      select * into sup from public.suppliers
      where regexp_replace(cuit, '[^0-9]', '', 'g') = regexp_replace(v_payload_cuit, '[^0-9]', '', 'g')
      for update;
    end if;
    if sup.id is null then
      select * into sup from public.suppliers
      where lower(trim(name)) = lower(v_inline_name)
      for update;
    end if;

    if sup.id is not null then
      if sup.cuit = '' and v_payload_cuit <> '' then
        update public.suppliers
        set cuit = v_payload_cuit,
            updated_at = now(),
            updated_by = app_private.actor_id(),
            version = version + 1
        where id = sup.id;
        sup.cuit := v_payload_cuit;
      end if;
    else
      insert into public.suppliers(name, cuit, default_iva_rate, created_by, updated_by)
      values (v_inline_name, v_payload_cuit, coalesce(v_iva_rate, 21.00), app_private.actor_id(), app_private.actor_id())
      returning * into sup;
    end if;
  end if;

  v_supplier_id := sup.id;
  v_supplier_name := sup.name;
  v_supplier_cuit := case when v_payload_cuit <> '' then v_payload_cuit else sup.cuit end;

  if p ? 'clear_receipt_photo' and jsonb_typeof(p->'clear_receipt_photo') is distinct from 'boolean' then
    raise exception 'VALIDATION_ERROR: indicador de borrado de foto inválido';
  end if;
  v_clear_photo := coalesce((p->>'clear_receipt_photo')::boolean, false);

  if p ? 'receipt_photo_data_url' and jsonb_typeof(p->'receipt_photo_data_url') not in ('string', 'null') then
    raise exception 'VALIDATION_ERROR: la foto del ticket debe ser JPEG válida';
  end if;
  v_incoming_photo := nullif(p->>'receipt_photo_data_url', '');
  if v_incoming_photo is not null and (length(v_incoming_photo) > 950000 or v_incoming_photo !~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]*={0,2}$') then
    raise exception 'VALIDATION_ERROR: la foto del ticket debe ser JPEG válida';
  end if;

  if v_is_update then
    if v_clear_photo then
      v_photo := null;
    elsif v_incoming_photo is not null then
      v_photo := v_incoming_photo;
    else
      v_photo := old.receipt_photo_data_url;
    end if;
  else
    v_photo := case when v_clear_photo then null else v_incoming_photo end;
  end if;

  if v_is_update then
    update public.purchase_invoices
    set supplier_id = v_supplier_id,
        supplier_name = v_supplier_name,
        supplier_cuit = v_supplier_cuit,
        purchase_date = v_purchase_date,
        invoice_number = v_invoice_number,
        payment_method = v_payment_method,
        total_amount = v_total,
        iva_rate = v_iva_rate,
        iva_amount = v_iva_amount,
        net_amount = v_net_amount,
        receipt_photo_data_url = v_photo,
        notes = v_notes,
        updated_at = now(),
        updated_by = app_private.actor_id(),
        version = version + 1
    where id = entity;
  else
    insert into public.purchase_invoices(
      id, supplier_id, supplier_name, supplier_cuit, purchase_date,
      invoice_number, payment_method, total_amount, iva_rate, iva_amount,
      net_amount, receipt_photo_data_url, notes, created_by, updated_by
    ) values (
      entity, v_supplier_id, v_supplier_name, v_supplier_cuit, v_purchase_date,
      v_invoice_number, v_payment_method, v_total, v_iva_rate, v_iva_amount,
      v_net_amount, v_photo, v_notes, app_private.actor_id(), app_private.actor_id()
    );
  end if;
end$$;

create function app_private.delete_purchase_invoice(entity uuid, expected_version integer) returns void
language plpgsql set search_path = pg_catalog, public, app_private as $$
declare old public.purchase_invoices%rowtype;
begin
  select * into old from public.purchase_invoices where id = entity for update;
  if not found then
    raise exception 'VALIDATION_ERROR: factura de compra inexistente';
  end if;
  if old.deleted_at is not null then
    raise exception 'INVALID_TRANSITION: factura de compra ya eliminada';
  end if;
  perform app_private.version(old.version, expected_version);
  update public.purchase_invoices
  set deleted_at = now(),
      deleted_by = app_private.actor_id(),
      updated_at = now(),
      updated_by = app_private.actor_id(),
      version = version + 1
  where id = entity;
end$$;

create function app_private.revert_order_payment(entity uuid, p jsonb, command uuid, expected_version integer) returns void
language plpgsql set search_path = pg_catalog, public, app_private as $$
declare
  old public.orders%rowtype;
  fin public.financial_movements%rowtype;
  v_reason text;
begin
  select * into old from public.orders where id = entity for update;
  if not found then
    raise exception 'VALIDATION_ERROR: pedido inexistente';
  end if;
  if old.deleted_at is not null then
    raise exception 'INVALID_TRANSITION: pedido eliminado';
  end if;
  perform app_private.version(old.version, expected_version);
  if old.status = 'cancelado' or old.returned_at is not null then
    raise exception 'INVALID_TRANSITION: no se puede revertir el pago de un pedido cancelado o devuelto';
  end if;
  if old.payment_method = 'gratis' then
    raise exception 'INVALID_TRANSITION: un pedido gratis no tiene pagos para revertir';
  end if;
  if p ? 'reason' and (jsonb_typeof(p->'reason') not in ('string', 'null') or length(coalesce(p->>'reason', '')) > 500) then
    raise exception 'VALIDATION_ERROR: motivo inválido';
  end if;
  if coalesce((select sum(f.amount) from public.financial_movements f where f.order_id = entity), 0) <= 0 then
    raise exception 'INVALID_TRANSITION: el pedido no tiene pagos vigentes para revertir';
  end if;

  v_reason := coalesce(nullif(trim(p->>'reason'), ''), 'Pago cancelado desde pedidos');
  -- Reverse refunds before payments so the running order balance stays non-negative.
  for fin in
    select * from public.financial_movements f
    where f.order_id = entity
      and f.kind in ('payment', 'refund')
      and f.reverses_id is null
      and not exists (select 1 from public.financial_movements r where r.reverses_id = f.id)
    order by case when f.kind = 'refund' then 0 else 1 end, f.created_at, f.id
  loop
    insert into public.financial_movements(kind, order_id, purchase_id, amount, method, category, notes, reverses_id, transfer_name)
    values ('reversal', entity, fin.purchase_id, -fin.amount, fin.method, fin.category, v_reason, fin.id, fin.transfer_name);
  end loop;

  if coalesce((select sum(f.amount) from public.financial_movements f where f.order_id = entity), 0) <> 0 then
    raise exception 'INVALID_TRANSITION: el saldo financiero requiere revisión manual';
  end if;

  update public.orders
  set payment_confirmed_at = null,
      payment_confirmed_by = null,
      updated_by = app_private.actor_id(),
      version = version + 1
  where id = entity;
end$$;

create function public.app_purchase_invoice_photo(p_id uuid) returns text
language plpgsql stable security definer set search_path = pg_catalog, public, app_private as $$
declare member public.app_members;
begin
  member := app_private.require_member();
  if member.role <> 'admin' then
    raise exception 'FORBIDDEN: solo administración';
  end if;
  return (
    select receipt_photo_data_url
    from public.purchase_invoices
    where id = p_id and deleted_at is null
  );
end$$;
revoke all on function public.app_purchase_invoice_photo(uuid) from public, anon, authenticated;
grant execute on function public.app_purchase_invoice_photo(uuid) to authenticated;
grant create on schema public to pedidos_stock_backend;
alter function public.app_purchase_invoice_photo(uuid) owner to pedidos_stock_backend;
revoke create on schema public from pedidos_stock_backend;

do $migration$
declare original text; definition text;
begin
  original := pg_get_functiondef('public.app_command(uuid,text,jsonb,integer)'::regprocedure);
  definition := original;

  definition := replace(
    definition,
    'when ''revert_delivery'' then array[''id'',''target'']',
    'when ''revert_delivery'' then array[''id'',''target'']' || chr(10)
    || 'when ''revert_order_payment'' then array[''id'',''reason'']' || chr(10)
    || 'when ''save_supplier'' then array[''id'',''name'',''cuit'',''default_iva_rate'',''notes'',''active'']' || chr(10)
    || 'when ''save_purchase_invoice'' then array[''id'',''supplier_id'',''supplier_name'',''supplier_cuit'',''purchase_date'',''invoice_number'',''payment_method'',''total_amount'',''iva_rate'',''iva_amount'',''net_amount'',''receipt_photo_data_url'',''clear_receipt_photo'',''notes'']' || chr(10)
    || 'when ''delete_purchase_invoice'' then array[''id'']'
  );

  definition := replace(
    definition,
    '''delete_order'',''append_spontaneous_sale'',''revert_delivery'') then raise exception ''FORBIDDEN: operación reservada',
    '''delete_order'',''append_spontaneous_sale'',''revert_delivery'',''revert_order_payment'') then raise exception ''FORBIDDEN: operación reservada'
  );

  definition := replace(
    definition,
    'if p_operation in (''deliver_order'',''cancel_order'',''reschedule_order'',''record_payment'',''set_order_payment_method'',''delete_order'',''append_spontaneous_sale'',''revert_delivery'') or (p_operation=''save_order'' and p_payload ? ''id'') then',
    'if p_operation in (''deliver_order'',''cancel_order'',''reschedule_order'',''record_payment'',''set_order_payment_method'',''delete_order'',''append_spontaneous_sale'',''revert_delivery'',''revert_order_payment'') or (p_operation=''save_order'' and p_payload ? ''id'') then'
  );

  definition := replace(
    definition,
    'if p_operation in (''save_order'',''deliver_order'',''cancel_order'',''reschedule_order'',''set_order_payment_method'',''delete_order'',''append_spontaneous_sale'',''revert_delivery'') and exists(select 1 from public.orders where id=entity and deleted_at is not null)',
    'if p_operation in (''save_order'',''deliver_order'',''cancel_order'',''reschedule_order'',''set_order_payment_method'',''delete_order'',''append_spontaneous_sale'',''revert_delivery'',''revert_order_payment'') and exists(select 1 from public.orders where id=entity and deleted_at is not null)'
  );

  definition := replace(
    definition,
    'when ''revert_delivery'' then' || chr(10) || 'perform app_private.revert_delivery(entity,p_payload,p_command_id,p_expected_version);',
    'when ''revert_delivery'' then' || chr(10)
    || 'perform app_private.revert_delivery(entity,p_payload,p_command_id,p_expected_version);' || chr(10)
    || 'when ''revert_order_payment'' then' || chr(10)
    || 'perform app_private.revert_order_payment(entity,p_payload,p_command_id,p_expected_version);' || chr(10)
    || 'when ''save_supplier'' then' || chr(10)
    || 'perform app_private.save_supplier(entity,p_payload,p_expected_version);' || chr(10)
    || 'when ''save_purchase_invoice'' then' || chr(10)
    || 'perform app_private.save_purchase_invoice(entity,p_payload,p_expected_version);' || chr(10)
    || 'when ''delete_purchase_invoice'' then' || chr(10)
    || 'perform app_private.delete_purchase_invoice(entity,p_expected_version);'
  );

  definition := replace(
    definition,
    '''delete_order'',''append_spontaneous_sale'',''revert_delivery'') and not entity=any(affected)',
    '''delete_order'',''append_spontaneous_sale'',''revert_delivery'',''revert_order_payment'') and not entity=any(affected)'
  );

  definition := replace(
    definition,
    'before_snapshot,after_snapshot,p_payload,audit_location);',
    'before_snapshot,after_snapshot,case when p_operation=''save_purchase_invoice'' and p_payload ? ''receipt_photo_data_url'' then p_payload||jsonb_build_object(''receipt_photo_data_url'',case when nullif(p_payload->>''receipt_photo_data_url'','''') is null then null else ''[photo omitted]'' end) else p_payload end,audit_location);'
  );

  if (length(definition) - length(replace(definition, 'revert_order_payment', ''))) / length('revert_order_payment') <> 7
    or (length(definition) - length(replace(definition, 'save_supplier', ''))) / length('save_supplier') <> 3
    or (length(definition) - length(replace(definition, 'save_purchase_invoice', ''))) / length('save_purchase_invoice') <> 4
    or (length(definition) - length(replace(definition, 'delete_purchase_invoice', ''))) / length('delete_purchase_invoice') <> 3
    or position('[photo omitted]' in definition) = 0 then
    raise exception 'Unsupported app_command contract for purchases/suppliers/revert_order_payment';
  end if;
  execute definition;
end $migration$;

do $migration$
declare original text; definition text;
begin
  original := pg_get_functiondef('app_private.snapshot_all()'::regprocedure);
  definition := replace(
    original,
    $from$'features',jsonb_build_object('first_purchase_gifts',true,'editable_delivered_orders',true),'updated_at',statement_timestamp()$from$,
    $to$'suppliers',coalesce((select jsonb_agg(to_jsonb(t)||jsonb_build_object('default_iva_rate',default_iva_rate::text) order by lower(name),id) from public.suppliers t),'[]'::jsonb),
'purchase_invoices',coalesce((select jsonb_agg((to_jsonb(t)-'receipt_photo_data_url')||jsonb_build_object('total_amount',total_amount::text,'iva_amount',iva_amount::text,'net_amount',net_amount::text,'iva_rate',iva_rate::text,'has_receipt_photo',receipt_photo_data_url is not null) order by purchase_date desc,created_at desc,id) from public.purchase_invoices t where t.deleted_at is null),'[]'::jsonb),
'features',jsonb_build_object('first_purchase_gifts',true,'editable_delivered_orders',true,'purchases_invoices',true,'revert_order_payment',true),'updated_at',statement_timestamp()$to$
  );
  if definition = original or position('''purchase_invoices''' in definition) = 0 or position('''purchases_invoices'',true' in definition) = 0 then
    raise exception 'Unsupported snapshot_all contract for purchases/suppliers/revert_order_payment';
  end if;
  execute definition;

  original := pg_get_functiondef('public.app_snapshot()'::regprocedure);
  definition := replace(
    original,
    '''purchases'',''productions'',''recipes'',''movement_batches'',''production_plans''',
    '''purchases'',''productions'',''recipes'',''movement_batches'',''production_plans'',''suppliers'',''purchase_invoices'''
  );
  if definition = original or position('''purchase_invoices''' in definition) = 0 then
    raise exception 'Unsupported app_snapshot contract for purchases/suppliers';
  end if;
  execute definition;

  original := pg_get_functiondef('public.app_export()'::regprocedure);
  definition := replace(
    original,
    '''purchases'',''purchase_lines''',
    '''purchases'',''purchase_lines'',''suppliers'',''purchase_invoices'''
  );
  definition := replace(
    definition,
    $from$when 'purchases' then '||jsonb_build_object(''total'',total::text)'$from$,
    $to$when 'purchases' then '||jsonb_build_object(''total'',total::text)' when 'suppliers' then '||jsonb_build_object(''default_iva_rate'',default_iva_rate::text)' when 'purchase_invoices' then '||jsonb_build_object(''total_amount'',total_amount::text,''iva_amount'',iva_amount::text,''net_amount'',net_amount::text,''iva_rate'',iva_rate::text)'$to$
  );
  if definition = original
    or position('''suppliers'',''purchase_invoices''' in definition) = 0
    or position('''default_iva_rate''' in definition) = 0
    or position('''total_amount''' in definition) = 0 then
    raise exception 'Unsupported app_export contract for purchases/suppliers';
  end if;
  execute definition;
end $migration$;

revoke all on all functions in schema app_private from public, anon, authenticated;
grant execute on all functions in schema app_private to pedidos_stock_backend;
notify pgrst, 'reload schema';
