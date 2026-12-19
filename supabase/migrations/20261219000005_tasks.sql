-- PROJECT ZERØ · Phase 1: universal task model (FR-45 core, §13 task lifecycle, exception rules)
--
-- Who can see a task: its owner, reviewer or blocker owner; admin/ops; the lead of its department.
-- Who can move it: decided by state_transitions (roles) + guard functions (owner / reviewer / lead).
-- Separation of duties: the owner can never approve their own submission.
-- "Blocked" always carries a reason, an owner and a target date (enforced by a CHECK).

create sequence public.task_seq;

create table public.tasks (
  id                uuid primary key default gen_random_uuid(),
  human_id          text not null unique default 'T-' || lpad(nextval('public.task_seq')::text, 5, '0'),
  brand_id          uuid not null references public.brands (id),
  requirement_id    uuid references public.requirements (id),
  creative_id       uuid references public.creatives (id),
  department_id     uuid not null references public.departments (id),
  title             text not null check (btrim(title) <> ''),
  description       text,
  owner_id          uuid references public.profiles (user_id),
  reviewer_id       uuid references public.profiles (user_id),
  priority          text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  estimate_points   numeric(5, 1) check (estimate_points >= 0),
  due_date          date,
  status            text not null default 'not_started'
                    check (status in ('not_started', 'ready', 'in_progress', 'submitted', 'approved',
                                      'completed', 'blocked', 'revision_requested', 'cancelled')),
  blocked_reason    text,
  blocked_owner_id  uuid references public.profiles (user_id),
  blocked_until     date,
  version           integer not null default 1,
  created_by        uuid default auth.uid() references public.profiles (user_id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint tasks_reviewer_not_owner check (reviewer_id is null or reviewer_id <> owner_id),
  constraint tasks_blocked_has_details check (
    status <> 'blocked'
    or (btrim(coalesce(blocked_reason, '')) <> '' and blocked_owner_id is not null and blocked_until is not null)
  )
);
create index tasks_owner_idx    on public.tasks (owner_id, status);
create index tasks_reviewer_idx on public.tasks (reviewer_id, status);
create index tasks_brand_idx    on public.tasks (brand_id, department_id, status);

create table public.task_dependencies (
  task_id        uuid not null references public.tasks (id) on delete cascade,
  depends_on_id  uuid not null references public.tasks (id) on delete cascade,
  created_at     timestamptz not null default now(),
  primary key (task_id, depends_on_id),
  check (task_id <> depends_on_id)
);

-- ---------------------------------------------------------------------------
-- Helpers and integrity triggers
-- ---------------------------------------------------------------------------
create function app.in_department(p_department uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.profiles
    where user_id = auth.uid() and status = 'active' and department_id = p_department
  );
$$;

create function app.is_task_lead(p_department uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.has_any_role(array['admin', 'ops_manager']::public.app_role[])
      or (app.has_role('dept_lead') and app.in_department(p_department));
$$;

create function app.tasks_check_links() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.requirement_id is not null and not exists (
       select 1 from public.requirements where id = new.requirement_id and brand_id = new.brand_id) then
    raise exception 'requirement belongs to a different brand' using errcode = '23514';
  end if;
  if new.creative_id is not null and not exists (
       select 1 from public.creatives where id = new.creative_id and brand_id = new.brand_id) then
    raise exception 'creative belongs to a different brand' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' and exists (select 1 from public.brands where id = new.brand_id and status = 'archived') then
    raise exception 'brand is archived and cannot receive new work' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger tasks_check_links
  before insert or update of brand_id, requirement_id, creative_id on public.tasks
  for each row execute function app.tasks_check_links();

-- Leaving "blocked" clears the blocker fields (the audit trail keeps them).
create function app.tasks_clear_blocker() returns trigger
language plpgsql as $$
begin
  if old.status = 'blocked' and new.status <> 'blocked' then
    new.blocked_reason := null;
    new.blocked_owner_id := null;
    new.blocked_until := null;
  end if;
  return new;
end $$;

create trigger tasks_clear_blocker before update of status on public.tasks
  for each row execute function app.tasks_clear_blocker();
create trigger tasks_bump_version before update on public.tasks
  for each row execute function app.bump_version();
create trigger audit_tasks after insert or update on public.tasks
  for each row execute function app.audit_row_change();

-- Notify the new owner whenever a task is assigned or reassigned.
create function app.tasks_notify_assignment() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.owner_id is not null and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id) then
    insert into public.notification_outbox (message_type, recipient_user_id, payload, idempotency_key)
    values ('task.assigned', new.owner_id,
            jsonb_build_object('task_id', new.id, 'human_id', new.human_id, 'brand_id', new.brand_id,
                               'previous_owner_id', case when tg_op = 'UPDATE' then old.owner_id end,
                               'actor_id', auth.uid()),
            format('task.assigned:%s:%s:v%s', new.id, new.owner_id, new.version))
    on conflict (idempotency_key) do nothing;
  end if;
  return null;
end $$;

create trigger tasks_notify_assignment after insert or update of owner_id on public.tasks
  for each row execute function app.tasks_notify_assignment();

-- Dependencies may not form a cycle.
create function app.task_dependencies_no_cycle() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (
    with recursive upstream (id) as (
      select new.depends_on_id
      union
      select d.depends_on_id from public.task_dependencies d join upstream u on d.task_id = u.id
    )
    select 1 from upstream where id = new.task_id
  ) then
    raise exception 'dependency would create a cycle' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger task_dependencies_no_cycle before insert on public.task_dependencies
  for each row execute function app.task_dependencies_no_cycle();

-- ---------------------------------------------------------------------------
-- Guards used by the transition engine
-- ---------------------------------------------------------------------------
create function app.guard_task_lead(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.tasks t where t.id = p_id and app.is_task_lead(t.department_id)) then
    raise exception 'only the department lead or operations can do this' using errcode = '42501';
  end if;
end $$;

create function app.guard_task_owner_or_lead(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (
    select 1 from public.tasks t
    where t.id = p_id and (t.owner_id = auth.uid() or app.is_task_lead(t.department_id))
  ) then
    raise exception 'only the task owner or their lead can do this' using errcode = '42501';
  end if;
end $$;

create function app.guard_task_ready(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.guard_task_lead(p_id);
  if exists (select 1 from public.tasks where id = p_id and owner_id is null) then
    raise exception 'assign an owner before marking the task ready' using errcode = '23502';
  end if;
  if exists (
    select 1 from public.task_dependencies d
    join public.tasks up on up.id = d.depends_on_id
    where d.task_id = p_id and up.status not in ('approved', 'completed', 'cancelled')
  ) then
    raise exception 'task has unfinished dependencies' using errcode = '23514';
  end if;
end $$;

create function app.guard_task_review(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.tasks%rowtype;
begin
  select * into t from public.tasks where id = p_id;
  if t.owner_id = auth.uid() then
    raise exception 'you cannot review your own work' using errcode = '42501';
  end if;
  if not (t.reviewer_id = auth.uid() or app.is_task_lead(t.department_id)) then
    raise exception 'only the assigned reviewer or the lead can review this task' using errcode = '42501';
  end if;
end $$;

create function app.guard_task_complete_without_review(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.guard_task_owner_or_lead(p_id);
  if exists (select 1 from public.tasks where id = p_id and reviewer_id is not null) then
    raise exception 'this task has a reviewer: submit it for review instead' using errcode = '23514';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Transition rules
-- ---------------------------------------------------------------------------
create function app.can_see_task(t public.tasks) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff()
     and app.is_brand_member(t.brand_id)
     and (auth.uid() in (t.owner_id, t.reviewer_id, t.blocked_owner_id)
          or app.is_task_lead(t.department_id));
$$;

create function app.can_see_task_id(p_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select app.can_see_task(t) from public.tasks t where t.id = p_id), false);
$$;

insert into public.entity_registry (entity, table_name, visibility_fn)
values ('task', 'public.tasks', 'app.can_see_task_id');

insert into public.state_transitions (entity, from_state, to_state, allowed_roles, requires_reason, guard_fn)
select 'task', f, t, r::public.app_role[], reason, g::regproc
from (values
  ('not_started',        'ready',              '{admin,ops_manager,dept_lead}', false, 'app.guard_task_ready'),
  ('ready',              'in_progress',        '{admin,ops_manager,dept_lead,ideation,talent_manager,producer,editor,designer,qc_reviewer}', false, 'app.guard_task_owner_or_lead'),
  ('in_progress',        'submitted',          '{admin,ops_manager,dept_lead,ideation,talent_manager,producer,editor,designer,qc_reviewer}', false, 'app.guard_task_owner_or_lead'),
  ('in_progress',        'completed',          '{admin,ops_manager,dept_lead,ideation,talent_manager,producer,editor,designer,qc_reviewer}', false, 'app.guard_task_complete_without_review'),
  ('submitted',          'approved',           '{admin,ops_manager,dept_lead,qc_reviewer}', false, 'app.guard_task_review'),
  ('submitted',          'revision_requested', '{admin,ops_manager,dept_lead,qc_reviewer}', true,  'app.guard_task_review'),
  ('revision_requested', 'in_progress',        '{admin,ops_manager,dept_lead,ideation,talent_manager,producer,editor,designer,qc_reviewer}', false, 'app.guard_task_owner_or_lead'),
  ('approved',           'completed',          '{admin,ops_manager,dept_lead}', false, 'app.guard_task_lead'),
  ('blocked',            'ready',              '{admin,ops_manager,dept_lead,ideation,talent_manager,producer,editor,designer,qc_reviewer}', false, 'app.guard_task_owner_or_lead'),
  ('not_started',        'cancelled',          '{admin,ops_manager,dept_lead}', true, 'app.guard_task_lead'),
  ('ready',              'cancelled',          '{admin,ops_manager,dept_lead}', true, 'app.guard_task_lead'),
  ('in_progress',        'cancelled',          '{admin,ops_manager,dept_lead}', true, 'app.guard_task_lead'),
  ('blocked',            'cancelled',          '{admin,ops_manager,dept_lead}', true, 'app.guard_task_lead'),
  ('revision_requested', 'cancelled',          '{admin,ops_manager,dept_lead}', true, 'app.guard_task_lead')
) as v (f, t, r, reason, g);

-- "→ blocked" is reachable only through block_task(), which fills in the blocker details.
insert into public.state_transitions (entity, from_state, to_state, allowed_roles, requires_reason, guard_fn)
select 'task', f, 'blocked',
       '{admin,ops_manager,dept_lead,ideation,talent_manager,producer,editor,designer,qc_reviewer}',
       true, 'app.guard_task_owner_or_lead'
from unnest(array['not_started', 'ready', 'in_progress', 'revision_requested']) as f;

create function public.block_task(
  p_id                uuid,
  p_expected_version  integer,
  p_reason            text,
  p_blocker_owner     uuid,
  p_until             date
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_version integer;
begin
  select version into v_version from public.tasks where id = p_id for update;
  if v_version is null or v_version <> p_expected_version then
    -- transition() produces the precise error (not found / stale) below
    return public.transition('task', p_id, 'blocked', p_expected_version, p_reason);
  end if;
  if coalesce(btrim(p_reason), '') = '' or p_blocker_owner is null or p_until is null then
    raise exception 'blocked needs a reason, an owner and a target date' using errcode = '22023';
  end if;
  -- Set details first (bumps version by one), then run the normal guarded transition.
  update public.tasks
     set blocked_reason = p_reason, blocked_owner_id = p_blocker_owner, blocked_until = p_until
   where id = p_id;
  return public.transition('task', p_id, 'blocked', p_expected_version + 1, p_reason);
end $$;

revoke all on function public.block_task(uuid, integer, text, uuid, date) from public, anon;
grant execute on function public.block_task(uuid, integer, text, uuid, date) to authenticated;

-- ---------------------------------------------------------------------------
-- RLS + column privileges
-- ---------------------------------------------------------------------------
alter table public.tasks             enable row level security;
alter table public.task_dependencies enable row level security;



create policy tasks_read on public.tasks
  for select to authenticated using (app.can_see_task(tasks));

create policy tasks_insert on public.tasks
  for insert to authenticated
  with check (
    app.is_brand_member(brand_id) and app.is_task_lead(department_id)
    and status = 'not_started' and version = 1
  );

create policy tasks_edit on public.tasks
  for update to authenticated
  using (app.is_brand_member(brand_id) and app.is_task_lead(department_id))
  with check (app.is_brand_member(brand_id) and app.is_task_lead(department_id));

revoke update, delete on public.tasks from authenticated;
grant update (title, description, owner_id, reviewer_id, priority, estimate_points, due_date, department_id)
  on public.tasks to authenticated;

create policy task_dependencies_read on public.task_dependencies
  for select to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id));

create policy task_dependencies_write on public.task_dependencies
  for all to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id and app.is_task_lead(t.department_id)))
  with check (exists (select 1 from public.tasks t where t.id = task_id and app.is_task_lead(t.department_id)));
