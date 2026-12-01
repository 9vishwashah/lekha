-- Invoice layout: your own letterhead, and the table's columns.
--
--   layout = {
--     "letterhead": "<workspace>/<file>.jpg" | null,   -- full-page background image (your printed design)
--     "top": 18, "bottom": 10,                          -- space kept clear for its header and footer, % of the page
--     "columns": { "qty": { "hidden": true }, "rate": { "label": "Fee" }, ... }
--   }
-- With a letterhead, Lekha draws only the middle of the page (bill to, table, totals, payment) on
-- top of it; your header and footer come from the image. Columns can be renamed or hidden; the
-- description and amount columns always stay. Presentation only: no amount changes.

alter table public.invoices add column if not exists layout jsonb not null default '{}'::jsonb;
alter table public.invoice_settings add column if not exists letterhead_path text;

create or replace function public.set_invoice_layout(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  i public.invoices;
  v_head text := nullif(p ->> 'letterhead', '');
  v_top numeric := coalesce(nullif(p ->> 'top', '')::numeric, 18);
  v_bottom numeric := coalesce(nullif(p ->> 'bottom', '')::numeric, 10);
  v_cols jsonb := '{}'::jsonb;
  k text;
  c jsonb;
  v_label text;
begin
  select * into i from public.invoices where id = p_id for update;
  if not found then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  perform app.require_write(i.workspace_id);
  if i.status = 'cancelled' then
    raise exception 'This invoice is cancelled' using errcode = '22023';
  end if;
  if v_head is not null and (v_head not like i.workspace_id::text || '/%' or v_head ~ '\.\.') then
    raise exception 'Upload the letterhead again' using errcode = '22023';
  end if;
  if v_top < 0 or v_top > 45 or v_bottom < 0 or v_bottom > 35 then
    raise exception 'Keep the header space under 45%% and the footer space under 35%% of the page' using errcode = '22023';
  end if;
  for k, c in select * from jsonb_each(coalesce(p -> 'columns', '{}'::jsonb)) loop
    if k not in ('n', 'item', 'description', 'hsn', 'qty', 'rate', 'disc', 'taxable', 'gst', 'amount') then
      continue;
    end if;
    v_label := nullif(btrim(coalesce(c ->> 'label', '')), '');
    if v_label is not null and char_length(v_label) > 30 then
      raise exception 'Keep column names under 30 characters' using errcode = '22023';
    end if;
    v_cols := v_cols || jsonb_build_object(k, jsonb_strip_nulls(jsonb_build_object(
      'label', v_label,
      -- The description and the amount always show: without them the invoice says nothing.
      'hidden', case when k in ('item', 'amount') then null when coalesce((c ->> 'hidden')::boolean, false) then true end)));
  end loop;

  update public.invoices set layout = jsonb_strip_nulls(jsonb_build_object(
      'letterhead', v_head, 'top', case when v_head is null then null else round(v_top, 1) end,
      'bottom', case when v_head is null then null else round(v_bottom, 1) end,
      'columns', case when v_cols = '{}'::jsonb then null else v_cols end)),
    updated_by = app.uid()
  where id = p_id;
  -- Remembered so the next invoice can use the same letterhead with one tap.
  if v_head is not null then
    update public.invoice_settings set letterhead_path = v_head where workspace_id = i.workspace_id;
  end if;
end $$;

-- Duplicating an invoice keeps its layout (the same letterhead and columns).
create or replace function app.copy_invoice_layout() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.duplicated_from is not null and new.layout = '{}'::jsonb then
    select layout into new.layout from public.invoices where id = new.duplicated_from;
  end if;
  return new;
end $$;

drop trigger if exists invoices_copy_layout on public.invoices;
create trigger invoices_copy_layout before insert on public.invoices
  for each row execute function app.copy_invoice_layout();

-- The client's page and download use the same layout.
create or replace function public.get_public_invoice(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  i public.invoices := app.invoice_by_token(p_token);
  s public.invoice_settings;
begin
  if i.id is null then
    return null;
  end if;
  select * into s from public.invoice_settings where workspace_id = i.workspace_id;
  return jsonb_build_object(
    'invoice_no', i.invoice_no, 'invoice_type', i.invoice_type, 'source', i.source, 'title', i.title,
    'document_mode', i.document_mode,
    'invoice_date', i.invoice_date, 'due_date', i.due_date, 'currency', i.currency, 'payment_terms', i.payment_terms,
    'status', app.invoice_status(i, app.india_today()),
    -- Page styling follows current settings; what was issued (numbers, parties, amounts) does not.
    'seller', coalesce(i.seller_snapshot, '{}'::jsonb) || jsonb_build_object('logo_path', coalesce(i.seller_snapshot ->> 'logo_path', s.logo_path)),
    'card_color', coalesce(i.card_color, s.card_color, i.seller_snapshot ->> 'brand_color'),
    'template', i.template,
    'client', jsonb_build_object('name', i.client_name, 'business', i.client_business, 'contact', i.client_contact,
      'address', i.client_address, 'gstin', i.client_gstin, 'state', i.client_state, 'country', i.client_country,
      'logo_path', i.client_logo_path),
    'place_of_supply', i.place_of_supply, 'gst_enabled', i.gst_enabled, 'supply_type', i.supply_type,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('position', x.position, 'name', x.name, 'description', x.description,
        'reference_url', x.reference_url, 'sku', x.sku, 'hsn', x.hsn, 'quantity', x.quantity, 'unit', x.unit, 'rate', x.rate,
        'discount_percent', x.discount_percent, 'tax_rate', x.tax_rate, 'line_amount', x.line_amount, 'taxable_amount', x.taxable_amount,
        'cgst_amount', x.cgst_amount, 'sgst_amount', x.sgst_amount, 'igst_amount', x.igst_amount, 'line_total', x.line_total) order by x.position), '[]'::jsonb)
      from public.invoice_items x where x.invoice_id = i.id),
    'totals', jsonb_build_object('subtotal', i.subtotal, 'discount_total', i.discount_total, 'taxable_total', i.taxable_total,
      'cgst_total', i.cgst_total, 'sgst_total', i.sgst_total, 'igst_total', i.igst_total, 'tax_total', i.tax_total,
      'charge_label', i.charge_label, 'charge_amount', i.charge_amount, 'rounding', i.rounding, 'grand_total', i.grand_total,
      'amount_received', i.amount_received, 'balance', greatest(i.grand_total - i.amount_received, 0)),
    'notes', i.notes, 'terms', i.terms, 'footer', i.footer,
    'layout', i.layout,
    'payment', app.effective_payment(i),
    'show_digital_qr', i.show_digital_qr, 'allow_payment_claims', i.allow_payment_claims,
    'payments', case when i.show_payment_history then (select coalesce(jsonb_agg(jsonb_build_object('paid_on', p.paid_on, 'amount', p.amount, 'mode', p.mode) order by p.paid_on), '[]'::jsonb)
      from public.invoice_payments p where p.invoice_id = i.id and p.status = 'confirmed') else '[]'::jsonb end,
    'pending_claims', (select count(*) from public.invoice_payment_submissions c where c.invoice_id = i.id and c.status = 'pending'),
    'files', (select coalesce(jsonb_agg(jsonb_build_object('n', f.n, 'role', f.role, 'file_name', f.file_name, 'mime_type', f.mime_type, 'size_bytes', f.size_bytes, 'page_count', f.page_count) order by f.n), '[]'::jsonb)
      from (select row_number() over (order by a.created_at, a.id) n, a.* from public.invoice_attachments a where a.invoice_id = i.id) f
      where f.client_visible));
end $$;

revoke all on function app.copy_invoice_layout() from public, anon, authenticated;
revoke all on function public.set_invoice_layout(uuid, jsonb) from public, anon;
grant execute on function public.set_invoice_layout(uuid, jsonb) to authenticated;
