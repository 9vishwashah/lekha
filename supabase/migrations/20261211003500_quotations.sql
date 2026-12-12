-- Quotations: the first step of quotation -> invoice -> receipt.
--
-- A quotation is an invoice row of type 'quotation', so it has the same lines, GST, templates, PDF and
-- share link. It is a price, not a debt: it posts nothing to ledgers, takes no payments, is never
-- overdue (it expires) and shows no payment details. Numbers come from their own series (QT/...).
--
-- public.convert_quotation() makes the draft invoice. invoices.quotation_id ties the two together, and
-- a quotation can have only one invoice that is not cancelled, so a job is never billed twice.
-- Receipts already follow an invoice's payments.
--
-- The functions below are their latest versions with quotations added next to proformas.

alter table public.invoices drop constraint if exists invoices_invoice_type_check;
alter table public.invoices add constraint invoices_invoice_type_check
  check (invoice_type in ('service', 'product', 'gst', 'project', 'proforma', 'custom', 'quotation'));
alter table public.invoices add column if not exists quotation_id uuid;
alter table public.invoices add constraint invoices_quotation_fk foreign key (quotation_id, workspace_id)
  references public.invoices (id, workspace_id) on delete set null (quotation_id);
create unique index invoices_one_per_quotation_idx on public.invoices (quotation_id) where quotation_id is not null and status <> 'cancelled';

alter table public.invoice_settings
  add column if not exists quotation_prefix text not null default 'QT' check (char_length(btrim(quotation_prefix)) between 1 and 20),
  add column if not exists quotation_valid_days integer not null default 15 check (quotation_valid_days between 0 and 365);

alter table public.invoice_sequences drop constraint if exists invoice_sequences_series_check;
alter table public.invoice_sequences add constraint invoice_sequences_series_check check (series in ('invoice', 'proforma', 'receipt', 'quotation'));

create or replace function app.next_invoice_no(s public.invoice_settings, p_series text, p_date date) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_fy text := app.fy_label(p_date, (select fy_start_month from public.workspaces where id = s.workspace_id));
  v_period text := case s.number_reset when 'yearly' then v_fy else 'all' end;
  v_seq integer;
begin
  insert into public.invoice_sequences (workspace_id, series, period, next_number)
  -- Receipts and quotations start at 1 whatever the invoice series starts at.
  values (s.workspace_id, p_series, v_period, case when p_series in ('receipt', 'quotation') then 2 else s.number_start + 1 end)
  on conflict (workspace_id, series, period) do update set next_number = public.invoice_sequences.next_number + 1
  returning next_number - 1 into v_seq;
  return replace(replace(replace(replace(replace(s.number_format,
    '{PREFIX}', case p_series when 'proforma' then s.proforma_prefix when 'receipt' then s.receipt_prefix when 'quotation' then s.quotation_prefix else s.number_prefix end),
    '{FY}', v_fy),
    '{YYYY}', extract(year from p_date)::int::text),
    '{MM}', lpad(extract(month from p_date)::int::text, 2, '0')),
    '{SEQ}', lpad(v_seq::text, s.number_padding, '0'));
end $$;

-- Mirrors invoiceStatus() in src/lib/domain/invoice.ts. Accepted: an invoice was made from it.
create or replace function app.invoice_status(i public.invoices, p_today date) returns text
language sql stable set search_path = '' as $$
  select case
    when i.status = 'cancelled' then 'cancelled'
    when i.status = 'draft' then 'draft'
    when i.invoice_type = 'quotation' and exists (select 1 from public.invoices v where v.quotation_id = i.id and v.status <> 'cancelled') then 'accepted'
    when i.invoice_type = 'quotation' and i.due_date is not null and i.due_date < p_today then 'expired'
    when i.grand_total > 0 and i.amount_received >= i.grand_total then 'paid'
    when i.invoice_type not in ('proforma', 'quotation') and i.due_date is not null and i.due_date < p_today then 'overdue'
    when i.amount_received > 0 then 'partial'
    when i.first_viewed_at is not null then 'viewed'
    when i.sent_at is not null then 'sent'
    else 'issued' end
$$;

