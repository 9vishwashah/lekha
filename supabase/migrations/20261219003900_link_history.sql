-- Entries made before a friend joined Lekha, when the friend is the one who links first.
--
-- Linking from your side opened your shared accounts to them. When they added you by username
-- instead, you got a linked card but your earlier entries stayed closed: either on that same card
-- (its name matched theirs) or on the card you had typed by hand, next to a new duplicate.
--
-- Anyone can choose any name on Lekha, so a matching name alone must not open your books. You get
-- a notification and a one-tap question on the client page; saying yes opens the entries.

-- Places this card holds in shared accounts that its linked account could take but has not.
create or replace function app.has_unopened_places(p_contractor uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.contractors c
    join public.ledger_participants lp on lp.contractor_id = c.id and lp.user_id is null
    where c.id = p_contractor and c.linked_user_id is not null
      and not exists (select 1 from public.ledger_participants o where o.ledger_id = lp.ledger_id and o.user_id = c.linked_user_id)
      and not exists (select 1 from public.workspace_members m where m.workspace_id = c.workspace_id and m.user_id = c.linked_user_id))
$$;

create or replace function app.open_client_places(p_contractor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.contractors;
  p record;
begin
  select * into c from public.contractors where id = p_contractor;
  if c.linked_user_id is null then
    return;
  end if;
  for p in select id from public.ledger_participants where contractor_id = c.id and user_id is null loop
    perform app.join_as_participant(p.id, c.linked_user_id, app.uid());
  end loop;
end $$;

create or replace function app.card_is_empty(p_contractor uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.ledger_participants where contractor_id = p_contractor)
    and not exists (select 1 from public.ledgers where contractor_id = p_contractor)
    and not exists (select 1 from public.expenses where contractor_id = p_contractor)
    and not exists (select 1 from public.advances where contractor_id = p_contractor)
    and not exists (select 1 from public.invoices where contractor_id = p_contractor)
    and not exists (select 1 from public.split_groups where paid_by_contractor_id = p_contractor)
$$;

-- The other card that looks like the same person: one linked and still empty, the other typed by
-- hand. Matched on first name or phone number. Works from either card.
create or replace function app.same_person_card(p_contractor uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select o.id
  from public.contractors c
  join public.contractors o on o.workspace_id = c.workspace_id and o.id <> c.id
    and (o.linked_user_id is null) <> (c.linked_user_id is null)
  cross join lateral (select case when c.linked_user_id is null then o.id else c.id end as id, coalesce(c.linked_user_id, o.linked_user_id) as user_id) f
  left join public.user_profiles u on u.user_id = f.user_id
  where c.id = p_contractor and c.is_active and o.is_active and c.merged_into is null and o.merged_into is null
    and app.card_is_empty(f.id)
    and (split_part(lower(btrim(c.name)), ' ', 1) = split_part(lower(btrim(o.name)), ' ', 1)
      or app.phone_key(u.phone) = app.phone_key(case when c.linked_user_id is null then c.phone else o.phone end))
  order by (app.phone_key(u.phone) = app.phone_key(case when c.linked_user_id is null then c.phone else o.phone end)) desc nulls last,
    exists (select 1 from public.ledger_participants where contractor_id = o.id) desc, o.created_at, o.id
  limit 1
$$;

-- What the client page should ask, if anything.
create or replace function public.client_history_prompt(p_contractor uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.contractors;
  o public.contractors;
begin
  select * into c from public.contractors where id = p_contractor;
  if not found then
    raise exception 'Client not found' using errcode = 'P0002';
  end if;
  perform app.require_write(c.workspace_id);
  if app.has_unopened_places(c.id) then
    return jsonb_build_object('kind', 'open', 'card_id', c.id, 'card_name', c.name, 'user_id', c.linked_user_id);
  end if;
  select * into o from public.contractors where id = app.same_person_card(c.id);
  if o.id is null then
    return null;
  end if;
  return jsonb_build_object('kind', 'merge', 'user_id', coalesce(c.linked_user_id, o.linked_user_id),
    'card_id', case when c.linked_user_id is null then c.id else o.id end,
    'card_name', case when c.linked_user_id is null then c.name else o.name end,
    'linked_id', case when c.linked_user_id is null then o.id else c.id end);
end $$;

-- "Yes, that's them": the linked account sees everything already recorded on this card.
create or replace function public.open_client_history(p_contractor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.contractors;
begin
  select * into c from public.contractors where id = p_contractor for update;
  if not found then
    raise exception 'Client not found' using errcode = 'P0002';
  end if;
  perform app.require_write(c.workspace_id);
  perform app.open_client_places(c.id);
end $$;

-- As before, plus the notification.
create or replace function app.ensure_reciprocal_client(p_contractor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.contractors;
  w public.workspaces;
  v_them text;
  v_ws uuid;
  v_name text;
  v_card uuid;
  v_old public.contractors;
begin
  select * into c from public.contractors where id = p_contractor;
  if c.id is null or c.linked_user_id is null or c.merged_into is not null then
    return;
  end if;
  v_them := c.linked_user_id;
  select * into w from public.workspaces where id = c.workspace_id;
  if v_them = w.owner_user_id
     or exists (select 1 from public.workspace_members where workspace_id = w.id and user_id = v_them) then
    return; -- yourself, or a teammate who already sees this workspace
  end if;
  if exists (select 1 from public.contractors x join public.workspaces y on y.id = x.workspace_id
             where x.linked_user_id = w.owner_user_id and y.owner_user_id = v_them) then
    return;
  end if;
  select id into v_ws from public.workspaces where owner_user_id = v_them order by created_at, id limit 1;
  if v_ws is null then
    return; -- no workspace yet: creating one picks this up
  end if;
  v_name := left(app.real_name_for(w.owner_user_id, w.id), 160);
  -- They may already have you as a client they typed in by hand.
  select id into v_card from public.contractors
  where workspace_id = v_ws and linked_user_id is null and is_active and merged_into is null and lower(name) = lower(v_name)
  order by created_at limit 1;
  if v_card is not null then
    update public.contractors set linked_user_id = w.owner_user_id where id = v_card;
  else
    insert into public.contractors (workspace_id, name, kind, linked_user_id, created_by)
    values (v_ws, v_name, 'personal', w.owner_user_id, v_them)
    returning id into v_card;
  end if;
  -- Entries they already keep under a card for you: ask them, on that card, to open them to you.
  if app.has_unopened_places(v_card) then
    select * into v_old from public.contractors where id = v_card;
  else
    select * into v_old from public.contractors where id = app.same_person_card(v_card);
  end if;
  if v_old.id is not null then
    perform app.notify(app.workspace_writers(v_ws), v_ws, 'joined', v_name, v_old.name, null, null,
      (select '@' || username from public.user_profiles where user_id = w.owner_user_id and username is not null),
      '/contractors/' || v_old.id::text, 'history:' || v_old.id::text || ':' || w.owner_user_id);
  end if;
exception
  when unique_violation then
    null; -- the same card was made a moment ago
end $$;

-- As before, plus opening the moved entries to the linked account.
create or replace function public.merge_contractors(p_from uuid, p_into uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_from public.contractors;
  v_into public.contractors;
begin
  select * into v_from from public.contractors where id = p_from for update;
  select * into v_into from public.contractors where id = p_into for update;
  if v_from.id is null or v_into.id is null or v_from.workspace_id <> v_into.workspace_id or p_from = p_into then
    raise exception 'Choose two different contractors from the same workspace' using errcode = '22023';
  end if;
  perform app.require_admin(v_from.workspace_id);
  if v_from.linked_user_id is not null and v_into.linked_user_id is not null and v_from.linked_user_id <> v_into.linked_user_id then
    raise exception 'Both are linked to different Lekha accounts. Unlink one first.' using errcode = '22023';
  end if;
  update public.ledgers set is_direct = false, contractor_id = null
  where contractor_id = p_from and is_direct
    and exists (select 1 from public.ledgers o where o.contractor_id = p_into and o.is_direct);
  update public.ledgers set contractor_id = p_into where contractor_id = p_from;
  update public.advances set contractor_id = p_into where contractor_id = p_from;
  update public.expenses set contractor_id = p_into where contractor_id = p_from;
  update public.split_groups set paid_by_contractor_id = p_into where paid_by_contractor_id = p_from;
  update public.ledger_participants lp set contractor_id = p_into, display_name = v_into.name
  where lp.contractor_id = p_from
    and not exists (select 1 from public.ledger_participants o where o.ledger_id = lp.ledger_id and o.contractor_id = p_into);
  update public.contractors set is_active = false, merged_into = p_into, linked_user_id = null where id = p_from;
  if v_into.linked_user_id is null and v_from.linked_user_id is not null then
    update public.contractors set linked_user_id = v_from.linked_user_id where id = p_into;
  end if;
  -- Merging says they are the same person, so the linked account sees what moved.
  perform app.open_client_places(p_into);
end $$;

revoke all on function app.has_unopened_places(uuid), app.card_is_empty(uuid), app.open_client_places(uuid), app.same_person_card(uuid) from public, anon, authenticated;
revoke all on function public.client_history_prompt(uuid), public.open_client_history(uuid) from public, anon;
grant execute on function public.client_history_prompt(uuid), public.open_client_history(uuid) to authenticated;
