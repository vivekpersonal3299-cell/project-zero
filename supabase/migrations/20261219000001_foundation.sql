-- PROJECT ZERØ · Foundation (Phase 0 spike → Phase 1 baseline)
-- Covers: FR-01 (least privilege), FR-02 (user status), §15 audit/outbox/settings, NFR-01.
-- Conventions: UUID PKs, human-readable IDs, UTC timestamps, RLS on every table,
-- business writes only through SECURITY DEFINER functions.

create schema if not exists app;
grant usage on schema app to authenticated;

-- ---------------------------------------------------------------------------
-- Reference types
-- ---------------------------------------------------------------------------
create type public.app_role as enum (
  'admin',          -- MD / Admin
  'ops_manager',    -- Operations manager
  'dept_lead',      -- Department lead
  'ideation',       -- Ideation / scriptwriter
  'talent_manager',
  'producer',       -- Shoot producer / crew
  'editor',
  'designer',
  'qc_reviewer',
  'client'
);

-- ---------------------------------------------------------------------------
-- People and access
-- ---------------------------------------------------------------------------
create table public.departments (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  name        text not null,
  created_at  timestamptz not null default now()
);

create table public.profiles (
  -- Equals the signed-in user's id (JWT sub). No FK to the auth schema: Neon Auth owns that table
  -- and a profile is only created for an invited email (see claim_invitation()).
  user_id        uuid primary key,
  human_id       text not null unique,
  full_name      text not null,
  department_id  uuid references public.departments (id),
  status         text not null default 'invited'
                 check (status in ('invited', 'active', 'deactivated')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table public.user_roles (
  user_id     uuid not null references public.profiles (user_id) on delete cascade,
  role        public.app_role not null,
  granted_by  uuid references public.profiles (user_id),
  granted_at  timestamptz not null default now(),
  primary key (user_id, role)
);

create table public.brands (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique check (code ~ '^[A-Z0-9]{2,12}$'),
  name              text not null,
  status            text not null default 'active'
                    check (status in ('active', 'paused', 'archived')),
  timezone          text not null default 'Asia/Kolkata',
  account_owner_id  uuid references public.profiles (user_id),
  version           integer not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table public.brand_memberships (
  brand_id    uuid not null references public.brands (id) on delete cascade,
  user_id     uuid not null references public.profiles (user_id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (brand_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Configuration (§15 settings) — calendars, SLAs, complexity scale, flags
-- ---------------------------------------------------------------------------
create table public.settings (
  id           uuid primary key default gen_random_uuid(),
  scope        text not null default 'global',
  setting_key  text not null,
  value        jsonb not null,
  version      integer not null default 1,
  approved_by  uuid references public.profiles (user_id),
  updated_at   timestamptz not null default now(),
  unique (scope, setting_key)
);

-- ---------------------------------------------------------------------------
-- Append-only history (§15): audit trail and verified activity events
-- ---------------------------------------------------------------------------
create table public.audit_events (
  id              bigint generated always as identity primary key,
  event_id        uuid not null unique default gen_random_uuid(),
  actor_id        uuid,
  action          text not null,
  entity_type     text not null,
  entity_id       uuid,
  before          jsonb,
  after           jsonb,
  reason          text,
  correlation_id  uuid,
  occurred_at     timestamptz not null default now()
);

create table public.activities (
  id              uuid primary key default gen_random_uuid(),
  event_type      text not null,          -- e.g. creative.qc_passed
  brand_id        uuid not null references public.brands (id),
  entity_type     text not null,
  entity_id       uuid not null,
  quantity        integer not null default 1 check (quantity > 0),
  actor_id        uuid,
  evidence        jsonb not null default '{}'::jsonb,
  correlation_id  uuid,
  schema_version  integer not null default 1,
  occurred_at     timestamptz not null default now()
);
create index activities_brand_time_idx on public.activities (brand_id, occurred_at);

create function app.forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only; record a compensating event instead', tg_table_name
    using errcode = '42501';
end $$;

create trigger audit_events_append_only
  before update or delete on public.audit_events
  for each row execute function app.forbid_mutation();
create trigger activities_append_only
  before update or delete on public.activities
  for each row execute function app.forbid_mutation();

-- ---------------------------------------------------------------------------
-- Outbox + automation runs (§12, §15) — side effects run asynchronously
-- ---------------------------------------------------------------------------
create table public.notification_outbox (
  id                 uuid primary key default gen_random_uuid(),
  message_type       text not null,
  recipient_user_id  uuid references public.profiles (user_id),
  payload            jsonb not null default '{}'::jsonb,
  idempotency_key    text not null unique,
  status             text not null default 'pending'
                     check (status in ('pending', 'processing', 'sent', 'failed', 'dead')),
  attempts           integer not null default 0,
  last_error         text,
  scheduled_at       timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index notification_outbox_due_idx
  on public.notification_outbox (scheduled_at) where status in ('pending', 'failed');

create table public.automation_runs (
  id              uuid primary key default gen_random_uuid(),
  workflow        text not null,
  workflow_version text not null default '1',
  trigger_event   text,
  status          text not null default 'running'
                  check (status in ('running', 'succeeded', 'failed', 'dead')),
  retry_count     integer not null default 0,
  correlation_id  uuid,
  started_at      timestamptz not null default now(),
  ended_at        timestamptz
);

-- ---------------------------------------------------------------------------
-- Authorisation helpers (used by RLS and RPC functions)
-- ---------------------------------------------------------------------------
create function app.is_active_user() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.status = 'active'
  );
$$;

create function app.has_role(p_role public.app_role) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.user_roles ur
    join public.profiles p on p.user_id = ur.user_id
    where ur.user_id = auth.uid() and ur.role = p_role and p.status = 'active'
  );
$$;

create function app.has_any_role(p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.user_roles ur
    join public.profiles p on p.user_id = ur.user_id
    where ur.user_id = auth.uid() and ur.role = any (p_roles) and p.status = 'active'
  );
$$;

-- Admin and operations work across all brands (assumption pending decision D1);
-- everyone else needs an explicit brand membership.
create function app.is_brand_member(p_brand uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.has_any_role(array['admin', 'ops_manager']::public.app_role[])
      or exists (
        select 1
        from public.brand_memberships m
        join public.profiles p on p.user_id = m.user_id
        where m.brand_id = p_brand and m.user_id = auth.uid() and p.status = 'active'
      );
$$;

create function app.is_internal_staff() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_active_user() and not app.has_role('client');
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table public.departments          enable row level security;
alter table public.profiles             enable row level security;
alter table public.user_roles           enable row level security;
alter table public.brands               enable row level security;
alter table public.brand_memberships    enable row level security;
alter table public.settings             enable row level security;
alter table public.audit_events         enable row level security;
alter table public.activities           enable row level security;
alter table public.notification_outbox  enable row level security;
alter table public.automation_runs      enable row level security;

-- Anonymous users get nothing from the public schema.
revoke all on all tables in schema public from anon;

create policy departments_read on public.departments
  for select to authenticated using (app.is_active_user());
create policy departments_admin on public.departments
  for all to authenticated using (app.has_role('admin')) with check (app.has_role('admin'));

create policy profiles_read on public.profiles
  for select to authenticated
  using (user_id = auth.uid() or app.is_internal_staff());
create policy profiles_admin on public.profiles
  for all to authenticated using (app.has_role('admin')) with check (app.has_role('admin'));

create policy user_roles_read on public.user_roles
  for select to authenticated
  using (user_id = auth.uid() or app.has_role('admin'));
create policy user_roles_admin on public.user_roles
  for all to authenticated using (app.has_role('admin')) with check (app.has_role('admin'));

create policy brands_read on public.brands
  for select to authenticated using (app.is_brand_member(id));
create policy brands_write on public.brands
  for all to authenticated
  using (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]))
  with check (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]));

create policy brand_memberships_read on public.brand_memberships
  for select to authenticated
  using (user_id = auth.uid() or app.has_any_role(array['admin', 'ops_manager']::public.app_role[]));
create policy brand_memberships_write on public.brand_memberships
  for all to authenticated
  using (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]))
  with check (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]));

create policy settings_read on public.settings
  for select to authenticated using (app.is_internal_staff());
create policy settings_admin on public.settings
  for all to authenticated using (app.has_role('admin')) with check (app.has_role('admin'));

-- Audit: admins read; nobody writes directly (only SECURITY DEFINER functions).
create policy audit_events_read on public.audit_events
  for select to authenticated using (app.has_role('admin'));

create policy activities_read on public.activities
  for select to authenticated
  using (app.is_internal_staff() and app.is_brand_member(brand_id));

-- notification_outbox / automation_runs: no policies → service role only.
revoke insert, update, delete on public.audit_events, public.activities from authenticated;
revoke all on public.notification_outbox, public.automation_runs from authenticated;
