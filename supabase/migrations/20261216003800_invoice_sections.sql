-- Sections on an invoice or quotation, and keeping a hidden total off the link preview.
--
--   invoice_items.section   a heading the line sits under, e.g. "One time" or "Quarterly". Lines with
--                           the same section are shown together, in the order the sections first appear.
--   layout.section_totals   show a total under each section (it can be on while the grand total is off).
--   layout.hide_total       (from 20261216003700, repeated here so this file stands on its own) the
--                           grand total is left off the document, the link preview and its card.
-- Presentation only: the invoice's own total, its ledger entry and its payments do not change.

alter table public.invoice_items add column if not exists section text
  check (section is null or char_length(section) between 1 and 60);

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
  v_hide boolean := coalesce((p ->> 'hide_total')::boolean, false);
  v_sections boolean := coalesce((p ->> 'section_totals')::boolean, false);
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
      'columns', case when v_cols = '{}'::jsonb then null else v_cols end,
      'hide_total', case when v_hide then true end,
      'section_totals', case when v_sections then true end)),
    updated_by = app.uid()
  where id = p_id;
  -- Remembered so the next invoice can use the same letterhead with one tap.
  if v_head is not null then
    update public.invoice_settings set letterhead_path = v_head where workspace_id = i.workspace_id;
  end if;
end $$;

