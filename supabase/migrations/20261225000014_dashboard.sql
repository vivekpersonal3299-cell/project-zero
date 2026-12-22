-- PROJECT ZERØ · Phase 7: task lists, management dashboard, reassignment, reminders (FR-45–48)
--
-- One definition of "which tasks" (public.task_list) feeds both the task screens and the dashboard,
-- so dashboard totals always equal the rows behind them. Row security still decides what each person
-- may see: the view runs as the caller.
-- Owner or due-date changes to a task that already has them must carry a reason; the original owner
-- stays in the change log and in the audit trail.

create function app.today_ist() returns date
language sql stable as $$ select (now() at time zone 'Asia/Kolkata')::date $$;

-- ---------------------------------------------------------------------------
-- Change log for reassignment and date revisions (FR-48)
-- ---------------------------------------------------------------------------
create table public.task_changes (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references public.tasks (id),
  brand_id    uuid not null references public.brands (id),
  old_owner   uuid references public.profiles (user_id),
  new_owner   uuid references public.profiles (user_id),
  old_due     date,
  new_due     date,
  reason      text not null check (btrim(reason) <> ''),
  changed_by  uuid default auth.uid() references public.profiles (user_id),
  changed_at  timestamptz not null default now()
);
create index task_changes_task_idx on public.task_changes (task_id, changed_at);
create trigger task_changes_immutable before update or delete on public.task_changes
  for each row execute function app.forbid_mutation();
alter table public.task_changes enable row level security;
create policy task_changes_select on public.task_changes for select to authenticated
  using (app.can_see_task_id(task_id));
revoke all on public.task_changes from authenticated, anon;
grant select on public.task_changes to authenticated;

-- A person editing a task directly may not move an existing owner or due date without a reason.
-- Reassignment goes through reassign_task(), which supplies one; system functions run as their owner.
create function app.tasks_require_change_reason() returns trigger
language plpgsql as $$
begin
  if ((old.owner_id is not null and new.owner_id is distinct from old.owner_id)
      or (old.due_date is not null and new.due_date is distinct from old.due_date))
     and current_user = 'authenticated'
     and coalesce(current_setting('app.change_reason', true), '') = '' then
    raise exception 'use Reassign / Change date and give a reason to change the owner or due date' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger tasks_require_change_reason before update of owner_id, due_date on public.tasks
  for each row execute function app.tasks_require_change_reason();

create function app.tasks_log_change() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (old.owner_id is not null and new.owner_id is distinct from old.owner_id)
     or (old.due_date is not null and new.due_date is distinct from old.due_date) then
    insert into public.task_changes (task_id, brand_id, old_owner, new_owner, old_due, new_due, reason)
    values (new.id, new.brand_id, old.owner_id, new.owner_id, old.due_date, new.due_date,
            coalesce(nullif(btrim(current_setting('app.change_reason', true)), ''), 'automatic change'));
  end if;
  return null;
end $$;
create trigger tasks_log_change after update of owner_id, due_date on public.tasks
  for each row execute function app.tasks_log_change();

-- ---------------------------------------------------------------------------
-- The single source of truth for lists and dashboard (FR-46, FR-47)
-- ---------------------------------------------------------------------------
create view public.task_facts with (security_invoker = true) as
select t.id, t.human_id, t.title, t.status, t.priority, t.due_date, t.version,
       t.brand_id, b.code as brand_code,
       t.department_id, d.code as dept_code,
       t.owner_id, p.full_name as owner_name, t.reviewer_id,
       t.requirement_id, t.creative_id, t.estimate_points,
       t.blocked_reason, t.blocked_owner_id, t.blocked_until,
       t.created_at, t.updated_at,
       (t.status not in ('completed', 'cancelled'))                                              as is_open,
       (t.status not in ('completed', 'cancelled') and t.due_date < app.today_ist())             as is_overdue,
       case when t.status not in ('completed', 'cancelled') and t.due_date < app.today_ist()
            then app.today_ist() - t.due_date end                                                as days_overdue,
       (t.status = 'blocked')                                                                    as is_blocked,
       (t.status = 'submitted')                                                                  as pending_approval
