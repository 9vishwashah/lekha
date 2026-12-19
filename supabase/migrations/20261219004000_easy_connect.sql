-- Connecting without typing usernames.
--
--  * A personal invite for one client card, sent as a link or shown as a QR code. Whoever accepts it
--    is linked to that card and sees the shared entries already on it. Single use, 7 days, can be
--    cancelled, and you are told who connected.
--  * A mobile number confirmed by SMS code (by Clerk) connects its owner to the cards that carry
--    exactly that number. The number typed on a profile proves nothing and still only suggests.
--    Needs the session token to carry: phone, phone_verified (see README). Without them it is off.

alter table public.invitations add column if not exists contractor_id uuid;
alter table public.invitations add column if not exists token_ciphertext text;
do $$
declare
  r record;
begin
  -- scope list, and "a role unless it is for a ledger": both gain the client scope.
  for r in select conname from pg_constraint where conrelid = 'public.invitations'::regclass and contype = 'c'
    and (conname = 'invitations_scope_check' or pg_get_constraintdef(oid) ilike '%scope%role is not null%') loop
    execute format('alter table public.invitations drop constraint %I', r.conname);
  end loop;
end $$;
alter table public.invitations
  add constraint invitations_scope_check check (scope in ('workspace', 'ledger', 'client')),
  add constraint invitations_role_for_workspace check (scope <> 'workspace' or role is not null),
  add constraint invitations_card_for_client check ((scope = 'client') = (contractor_id is not null)),
  add constraint invitations_contractor_fk foreign key (contractor_id, workspace_id)
    references public.contractors (id, workspace_id) on delete cascade;
create index if not exists invitations_contractor_idx on public.invitations (contractor_id) where contractor_id is not null;

alter table public.user_profiles add column if not exists verified_phone text;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'entry', 'expense', 'payment', 'confirmed', 'invoice_viewed', 'invoice_claim', 'joined', 'connected', 'invoice_overdue', 'advance_due'));

