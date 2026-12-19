-- PROJECT ZERØ · Requirements → creatives spike (FR-03 archived guard, FR-05, FR-06)
-- Proves on the transition engine:
--   • Submission guard: missing brand, quantity or due date blocks submission (FR-05)
--   • Approval expands quantities into exactly N creatives, idempotently (FR-06, UAT-02)
--   • Archived brands cannot receive new requirements (FR-03)
--   • Status/version cannot be written directly by the browser (column privileges)

create sequence public.requirement_seq;

create table public.requirements (
  id            uuid primary key default gen_random_uuid(),
  human_id      text not null unique
                default 'REQ-' || lpad(nextval('public.requirement_seq')::text, 5, '0'),
  brand_id      uuid not null references public.brands (id),
  title         text not null,
  campaign      text,
  objective     text,
  brief         text,
  due_date      date,
  priority      text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  requester_id  uuid not null default auth.uid() references public.profiles (user_id),
  owner_id      uuid references public.profiles (user_id),
  status        text not null default 'draft'
                check (status in ('draft', 'submitted', 'revision_requested', 'approved',
                                  'in_production', 'fulfilled', 'closed', 'on_hold', 'cancelled')),
  version       integer not null default 1,
  approved_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index requirements_brand_idx on public.requirements (brand_id, status);

create table public.requirement_lines (
  id              uuid primary key default gen_random_uuid(),
  requirement_id  uuid not null references public.requirements (id) on delete cascade,
  format          text not null check (format in ('video', 'static')),
  quantity        integer not null check (quantity between 1 and 500),
  unique (requirement_id, format)
);

create table public.creatives (
  id              uuid primary key default gen_random_uuid(),
  human_id        text not null unique,
  requirement_id  uuid not null references public.requirements (id),
  brand_id        uuid not null references public.brands (id),
  type            text not null check (type in ('video', 'static')),
  seq             integer not null check (seq > 0),
  status          text not null default 'planned'
                  check (status in ('planned', 'ideation', 'approved_concept', 'talent_shoot',
                                    'editing', 'design', 'qc', 'client_approval',
                                    'ready_for_delivery', 'delivered', 'archived',
                                    'blocked', 'revision_requested', 'cancelled')),
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (requirement_id, type, seq)          -- idempotent expansion
);
create index creatives_brand_idx on public.creatives (brand_id, status);

-- ---------------------------------------------------------------------------
-- Integrity triggers
-- ---------------------------------------------------------------------------
create function app.requirements_brand_must_be_open() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.brands b where b.id = new.brand_id and b.status = 'archived') then
    raise exception 'brand is archived and cannot receive new work' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger requirements_brand_open
  before insert on public.requirements
  for each row execute function app.requirements_brand_must_be_open();

create function app.requirements_stamp_approval() returns trigger
language plpgsql as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    new.approved_at := now();
  end if;
  return new;
end $$;

create trigger requirements_stamp_approval
  before update of status on public.requirements
  for each row execute function app.requirements_stamp_approval();

-- FR-06: on approval, create one creative per approved unit. ON CONFLICT makes retries safe.
create function app.expand_requirement() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.creatives (human_id, requirement_id, brand_id, type, seq)
  select new.human_id || '-' || upper(left(l.format, 1)) || lpad(g.seq::text, 3, '0'),
         new.id, new.brand_id, l.format, g.seq
  from public.requirement_lines l
  cross join lateral generate_series(1, l.quantity) as g (seq)
  where l.requirement_id = new.id
  on conflict (requirement_id, type, seq) do nothing;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'requirement.expanded', 'requirement', new.id,
          jsonb_build_object('creatives',
            (select count(*) from public.creatives c where c.requirement_id = new.id)));
  return null;
end $$;

create trigger requirements_expand_on_approval
  after update of status on public.requirements
  for each row
  when (new.status = 'approved' and old.status is distinct from 'approved')
  execute function app.expand_requirement();