from public.tasks t
left join public.brands b on b.id = t.brand_id
left join public.departments d on d.id = t.department_id
left join public.profiles p on p.user_id = t.owner_id;
grant select on public.task_facts to authenticated;

-- Filters: brand, department, owner, mine, from / to (due date), status[], overdue, blocked, open.
create function public.task_list(p_filters jsonb default '{}'::jsonb)
returns setof public.task_facts
language sql stable as $$
  select f.*
    from public.task_facts f
   where (p_filters ->> 'brand' is null      or f.brand_id      = (p_filters ->> 'brand')::uuid)
     and (p_filters ->> 'department' is null or f.department_id = (p_filters ->> 'department')::uuid)
     and (p_filters ->> 'owner' is null      or f.owner_id      = (p_filters ->> 'owner')::uuid)
     and (p_filters ->> 'from' is null       or f.due_date     >= (p_filters ->> 'from')::date)
     and (p_filters ->> 'to' is null         or f.due_date     <= (p_filters ->> 'to')::date)
     and (p_filters -> 'status' is null      or f.status = any (array(select jsonb_array_elements_text(p_filters -> 'status'))))
     and (not coalesce((p_filters ->> 'mine')::boolean, false)    or f.owner_id = auth.uid())
     and (not coalesce((p_filters ->> 'overdue')::boolean, false) or f.is_overdue)
     and (not coalesce((p_filters ->> 'blocked')::boolean, false) or f.is_blocked)
     and (not coalesce((p_filters ->> 'open')::boolean, false)    or f.is_open)
   order by f.due_date nulls last, f.human_id
$$;
grant execute on function public.task_list(jsonb) to authenticated;
revoke execute on function public.task_list(jsonb) from anon, public;

-- ---------------------------------------------------------------------------
-- Dashboard (FR-47): every number comes from task_list() with the same filters
-- ---------------------------------------------------------------------------
create function public.dashboard(p_filters jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable as $$
declare
  v_from  date := coalesce((p_filters ->> 'from')::date, app.today_ist());
  v_to    date := coalesce((p_filters ->> 'to')::date, app.today_ist() + 14);
  v_brand uuid := (p_filters ->> 'brand')::uuid;
  v_month date := date_trunc('month', coalesce((p_filters ->> 'from')::date, app.today_ist()))::date;
  r_totals jsonb; r_work jsonb; r_blocked jsonb; r_over jsonb; r_pending jsonb; r_shoots jsonb; r_plan jsonb := '[]'::jsonb;
  b record; pr record;
begin
  if not app.is_internal_staff() then
    raise exception 'the dashboard is for staff' using errcode = '42501';
  end if;

  select jsonb_build_object(
           'tasks',            count(*),
           'open',             count(*) filter (where is_open),
           'overdue',          count(*) filter (where is_overdue),
           'blocked',          count(*) filter (where is_blocked),
           'pending_approval', count(*) filter (where pending_approval),
           'unassigned',       count(*) filter (where is_open and owner_id is null))
    into r_totals from public.task_list(p_filters);

  select coalesce(jsonb_agg(w order by (w ->> 'open')::int desc, w ->> 'owner_name'), '[]'::jsonb) into r_work from (
    select jsonb_build_object('owner_id', owner_id, 'owner_name', owner_name, 'open', count(*),
                              'overdue', count(*) filter (where is_overdue), 'blocked', count(*) filter (where is_blocked),
                              'points', coalesce(sum(estimate_points), 0)) as w
      from public.task_list(p_filters) where is_open and owner_id is not null group by owner_id, owner_name) s;

  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'human_id', human_id, 'title', title, 'brand_code', brand_code,
           'reason', blocked_reason, 'blocked_owner_id', blocked_owner_id, 'until', blocked_until, 'owner_name', owner_name)
           order by blocked_until nulls last), '[]'::jsonb)
    into r_blocked from public.task_list(p_filters) where is_blocked;

  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'human_id', human_id, 'title', title, 'brand_code', brand_code,
           'dept_code', dept_code, 'due_date', due_date, 'days_overdue', days_overdue, 'owner_id', owner_id,
           'owner_name', owner_name, 'version', version) order by days_overdue desc, human_id), '[]'::jsonb)
    into r_over from (select * from public.task_list(p_filters) where is_overdue limit 100) o;

  select jsonb_build_object(
           'tasks_submitted', (select count(*) from public.task_list(p_filters) where pending_approval),
           'client_approvals', (select count(*) from public.creatives c where c.status = 'client_approval'
                                   and (v_brand is null or c.brand_id = v_brand)),
           'requirements',     (select count(*) from public.requirements q where q.status = 'submitted'
                                   and (v_brand is null or q.brand_id = v_brand)))
    into r_pending;

  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'human_id', s.human_id, 'title', s.title, 'location', s.location,
           'starts_at', s.starts_at, 'ends_at', s.ends_at, 'status', s.status, 'producer_id', s.producer_id)
           order by s.starts_at), '[]'::jsonb)
    into r_shoots
    from public.shoots s
   where s.status in ('planned', 'ready')
     and (s.starts_at at time zone 'Asia/Kolkata')::date between v_from and v_to;

  for b in select id, code from public.brands where status <> 'archived' and (v_brand is null or id = v_brand) order by code loop
    begin
      for pr in select * from public.plan_progress(b.id, v_month) loop
        r_plan := r_plan || jsonb_build_array(jsonb_build_object('brand_id', b.id, 'brand_code', b.code, 'format', pr.format,
                    'month', v_month, 'planned', pr.planned, 'target', pr.target, 'approved', pr.approved, 'delivered', pr.delivered));
      end loop;
    exception when insufficient_privilege or no_data_found then
      null;   -- a brand this person has no plan access to simply does not appear
    end;
  end loop;

  return jsonb_build_object('filters', p_filters, 'as_of', app.today_ist(), 'totals', r_totals, 'workload', r_work,
                            'blocked', r_blocked, 'overdue', r_over, 'pending_approvals', r_pending,
                            'shoots', r_shoots, 'plan', r_plan);
