-- The client's invoice page takes its banner colour from the client's logo.
--
-- The colour is read from the logo in the browser (no image library on the server) and saved on
-- the invoice and on the client, so later invoices for the same client match. Order of preference:
-- a colour chosen for that invoice, then the client's logo colour, then your default card colour,
-- then your brand colour.

alter table public.invoices add column if not exists client_logo_color text
  check (client_logo_color is null or client_logo_color ~ '^#[0-9a-f]{6}$');
alter table public.contractors add column if not exists logo_color text
  check (logo_color is null or logo_color ~ '^#[0-9a-f]{6}$');
grant select (logo_color) on public.contractors to authenticated;

-- A new or changed client logo brings the client's known colour with it (or clears a stale one).
create or replace function app.invoice_logo_color() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.client_logo_path is distinct from old.client_logo_path then
    new.client_logo_color := (select c.logo_color from public.contractors c
      where c.id = new.contractor_id and c.logo_path is not distinct from new.client_logo_path and new.client_logo_path is not null);
  end if;
  return new;
end $$;

drop trigger if exists invoices_logo_color on public.invoices;
create trigger invoices_logo_color before insert or update of client_logo_path on public.invoices
  for each row execute function app.invoice_logo_color();

create or replace function public.set_invoice_logo_color(p_id uuid, p_color text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  i public.invoices;
  v_color text := nullif(lower(btrim(coalesce(p_color, ''))), '');
begin
  select * into i from public.invoices where id = p_id for update;
  if not found then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  perform app.require_write(i.workspace_id);
  if v_color is not null and v_color !~ '^#[0-9a-f]{6}$' then
    raise exception 'Not a colour' using errcode = '22023';
  end if;
  update public.invoices set client_logo_color = v_color where id = p_id;
  if i.contractor_id is not null and i.client_logo_path is not null then
    update public.contractors set logo_color = v_color where id = i.contractor_id and logo_path = i.client_logo_path;
  end if;
end $$;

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
    'payments', case when i.show_payment_history then (select coalesce(jsonb_agg(jsonb_build_object('paid_on', p.paid_on, 'amount', p.amount, 'mode', p.mode) order by p.paid_on), '[]'::jsonb)
      from public.invoice_payments p where p.invoice_id = i.id and p.status = 'confirmed') else '[]'::jsonb end,
    'pending_claims', (select count(*) from public.invoice_payment_submissions c where c.invoice_id = i.id and c.status = 'pending'),
    'files', (select coalesce(jsonb_agg(jsonb_build_object('n', f.n, 'role', f.role, 'file_name', f.file_name, 'mime_type', f.mime_type, 'size_bytes', f.size_bytes, 'page_count', f.page_count) order by f.n), '[]'::jsonb)
      from (select row_number() over (order by a.created_at, a.id) n, a.* from public.invoice_attachments a where a.invoice_id = i.id) f
      where f.client_visible));
end $$;

create or replace function public.get_invoice_card(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  i public.invoices := app.invoice_by_token(p_token);
  s public.invoice_settings;
begin
  if i.id is null then
    return null;
  end if;
  select * into s from public.invoice_settings where workspace_id = i.workspace_id;
  return jsonb_build_object('invoice_no', i.invoice_no, 'invoice_type', i.invoice_type, 'title', i.title,
    'amount', i.grand_total,
    'business', i.seller_snapshot ->> 'business_name',
    'logo_path', coalesce(i.seller_snapshot ->> 'logo_path', s.logo_path),
    'card_color', coalesce(i.card_color, i.client_logo_color, s.card_color, i.seller_snapshot ->> 'brand_color'));
end $$;

revoke all on function app.invoice_logo_color() from public, anon, authenticated;
revoke all on function public.set_invoice_logo_color(uuid, text) from public, anon;
grant execute on function public.set_invoice_logo_color(uuid, text) to authenticated;
