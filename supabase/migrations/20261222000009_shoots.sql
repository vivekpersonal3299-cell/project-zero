-- PROJECT ZERØ · Phase 4a: shoots (FR-21 plan a shoot, FR-22 readiness checklist)
--
-- A shoot groups approved video concepts that need filming. Several brands can share one shoot, so a shoot
-- has no brand of its own: each linked creative carries its brand, and people only ever see the creatives
-- (and costs) of brands they belong to (gap G10). Because the generic transition engine needs one brand per
-- record, shoot status changes go through the functions below, which do the same checks (version, role,
-- audit) themselves.
--
-- Rules enforced here:
--   * only video creatives with an approved "shoot" concept can be linked, and only to one live shoot;
--   * a shoot cannot be marked Ready while a mandatory checklist item is open, unless operations record
--     an override with a reason;
--   * changing the plan of a Ready shoot sends it back to Planned (readiness must be confirmed again) and
--     tells the crew;
--   * overlapping shoots are flagged by producer, crew member and location.
--
-- PLACEHOLDERS (docs/DECISIONS.md, D1/D2): who may run shoots (admin, ops, producers, PROD lead); the
-- default checklist items (setting 'shoot_checklist').

create sequence public.shoot_seq;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function app.is_ops_or_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff() and app.has_any_role(array['admin', 'ops_manager']::public.app_role[]);
$$;

create function app.can_run_shoots() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff() and (
    app.has_any_role(array['admin', 'ops_manager', 'producer']::public.app_role[])
    or (app.has_role('dept_lead') and app.in_department_code('PROD'))
  );
$$;

create function app.users_with_role(p_role public.app_role) returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(ur.user_id), '{}'::uuid[])
  from public.user_roles ur join public.profiles p on p.user_id = ur.user_id
  where ur.role = p_role and p.status = 'active';
$$;

