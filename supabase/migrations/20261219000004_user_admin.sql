-- PROJECT ZERØ · Phase 1: user lifecycle, admin actions, generic auditing (FR-01, FR-02, NFR-01)
--
-- Lifecycle: admin_invite_user() records an invitation → the person signs up in Neon Auth with that
--            (verified) email → claim_invitation() creates the profile as 'active'
--            → admin_set_user_status(..., 'deactivated', reason) → all RLS helpers stop matching
--              immediately, and an outbox message asks the worker to revoke sessions in the auth service.
-- History is never deleted: profiles cannot be deleted, ownership of past work stays intact.

-- ---------------------------------------------------------------------------
-- Human-readable user IDs
-- ---------------------------------------------------------------------------
create sequence public.profile_seq;
alter table public.profiles
  alter column human_id set default 'U-' || lpad(nextval('public.profile_seq')::text, 4, '0');

-- ---------------------------------------------------------------------------
-- Invitations (replace the old auth-table trigger, which only exists on Supabase).
-- An admin records an invitation for an email address. Anyone may create a login in Neon Auth,
-- but a login with no profile has no access at all (every RLS helper needs an active profile).
-- When the invited person signs in with a VERIFIED email that matches a pending invitation,
-- claim_invitation() creates their profile, roles and brand memberships.
-- ---------------------------------------------------------------------------
create function app.jwt_email() returns text
language sql stable as $$
  -- ASSUMPTION to verify on a real Neon project: the Data API exposes the verified token claims
  -- as request.jwt.claims (PostgREST convention). Only a verified email may claim an invitation.
  select case
    when coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email_verified')::boolean, false)
    then lower(btrim(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email'))
  end
$$;

create table public.invitations (
  id             uuid primary key default gen_random_uuid(),
  email          text not null check (email = lower(btrim(email)) and email like '%_@_%'),
  full_name      text not null check (btrim(full_name) <> ''),
  department_id  uuid references public.departments (id),
  roles          public.app_role[] not null default '{}',
  brand_ids      uuid[] not null default '{}',
  invited_by     uuid not null references public.profiles (user_id),
  status         text not null default 'pending' check (status in ('pending', 'claimed', 'revoked')),
  claimed_by     uuid references public.profiles (user_id),
  created_at     timestamptz not null default now(),
  claimed_at     timestamptz
);
create unique index invitations_one_pending_per_email on public.invitations (email) where status = 'pending';
alter table public.invitations enable row level security;
-- Admins read invitations; all writes go through the RPCs below.
create policy invitations_select on public.invitations for select to authenticated
  using (app.has_role('admin'));

-- ---------------------------------------------------------------------------
-- Generic row audit. Status/version changes are skipped because transition()
-- already records them with a reason.
-- ---------------------------------------------------------------------------
create function app.audit_row_change() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_before  jsonb;
  v_after   jsonb;
  v_entity  uuid;
  v_ignore  text[] := array['status', 'version', 'updated_at'];
begin
  if tg_op in ('UPDATE', 'DELETE') then v_before := to_jsonb(old); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_after  := to_jsonb(new); end if;

  if tg_op = 'UPDATE' and (v_before - v_ignore) = (v_after - v_ignore) then
    return null;
  end if;

  v_entity := coalesce(v_after ->> 'id', v_before ->> 'id',
                       v_after ->> 'user_id', v_before ->> 'user_id')::uuid;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after)
  values (auth.uid(), tg_table_name || '.' || lower(tg_op), tg_table_name, v_entity, v_before, v_after);
  return null;
end $$;

create trigger audit_user_roles        after insert or update or delete on public.user_roles
  for each row execute function app.audit_row_change();
create trigger audit_brand_memberships after insert or update or delete on public.brand_memberships
  for each row execute function app.audit_row_change();
create trigger audit_brands            after insert or update or delete on public.brands
  for each row execute function app.audit_row_change();
create trigger audit_settings          after insert or update or delete on public.settings
  for each row execute function app.audit_row_change();
create trigger audit_requirements      after insert or update on public.requirements
  for each row execute function app.audit_row_change();

-- ---------------------------------------------------------------------------
-- Optimistic concurrency for content edits: any update bumps version unless the
-- caller (transition()) already did. Browser edits filter on .eq('version', n).
-- ---------------------------------------------------------------------------
create function app.bump_version() returns trigger
language plpgsql as $$
begin
  if new.version = old.version then
    new.version := old.version + 1;
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger requirements_bump_version before update on public.requirements
  for each row execute function app.bump_version();
create trigger brands_bump_version before update on public.brands
  for each row execute function app.bump_version();

-- ---------------------------------------------------------------------------
-- Never leave the system without an active admin
-- ---------------------------------------------------------------------------
create function app.count_other_active_admins(p_user uuid) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int
  from public.user_roles ur
  join public.profiles p on p.user_id = ur.user_id
  where ur.role = 'admin' and p.status = 'active' and ur.user_id <> p_user;
$$;

create function app.protect_last_admin_role() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.role = 'admin'
     and exists (select 1 from public.profiles where user_id = old.user_id and status = 'active')
     and app.count_other_active_admins(old.user_id) = 0 then
    raise exception 'cannot remove the last active admin' using errcode = '23514';
  end if;
  return old;
end $$;

create trigger user_roles_protect_last_admin
  before delete on public.user_roles
  for each row execute function app.protect_last_admin_role();

-- Profiles: admins may edit name/department only. Status changes go through
-- admin_set_user_status(); inserts come from the auth trigger; nobody deletes.
revoke insert, update, delete on public.profiles from authenticated;
grant update (full_name, department_id) on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------

-- What the signed-in user may do (drives navigation; the server still enforces everything).
create function public.my_access() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'user_id',       p.user_id,
    'human_id',      p.human_id,
    'full_name',     p.full_name,
    'status',        p.status,
    'department_id', p.department_id,
    'roles',  coalesce((select jsonb_agg(ur.role order by ur.role) from public.user_roles ur
                        where ur.user_id = p.user_id and p.status = 'active'), '[]'::jsonb),
    'brand_ids', coalesce((select jsonb_agg(m.brand_id) from public.brand_memberships m
                           where m.user_id = p.user_id and p.status = 'active'), '[]'::jsonb)
  )
  from public.profiles p
  where p.user_id = auth.uid();