end $$;
grant execute on function public.dashboard(jsonb) to authenticated;
revoke execute on function public.dashboard(jsonb) from anon, public;

-- ---------------------------------------------------------------------------
-- Reassign and revise dates, with a reason (FR-48)
-- ---------------------------------------------------------------------------
create function public.reassign_task(
  p_task uuid, p_expected_version integer, p_new_owner uuid, p_new_due date, p_reason text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t        public.tasks%rowtype;
  v_owner  uuid;
  v_due    date;
  v_old_o  uuid;
  v_old_d  date;
begin
  select * into t from public.tasks where id = p_task for update;
  if not found or not app.can_see_task(t) then raise exception 'task not found' using errcode = 'P0002'; end if;
  if t.version <> p_expected_version then
    raise exception 'this task was changed by someone else; reload and try again' using errcode = '40001';
  end if;
  if not (app.is_task_lead(t.department_id) and app.is_brand_member(t.brand_id)) then
    raise exception 'only the department lead or operations can reassign or reschedule' using errcode = '42501';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'give a reason for the change' using errcode = '22023';
  end if;
  if t.status in ('completed', 'cancelled') then
    raise exception 'a % task cannot be changed', t.status using errcode = '23514';
  end if;
  if p_new_owner is null and p_new_due is null then
    raise exception 'choose a new owner or a new due date' using errcode = '22023';
  end if;
  if p_new_owner is not null then
    if not exists (select 1 from public.profiles pr where pr.user_id = p_new_owner and pr.status = 'active')
       or not exists (select 1 from public.brand_memberships m where m.user_id = p_new_owner and m.brand_id = t.brand_id) then
      raise exception 'the new owner must be an active member of this brand' using errcode = '23514';
    end if;
  end if;
  if p_new_due is not null and p_new_due < app.today_ist() then
    raise exception 'the new due date cannot be in the past' using errcode = '22023';
  end if;

  v_old_o := t.owner_id; v_old_d := t.due_date;
  v_owner := coalesce(p_new_owner, t.owner_id);
  v_due   := coalesce(p_new_due, t.due_date);
  if v_owner is not distinct from v_old_o and v_due is not distinct from v_old_d then
    raise exception 'nothing would change' using errcode = '22023';
  end if;

  perform set_config('app.change_reason', btrim(p_reason), true);
  update public.tasks set owner_id = v_owner, due_date = v_due where id = t.id;
  perform set_config('app.change_reason', '', true);

  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after, reason)
  values (auth.uid(), 'task.reassigned', 'tasks', t.id,
          jsonb_build_object('owner_id', v_old_o, 'due_date', v_old_d),
          jsonb_build_object('owner_id', v_owner, 'due_date', v_due), btrim(p_reason));

  -- The new owner is told by the assignment trigger; tell the previous owner and the new owner about dates too.
  if v_owner is distinct from v_old_o and v_old_o is not null then
    perform app.notify_users('task.unassigned', array[v_old_o],
      jsonb_build_object('task_id', t.id, 'human_id', t.human_id, 'brand_id', t.brand_id, 'new_owner_id', v_owner,
                         'reason', btrim(p_reason), 'actor_id', auth.uid()),
      'task.unassigned:' || t.id || ':v' || (t.version + 1));
  end if;
  if v_due is distinct from v_old_d then
    perform app.notify_users('task.rescheduled', array[v_owner],
      jsonb_build_object('task_id', t.id, 'human_id', t.human_id, 'brand_id', t.brand_id, 'old_due', v_old_d, 'new_due', v_due,
                         'reason', btrim(p_reason), 'actor_id', auth.uid()),
      'task.rescheduled:' || t.id || ':v' || (t.version + 1));
  end if;

  return jsonb_build_object('task_id', t.id, 'owner_id', v_owner, 'due_date', v_due,
                            'previous_owner_id', v_old_o, 'previous_due_date', v_old_d);
