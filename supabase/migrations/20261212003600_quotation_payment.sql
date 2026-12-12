-- A quotation shows the payment details chosen on it, so the client can pay the advance.
-- It still takes no payments or claims: those are recorded on its invoice.
create or replace function app.effective_payment(i public.invoices) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_profile public.invoice_payment_profiles;
begin
  if coalesce(i.payment_snapshot, '{}'::jsonb) <> '{}'::jsonb then
    return i.payment_snapshot;
  end if;
  -- A quotation saved before this change shows only what was chosen on it.
  if i.invoice_type = 'quotation' or coalesce((i.payment_config ->> 'none')::boolean, false) then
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

revoke all on function app.effective_payment(public.invoices) from public, anon, authenticated;
