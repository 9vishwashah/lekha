-- Invoice layout: an option to leave the total off the document.
--
--   layout.hide_total = true  ->  the preview, PDF and client page show the lines and their amounts,
--   but not the subtotal, tax, grand total or amount in words. Presentation only: the invoice still
--   has its total, and the ledger, balance and payment details use it as before.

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
      'hide_total', case when v_hide then true end)),
    updated_by = app.uid()
  where id = p_id;
  -- Remembered so the next invoice can use the same letterhead with one tap.
  if v_head is not null then
    update public.invoice_settings set letterhead_path = v_head where workspace_id = i.workspace_id;
  end if;
end $$;