end $$;
revoke all on function public.reassign_task(uuid, integer, uuid, date, text) from public, anon;
grant execute on function public.reassign_task(uuid, integer, uuid, date, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Task detail and history (FR-45)
-- ---------------------------------------------------------------------------
create function public.task_history(p_task uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  t public.tasks%rowtype;
begin
  select * into t from public.tasks where id = p_task;
  if not found or not app.can_see_task(t) then raise exception 'task not found' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'changes', coalesce((select jsonb_agg(jsonb_build_object('at', c.changed_at, 'by', c.changed_by, 'by_name', pr.full_name,
                  'old_owner', c.old_owner, 'old_owner_name', po.full_name, 'new_owner', c.new_owner, 'new_owner_name', pn.full_name,
                  'old_due', c.old_due, 'new_due', c.new_due, 'reason', c.reason) order by c.changed_at)
                from public.task_changes c
                left join public.profiles pr on pr.user_id = c.changed_by
                left join public.profiles po on po.user_id = c.old_owner
                left join public.profiles pn on pn.user_id = c.new_owner
                where c.task_id = t.id), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object('at', a.occurred_at, 'by', a.actor_id, 'by_name', pr.full_name,
                  'action', a.action, 'from', a.before ->> 'status', 'to', a.after ->> 'status', 'reason', a.reason) order by a.occurred_at, a.id)
                from public.audit_events a left join public.profiles pr on pr.user_id = a.actor_id
                where a.entity_id = t.id and a.entity_type in ('tasks', 'task')), '[]'::jsonb),
    'dependencies', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'human_id', u.human_id, 'title', u.title, 'status', u.status))
                from public.task_dependencies d join public.tasks u on u.id = d.depends_on_id where d.task_id = t.id), '[]'::jsonb),
    'revisions', coalesce((select jsonb_agg(jsonb_build_object('issues', r.issues, 'at', r.requested_at) order by r.requested_at)
                from public.revision_requests r where r.task_id = t.id), '[]'::jsonb));