create or replace function public.save_invoice(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_ws uuid := nullif(p ->> 'workspace_id', '')::uuid;
  i public.invoices;
  s public.invoice_settings;
  v_type text := coalesce(nullif(p ->> 'invoice_type', ''), 'service');
  v_contractor uuid := nullif(p ->> 'contractor_id', '')::uuid;
  v_ledger uuid := nullif(p ->> 'ledger_id', '')::uuid;
  v_gst boolean;
  v_date date := app.txn_date(p ->> 'invoice_date');
  v_due date := nullif(p ->> 'due_date', '')::date;
  v_no text := app.clean_text(p ->> 'invoice_no', 60);
  v_item jsonb;
  v_pos integer := 0;
  v_client text := app.clean_text(p ->> 'client_name', 160);
  v_gstin text := nullif(upper(btrim(p ->> 'client_gstin')), '');
  v_pan text := nullif(upper(btrim(p ->> 'client_pan')), '');
begin
  if v_id is not null then
    select * into i from public.invoices where id = v_id for update;
    if not found then
      raise exception 'Invoice not found' using errcode = 'P0002';
    end if;
    v_ws := i.workspace_id;
  end if;
  perform app.require_write(v_ws);
  -- Issued invoices are edited only through public.edit_issued_invoice(), which keeps the ledger
  -- entry, payments and number consistent and sets app.invoice_edit for this one call.
  if v_id is not null and i.status <> 'draft'
     and not (i.status = 'issued' and coalesce(current_setting('app.invoice_edit', true), '') = '1') then
    raise exception 'An issued invoice cannot be edited here. Use Edit on the invoice.' using errcode = '22023';
  end if;
  s := app.invoice_settings_row(v_ws);
  if v_type not in ('service', 'product', 'gst', 'project', 'proforma', 'custom', 'quotation') then
    raise exception 'Choose an invoice type' using errcode = '22023';
  end if;
  v_gst := s.gst_registered and (v_type = 'gst' or coalesce((p ->> 'gst_enabled')::boolean, false));
  if v_type = 'gst' and not s.gst_registered then
    raise exception 'Turn on GST registration in Invoice settings to issue a tax invoice' using errcode = '22023';
  end if;
  if v_due is not null and v_due < v_date then
    raise exception 'The due date cannot be before the invoice date' using errcode = '22023';
  end if;
  if v_gstin is not null and v_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
    raise exception 'Enter a valid 15-character client GSTIN' using errcode = '22023';
  end if;
  if v_contractor is not null and not exists (select 1 from public.contractors where id = v_contractor and workspace_id = v_ws) then
    raise exception 'Choose a client from this workspace' using errcode = '22023';
  end if;
  if v_ledger is not null and not exists (select 1 from public.ledgers where id = v_ledger and workspace_id = v_ws and ledger_type <> 'personal') then
    raise exception 'Choose a ledger from this workspace (not a shared account)' using errcode = '22023';
  end if;
  if v_contractor is null and coalesce((p ->> 'save_client')::boolean, false) and v_client is not null then
    insert into public.contractors (workspace_id, name, business_name, phone, email, address, kind, gstin, created_by)
    values (v_ws, v_client, app.clean_text(p ->> 'client_business', 160), app.clean_text(p ->> 'client_phone', 20),
      app.clean_text(p ->> 'client_email', 200), app.clean_text(p ->> 'client_address', 500), 'business', v_gstin, app.uid())
    returning id into v_contractor;
  end if;

  if v_id is null then
    insert into public.invoices (workspace_id, invoice_date, created_by) values (v_ws, v_date, app.uid()) returning id into v_id;
  end if;

  update public.invoices set
    invoice_type = v_type, source = coalesce(nullif(p ->> 'source', ''), source), invoice_no = v_no,
    title = app.clean_text(p ->> 'title', 200), invoice_date = v_date, due_date = v_due,
    payment_terms = app.clean_text(p ->> 'payment_terms', 200), contractor_id = v_contractor, ledger_id = v_ledger,
    client_name = v_client, client_business = app.clean_text(p ->> 'client_business', 160),
    client_contact = app.clean_text(p ->> 'client_contact', 160), client_phone = app.clean_text(p ->> 'client_phone', 20),
    client_email = app.clean_text(p ->> 'client_email', 200), client_address = app.clean_text(p ->> 'client_address', 500),
    client_gstin = v_gstin, client_pan = v_pan, client_state = app.clean_text(p ->> 'client_state', 60),
    client_country = coalesce(app.clean_text(p ->> 'client_country', 60), 'India'),
    place_of_supply = nullif(p ->> 'place_of_supply', ''), gst_enabled = v_gst,
    discount_kind = coalesce(nullif(p ->> 'discount_kind', ''), 'amount'),
    discount_value = coalesce(nullif(p ->> 'discount_value', '')::numeric, 0),
    charge_label = app.clean_text(p ->> 'charge_label', 80), charge_amount = coalesce(nullif(p ->> 'charge_amount', '')::numeric, 0),
    round_off = coalesce((p ->> 'round_off')::boolean, s.round_off),
    notes = app.clean_text(p ->> 'notes', 3000), terms = app.clean_text(p ->> 'terms', 3000), footer = app.clean_text(p ->> 'footer', 300),
    template = nullif(p ->> 'template', ''), payment_config = coalesce(p -> 'payment_config', '{}'::jsonb),
    show_digital_qr = coalesce((p ->> 'show_digital_qr')::boolean, s.show_digital_qr),
    allow_payment_claims = coalesce((p ->> 'allow_payment_claims')::boolean, s.allow_payment_claims),
    show_payment_history = coalesce((p ->> 'show_payment_history')::boolean, s.show_payment_history),
    updated_by = app.uid()
  where id = v_id;

  delete from public.invoice_items where invoice_id = v_id;
  if jsonb_array_length(coalesce(p -> 'items', '[]'::jsonb)) > 200 then
    raise exception 'An invoice can have up to 200 lines' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(coalesce(p -> 'items', '[]'::jsonb)) loop
    v_pos := v_pos + 1;
    if app.clean_text(v_item ->> 'name', 300) is null then
      raise exception 'Line % needs a name', v_pos using errcode = '22023';
    end if;
    insert into public.invoice_items (workspace_id, invoice_id, position, name, description, reference_url, sku, hsn, quantity, unit, rate, discount_percent, tax_rate, section)
    values (v_ws, v_id, v_pos, app.clean_text(v_item ->> 'name', 300), app.clean_text(v_item ->> 'description', 4000),
      app.clean_text(v_item ->> 'reference_url', 300), app.clean_text(v_item ->> 'sku', 40), app.clean_text(v_item ->> 'hsn', 12),
      coalesce(nullif(v_item ->> 'quantity', '')::numeric, 1), app.clean_text(v_item ->> 'unit', 20),
      coalesce(nullif(v_item ->> 'rate', '')::numeric, 0), coalesce(nullif(v_item ->> 'discount_percent', '')::numeric, 0),
      coalesce(nullif(v_item ->> 'tax_rate', '')::numeric, 0), app.clean_text(v_item ->> 'section', 60));
  end loop;
  perform app.recalc_invoice(v_id);
  if coalesce(current_setting('app.invoice_edit', true), '') <> '1' then
    perform app.invoice_event(v_ws, v_id, case when i.id is null then 'created' else 'edited' end);
  end if;
  return v_id;
exception
  when unique_violation then
    raise exception 'Invoice number % is already used in this workspace', v_no using errcode = '22023';
end $$;

create or replace function public.duplicate_invoice(p_id uuid, p_type text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  i public.invoices;
  v_id uuid;
  s public.invoice_settings;
begin
  select * into i from public.invoices where id = p_id;
  if not found then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  perform app.require_write(i.workspace_id);
  s := app.invoice_settings_row(i.workspace_id);
  insert into public.invoices (workspace_id, invoice_type, title, invoice_date, due_date, payment_terms, contractor_id, ledger_id,
    client_name, client_business, client_contact, client_phone, client_email, client_address, client_gstin, client_pan,
    client_state, client_country, place_of_supply, gst_enabled, discount_kind, discount_value, charge_label, charge_amount,
    round_off, notes, terms, footer, template, payment_config, show_digital_qr, allow_payment_claims, show_payment_history,
    duplicated_from, created_by)
  values (i.workspace_id, coalesce(p_type, i.invoice_type), i.title, app.india_today(),
    app.india_today() + case when coalesce(p_type, i.invoice_type) = 'quotation' then s.quotation_valid_days else s.default_due_days end, i.payment_terms, i.contractor_id, i.ledger_id,
    i.client_name, i.client_business, i.client_contact, i.client_phone, i.client_email, i.client_address, i.client_gstin, i.client_pan,
    i.client_state, i.client_country, i.place_of_supply, i.gst_enabled, i.discount_kind, i.discount_value, i.charge_label, i.charge_amount,
    i.round_off, i.notes, i.terms, i.footer, i.template, i.payment_config, i.show_digital_qr, i.allow_payment_claims, i.show_payment_history,
    i.id, app.uid())
  returning id into v_id;
  insert into public.invoice_items (workspace_id, invoice_id, position, name, description, reference_url, sku, hsn, quantity, unit, rate, discount_percent, tax_rate, section)
  select workspace_id, v_id, position, name, description, reference_url, sku, hsn, quantity, unit, rate, discount_percent, tax_rate, section
  from public.invoice_items where invoice_id = p_id;
  perform app.recalc_invoice(v_id);
  perform app.invoice_event(i.workspace_id, v_id, 'created', jsonb_build_object('from', i.invoice_no));
  return v_id;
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
        'cgst_amount', x.cgst_amount, 'sgst_amount', x.sgst_amount, 'igst_amount', x.igst_amount, 'line_total', x.line_total, 'section', x.section) order by x.position), '[]'::jsonb)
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

-- A hidden total stays off the link preview too.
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
    'amount', case when coalesce((i.layout ->> 'hide_total')::boolean, false) then null else i.grand_total end,
    'business', i.seller_snapshot ->> 'business_name',
    'logo_path', coalesce(i.seller_snapshot ->> 'logo_path', s.logo_path),
    'card_color', coalesce(i.card_color, i.client_logo_color, s.card_color, i.seller_snapshot ->> 'brand_color'));
end $$;