-- FR-05 submission guard (called by the transition engine)
create function app.guard_requirement_submit(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.requirements%rowtype;
begin
  select * into r from public.requirements where id = p_id;
  if r.due_date is null then
    raise exception 'due date is required before submission' using errcode = '23502';
  end if;
  if r.due_date < (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'due date is in the past' using errcode = '23514';
  end if;
  if not exists (select 1 from public.requirement_lines where requirement_id = p_id) then
    raise exception 'at least one format and quantity is required' using errcode = '23502';
  end if;
  if exists (select 1 from public.brands where id = r.brand_id and status <> 'active') then
    raise exception 'brand is not active' using errcode = '23514';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Transition rules (roles are placeholders until decision D1)
-- ---------------------------------------------------------------------------
insert into public.entity_registry (entity, table_name) values
  ('requirement', 'public.requirements'),
  ('creative',    'public.creatives');

insert into public.state_transitions (entity, from_state, to_state, allowed_roles, requires_reason, guard_fn) values
  ('requirement', 'draft',              'submitted',          '{admin,ops_manager,dept_lead}', false, 'app.guard_requirement_submit'),
  ('requirement', 'revision_requested', 'submitted',          '{admin,ops_manager,dept_lead}', false, 'app.guard_requirement_submit'),
  ('requirement', 'submitted',          'approved',           '{admin,ops_manager}',           false, null),
  ('requirement', 'submitted',          'revision_requested', '{admin,ops_manager}',           true,  null),
  ('requirement', 'approved',           'in_production',      '{admin,ops_manager,dept_lead}', false, null),
  ('requirement', 'in_production',      'on_hold',            '{admin,ops_manager}',           true,  null),
  ('requirement', 'on_hold',            'in_production',      '{admin,ops_manager}',           false, null),
  ('requirement', 'in_production',      'fulfilled',          '{admin,ops_manager}',           false, null),
  ('requirement', 'fulfilled',          'closed',             '{admin,ops_manager}',           false, null),
  ('requirement', 'draft',              'cancelled',          '{admin,ops_manager}',           true,  null),
  ('requirement', 'submitted',          'cancelled',          '{admin,ops_manager}',           true,  null),
  ('requirement', 'approved',           'cancelled',          '{admin,ops_manager}',           true,  null),
  ('requirement', 'in_production',      'cancelled',          '{admin,ops_manager}',           true,  null),
  ('creative',    'planned',            'ideation',           '{admin,ops_manager,dept_lead}', false, null);

-- ---------------------------------------------------------------------------
-- RLS + column privileges
-- ---------------------------------------------------------------------------
alter table public.requirements      enable row level security;
alter table public.requirement_lines enable row level security;
alter table public.creatives         enable row level security;

create policy requirements_read on public.requirements
  for select to authenticated
  using (app.is_internal_staff() and app.is_brand_member(brand_id));

create policy requirements_insert on public.requirements
  for insert to authenticated
  with check (
    app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[])
    and app.is_brand_member(brand_id)
    and status = 'draft' and version = 1
    and requester_id = auth.uid()
  );

create policy requirements_edit_draft on public.requirements
  for update to authenticated
  using (
    app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[])
    and app.is_brand_member(brand_id)
    and status in ('draft', 'revision_requested')
  )
  with check (app.is_brand_member(brand_id));

-- Browser may edit content fields only; status/version/approved_at change via transition().
revoke update, delete on public.requirements from authenticated;
grant update (title, campaign, objective, brief, due_date, priority, owner_id)
  on public.requirements to authenticated;

create policy requirement_lines_read on public.requirement_lines
  for select to authenticated
  using (exists (select 1 from public.requirements r where r.id = requirement_id));

create policy requirement_lines_write on public.requirement_lines
  for all to authenticated
  using (exists (
    select 1 from public.requirements r
    where r.id = requirement_id and r.status in ('draft', 'revision_requested')
      and app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[])))
  with check (exists (
    select 1 from public.requirements r
    where r.id = requirement_id and r.status in ('draft', 'revision_requested')
      and app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[])));

create policy creatives_read on public.creatives
  for select to authenticated
  using (app.is_internal_staff() and app.is_brand_member(brand_id));

revoke insert, update, delete on public.creatives from authenticated;