-- Default pre-production checklist (FR-22). Configurable through the 'shoot_checklist' setting.
create function app.checklist_template() returns table (code text, label text, mandatory boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select e ->> 'code', e ->> 'label', coalesce((e ->> 'mandatory')::boolean, true)
  from jsonb_array_elements(coalesce(
    (select s.value -> 'items' from public.settings s where s.setting_key = 'shoot_checklist' limit 1),
    '[{"code":"products","label":"Products ready"},
      {"code":"props","label":"Props ready","mandatory":false},
      {"code":"equipment","label":"Equipment booked"},
      {"code":"scripts","label":"Approved scripts and shot list printed"},
      {"code":"talent","label":"Talent confirmed"},
      {"code":"location","label":"Location confirmed"},
      {"code":"rights","label":"Usage rights in place"},
      {"code":"budget","label":"Budget approved"}]'::jsonb)) as e;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.shoots (
  id                    uuid primary key default gen_random_uuid(),
  human_id              text not null unique default 'SH-' || lpad(nextval('public.shoot_seq')::text, 5, '0'),
  title                 text not null check (btrim(title) <> ''),
  location              text not null check (btrim(location) <> ''),
  starts_at             timestamptz not null,
  ends_at               timestamptz not null,
  producer_id           uuid not null references public.profiles (user_id),
  status                text not null default 'planned' check (status in ('planned', 'ready', 'completed', 'cancelled')),
  ready_override_reason text,
  ready_override_by     uuid references public.profiles (user_id),
  ready_override_at     timestamptz,
  plan_revision         integer not null default 1,
  completed_at          timestamptz,
  completion_notes      text,
  cancel_reason         text,
  version               integer not null default 1,
  created_by            uuid not null default auth.uid() references public.profiles (user_id),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint shoots_time_order check (ends_at > starts_at)
);
create index shoots_window_idx on public.shoots (starts_at, ends_at);

create table public.shoot_crew (
  id         uuid primary key default gen_random_uuid(),
  shoot_id   uuid not null references public.shoots (id),
  user_id    uuid not null references public.profiles (user_id),
  crew_role  text not null check (btrim(crew_role) <> ''),
  added_by   uuid default auth.uid() references public.profiles (user_id),
  created_at timestamptz not null default now(),
  unique (shoot_id, user_id)
);

create table public.shoot_creatives (
  id             uuid primary key default gen_random_uuid(),
  shoot_id       uuid not null references public.shoots (id),
  creative_id    uuid not null references public.creatives (id),
  brand_id       uuid not null references public.brands (id),
  -- planned: waiting to be shot · captured: usable footage logged · open: shoot finished without it
  -- reshoot: footage unusable, needs another shoot · removed: taken off the shoot before it happened
  status         text not null default 'planned' check (status in ('planned', 'captured', 'open', 'reshoot', 'removed')),
  captured_takes integer check (captured_takes >= 0),
  usable_takes   integer check (usable_takes >= 0),
  footage_url    text check (footage_url is null or footage_url ~* '^https?://'),
  missing_shots  text,
  notes          text,
  captured_at    timestamptz,
  captured_by    uuid references public.profiles (user_id),
  reshoot_of_id  uuid references public.shoot_creatives (id),
  reshoot_reason text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint usable_within_captured check (usable_takes is null or captured_takes is null or usable_takes <= captured_takes)
);
-- A creative can only be waiting on one shoot at a time.
create unique index shoot_creatives_one_live on public.shoot_creatives (creative_id) where status = 'planned';
create index shoot_creatives_shoot_idx on public.shoot_creatives (shoot_id);

create table public.shoot_checklist_items (
  id        uuid primary key default gen_random_uuid(),
  shoot_id  uuid not null references public.shoots (id),
  code      text not null,
  label     text not null,
  mandatory boolean not null default true,
  done      boolean not null default false,
  done_by   uuid references public.profiles (user_id),
  done_at   timestamptz,
  note      text,
  unique (shoot_id, code)
);

-- ---------------------------------------------------------------------------
-- Visibility
-- ---------------------------------------------------------------------------
create function app.can_see_shoot(p_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff() and exists (select 1 from public.shoots s where s.id = p_id) and (
    app.has_any_role(array['admin', 'ops_manager']::public.app_role[])
    or exists (select 1 from public.shoots s where s.id = p_id and auth.uid() in (s.producer_id, s.created_by))
    or exists (select 1 from public.shoot_crew c where c.shoot_id = p_id and c.user_id = auth.uid())
    or exists (select 1 from public.shoot_creatives sc
               where sc.shoot_id = p_id and sc.status <> 'removed' and app.is_brand_member(sc.brand_id))
  );
$$;

-- Seeing a shoot is not the same as running it: only its producer or creator, operations, and the
-- production lead can change it (another producer of the same brand can see it but not edit it).
create function app.can_edit_shoot(p_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.can_run_shoots() and exists (
    select 1 from public.shoots s
    where s.id = p_id
      and (app.has_any_role(array['admin', 'ops_manager']::public.app_role[])
           or auth.uid() in (s.producer_id, s.created_by)
           or (app.has_role('dept_lead') and app.in_department_code('PROD')))
  );
$$;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
create trigger shoots_bump_version before update on public.shoots
  for each row execute function app.bump_version();
create trigger shoots_no_delete before delete on public.shoots
  for each row execute function app.forbid_mutation();
create trigger audit_shoots after insert or update on public.shoots
  for each row execute function app.audit_row_change();

create trigger audit_shoot_crew after insert or update or delete on public.shoot_crew
  for each row execute function app.audit_row_change();

create trigger shoot_creatives_no_delete before delete on public.shoot_creatives
  for each row execute function app.forbid_mutation();
create trigger audit_shoot_creatives after insert or update on public.shoot_creatives
  for each row execute function app.audit_row_change();

create trigger shoot_checklist_no_delete before delete on public.shoot_checklist_items
  for each row execute function app.forbid_mutation();
create trigger audit_shoot_checklist after insert or update on public.shoot_checklist_items
  for each row execute function app.audit_row_change();

-- ---------------------------------------------------------------------------
-- Internal helpers used by the public functions
-- ---------------------------------------------------------------------------
-- Lock a shoot, hide it from people who cannot see it, check the version and the allowed states.
create function app.lock_shoot(p_id uuid, p_expected integer, p_statuses text[]) returns public.shoots
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.shoots%rowtype;
begin
  select * into s from public.shoots where id = p_id for update;
  if not found or not app.can_see_shoot(p_id) then
    raise exception 'shoot % not found', p_id using errcode = 'P0002';
  end if;
  if not app.can_edit_shoot(p_id) then
    raise exception 'only the shoot''s producer or operations can change this shoot' using errcode = '42501';
  end if;
  if s.version <> p_expected then
    raise exception 'stale version: expected %, current %', p_expected, s.version
      using errcode = '40001', hint = 'Refresh the record and retry';
  end if;
  if not (s.status = any (p_statuses)) then
    raise exception 'this shoot is %, so this change is not allowed', s.status using errcode = '22023';
  end if;
  return s;
end $$;

create function app.shoot_people(p_shoot uuid) returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(distinct u), '{}'::uuid[]) from (
    select producer_id as u from public.shoots where id = p_shoot
    union all select user_id from public.shoot_crew where shoot_id = p_shoot
  ) x;
$$;

-- The plan changed: bump the revision (so the call sheet shows it is revised), send a Ready shoot back to
-- Planned, and tell the people involved.
create function app.plan_changed(p_shoot uuid, p_what text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.shoots%rowtype;
begin
  select * into s from public.shoots where id = p_shoot;
  update public.shoots
     set plan_revision = plan_revision + 1,
         status = case when status = 'ready' then 'planned' else status end,
         ready_override_reason = case when status = 'ready' then null else ready_override_reason end,
         ready_override_by     = case when status = 'ready' then null else ready_override_by end,
         ready_override_at     = case when status = 'ready' then null else ready_override_at end,
         updated_at = now()
   where id = p_shoot;
  perform app.notify_users('shoot.plan_changed', app.shoot_people(p_shoot),
    jsonb_build_object('shoot_id', s.id, 'human_id', s.human_id, 'what', p_what,
                       'plan_revision', s.plan_revision + 1, 'was_ready', s.status = 'ready',
                       'actor_id', auth.uid()),
    format('shoot.plan_changed:%s:r%s', s.id, s.plan_revision + 1));
end $$;

create function app.link_creative_to_shoot(p_shoot uuid, p_creative uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cr      public.creatives%rowtype;
  v_route text;
  v_prev  uuid;
begin
  select * into cr from public.creatives where id = p_creative;
  if not found or not app.is_brand_member(cr.brand_id) then
    raise exception 'creative % not found', p_creative using errcode = 'P0002';
  end if;
  if cr.type <> 'video' or cr.status <> 'talent_shoot' then
    raise exception '% is not waiting for a shoot', cr.human_id using errcode = '23514';
  end if;
  select v.production_route into v_route
  from public.concepts c join public.concept_versions v on v.id = c.approved_version_id
  where c.creative_id = cr.id and c.status = 'approved';
  if v_route is distinct from 'shoot' then
    raise exception '% does not have an approved concept that needs a shoot', cr.human_id using errcode = '23514';
  end if;
  if exists (select 1 from public.shoot_creatives sc where sc.creative_id = cr.id and sc.status = 'planned') then
    raise exception '% is already on another shoot', cr.human_id using errcode = '23505';
  end if;
  select id into v_prev from public.shoot_creatives
   where creative_id = cr.id and status in ('open', 'reshoot') order by created_at desc limit 1;
  insert into public.shoot_creatives (shoot_id, creative_id, brand_id, reshoot_of_id)
  values (p_shoot, cr.id, cr.brand_id, v_prev);
end $$;

-- ---------------------------------------------------------------------------
-- Public functions
-- ---------------------------------------------------------------------------
create function public.create_shoot(
  p_title text, p_location text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_producer uuid default null, p_creatives uuid[] default '{}'
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_producer uuid := coalesce(p_producer, auth.uid());
  v_id       uuid;
  v_human    text;
  c          uuid;
  item       record;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can plan shoots' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where user_id = v_producer and status = 'active') then
    raise exception 'the producer must be an active user' using errcode = '23514';
  end if;
  insert into public.shoots (title, location, starts_at, ends_at, producer_id)
  values (btrim(p_title), btrim(p_location), p_starts_at, p_ends_at, v_producer)
  returning id, human_id into v_id, v_human;

  for item in select * from app.checklist_template() loop
    insert into public.shoot_checklist_items (shoot_id, code, label, mandatory)
    values (v_id, item.code, item.label, item.mandatory);
  end loop;

  foreach c in array coalesce(p_creatives, '{}'::uuid[]) loop
    perform app.link_creative_to_shoot(v_id, c);
  end loop;
  return jsonb_build_object('id', v_id, 'human_id', v_human, 'version', 1);
end $$;

create function public.update_shoot_plan(p_id uuid, p_expected_version integer, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s       public.shoots%rowtype;
  v_title text; v_loc text; v_start timestamptz; v_end timestamptz; v_prod uuid;
  v_moved boolean;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can change a shoot plan' using errcode = '42501';
  end if;
  s := app.lock_shoot(p_id, p_expected_version, array['planned', 'ready']);
  v_title := case when p_data ? 'title'       then btrim(p_data ->> 'title')            else s.title end;
  v_loc   := case when p_data ? 'location'    then btrim(p_data ->> 'location')         else s.location end;
  v_start := case when p_data ? 'starts_at'   then (p_data ->> 'starts_at')::timestamptz else s.starts_at end;
  v_end   := case when p_data ? 'ends_at'     then (p_data ->> 'ends_at')::timestamptz   else s.ends_at end;
  v_prod  := case when p_data ? 'producer_id' then (p_data ->> 'producer_id')::uuid      else s.producer_id end;
  if v_prod is distinct from s.producer_id
     and not exists (select 1 from public.profiles where user_id = v_prod and status = 'active') then
    raise exception 'the producer must be an active user' using errcode = '23514';
  end if;
  v_moved := (v_loc, v_start, v_end, v_prod) is distinct from (s.location, s.starts_at, s.ends_at, s.producer_id);
  update public.shoots
     set title = v_title, location = v_loc, starts_at = v_start, ends_at = v_end, producer_id = v_prod
   where id = p_id;
  if v_moved then
    perform app.plan_changed(p_id, 'schedule, location or producer');
  end if;
  select * into s from public.shoots where id = p_id;
  return jsonb_build_object('id', s.id, 'version', s.version, 'status', s.status, 'plan_revision', s.plan_revision);
end $$;

create function public.link_shoot_creative(p_shoot uuid, p_expected_version integer, p_creative uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.shoots%rowtype;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can change a shoot plan' using errcode = '42501';
  end if;
  s := app.lock_shoot(p_shoot, p_expected_version, array['planned', 'ready']);
  perform app.link_creative_to_shoot(p_shoot, p_creative);
  perform app.plan_changed(p_shoot, 'a creative was added');
  select * into s from public.shoots where id = p_shoot;
  return jsonb_build_object('id', s.id, 'version', s.version, 'status', s.status, 'plan_revision', s.plan_revision);
end $$;

create function public.unlink_shoot_creative(p_shoot uuid, p_expected_version integer, p_creative uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.shoots%rowtype;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can change a shoot plan' using errcode = '42501';
  end if;
  s := app.lock_shoot(p_shoot, p_expected_version, array['planned', 'ready']);
  update public.shoot_creatives set status = 'removed', updated_at = now()
   where shoot_id = p_shoot and creative_id = p_creative and status = 'planned';
  if not found then
    raise exception 'that creative is not planned on this shoot' using errcode = 'P0002';
  end if;
  perform app.plan_changed(p_shoot, 'a creative was removed');
  select * into s from public.shoots where id = p_shoot;
  return jsonb_build_object('id', s.id, 'version', s.version, 'status', s.status, 'plan_revision', s.plan_revision);
end $$;

create function public.set_shoot_crew(
  p_shoot uuid, p_expected_version integer, p_user uuid, p_role text default null, p_remove boolean default false
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.shoots%rowtype;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can change a shoot plan' using errcode = '42501';
  end if;
  s := app.lock_shoot(p_shoot, p_expected_version, array['planned', 'ready']);
  if p_remove then
    delete from public.shoot_crew where shoot_id = p_shoot and user_id = p_user;
  else
    if not exists (select 1 from public.profiles where user_id = p_user and status = 'active') then
      raise exception 'crew members must be active users' using errcode = '23514';
    end if;
    insert into public.shoot_crew (shoot_id, user_id, crew_role)
    values (p_shoot, p_user, p_role)
    on conflict (shoot_id, user_id) do update set crew_role = excluded.crew_role;
  end if;
  perform app.plan_changed(p_shoot, 'crew changed');
  select * into s from public.shoots where id = p_shoot;
  return jsonb_build_object('id', s.id, 'version', s.version, 'status', s.status, 'plan_revision', s.plan_revision);
end $$;

create function public.set_checklist_item(p_shoot uuid, p_code text, p_done boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s    public.shoots%rowtype;
  item public.shoot_checklist_items%rowtype;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can tick the checklist' using errcode = '42501';
  end if;
  select * into s from public.shoots where id = p_shoot for update;
  if not found or not app.can_see_shoot(p_shoot) then
    raise exception 'shoot % not found', p_shoot using errcode = 'P0002';
  end if;
  if not app.can_edit_shoot(p_shoot) then
    raise exception 'only the shoot''s producer or operations can change this shoot' using errcode = '42501';
  end if;
  if s.status not in ('planned', 'ready') then
    raise exception 'this shoot is %, so the checklist is closed', s.status using errcode = '22023';
  end if;
  update public.shoot_checklist_items
     set done = p_done,
         done_by = case when p_done then auth.uid() end,
         done_at = case when p_done then now() end,
         note = coalesce(p_note, note)
   where shoot_id = p_shoot and code = p_code
  returning * into item;
  if not found then
    raise exception 'no checklist item "%" on this shoot', p_code using errcode = 'P0002';
  end if;
  -- Un-ticking a mandatory item on a Ready shoot means it is no longer ready.
  if not p_done and item.mandatory and s.status = 'ready' then
    update public.shoots
       set status = 'planned', ready_override_reason = null, ready_override_by = null, ready_override_at = null
     where id = p_shoot;
  end if;
  select * into s from public.shoots where id = p_shoot;
  return jsonb_build_object('id', s.id, 'version', s.version, 'status', s.status);
end $$;

create function public.mark_shoot_ready(p_id uuid, p_expected_version integer, p_override_reason text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s         public.shoots%rowtype;
  v_missing text;
  v_override boolean := false;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can mark a shoot ready' using errcode = '42501';
  end if;
  s := app.lock_shoot(p_id, p_expected_version, array['planned']);
  if not exists (select 1 from public.shoot_creatives where shoot_id = p_id and status = 'planned') then
    raise exception 'link at least one creative before marking the shoot ready' using errcode = '23514';
  end if;
  select string_agg(label, ', ' order by label) into v_missing
  from public.shoot_checklist_items where shoot_id = p_id and mandatory and not done;
  if v_missing is not null then
    if coalesce(btrim(p_override_reason), '') = '' then
      raise exception 'mandatory checks are incomplete: %', v_missing
        using errcode = '23514', hint = 'Operations can override with a recorded reason';
    end if;
    if not app.is_ops_or_admin() then
      raise exception 'only operations can override the readiness checks' using errcode = '42501';
    end if;
    v_override := true;
  end if;
  update public.shoots
     set status = 'ready',
         ready_override_reason = case when v_override then btrim(p_override_reason) end,
         ready_override_by     = case when v_override then auth.uid() end,
         ready_override_at     = case when v_override then now() end
   where id = p_id;
  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after, reason)
  values (auth.uid(), 'shoot.ready', 'shoots', p_id,
          jsonb_build_object('status', 'planned'),
          jsonb_build_object('status', 'ready', 'override', v_override, 'open_checks', v_missing),
          case when v_override then btrim(p_override_reason) end);
  perform app.notify_users('shoot.ready', app.shoot_people(p_id),
    jsonb_build_object('shoot_id', s.id, 'human_id', s.human_id, 'override', v_override, 'actor_id', auth.uid()),
    format('shoot.ready:%s:v%s', s.id, s.version + 1));
  select * into s from public.shoots where id = p_id;
  return jsonb_build_object('id', s.id, 'version', s.version, 'status', s.status, 'override', v_override);
end $$;

create function public.cancel_shoot(p_id uuid, p_expected_version integer, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.shoots%rowtype;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can cancel a shoot' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'a reason is required to cancel a shoot' using errcode = '22023';
  end if;
  s := app.lock_shoot(p_id, p_expected_version, array['planned', 'ready']);
  update public.shoot_creatives set status = 'removed', updated_at = now() where shoot_id = p_id and status = 'planned';
  update public.shoots set status = 'cancelled', cancel_reason = btrim(p_reason) where id = p_id;
  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after, reason)
  values (auth.uid(), 'shoot.cancelled', 'shoots', p_id,
          jsonb_build_object('status', s.status), jsonb_build_object('status', 'cancelled'), btrim(p_reason));
  perform app.notify_users('shoot.cancelled', app.shoot_people(p_id),
    jsonb_build_object('shoot_id', s.id, 'human_id', s.human_id, 'reason', btrim(p_reason), 'actor_id', auth.uid()),
    format('shoot.cancelled:%s', s.id));
  select * into s from public.shoots where id = p_id;
  return jsonb_build_object('id', s.id, 'version', s.version, 'status', s.status);
end $$;

-- Overlaps with other live shoots (FR-21). Shows only the other shoot's number and time, never its brands.
create function public.shoot_conflicts(p_shoot uuid)
returns table (kind text, detail text, other_shoot_id uuid, other_human_id text, other_starts_at timestamptz, other_ends_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  s public.shoots%rowtype;
begin
  select * into s from public.shoots where id = p_shoot;
  if not found or not app.can_see_shoot(p_shoot) then
    raise exception 'shoot % not found', p_shoot using errcode = 'P0002';
  end if;
  return query
    select 'producer'::text, 'Same producer'::text, o.id, o.human_id, o.starts_at, o.ends_at
    from public.shoots o
    where o.id <> s.id and o.status in ('planned', 'ready') and o.producer_id = s.producer_id
      and tstzrange(o.starts_at, o.ends_at) && tstzrange(s.starts_at, s.ends_at)
    union all
    select 'crew'::text, (pr.full_name || ' is also crew on ' || o.human_id)::text, o.id, o.human_id, o.starts_at, o.ends_at
    from public.shoot_crew a
    join public.shoot_crew b on b.user_id = a.user_id and b.shoot_id <> a.shoot_id
    join public.shoots o on o.id = b.shoot_id
    join public.profiles pr on pr.user_id = a.user_id
    where a.shoot_id = s.id and o.status in ('planned', 'ready')
      and tstzrange(o.starts_at, o.ends_at) && tstzrange(s.starts_at, s.ends_at)
    union all
    select 'location'::text, ('Same location: ' || o.location)::text, o.id, o.human_id, o.starts_at, o.ends_at
    from public.shoots o
    where o.id <> s.id and o.status in ('planned', 'ready')
      and lower(btrim(o.location)) = lower(btrim(s.location))
      and tstzrange(o.starts_at, o.ends_at) && tstzrange(s.starts_at, s.ends_at);
end $$;

-- ---------------------------------------------------------------------------
-- RLS and privileges (all writes go through the functions above)
-- ---------------------------------------------------------------------------
alter table public.shoots                enable row level security;
alter table public.shoot_crew            enable row level security;
alter table public.shoot_creatives       enable row level security;
alter table public.shoot_checklist_items enable row level security;

create policy shoots_read on public.shoots
  for select to authenticated using (app.can_see_shoot(id));
create policy shoot_crew_read on public.shoot_crew
  for select to authenticated using (app.can_see_shoot(shoot_id));
create policy shoot_checklist_read on public.shoot_checklist_items
  for select to authenticated using (app.can_see_shoot(shoot_id));
-- Linked creatives are shown only for brands the person belongs to.
create policy shoot_creatives_read on public.shoot_creatives
  for select to authenticated using (app.is_internal_staff() and app.is_brand_member(brand_id));

revoke all on public.shoots, public.shoot_crew, public.shoot_creatives, public.shoot_checklist_items
  from authenticated, anon;
grant select on public.shoots, public.shoot_crew, public.shoot_creatives, public.shoot_checklist_items to authenticated;

revoke all on function public.create_shoot(text, text, timestamptz, timestamptz, uuid, uuid[]) from public, anon;
revoke all on function public.update_shoot_plan(uuid, integer, jsonb) from public, anon;
revoke all on function public.link_shoot_creative(uuid, integer, uuid) from public, anon;
revoke all on function public.unlink_shoot_creative(uuid, integer, uuid) from public, anon;
revoke all on function public.set_shoot_crew(uuid, integer, uuid, text, boolean) from public, anon;
revoke all on function public.set_checklist_item(uuid, text, boolean, text) from public, anon;
revoke all on function public.mark_shoot_ready(uuid, integer, text) from public, anon;
revoke all on function public.cancel_shoot(uuid, integer, text) from public, anon;
revoke all on function public.shoot_conflicts(uuid) from public, anon;
grant execute on function public.create_shoot(text, text, timestamptz, timestamptz, uuid, uuid[]) to authenticated;
grant execute on function public.update_shoot_plan(uuid, integer, jsonb) to authenticated;
grant execute on function public.link_shoot_creative(uuid, integer, uuid) to authenticated;
grant execute on function public.unlink_shoot_creative(uuid, integer, uuid) to authenticated;
grant execute on function public.set_shoot_crew(uuid, integer, uuid, text, boolean) to authenticated;
grant execute on function public.set_checklist_item(uuid, text, boolean, text) to authenticated;
grant execute on function public.mark_shoot_ready(uuid, integer, text) to authenticated;
grant execute on function public.cancel_shoot(uuid, integer, text) to authenticated;
grant execute on function public.shoot_conflicts(uuid) to authenticated;