end $$;
revoke all on function public.task_history(uuid) from public, anon;
grant execute on function public.task_history(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Reminders and escalation (FR-47 / §12): calendar-aware, one message per task per due date
-- ---------------------------------------------------------------------------
-- PLACEHOLDER (D2): working days (ISO 1 = Monday ... 7 = Sunday) and holidays (dates). Messages wait out non-working days.
insert into public.settings (scope, setting_key, value) values
  ('global', 'work_calendar', '{"workdays":[1,2,3,4,5,6],"holidays":[]}')
on conflict (scope, setting_key) do nothing;

create function app.brand_ops(p_brand uuid) returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(distinct p.user_id), '{}'::uuid[])
  from public.profiles p
  join public.user_roles ur on ur.user_id = p.user_id and ur.role in ('ops_manager', 'admin')
  where p.status = 'active';   -- operations and admins work across every brand
$$;

-- Called by the worker on a timer (service connection only; not granted to app users).
create function public.run_task_reminders(p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sla      jsonb := coalesce((select value from public.settings where scope = 'global' and setting_key = 'escalation_sla' limit 1),
                               '{"remind_hours_before_due":24,"escalate_hours_after_due":4}'::jsonb);
  v_cal      jsonb := coalesce((select value from public.settings where scope = 'global' and setting_key = 'work_calendar' limit 1),
                               '{"workdays":[1,2,3,4,5,6],"holidays":[]}'::jsonb);
  v_remind   integer := coalesce((v_sla ->> 'remind_hours_before_due')::integer, 24);
  v_escalate integer := coalesce((v_sla ->> 'escalate_hours_after_due')::integer, 4);
  v_day      date := (p_now at time zone 'Asia/Kolkata')::date;
  v_n_rem    integer := 0;
  v_n_esc    integer := 0;
  t          record;
  v_due_at   timestamptz;
  v_n        integer;
begin
  if not (v_cal -> 'workdays') @> to_jsonb(extract(isodow from v_day)::integer)
     or (v_cal -> 'holidays') @> to_jsonb(v_day::text) then
    return jsonb_build_object('reminders', 0, 'escalations', 0, 'skipped', 'non-working day');
  end if;

  for t in
    select f.* , d.code as dcode from public.tasks f join public.departments d on d.id = f.department_id
     where f.due_date is not null and f.status not in ('completed', 'cancelled', 'approved')
  loop
    v_due_at := ((t.due_date + 1)::timestamp at time zone 'Asia/Kolkata');   -- end of the due day

    -- Reminder to the owner, ahead of the due time (not for blocked or unassigned work, not once overdue).
    if t.owner_id is not null and t.status <> 'blocked' and p_now < v_due_at and p_now >= v_due_at - make_interval(hours => v_remind) then
      with ins as (
        insert into public.notification_outbox (message_type, recipient_user_id, payload, idempotency_key)
        values ('task.reminder', t.owner_id,
                jsonb_build_object('task_id', t.id, 'human_id', t.human_id, 'brand_id', t.brand_id, 'due_date', t.due_date),
                format('task.reminder:%s:%s', t.id, t.due_date))
        on conflict (idempotency_key) do nothing returning 1)
      select count(*) into v_n from ins;
      v_n_rem := v_n_rem + v_n;
    end if;

    -- Escalation to leads and operations once it is overdue by the escalation window.
    if p_now >= v_due_at + make_interval(hours => v_escalate) then
      with ins as (
        insert into public.notification_outbox (message_type, recipient_user_id, payload, idempotency_key)
        select 'task.escalation', r, jsonb_build_object('task_id', t.id, 'human_id', t.human_id, 'brand_id', t.brand_id,
                 'due_date', t.due_date, 'owner_id', t.owner_id, 'status', t.status, 'blocked_reason', t.blocked_reason),
               format('task.escalation:%s:%s:%s', t.id, t.due_date, r)
          from unnest(app.brand_leads(t.brand_id, t.dcode) || app.brand_ops(t.brand_id)) as r
          where r is not null
        on conflict (idempotency_key) do nothing returning 1)
      select count(*) into v_n from ins;
      v_n_esc := v_n_esc + v_n;
    end if;
  end loop;

  return jsonb_build_object('reminders', v_n_rem, 'escalations', v_n_esc, 'skipped', null);
end $$;
revoke all on function public.run_task_reminders(timestamptz) from public, anon, authenticated;