$$;

-- Invited user activates their own account after setting a password.
create function public.accept_invite() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  update public.profiles set status = 'active', updated_at = now()
  where user_id = v_user and status = 'invited';
  if not found then
    return false;   -- already active, or deactivated (cannot self-reactivate)
  end if;
  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after)
  values (v_user, 'user.invite_accepted', 'profiles', v_user,
          '{"status":"invited"}', '{"status":"active"}');
  return true;
end $$;

create function public.admin_set_user_status(p_user uuid, p_status text, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor  uuid := auth.uid();
  v_old    text;
  v_event  uuid;
begin
  if not app.has_role('admin') then
    raise exception 'only an admin can change account status' using errcode = '42501';
  end if;
  if p_status not in ('active', 'deactivated') then
    raise exception 'status must be active or deactivated' using errcode = '22023';
  end if;
  if p_status = 'deactivated' and coalesce(btrim(p_reason), '') = '' then
    raise exception 'a reason is required to deactivate a user' using errcode = '22023';
  end if;
  if p_user = v_actor and p_status = 'deactivated' then
    raise exception 'you cannot deactivate your own account' using errcode = '22023';
  end if;

  select status into v_old from public.profiles where user_id = p_user for update;
  if v_old is null then
    raise exception 'user % not found', p_user using errcode = 'P0002';
  end if;
  if v_old = p_status then
    return jsonb_build_object('user_id', p_user, 'status', p_status, 'changed', false);
  end if;
  if p_status = 'deactivated'
     and exists (select 1 from public.user_roles where user_id = p_user and role = 'admin')
     and app.count_other_active_admins(p_user) = 0 then
    raise exception 'cannot deactivate the last active admin' using errcode = '23514';
  end if;

  update public.profiles set status = p_status, updated_at = now() where user_id = p_user;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after, reason)
  values (v_actor, 'user.status_changed', 'profiles', p_user,
          jsonb_build_object('status', v_old), jsonb_build_object('status', p_status), p_reason)
  returning event_id into v_event;

  insert into public.notification_outbox (message_type, payload, idempotency_key)
  values (
    case when p_status = 'deactivated' then 'auth.revoke_sessions' else 'auth.restore_access' end,
    jsonb_build_object('user_id', p_user, 'audit_event_id', v_event),
    'user-status:' || v_event
  );

  return jsonb_build_object('user_id', p_user, 'status', p_status, 'changed', true);