-- A quotation never shows how to pay. The choice is kept and carried to its invoice.
create or replace function app.effective_payment(i public.invoices) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_profile public.invoice_payment_profiles;
begin
  if i.invoice_type = 'quotation' then
    return '{}'::jsonb;
  end if;
  if coalesce(i.payment_snapshot, '{}'::jsonb) <> '{}'::jsonb then
    return i.payment_snapshot;
  end if;
  if coalesce((i.payment_config ->> 'none')::boolean, false) then
    return '{}'::jsonb;
  end if;
  select p.* into v_profile from public.invoice_payment_profiles p
  left join public.invoice_settings s on s.workspace_id = p.workspace_id
  where p.workspace_id = i.workspace_id and not p.is_archived
  order by (p.id = s.default_profile_id) desc nulls last, p.created_at
  limit 1;
  if v_profile.id is null then
    return '{}'::jsonb;
  end if;
  return app.payment_snapshot(i.workspace_id, jsonb_build_object('profile_id', v_profile.id, 'upi', true, 'bank', true,
    'qr_mode', case when v_profile.upi_qr_path is not null then 'fixed' else 'dynamic' end));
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
    insert into public.invoice_items (workspace_id, invoice_id, position, name, description, reference_url, sku, hsn, quantity, unit, rate, discount_percent, tax_rate)
    values (v_ws, v_id, v_pos, app.clean_text(v_item ->> 'name', 300), app.clean_text(v_item ->> 'description', 4000),
      app.clean_text(v_item ->> 'reference_url', 300), app.clean_text(v_item ->> 'sku', 40), app.clean_text(v_item ->> 'hsn', 12),
      coalesce(nullif(v_item ->> 'quantity', '')::numeric, 1), app.clean_text(v_item ->> 'unit', 20),
      coalesce(nullif(v_item ->> 'rate', '')::numeric, 0), coalesce(nullif(v_item ->> 'discount_percent', '')::numeric, 0),
      coalesce(nullif(v_item ->> 'tax_rate', '')::numeric, 0));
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