-- ---------------------------------------------------------------------------------------------
-- One way to connect, used by both
-- ---------------------------------------------------------------------------------------------
create or replace function app.connect_client(p_contractor uuid, p_user text, p_by text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.contractors;
  o public.contractors;
  p record;
  v_new boolean;
begin
  select * into c from public.contractors where id = p_contractor;
  -- The card may have been merged since the invite was sent.
  select * into c from public.contractors where id = coalesce(c.merged_into, c.id) for update;
  if c.id is null or not c.is_active or c.merged_into is not null then
    raise exception 'This account is no longer open. Ask for a new link.' using errcode = '22023';
  end if;
  if exists (select 1 from public.workspace_members where workspace_id = c.workspace_id and user_id = p_user) then
    raise exception 'This link is for someone outside this workspace. You already see these accounts.' using errcode = '22023';
  end if;
  if c.linked_user_id is not null and c.linked_user_id <> p_user then
    raise exception 'Someone else is already connected to this account' using errcode = '22023';
  end if;
  -- The empty card made when they added you first folds into this one.
  for o in select * from public.contractors where workspace_id = c.workspace_id and linked_user_id = p_user and id <> c.id for update loop
    if not app.card_is_empty(o.id) then
      raise exception 'You are already connected on another account with them. Ask them to merge the two.' using errcode = '22023';
    end if;
    update public.contractors set is_active = false, merged_into = c.id, linked_user_id = null where id = o.id;
  end loop;
  v_new := c.linked_user_id is null;
  if v_new then
    update public.contractors set linked_user_id = p_user where id = c.id;
  end if;
  for p in select id from public.ledger_participants where contractor_id = c.id and user_id is null loop
    perform app.join_as_participant(p.id, p_user, p_by);
  end loop;
  update public.invitations set status = 'revoked' where contractor_id = c.id and status = 'pending';
  if v_new then
    perform app.notify(app.workspace_writers(c.workspace_id), c.workspace_id, 'connected', app.person_name(p_user), c.name, null, null,
      (select '@' || username from public.user_profiles where user_id = p_user and username is not null),
      '/contractors/' || c.id::text);
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Invite for one client card
-- ---------------------------------------------------------------------------------------------
-- The same open invite is shown again, so a QR code never cancels the link already sent.
create or replace function public.client_invite(p_contractor uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.contractors;
begin
  select * into c from public.contractors where id = p_contractor;
  if not found then
    raise exception 'Client not found' using errcode = 'P0002';
  end if;
  perform app.require_write(c.workspace_id);
  return (select jsonb_build_object('id', i.id, 'token_ciphertext', i.token_ciphertext, 'expires_at', i.expires_at)
    from public.invitations i
    where i.contractor_id = c.id and i.status = 'pending' and i.expires_at > now() + interval '1 day' and i.token_ciphertext is not null
    order by i.created_at desc limit 1);
end $$;

create or replace function public.create_client_invite(p_contractor uuid, p_token text, p_ciphertext text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c public.contractors;
  i public.invitations;
begin
  perform app.require_token(p_token);
  select * into c from public.contractors where id = p_contractor for update;
  if not found then
    raise exception 'Client not found' using errcode = 'P0002';
  end if;
  perform app.require_write(c.workspace_id);
  if not c.is_active or c.merged_into is not null then
    raise exception '% is marked inactive. Reactivate them first.', c.name using errcode = '22023';
  end if;
  if c.linked_user_id is not null then
    raise exception '% is already linked to a Lekha account', c.name using errcode = '22023';
  end if;
  insert into public.invitations (workspace_id, scope, contractor_id, token_hash, token_ciphertext, expires_at, created_by)
  values (c.workspace_id, 'client', c.id, app.token_hash(p_token), p_ciphertext, now() + interval '7 days', app.uid())
  returning * into i;
  return jsonb_build_object('id', i.id, 'expires_at', i.expires_at);
end $$;

-- Cancelling covers every link still open for the card.
create or replace function public.cancel_client_invites(p_contractor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_ws uuid;
begin
  select workspace_id into v_ws from public.contractors where id = p_contractor;
  if v_ws is null then
    raise exception 'Client not found' using errcode = 'P0002';
  end if;
  perform app.require_write(v_ws);
  update public.invitations set status = 'revoked' where contractor_id = p_contractor and status = 'pending';
end $$;

-- As before, plus invites for a client card.
create or replace function public.accept_invitation(p_token text, p_display_name text, p_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid text := app.uid();
  i public.invitations;
  v public.ledgers;
  v_name text;
  v_owner text;
  v_card public.contractors;
begin
  if v_uid is null then
    raise exception 'Sign in to accept this invitation' using errcode = '42501';
  end if;
  perform app.require_token(p_token);
  select * into i from public.invitations where token_hash = app.token_hash(p_token) for update;
  if not found or i.status <> 'pending' or i.expires_at <= now() then
    raise exception 'This invitation is no longer valid. Ask for a new link.' using errcode = '22023';
  end if;
  v_name := coalesce((select full_name from public.user_profiles where user_id = v_uid), app.clean_text(p_display_name, 120));

  if i.scope = 'client' then
    perform app.connect_client(i.contractor_id, v_uid, i.created_by);
    update public.invitations set status = 'accepted', accepted_by = v_uid, accepted_at = now() where id = i.id;
    -- Where they land: their own card for the person who invited them, if they keep books.
    select owner_user_id into v_owner from public.workspaces where id = i.workspace_id;
    select c.* into v_card from public.contractors c join public.workspaces w on w.id = c.workspace_id
    where w.owner_user_id = v_uid and c.linked_user_id = v_owner and c.is_active order by c.created_at limit 1;
    return jsonb_build_object('scope', i.scope, 'workspace_id', v_card.workspace_id, 'ledger_id', null, 'card_id', v_card.id);
  end if;

  if i.scope = 'workspace' then
    if app.is_member(i.workspace_id) then
      raise exception 'You are already a member of this workspace' using errcode = '22023';
    end if;
    insert into public.workspace_members (workspace_id, user_id, role, display_name, email)
    values (i.workspace_id, v_uid, i.role, v_name, app.clean_text(p_email, 200));
  else
    if app.is_member(i.workspace_id) then
      raise exception 'You already have access to this ledger through its workspace' using errcode = '22023';
    end if;
    select * into v from public.ledgers where id = i.ledger_id;
    if v.ledger_type = 'personal' and i.participant_id is null then
      -- Joins the shared account as themselves (a place is made for them if needed).
      if not exists (select 1 from public.ledger_participants where ledger_id = v.id and user_id = v_uid) then
        perform app.lock_ledger(v.id, true);
        perform app.add_user_to_shared_account(v, v_uid, i.created_by);
      end if;
    else
      insert into public.ledger_collaborators (
        workspace_id, ledger_id, user_id, participant_id, display_name, email, can_create, can_edit_own,
        can_edit_all, can_attach, can_view_tax, invited_by)
      values (
        i.workspace_id, i.ledger_id, v_uid, i.participant_id, v_name,
        app.clean_text(p_email, 200), i.can_create, i.can_edit_own, i.can_edit_all, i.can_attach,
        i.can_view_tax, i.created_by)
      on conflict (ledger_id, user_id) do update set
        status = 'active', revoked_at = null, participant_id = coalesce(excluded.participant_id, public.ledger_collaborators.participant_id),
        can_create = excluded.can_create, can_edit_own = excluded.can_edit_own, can_edit_all = excluded.can_edit_all,
        can_attach = excluded.can_attach, can_view_tax = excluded.can_view_tax, invited_by = excluded.invited_by;
      if i.participant_id is not null then
        if exists (select 1 from public.ledger_participants where ledger_id = i.ledger_id and user_id = v_uid and id <> i.participant_id) then
          raise exception 'You are already a different person in this ledger' using errcode = '22023';
        end if;
        update public.ledger_participants set user_id = v_uid where id = i.participant_id and user_id is null;
      end if;
    end if;
  end if;

  update public.invitations set status = 'accepted', accepted_by = v_uid, accepted_at = now() where id = i.id;
  return jsonb_build_object('scope', i.scope, 'workspace_id', i.workspace_id, 'ledger_id', i.ledger_id);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Verified mobile numbers
-- ---------------------------------------------------------------------------------------------
-- Full number with country code. Ten digits are Indian. Unlike app.phone_key, which compares the
-- last ten digits for suggestions, numbers from two countries never look the same here.
create or replace function app.phone_e164(p text) returns text
language sql immutable set search_path = '' as $$
  select case
    when btrim(p) like '+%' and length(d) between 10 and 15 then '+' || d
    when length(d) = 10 then '+91' || d
    when length(d) = 11 and d like '0%' then '+91' || right(d, 10)
    when length(d) = 12 and d like '91%' then '+' || d
  end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

-- The number comes only from the signed session token, never from the caller. Runs once per number.
create or replace function public.connect_by_verified_phone() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_uid text := app.uid();
  v_phone text := case when auth.jwt() ->> 'phone_verified' = 'true' then app.phone_e164(auth.jwt() ->> 'phone') end;
  v_count integer := 0;
  r record;
begin
  if v_uid is null or v_phone is null then
    return 0;
  end if;
  perform 1 from public.user_profiles where user_id = v_uid and username is not null and verified_phone is distinct from v_phone for update;
  if not found then
    return 0;
  end if;
  for r in
    select min(c.id::text)::uuid as id, min(c.created_by) as created_by
    from public.contractors c
    where app.phone_key(c.phone) = right(v_phone, 10) and app.phone_e164(c.phone) = v_phone
      and c.is_active and c.merged_into is null and (c.linked_user_id is null or c.linked_user_id = v_uid)
      and not exists (select 1 from public.workspace_members m where m.workspace_id = c.workspace_id and m.user_id = v_uid)
    group by c.workspace_id
    having count(*) = 1 -- the same number on two cards: leave it to the person who made them
  loop
    begin
      perform app.connect_client(r.id, v_uid, r.created_by);
      v_count := v_count + 1;
    exception when sqlstate '22023' then
      null; -- needs a decision on their side
    end;
  end loop;
  update public.user_profiles set verified_phone = v_phone, phone = v_phone where user_id = v_uid;
  return v_count;
end $$;

create index if not exists contractors_phone_key_idx on public.contractors (app.phone_key(phone)) where phone is not null;

revoke all on function app.connect_client(uuid, text, text), app.phone_e164(text) from public, anon, authenticated;
revoke all on function public.client_invite(uuid), public.create_client_invite(uuid, text, text), public.cancel_client_invites(uuid),
  public.connect_by_verified_phone() from public, anon;
grant execute on function public.client_invite(uuid), public.create_client_invite(uuid, text, text), public.cancel_client_invites(uuid),
  public.connect_by_verified_phone() to authenticated;
