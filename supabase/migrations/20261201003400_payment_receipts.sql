-- Payment receipts.
--
-- Every confirmed payment on an invoice gets a receipt number from its own series, in the same
-- format as your invoice numbers with the receipt prefix (default RCPT): e.g. RCPT/2026-27/001.
-- Numbers are given by the database when the payment is saved (recorded by hand or confirmed from
-- a client's note), so they are never skipped or repeated. Payments already recorded get theirs now.

alter table public.invoice_settings add column if not exists receipt_prefix text not null default 'RCPT'
  check (char_length(btrim(receipt_prefix)) between 1 and 12);
alter table public.invoice_payments add column if not exists receipt_no text;
-- Receipts are their own numbering series.
alter table public.invoice_sequences drop constraint if exists invoice_sequences_series_check;
alter table public.invoice_sequences add constraint invoice_sequences_series_check check (series in ('invoice', 'proforma', 'receipt'));
create unique index if not exists invoice_payments_receipt_idx on public.invoice_payments (workspace_id, receipt_no) where receipt_no is not null;

create or replace function app.next_invoice_no(s public.invoice_settings, p_series text, p_date date) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_fy text := app.fy_label(p_date, (select fy_start_month from public.workspaces where id = s.workspace_id));
  v_period text := case s.number_reset when 'yearly' then v_fy else 'all' end;
  v_seq integer;
begin
  insert into public.invoice_sequences (workspace_id, series, period, next_number)
  -- Receipts start at 1 whatever the invoice series starts at.
  values (s.workspace_id, p_series, v_period, case when p_series = 'receipt' then 2 else s.number_start + 1 end)
  on conflict (workspace_id, series, period) do update set next_number = public.invoice_sequences.next_number + 1
  returning next_number - 1 into v_seq;
  return replace(replace(replace(replace(replace(s.number_format,
    '{PREFIX}', case p_series when 'proforma' then s.proforma_prefix when 'receipt' then s.receipt_prefix else s.number_prefix end),
    '{FY}', v_fy),
    '{YYYY}', extract(year from p_date)::int::text),
    '{MM}', lpad(extract(month from p_date)::int::text, 2, '0')),
    '{SEQ}', lpad(v_seq::text, s.number_padding, '0'));
end $$;

create or replace function app.number_receipt() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.receipt_no is null and new.status = 'confirmed' then
    new.receipt_no := app.next_invoice_no(app.invoice_settings_row(new.workspace_id), 'receipt', new.paid_on);
  end if;
  return new;
end $$;

drop trigger if exists invoice_payments_receipt_no on public.invoice_payments;
create trigger invoice_payments_receipt_no before insert on public.invoice_payments
  for each row execute function app.number_receipt();

-- Payments recorded before receipts existed, in the order they were made.
do $$
declare
  r record;
begin
  for r in select id, workspace_id, paid_on from public.invoice_payments where receipt_no is null order by workspace_id, paid_on, created_at, id loop
    update public.invoice_payments set receipt_no = app.next_invoice_no(app.invoice_settings_row(r.workspace_id), 'receipt', r.paid_on) where id = r.id;
  end loop;
end $$;

-- One receipt for the client's link: the payment, and where the invoice stood right after it.
create or replace function public.get_public_receipt(p_token text, p_receipt text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  i public.invoices := app.invoice_by_token(p_token);
  p public.invoice_payments;
  v_to_date numeric;
begin
  if i.id is null or p_receipt is null then
    return null;
  end if;
  select * into p from public.invoice_payments where invoice_id = i.id and receipt_no = p_receipt;
  if not found then
    return null;
  end if;
  select coalesce(sum(x.amount + x.tds_deducted), 0) into v_to_date
  from public.invoice_payments x
  where x.invoice_id = i.id and x.status = 'confirmed' and (x.paid_on, x.created_at, x.id) <= (p.paid_on, p.created_at, p.id);
  return jsonb_build_object('receipt_no', p.receipt_no, 'paid_on', p.paid_on, 'amount', p.amount, 'tds_deducted', p.tds_deducted,
    'mode', p.mode, 'reference', p.reference, 'status', p.status, 'received_to_date', v_to_date,
    'balance_after', greatest(i.grand_total - v_to_date, 0));
end $$;

-- The client's page lists receipt numbers with its payments.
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
    'card_color', coalesce(i.card_color, i.client_logo_color, s.card_color, i.seller_snapshot ->> 'brand_color'),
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
    'payments', case when i.show_payment_history then (select coalesce(jsonb_agg(jsonb_build_object('paid_on', p.paid_on, 'amount', p.amount, 'mode', p.mode, 'receipt_no', p.receipt_no) order by p.paid_on), '[]'::jsonb)
      from public.invoice_payments p where p.invoice_id = i.id and p.status = 'confirmed') else '[]'::jsonb end,
    'pending_claims', (select count(*) from public.invoice_payment_submissions c where c.invoice_id = i.id and c.status = 'pending'),
    'files', (select coalesce(jsonb_agg(jsonb_build_object('n', f.n, 'role', f.role, 'file_name', f.file_name, 'mime_type', f.mime_type, 'size_bytes', f.size_bytes, 'page_count', f.page_count) order by f.n), '[]'::jsonb)
      from (select row_number() over (order by a.created_at, a.id) n, a.* from public.invoice_attachments a where a.invoice_id = i.id) f
      where f.client_visible));
end $$;

revoke all on function app.number_receipt() from public, anon, authenticated;
revoke all on function public.get_public_receipt(text, text) from public;
grant execute on function public.get_public_receipt(text, text) to anon, authenticated;