create or replace function public.edit_issued_invoice(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  i public.invoices;
  n public.invoices;
  s public.invoice_settings;
  v_missing integer;
  v_body jsonb;
begin
  select * into i from public.invoices where id = v_id for update;
  if not found then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  perform app.require_write(i.workspace_id);
  if i.status = 'cancelled' then
    raise exception 'A cancelled invoice cannot be edited. Duplicate it instead.' using errcode = '22023';
  end if;
  if i.status <> 'issued' then
    raise exception 'This invoice is still a draft. Save it normally.' using errcode = '22023';
  end if;
  if nullif(p ->> 'ledger_id', '')::uuid is distinct from i.ledger_id then
    raise exception 'An issued invoice stays on its ledger. To move it, cancel it and issue a new one.' using errcode = '22023';
  end if;
  if coalesce(nullif(p ->> 'invoice_type', ''), i.invoice_type) <> i.invoice_type
     and 'quotation' in (i.invoice_type, p ->> 'invoice_type') then
    raise exception 'A quotation cannot become an invoice by editing (or the other way). Use Create invoice on the quotation.' using errcode = '22023';
  end if;
  if (coalesce(nullif(p ->> 'invoice_type', ''), i.invoice_type) = 'proforma') <> (i.invoice_type = 'proforma') then
    raise exception 'A proforma cannot become an invoice by editing (or the other way). Duplicate it as the other type.' using errcode = '22023';
  end if;

  -- The invoice keeps its number unless a new one is typed.
  v_body := p || jsonb_build_object('invoice_no', coalesce(nullif(btrim(p ->> 'invoice_no'), ''), i.invoice_no), 'source', i.source);
  perform set_config('app.invoice_edit', '1', true);
  perform public.save_invoice(v_body);
  perform set_config('app.invoice_edit', '', true);

  select * into n from public.invoices where id = v_id;
  s := app.invoice_settings_row(n.workspace_id);
  if n.client_name is null then
    raise exception 'Add the client' using errcode = '22023';
  end if;
  if not exists (select 1 from public.invoice_items where invoice_id = v_id) or n.grand_total <= 0 then
    raise exception 'The invoice total must be more than zero' using errcode = '22023';
  end if;
  if n.grand_total < n.amount_received then
    raise exception 'The new total (₹%) is less than what was already received (₹%). Delete or reverse a payment first.', n.grand_total, n.amount_received using errcode = '22023';
  end if;
  if n.invoice_type = 'gst' then
    if s.gstin is null then
      raise exception 'A tax invoice needs your GSTIN. Add it in Invoice settings.' using errcode = '22023';
    end if;
    if n.place_of_supply is null then
      raise exception 'A tax invoice needs the place of supply' using errcode = '22023';
    end if;
    select count(*) into v_missing from public.invoice_items where invoice_id = v_id and hsn is null;
    if v_missing > 0 then
      raise exception 'Every line on a tax invoice needs an HSN or SAC code' using errcode = '22023';
    end if;
  end if;

  update public.invoices set payment_snapshot = app.payment_snapshot(n.workspace_id, n.payment_config), updated_by = app.uid()
  where id = v_id;

  -- The receivable on the ledger follows the invoice.
  if n.transaction_id is not null then
    perform app.lock_ledger(n.ledger_id, false);
    perform set_config('app.invoice_op', '1', true);
    update public.transactions set
      amount = n.grand_total, txn_date = n.invoice_date,
      description = 'Invoice ' || n.invoice_no || coalesce(' · ' || n.title, ''),
      counterparty = n.client_name, reference_no = left(n.invoice_no, 80), updated_by = app.uid()
    where id = n.transaction_id;
    perform set_config('app.invoice_op', '', true);
  end if;

  perform app.refresh_invoice_money(v_id);
  perform app.invoice_event(n.workspace_id, v_id, 'edited',
    jsonb_build_object('after_issue', true, 'invoice_no', n.invoice_no, 'old_total', i.grand_total, 'new_total', n.grand_total));
  return v_id;
end $$;

create or replace function public.issue_invoice(p_id uuid, p_token text, p_ciphertext text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  i public.invoices;
  s public.invoice_settings;
  v_no text;
  v_txn uuid;
  v_missing integer;
  v_seller jsonb;
begin
  select * into i from public.invoices where id = p_id for update;
  if not found then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  perform app.require_write(i.workspace_id);
  perform app.require_token(p_token);
  if i.status <> 'draft' then
    raise exception 'This invoice has already been issued' using errcode = '22023';
  end if;
  if i.client_name is null then
    raise exception 'Add the client before issuing' using errcode = '22023';
  end if;
  if not exists (select 1 from public.invoice_items where invoice_id = p_id) or i.grand_total <= 0 then
    raise exception 'The invoice total must be more than zero' using errcode = '22023';
  end if;
  s := app.invoice_settings_row(i.workspace_id);
  if s.business_name is null then
    raise exception 'Add your business name in Invoice settings first' using errcode = '22023';
  end if;
  if i.source = 'uploaded' and not exists (select 1 from public.invoice_attachments where invoice_id = p_id and role = 'original') then
    raise exception 'Upload the original invoice first' using errcode = '22023';
  end if;
  if i.invoice_type = 'gst' then
    if s.gstin is null then
      raise exception 'A tax invoice needs your GSTIN. Add it in Invoice settings.' using errcode = '22023';
    end if;
    if i.place_of_supply is null then
      raise exception 'A tax invoice needs the place of supply' using errcode = '22023';
    end if;
    select count(*) into v_missing from public.invoice_items where invoice_id = p_id and hsn is null;
    if v_missing > 0 then
      raise exception 'Every line on a tax invoice needs an HSN or SAC code' using errcode = '22023';
    end if;
  end if;

  perform app.recalc_invoice(p_id);
  select * into i from public.invoices where id = p_id;
  v_no := coalesce(i.invoice_no, app.next_invoice_no(s, case when i.invoice_type in ('proforma', 'quotation') then i.invoice_type else 'invoice' end, i.invoice_date));
  v_seller := app.seller_snapshot(s);

  update public.invoices set status = 'issued', invoice_no = v_no, seller_snapshot = v_seller,
    payment_snapshot = app.payment_snapshot(i.workspace_id, i.payment_config),
    template = coalesce(template, s.template), issued_at = now(), issued_by = app.uid(), updated_by = app.uid()
  where id = p_id;

  -- The receivable. Non-cash: raises what the party owes, moves no money. Proformas and quotations post nothing.
  if i.ledger_id is not null and i.invoice_type not in ('proforma', 'quotation') then
    perform app.lock_ledger(i.ledger_id, false);
    v_txn := app.insert_txn(i.ledger_id, i.workspace_id, i.invoice_date, 'out', i.grand_total, 'invoice',
      jsonb_build_object('description', 'Invoice ' || v_no || coalesce(' · ' || i.title, ''), 'counterparty', i.client_name, 'reference_no', left(v_no, 80)),
      'posted', 'member', 'invoice:' || p_id::text);
    update public.invoices set transaction_id = v_txn where id = p_id;
  end if;

  insert into public.invoice_share_links (workspace_id, invoice_id, token_hash, token_ciphertext, token_hint, created_by)
  values (i.workspace_id, p_id, app.token_hash(p_token), p_ciphertext, right(p_token, 4), app.uid());

  perform app.invoice_event(i.workspace_id, p_id, 'issued', jsonb_build_object('invoice_no', v_no, 'total', i.grand_total));
  return jsonb_build_object('invoice_no', v_no);
exception
  when unique_violation then
    raise exception 'Invoice number % is already used in this workspace', v_no using errcode = '22023';
end $$;

create or replace function app.apply_invoice_payment(
  p_invoice uuid, p_amount numeric, p_date date, p_mode text, p_reference text, p_notes text,
  p_source text, p_idem text, p_allow_excess boolean, p_via text, p_wallet uuid, p_tds numeric
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  i public.invoices;
  v_balance numeric;
  v_ref text := app.clean_text(p_reference, 80);
  v_other text;
  v_id uuid;
  v_txn uuid;
  v_host text;
  v_target uuid;
  v_tds numeric := coalesce(p_tds, 0);
  v_tds_txn uuid;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if i.status <> 'issued' then
    raise exception 'Payments can only be recorded on an issued invoice' using errcode = '22023';
  end if;
  if i.invoice_type = 'quotation' then
    raise exception 'A quotation takes no payments. Create the invoice from it first.' using errcode = '22023';
  end if;
  if i.invoice_type = 'proforma' then
    raise exception 'A proforma is not a final invoice. Convert it to an invoice to record payments.' using errcode = '22023';
  end if;
  v_balance := i.grand_total - i.amount_received;
  if v_tds < 0 then
    raise exception 'Enter the TDS deducted as a positive amount' using errcode = '22023';
  end if;
  if p_amount + v_tds > v_balance and not p_allow_excess then
    raise exception 'That is more than the balance of ₹%. Confirm it as an excess payment if it is right.', v_balance using errcode = '22023';
  end if;
  if v_ref is not null then
    select x.invoice_no into v_other from public.invoice_payments p join public.invoices x on x.id = p.invoice_id
    where p.workspace_id = i.workspace_id and lower(p.reference) = lower(v_ref) and p.status = 'confirmed';
    if v_other is not null then
      raise exception 'Reference % is already recorded on invoice %', v_ref, v_other using errcode = '22023';
    end if;
  end if;
  if p_wallet is not null then
    perform app.lock_cash_ledger(p_wallet, i.workspace_id);
  end if;

  v_id := gen_random_uuid();
  select perspective into v_host from public.ledgers where id = i.ledger_id;
  -- On a party ledger the receipt sits there and names the wallet. Otherwise it is the wallet's own
  -- entry. With neither, the payment is still counted, as money not yet in a wallet.
  v_target := case when v_host = 'party' then i.ledger_id else coalesce(p_wallet, i.ledger_id) end;
  if v_target is not null then
    perform 1 from public.ledgers where id = v_target for update;
    v_txn := app.insert_txn(v_target, i.workspace_id, p_date, 'in', p_amount, 'regular',
      jsonb_build_object('description', 'Payment for invoice ' || i.invoice_no, 'counterparty', i.client_name,
        'payment_mode', p_mode, 'reference_no', coalesce(v_ref, left(i.invoice_no, 80)),
        'wallet_ledger_id', case when v_host = 'party' then p_wallet end),
      'posted', p_via, 'invpay:' || v_id::text);
  end if;
  -- On a client ledger the TDS also settles: one non-cash entry beside the receipt.
  if v_tds > 0 and v_host = 'party' then
    v_tds_txn := app.insert_txn(i.ledger_id, i.workspace_id, p_date, 'in', v_tds, 'tds_credit',
      jsonb_build_object('description', 'TDS deducted on invoice ' || i.invoice_no, 'counterparty', i.client_name,
        'reference_no', coalesce(v_ref, left(i.invoice_no, 80))),
      'posted', p_via, 'invtds:' || v_id::text);
  end if;
  insert into public.invoice_payments (id, workspace_id, invoice_id, amount, paid_on, mode, reference, notes, source,
    transaction_id, idempotency_key, created_by, tds_deducted, tds_transaction_id)
  values (v_id, i.workspace_id, p_invoice, p_amount, p_date, p_mode, v_ref, app.clean_text(p_notes, 1000), p_source,
    v_txn, p_idem, app.uid(), v_tds, v_tds_txn);
  perform app.refresh_invoice_money(p_invoice);
  perform app.invoice_event(i.workspace_id, p_invoice, 'payment_recorded',
    jsonb_build_object('amount', p_amount, 'tds', v_tds, 'source', p_source, 'mode', p_mode));
  return v_id;
end $$;

create or replace function public.record_invoice_reminder(p_invoice uuid, p_stage text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  i public.invoices;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if not found then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  perform app.require_write(i.workspace_id);
  if i.status <> 'issued' or i.invoice_type in ('proforma', 'quotation') or i.amount_received >= i.grand_total then
    raise exception 'There is nothing to remind about on this invoice' using errcode = '22023';
  end if;
  insert into public.invoice_reminders (workspace_id, invoice_id, stage, outstanding, sent_by)
  values (i.workspace_id, p_invoice, p_stage, i.grand_total - i.amount_received, app.uid());
  update public.invoices set last_reminder_at = now(), sent_at = coalesce(sent_at, now()) where id = p_invoice;
  perform app.invoice_event(i.workspace_id, p_invoice, 'reminder', jsonb_build_object('stage', p_stage));
end $$;

create or replace function public.submit_payment_claim(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  i public.invoices := app.invoice_by_token(p_token);
  v_id uuid := gen_random_uuid();
  v_path text;
  v_mime text := nullif(p ->> 'proof_mime', '');
begin
  if i.id is null or not i.allow_payment_claims or i.invoice_type in ('proforma', 'quotation') then
    raise exception 'This invoice is not accepting payment notes' using errcode = '22023';
  end if;
  if (select count(*) from public.invoice_payment_submissions where invoice_id = i.id and status = 'pending') >= 10 then
    raise exception 'Several notes are already waiting for review. Please contact the business.' using errcode = '22023';
  end if;
  if v_mime is not null and v_mime not in ('image/png', 'image/jpeg', 'application/pdf') then
    raise exception 'Attach a JPG, PNG or PDF' using errcode = '22023';
  end if;
  if v_mime is not null then
    v_path := i.workspace_id::text || '/' || i.id::text || '/proofs/' || encode(sha256(convert_to(v_id::text || p_token, 'UTF8')), 'hex');
  end if;
  insert into public.invoice_payment_submissions (id, workspace_id, invoice_id, amount, paid_on, mode, reference, message, proof_path, proof_mime)
  values (v_id, i.workspace_id, i.id, app.money(p ->> 'amount', 'Amount'), app.txn_date(p ->> 'paid_on'), app.payment_mode(p ->> 'mode'),
    app.clean_text(p ->> 'reference', 80), app.clean_text(p ->> 'message', 500), v_path, v_mime);
  perform app.invoice_event(i.workspace_id, i.id, 'claim_submitted', jsonb_build_object('amount', p ->> 'amount'), 'client');
  return jsonb_build_object('proof_path', v_path);
end $$;

create or replace function public.delete_ledger(p_ledger uuid, p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.ledgers;
  v_rows uuid[];
  v_n integer;
  v_what text;
  v_files text[];
begin
  select * into v from public.ledgers where id = p_ledger for update;
  if not found then
    raise exception 'Ledger not found' using errcode = 'P0002';
  end if;
  perform app.require_admin(v.workspace_id);
  if lower(btrim(coalesce(p_confirm, ''))) <> lower(btrim(v.name)) then
    raise exception 'Type the ledger name exactly to delete it' using errcode = '22023';
  end if;
  select coalesce(array_agg(id), '{}') into v_rows from public.transactions where ledger_id = p_ledger;

  -- Anything still counting that lives outside this ledger blocks the delete.
  select string_agg(coalesce(invoice_no, 'a draft'), ', ') into v_what from public.invoices
  where (ledger_id = p_ledger or transaction_id = any (v_rows)) and status = 'issued' and invoice_type not in ('proforma', 'quotation');
  if v_what is not null then
    raise exception 'Invoice % is posted to this ledger. Cancel it first, or keep the ledger.', v_what using errcode = '22023';
  end if;
  select count(*) into v_n from public.invoice_payments where status = 'confirmed' and transaction_id = any (v_rows);
  if v_n > 0 then
    raise exception '% invoice payment(s) went into this ledger. Delete them on the invoice first.', v_n using errcode = '22023';
  end if;
  select count(*) into v_n from public.expenses where status = 'active' and (ledger_id = p_ledger or transaction_id = any (v_rows));
  if v_n > 0 then
    raise exception '% expense(s) were paid from this ledger. Delete them in Expenses first.', v_n using errcode = '22023';
  end if;
  select count(*) into v_n from public.split_groups where status = 'active' and transaction_id = any (v_rows);
  if v_n > 0 then
    raise exception '% split expense(s) were paid from this ledger. Delete them in Expenses first.', v_n using errcode = '22023';
  end if;
  select count(*) into v_n from public.advances where status = 'active' and (ledger_id = p_ledger or transaction_id = any (v_rows));
  if v_n > 0 then
    raise exception '% advance(s) were paid from this ledger. Delete them in Advances first.', v_n using errcode = '22023';
  end if;
  select count(*) into v_n from public.advance_allocations
  where status = 'active' and (transaction_id = any (v_rows) or bill_transaction_id = any (v_rows));
  if v_n > 0 then
    raise exception '% advance recovery or adjustment(s) use this ledger. Delete them on the advance first.', v_n using errcode = '22023';
  end if;
  select count(*) into v_n from public.settlements where status = 'posted' and transaction_id = any (v_rows);
  if v_n > 0 then
    raise exception '% client payment(s) went through this ledger. Delete them on the client page first.', v_n using errcode = '22023';
  end if;
  select count(*) into v_n from public.transactions where wallet_ledger_id = p_ledger and status = 'posted' and ledger_id <> p_ledger;
  if v_n > 0 then
    raise exception '% entr(ies) on client ledgers went through this wallet. Choose another wallet on them first.', v_n using errcode = '22023';
  end if;
  select count(*) into v_n from public.shared_expenses where ledger_id = p_ledger and status = 'posted' and split_group_id is not null;
  if v_n > 0 then
    raise exception '% expense(s) here are part of a split with other people. Delete the split first.', v_n using errcode = '22023';
  end if;

  -- What is left outside only mentions the ledger and counts for nothing: unlink it, keep it.
  update public.invoices set ledger_id = null, transaction_id = null
  where ledger_id = p_ledger or transaction_id = any (v_rows);
  update public.invoice_payments set transaction_id = case when transaction_id = any (v_rows) then null else transaction_id end,
    reversal_transaction_id = case when reversal_transaction_id = any (v_rows) then null else reversal_transaction_id end
  where transaction_id = any (v_rows) or reversal_transaction_id = any (v_rows);
  update public.expenses set ledger_id = null, transaction_id = null where ledger_id = p_ledger or transaction_id = any (v_rows);
  update public.split_groups set transaction_id = null where transaction_id = any (v_rows);
  update public.advances set ledger_id = null, transaction_id = null where ledger_id = p_ledger or transaction_id = any (v_rows);
  update public.advance_allocations set
    transaction_id = case when transaction_id = any (v_rows) then null else transaction_id end,
    bill_transaction_id = case when bill_transaction_id = any (v_rows) then null else bill_transaction_id end
  where transaction_id = any (v_rows) or bill_transaction_id = any (v_rows);
  update public.settlements set transaction_id = null where transaction_id = any (v_rows) and ledger_id <> p_ledger;
  update public.transactions set wallet_ledger_id = null where wallet_ledger_id = p_ledger and ledger_id <> p_ledger;

  -- Then the ledger and everything in it. The audit log keeps a record of each row removed.
  select coalesce(array_agg(storage_path), '{}') into v_files from public.attachments where ledger_id = p_ledger;
  delete from public.attachments where ledger_id = p_ledger;
  delete from public.ledger_collaborators where ledger_id = p_ledger;
  delete from public.invitations where ledger_id = p_ledger;
  delete from public.share_links where ledger_id = p_ledger;
  delete from public.settlements where ledger_id = p_ledger;
  delete from public.shared_expenses where ledger_id = p_ledger;
  delete from public.transactions where ledger_id = p_ledger;
  delete from public.import_batches where ledger_id = p_ledger;
  delete from public.ledger_participants where ledger_id = p_ledger;
  delete from public.ledgers where id = p_ledger;
  return jsonb_build_object('name', v.name, 'entries', coalesce(array_length(v_rows, 1), 0), 'files', to_jsonb(v_files));
end $$;

create or replace function app.client_balance(p_contractor uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  with c as (select id, workspace_id from public.contractors where id = p_contractor),
  party as (
    select coalesce(sum(l.opening_balance), 0) + coalesce(sum((
      select coalesce(sum(case when t.direction = 'out' then t.amount else -t.amount end), 0)
      from public.transactions t where t.ledger_id = l.id and t.status = 'posted' and t.affects_party)), 0) as v
    from public.ledgers l, c
    where l.workspace_id = c.workspace_id and l.contractor_id = c.id and l.perspective = 'party' and l.status = 'active'
  ),
  inv as (
    select coalesce(sum(i.grand_total - i.amount_received), 0) as v
    from public.invoices i, c
    where i.workspace_id = c.workspace_id and i.contractor_id = c.id and i.status = 'issued' and i.invoice_type not in ('proforma', 'quotation')
      and not exists (select 1 from public.transactions t join public.ledgers l on l.id = t.ledger_id
                      where t.id = i.transaction_id and l.perspective = 'party')
  ),
  adv as (
    select coalesce(sum(a.amount - coalesce((select sum(x.amount) from public.advance_allocations x where x.advance_id = a.id and x.status = 'active'), 0)), 0) as v
    from public.advances a, c
    where a.workspace_id = c.workspace_id and a.contractor_id = c.id and a.status = 'active'
      and not exists (select 1 from public.ledgers l where l.id = a.ledger_id and l.perspective = 'party')
  ),
  shared as (
    -- Two-person accounts: what the client's side is short is what they owe the owner.
    select coalesce(sum(-(
      coalesce((select sum(py.amount_paid) from public.shared_expense_payers py join public.shared_expenses e on e.id = py.shared_expense_id where py.participant_id = p.id and e.status = 'posted'), 0)
      - coalesce((select sum(sh.share_amount) from public.shared_expense_shares sh join public.shared_expenses e on e.id = sh.shared_expense_id where sh.participant_id = p.id and e.status = 'posted'), 0)
      + coalesce((select sum(s.amount) from public.settlements s where s.from_participant_id = p.id and s.status = 'posted'), 0)
      - coalesce((select sum(s.amount) from public.settlements s where s.to_participant_id = p.id and s.status = 'posted'), 0)
    )), 0) as v
    from public.ledger_participants p join public.ledgers l on l.id = p.ledger_id, c
    where l.workspace_id = c.workspace_id and p.contractor_id = c.id and l.ledger_type = 'personal' and l.status = 'active'
      and (select count(*) from public.ledger_participants q where q.ledger_id = l.id) = 2
  )
  select (select v from party) + (select v from inv) + (select v from adv) + (select v from shared)
$$;

create or replace function public.refresh_my_reminders() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid text := app.uid();
  r record;
begin
  if v_uid is null then
    return;
  end if;
  for r in
    select i.id, i.workspace_id, i.invoice_no, i.client_name, i.grand_total - i.amount_received as due, i.due_date
    from public.invoices i join public.workspace_members m on m.workspace_id = i.workspace_id and m.user_id = v_uid and m.role <> 'viewer'
    where i.status = 'issued' and i.invoice_type not in ('proforma', 'quotation') and i.due_date < app.india_today() and i.grand_total > i.amount_received
  loop
    insert into public.notifications (user_id, workspace_id, kind, actor_name, subject, amount, direction, detail, href, dedupe_key)
    values (v_uid, r.workspace_id, 'invoice_overdue', r.client_name, 'Invoice ' || coalesce(r.invoice_no, ''), r.due, 'in',
      'Was due ' || to_char(r.due_date, 'DD Mon YYYY'), '/invoices/' || r.id::text, 'overdue:' || r.id::text)
    on conflict (user_id, dedupe_key) do nothing;
  end loop;
  for r in
    select a.id, a.workspace_id, a.amount, a.expected_recovery_date, c.name
    from public.advances a join public.workspace_members m on m.workspace_id = a.workspace_id and m.user_id = v_uid and m.role <> 'viewer'
    left join public.contractors c on c.id = a.contractor_id
    where a.status = 'active' and a.expected_recovery_date < app.india_today()
  loop
    insert into public.notifications (user_id, workspace_id, kind, actor_name, subject, amount, direction, detail, href, dedupe_key)
    values (v_uid, r.workspace_id, 'advance_due', r.name, 'Advance', r.amount, 'in',
      'Expected back by ' || to_char(r.expected_recovery_date, 'DD Mon YYYY'), '/advances/' || r.id::text, 'advance:' || r.id::text)
    on conflict (user_id, dedupe_key) do nothing;
  end loop;
  -- Keep it light: read notifications older than 90 days are cleared.
  delete from public.notifications where user_id = v_uid and read_at is not null and created_at < now() - interval '90 days';
end $$;

create or replace function app.notify_invoice_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  i public.invoices;
begin
  if new.actor_type <> 'client' or new.event not in ('viewed', 'claim_submitted') then
    return null;
  end if;
  select * into i from public.invoices where id = new.invoice_id;
  perform app.notify(app.workspace_writers(i.workspace_id), i.workspace_id,
    case when new.event = 'viewed' then 'invoice_viewed' else 'invoice_claim' end,
    i.client_name, case when i.invoice_type = 'quotation' then 'Quotation ' else 'Invoice ' end || coalesce(i.invoice_no, ''), nullif(new.detail ->> 'amount', '')::numeric, case when new.event = 'claim_submitted' then 'in' end,
    null, '/invoices/' || i.id::text, new.event || ':' || new.id::text);
  return null;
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
  insert into public.invoice_items (workspace_id, invoice_id, position, name, description, reference_url, sku, hsn, quantity, unit, rate, discount_percent, tax_rate)
  select workspace_id, v_id, position, name, description, reference_url, sku, hsn, quantity, unit, rate, discount_percent, tax_rate
  from public.invoice_items where invoice_id = p_id;
  perform app.recalc_invoice(v_id);
  perform app.invoice_event(i.workspace_id, v_id, 'created', jsonb_build_object('from', i.invoice_no));
  return v_id;
end $$;

-- The client said yes: a draft invoice with everything from the quotation. Asking again returns the
-- same invoice, unless that one was cancelled.
create or replace function public.convert_quotation(p_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  q public.invoices;
  v_id uuid;
begin
  select * into q from public.invoices where id = p_id for update;
  if not found then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  perform app.require_write(q.workspace_id);
  if q.invoice_type <> 'quotation' then
    raise exception 'Only a quotation can be turned into an invoice' using errcode = '22023';
  end if;
  if q.status <> 'issued' then
    raise exception 'Finish the quotation first. A draft or cancelled one cannot be invoiced.' using errcode = '22023';
  end if;
  select id into v_id from public.invoices where quotation_id = p_id and status <> 'cancelled';
  if v_id is not null then
    return v_id;
  end if;
  v_id := public.duplicate_invoice(p_id, case when q.gst_enabled then 'gst' else 'service' end);
  update public.invoices set quotation_id = p_id where id = v_id;
  perform app.invoice_event(q.workspace_id, p_id, 'converted');
  return v_id;
end $$;

create or replace function public.set_quotation_settings(p_workspace uuid, p_prefix text, p_valid_days integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_admin(p_workspace);
  perform app.invoice_settings_row(p_workspace);
  update public.invoice_settings set
    quotation_prefix = coalesce(app.clean_text(p_prefix, 20), quotation_prefix),
    quotation_valid_days = coalesce(p_valid_days, quotation_valid_days)
  where workspace_id = p_workspace;
end $$;

revoke all on function public.convert_quotation(uuid), public.set_quotation_settings(uuid, text, integer) from public, anon;
grant execute on function public.convert_quotation(uuid), public.set_quotation_settings(uuid, text, integer) to authenticated;