end $$;

-- Admin records an invitation (replaces the old admin-invite Edge Function).
create function public.admin_invite_user(
  p_email text, p_full_name text, p_department uuid, p_roles public.app_role[], p_brand_ids uuid[]
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor  uuid := auth.uid();
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_roles  public.app_role[] := coalesce(p_roles, '{}');
  v_brands uuid[] := coalesce(p_brand_ids, '{}');
  v_id     uuid;
begin
  if not app.has_role('admin') then
    raise exception 'only an admin can invite users' using errcode = '42501';
  end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'a valid email is required' using errcode = '22023';
  end if;
  if coalesce(btrim(p_full_name), '') = '' then
    raise exception 'full name is required' using errcode = '22023';
  end if;
  if cardinality(v_roles) = 0 then
    raise exception 'at least one role is required' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_brands) b where not exists (select 1 from public.brands where id = b)) then
    raise exception 'unknown brand in the list' using errcode = '22023';
  end if;
  if p_department is not null and not exists (select 1 from public.departments where id = p_department) then
    raise exception 'unknown department' using errcode = '22023';
  end if;
  if exists (select 1 from public.invitations where email = v_email and status = 'pending') then
    raise exception 'an invitation for % is already pending', v_email using errcode = '23505';
  end if;

  insert into public.invitations (email, full_name, department_id, roles, brand_ids, invited_by)
  values (v_email, btrim(p_full_name), p_department, v_roles, v_brands, v_actor)
  returning id into v_id;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (v_actor, 'user.invited', 'invitations', v_id,
          jsonb_build_object('email', v_email, 'roles', v_roles, 'brand_ids', v_brands, 'department_id', p_department));
  return v_id;
end $$;

create function public.admin_revoke_invitation(p_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not app.has_role('admin') then
    raise exception 'only an admin can revoke invitations' using errcode = '42501';
  end if;
  update public.invitations set status = 'revoked' where id = p_id and status = 'pending';
  if not found then return false; end if;
  insert into public.audit_events (actor_id, action, entity_type, entity_id)
  values (auth.uid(), 'user.invitation_revoked', 'invitations', p_id);
  return true;
end $$;

-- Called by the signed-in user right after login when they have no profile yet.
create function public.claim_invitation() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user  uuid := auth.uid();
  v_email text := app.jwt_email();
  v_inv   public.invitations%rowtype;
  v_role  public.app_role;
  v_brand uuid;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if exists (select 1 from public.profiles where user_id = v_user) then
    return false;                       -- already has a profile
  end if;
  if v_email is null then
    return false;                       -- no verified email on the token
  end if;

  select * into v_inv from public.invitations
   where email = v_email and status = 'pending' for update;
  if not found then return false; end if;

  insert into public.profiles (user_id, full_name, department_id, status)
  values (v_user, v_inv.full_name, v_inv.department_id, 'active');
  foreach v_role in array v_inv.roles loop
    insert into public.user_roles (user_id, role, granted_by) values (v_user, v_role, v_inv.invited_by);
  end loop;
  foreach v_brand in array v_inv.brand_ids loop
    insert into public.brand_memberships (brand_id, user_id) values (v_brand, v_user);
  end loop;
  update public.invitations set status = 'claimed', claimed_by = v_user, claimed_at = now() where id = v_inv.id;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after)
  values (v_user, 'user.invite_accepted', 'profiles', v_user, '{"status":"invited"}', '{"status":"active"}');
  return true;
end $$;

revoke all on function public.my_access()                              from public, anon;
revoke all on function public.admin_invite_user(text, text, uuid, public.app_role[], uuid[]) from public, anon;
revoke all on function public.admin_revoke_invitation(uuid) from public, anon;
revoke all on function public.claim_invitation() from public, anon;
grant execute on function public.admin_invite_user(text, text, uuid, public.app_role[], uuid[]) to authenticated;
grant execute on function public.admin_revoke_invitation(uuid) to authenticated;
grant execute on function public.claim_invitation() to authenticated;
revoke all on function public.accept_invite()                          from public, anon;
revoke all on function public.admin_set_user_status(uuid, text, text)  from public, anon;
grant execute on function public.my_access()                             to authenticated;
grant execute on function public.accept_invite()                         to authenticated;
grant execute on function public.admin_set_user_status(uuid, text, text) to authenticated;
