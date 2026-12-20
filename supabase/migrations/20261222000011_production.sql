-- PROJECT ZERØ · Phase 4c: capture and completion (FR-24), expenses (FR-25), edit release (FR-26)
--
-- A shoot is completed per creative. Only creatives with usable takes AND a footage link are "captured" and
-- get an editing task; the rest stay open on the PRODUCTION task (a reshoot is the same creative on a new
-- shoot, linked to the earlier attempt, never a second deliverable). Editing can only start once footage
-- and the approved brief are linked: that gate is a guard on the task becoming Ready, so it also covers
-- creatives that use existing footage. Expenses compare approved with actual amounts; overspend needs
-- approval, and an unexplained breach beyond the tolerance escalates to admin.
--
-- PLACEHOLDERS (docs/DECISIONS.md, D3 / gap G11): tolerance 10 %, operations can approve overspend up to
-- 50 000 INR, anything above needs an admin (setting 'expense_policy'); only operations set approved
-- amounts (budget approval); producers record actuals, attachments and explanations for their shoots.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.edit_releases (
  id                uuid primary key default gen_random_uuid(),
  creative_id       uuid not null unique references public.creatives (id),
  brand_id          uuid not null references public.brands (id),
  task_id           uuid not null references public.tasks (id),
  shoot_creative_id uuid references public.shoot_creatives (id),
  source            text not null check (source in ('shoot', 'existing')),
  footage_url       text not null check (footage_url ~* '^https?://'),
  usable_takes      integer check (usable_takes > 0),
  released_at       timestamptz not null default now(),
  released_by       uuid default auth.uid() references public.profiles (user_id),
  assignee_id       uuid references public.profiles (user_id)
);

create table public.shoot_expenses (
  id                        uuid primary key default gen_random_uuid(),
  shoot_id                  uuid not null references public.shoots (id),
  category                  text not null check (category in ('talent', 'crew', 'location', 'equipment', 'props', 'travel', 'food', 'other')),
  description               text not null check (btrim(description) <> ''),
  approved_amount           numeric(12, 2) not null check (approved_amount >= 0),
  actual_amount             numeric(12, 2) check (actual_amount >= 0),
  variance                  numeric(12, 2) generated always as (coalesce(actual_amount, 0) - approved_amount) stored,
  currency                  text not null default 'INR',
  attachment_url            text check (attachment_url is null or attachment_url ~* '^https?://'),
  explanation               text,
  status                    text not null default 'within_budget'
                            check (status in ('within_budget', 'pending_approval', 'escalated', 'approved_overspend')),
  overspend_approved_for    numeric(12, 2),
  overspend_approved_by     uuid references public.profiles (user_id),
  overspend_approved_at     timestamptz,
  overspend_approval_reason text,
  version                   integer not null default 1,
  created_by                uuid not null default auth.uid() references public.profiles (user_id),
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);
create index shoot_expenses_shoot_idx on public.shoot_expenses (shoot_id);

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
create trigger shoot_expenses_bump_version before update on public.shoot_expenses
  for each row execute function app.bump_version();
create trigger shoot_expenses_no_delete before delete on public.shoot_expenses
  for each row execute function app.forbid_mutation();
create trigger audit_shoot_expenses after insert or update on public.shoot_expenses
  for each row execute function app.audit_row_change();
create trigger edit_releases_immutable before delete on public.edit_releases
  for each row execute function app.forbid_mutation();
create trigger audit_edit_releases after insert or update on public.edit_releases
  for each row execute function app.audit_row_change();

-- The status of a line follows its numbers; nobody sets it by hand.
create function app.expenses_compute_status() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tol numeric := coalesce((select (value ->> 'tolerance_pct')::numeric from public.settings
                             where setting_key = 'expense_policy' limit 1), 10);
begin
  if new.actual_amount is null or new.actual_amount <= new.approved_amount then
    new.status := 'within_budget';
  elsif new.overspend_approved_by is not null and new.overspend_approved_for is not distinct from new.actual_amount then
    new.status := 'approved_overspend';
  elsif new.actual_amount - new.approved_amount > new.approved_amount * v_tol / 100
        and btrim(coalesce(new.explanation, '')) = '' then
    new.status := 'escalated';
  else
    new.status := 'pending_approval';
  end if;
  return new;
end $$;
create trigger shoot_expenses_status before insert or update on public.shoot_expenses
  for each row execute function app.expenses_compute_status();

create function app.expenses_notify() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sh public.shoots%rowtype;
begin
  if new.status in ('pending_approval', 'escalated') and (tg_op = 'INSERT' or old.status is distinct from new.status
     or old.actual_amount is distinct from new.actual_amount) then
    select * into v_sh from public.shoots where id = new.shoot_id;
    perform app.notify_users(case new.status when 'escalated' then 'expense.escalated' else 'expense.overspend' end,
      app.users_with_role('admin') || app.users_with_role('ops_manager'),
      jsonb_build_object('expense_id', new.id, 'shoot_id', new.shoot_id, 'shoot_human_id', v_sh.human_id,
                         'category', new.category, 'approved', new.approved_amount, 'actual', new.actual_amount,
                         'variance', new.variance, 'explained', btrim(coalesce(new.explanation, '')) <> '',
                         'actor_id', auth.uid()),
      format('expense.%s:%s:%s', new.status, new.id, coalesce(new.actual_amount, 0)));
  end if;
  return null;
end $$;
create trigger shoot_expenses_notify after insert or update on public.shoot_expenses
  for each row execute function app.expenses_notify();

-- Log the editor on the release when a task is assigned or reassigned.
create function app.tasks_sync_release_assignee() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.edit_releases set assignee_id = new.owner_id where task_id = new.id;
  return null;
end $$;
create trigger tasks_sync_release_assignee after update of owner_id on public.tasks
  for each row when (new.owner_id is distinct from old.owner_id)
  execute function app.tasks_sync_release_assignee();

-- ---------------------------------------------------------------------------
-- Visibility
-- ---------------------------------------------------------------------------
-- Costs are for operations and the shoot's own producer; crew and other brands never see them.
create function app.can_see_costs(p_shoot uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff() and (
    app.has_any_role(array['admin', 'ops_manager']::public.app_role[])
    or exists (select 1 from public.shoots s where s.id = p_shoot and auth.uid() in (s.producer_id, s.created_by)
               and app.has_any_role(array['producer', 'dept_lead']::public.app_role[]))
  );
$$;

-- ---------------------------------------------------------------------------
-- Edit-task release gate (FR-26)
-- ---------------------------------------------------------------------------
-- Editing may only start once usable footage and the approved brief are linked to the creative.
create or replace function app.guard_task_ready(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.guard_task_lead(p_id);
  if exists (
       select 1 from public.tasks t join public.departments d on d.id = t.department_id
       where t.id = p_id and d.code = 'EDIT' and t.creative_id is not null)
     and not exists (
       select 1 from public.tasks t join public.edit_releases r on r.creative_id = t.creative_id where t.id = p_id) then
    raise exception 'link usable footage and the approved brief before editing can start' using errcode = '23514';
  end if;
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

-- The approved brief for a creative: the approved concept's approved version, or an error.
create function app.approved_brief(p_creative uuid) returns public.concept_versions
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v public.concept_versions%rowtype;
begin
  select v2.* into v from public.concepts c
  join public.concept_versions v2 on v2.id = c.approved_version_id
  where c.creative_id = p_creative and c.status = 'approved';
  if not found then
    raise exception 'there is no approved brief for this creative' using errcode = '23514';
  end if;
  return v;
end $$;

-- Create the editing task for a captured creative, only if the gate passes. Idempotent per creative.
create function app.release_edit_task(p_sc uuid, p_assignee uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sc     public.shoot_creatives%rowtype;
  cr     public.creatives%rowtype;
  rq     public.requirements%rowtype;
  v_task uuid;
  v_dept uuid;
  v_prod uuid;
begin
  select * into sc from public.shoot_creatives where id = p_sc;
  select * into cr from public.creatives where id = sc.creative_id;

  select task_id into v_task from public.edit_releases where creative_id = cr.id;
  if v_task is not null then
    return v_task;
  end if;

  if coalesce(sc.usable_takes, 0) <= 0 or coalesce(sc.footage_url, '') = '' then
    raise exception 'cannot release editing for %: usable takes and the footage link are both required', cr.human_id
      using errcode = '23514';
  end if;
  perform app.approved_brief(cr.id);
  if p_assignee is not null and not exists (select 1 from public.profiles where user_id = p_assignee and status = 'active') then
    raise exception 'the assignee must be an active user' using errcode = '23514';
  end if;

  select * into rq from public.requirements where id = cr.requirement_id;
  select id into v_dept from public.departments where code = 'EDIT';
  insert into public.tasks (brand_id, requirement_id, creative_id, department_id, title, description, owner_id, priority, due_date, status)
  values (cr.brand_id, cr.requirement_id, cr.id, v_dept, 'Edit ' || cr.human_id,
          format('Footage: %s (%s usable takes). Approved brief attached to the concept.', sc.footage_url, sc.usable_takes),
          p_assignee, rq.priority, rq.due_date, case when p_assignee is null then 'not_started' else 'ready' end)
  returning id into v_task;

  insert into public.edit_releases (creative_id, brand_id, task_id, shoot_creative_id, source, footage_url, usable_takes, assignee_id)
  values (cr.id, cr.brand_id, v_task, sc.id, 'shoot', sc.footage_url, sc.usable_takes, p_assignee);

  -- Production has done its part for this creative.
  update public.tasks t set status = 'completed'
    from public.departments d
   where t.creative_id = cr.id and d.id = t.department_id and d.code = 'PROD' and t.status not in ('completed', 'cancelled');
  update public.creatives set status = 'editing', version = version + 1, updated_at = now()
   where id = cr.id and status = 'talent_shoot';

  perform app.notify_users('edit.released',
    array[p_assignee] || app.brand_leads(cr.brand_id, 'EDIT'),
    jsonb_build_object('creative_id', cr.id, 'creative_human_id', cr.human_id, 'task_id', v_task, 'brand_id', cr.brand_id,
                       'footage_url', sc.footage_url, 'actor_id', auth.uid()),
    format('edit.released:%s', cr.id));
  return v_task;
end $$;

-- ---------------------------------------------------------------------------
-- Capture and completion (FR-24)
-- ---------------------------------------------------------------------------
-- Log what was shot, per creative. Can be repeated until the shoot is completed.
create function public.record_capture(p_shoot uuid, p_expected_version integer, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s      public.shoots%rowtype;
  item   jsonb;
  v_cr   uuid;
  v_cap  integer;
  v_use  integer;
  v_url  text;
  v_n    integer := 0;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can log what was shot' using errcode = '42501';
  end if;
  s := app.lock_shoot(p_shoot, p_expected_version, array['ready']);
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'items must be a list' using errcode = '22023';
  end if;

  for item in select * from jsonb_array_elements(p_items) loop
    v_cr  := (item ->> 'creative_id')::uuid;
    v_cap := coalesce((item ->> 'captured_takes')::integer, 0);
    v_use := coalesce((item ->> 'usable_takes')::integer, 0);
    v_url := nullif(btrim(item ->> 'footage_url'), '');
    if v_use > v_cap then
      raise exception 'usable takes cannot be more than captured takes' using errcode = '23514';
    end if;
    if v_use > 0 and v_url is null then
      raise exception 'add the footage link for the usable takes of %',
        (select human_id from public.creatives where id = v_cr) using errcode = '23514';
    end if;
    update public.shoot_creatives
       set captured_takes = v_cap, usable_takes = v_use, footage_url = v_url,
           missing_shots = nullif(btrim(item ->> 'missing_shots'), ''), notes = nullif(btrim(item ->> 'notes'), ''),
           reshoot_reason = nullif(btrim(item ->> 'reshoot_reason'), ''),
           captured_at = now(), captured_by = auth.uid(), updated_at = now()
     where shoot_id = p_shoot and creative_id = v_cr and status = 'planned' and app.is_brand_member(brand_id);
    if not found then
      raise exception 'that creative is not planned on this shoot' using errcode = 'P0002';
    end if;
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('shoot_id', p_shoot, 'logged', v_n, 'version', s.version);
end $$;

-- Finish the shoot. Only creatives with usable takes and a footage link are captured; they get editing
-- tasks. Everything else stays open (or becomes a reshoot) and keeps its production task.
create function public.complete_shoot(p_id uuid, p_expected_version integer, p_notes text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s      public.shoots%rowtype;
  sc     public.shoot_creatives%rowtype;
  n_cap  integer := 0;
  n_open integer := 0;
  n_re   integer := 0;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can complete a shoot' using errcode = '42501';
  end if;
  s := app.lock_shoot(p_id, p_expected_version, array['ready']);

  for sc in select * from public.shoot_creatives where shoot_id = p_id and status = 'planned' order by created_at loop
    if sc.reshoot_reason is not null then
      update public.shoot_creatives set status = 'reshoot', updated_at = now() where id = sc.id;
      n_re := n_re + 1;
    elsif coalesce(sc.usable_takes, 0) > 0 and sc.footage_url is not null then
      update public.shoot_creatives set status = 'captured', updated_at = now() where id = sc.id;
      perform app.release_edit_task(sc.id, null);
      n_cap := n_cap + 1;
    else
      update public.shoot_creatives set status = 'open', updated_at = now() where id = sc.id;
      n_open := n_open + 1;
    end if;
  end loop;

  update public.shoots set status = 'completed', completed_at = now(), completion_notes = nullif(btrim(p_notes), '')
   where id = p_id;
  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after)
  values (auth.uid(), 'shoot.completed', 'shoots', p_id, jsonb_build_object('status', 'ready'),
          jsonb_build_object('status', 'completed', 'captured', n_cap, 'open', n_open, 'reshoot', n_re));
  return jsonb_build_object('id', p_id, 'captured', n_cap, 'open', n_open, 'reshoot', n_re);
end $$;

-- Footage that arrives after the shoot was completed. Same gate: usable takes and a link are required.
create function public.submit_late_footage(
  p_shoot_creative uuid, p_footage_url text, p_usable_takes integer, p_captured_takes integer default null, p_assignee uuid default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sc public.shoot_creatives%rowtype;
  v_task uuid;
begin
  if not app.can_run_shoots() then
    raise exception 'only producers and operations can add footage' using errcode = '42501';
  end if;
  select * into sc from public.shoot_creatives where id = p_shoot_creative for update;
  if not found or not app.is_brand_member(sc.brand_id) or not app.can_see_shoot(sc.shoot_id) then
    raise exception 'shoot creative % not found', p_shoot_creative using errcode = 'P0002';
  end if;
  if not app.can_edit_shoot(sc.shoot_id) then
    raise exception 'only the shoot''s producer or operations can change this shoot' using errcode = '42501';
  end if;
  if sc.status not in ('open', 'reshoot') or not exists (select 1 from public.shoots where id = sc.shoot_id and status = 'completed') then
    raise exception 'footage can only be added to a creative left open by a completed shoot' using errcode = '22023';
  end if;
  if coalesce(p_usable_takes, 0) <= 0 or coalesce(btrim(p_footage_url), '') = '' then
    raise exception 'usable takes and the footage link are both required' using errcode = '23514';
  end if;
  update public.shoot_creatives
     set footage_url = btrim(p_footage_url), usable_takes = p_usable_takes,
         captured_takes = coalesce(p_captured_takes, greatest(coalesce(captured_takes, 0), p_usable_takes)),
         reshoot_reason = null, status = 'captured', captured_at = now(), captured_by = auth.uid(), updated_at = now()
   where id = sc.id;
  v_task := app.release_edit_task(sc.id, p_assignee);
  return jsonb_build_object('shoot_creative_id', sc.id, 'task_id', v_task);
end $$;

-- Existing-footage route: the editing task cannot become Ready until footage is linked.
create function public.attach_existing_footage(p_creative uuid, p_footage_url text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cr     public.creatives%rowtype;
  v_ver  public.concept_versions%rowtype;
  v_task uuid;
begin
  if not (app.is_internal_staff() and (
            app.has_any_role(array['admin', 'ops_manager', 'producer']::public.app_role[])
            or (app.has_role('dept_lead') and (app.in_department_code('EDIT') or app.in_department_code('PROD'))))) then
    raise exception 'only operations, producers and production or editing leads can link footage' using errcode = '42501';
  end if;
  select * into cr from public.creatives where id = p_creative;
  if not found or not app.is_brand_member(cr.brand_id) then
    raise exception 'creative % not found', p_creative using errcode = 'P0002';
  end if;
  v_ver := app.approved_brief(cr.id);
  if v_ver.production_route is distinct from 'existing_footage' then
    raise exception '% does not use existing footage', cr.human_id using errcode = '23514';
  end if;
  if coalesce(btrim(p_footage_url), '') !~* '^https?://' then
    raise exception 'a valid footage link is required' using errcode = '23514';
  end if;
  if exists (select 1 from public.edit_releases where creative_id = cr.id) then
    raise exception 'footage is already linked to %', cr.human_id using errcode = '23505';
  end if;
  select t.id into v_task from public.tasks t join public.departments d on d.id = t.department_id
   where t.creative_id = cr.id and d.code = 'EDIT' and t.status not in ('completed', 'cancelled')
   order by t.created_at limit 1;
  if v_task is null then
    raise exception 'there is no open editing task for %', cr.human_id using errcode = '22023';
  end if;
  insert into public.edit_releases (creative_id, brand_id, task_id, source, footage_url, assignee_id)
  values (cr.id, cr.brand_id, v_task, 'existing', btrim(p_footage_url), (select owner_id from public.tasks where id = v_task));
  return jsonb_build_object('creative_id', cr.id, 'task_id', v_task);
end $$;

-- ---------------------------------------------------------------------------
-- Expenses (FR-25)
-- ---------------------------------------------------------------------------
create function public.record_expense(p_shoot uuid, p_id uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.shoots%rowtype;
  e public.shoot_expenses%rowtype;
begin
  if not app.can_see_costs(p_shoot) then
    raise exception 'shoot % not found', p_shoot using errcode = 'P0002';
  end if;
  select * into s from public.shoots where id = p_shoot;
  if s.status = 'cancelled' then
    raise exception 'this shoot was cancelled, so it takes no expenses' using errcode = '22023';
  end if;

  if p_id is null then
    if not app.is_ops_or_admin() then
      raise exception 'only operations set the approved amount for an expense line' using errcode = '42501';
    end if;
    insert into public.shoot_expenses (shoot_id, category, description, approved_amount, actual_amount, currency, attachment_url, explanation)
    values (p_shoot, p_data ->> 'category', btrim(p_data ->> 'description'), (p_data ->> 'approved_amount')::numeric,
            (p_data ->> 'actual_amount')::numeric, coalesce(p_data ->> 'currency', 'INR'),
            nullif(btrim(p_data ->> 'attachment_url'), ''), nullif(btrim(p_data ->> 'explanation'), ''))
    returning * into e;
  else
    select * into e from public.shoot_expenses where id = p_id and shoot_id = p_shoot for update;
    if not found then
      raise exception 'expense line % not found', p_id using errcode = 'P0002';
    end if;
    if (p_data ? 'approved_amount' or p_data ? 'category' or p_data ? 'description') and not app.is_ops_or_admin() then
      raise exception 'only operations change what was approved' using errcode = '42501';
    end if;
    update public.shoot_expenses set
      category        = case when p_data ? 'category'        then p_data ->> 'category' else category end,
      description     = case when p_data ? 'description'     then btrim(p_data ->> 'description') else description end,
      approved_amount = case when p_data ? 'approved_amount' then (p_data ->> 'approved_amount')::numeric else approved_amount end,
      actual_amount   = case when p_data ? 'actual_amount'   then (p_data ->> 'actual_amount')::numeric else actual_amount end,
      attachment_url  = case when p_data ? 'attachment_url'  then nullif(btrim(p_data ->> 'attachment_url'), '') else attachment_url end,
      explanation     = case when p_data ? 'explanation'     then nullif(btrim(p_data ->> 'explanation'), '') else explanation end
    where id = p_id
    returning * into e;
  end if;
  return jsonb_build_object('id', e.id, 'status', e.status, 'variance', e.variance, 'version', e.version);
end $$;

create function public.approve_overspend(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e       public.shoot_expenses%rowtype;
  v_limit numeric := coalesce((select (value ->> 'ops_limit')::numeric from public.settings
                               where setting_key = 'expense_policy' limit 1), 50000);
begin
  if not app.is_ops_or_admin() then
    raise exception 'only operations can approve overspend' using errcode = '42501';
  end if;
  select * into e from public.shoot_expenses where id = p_id for update;
  if not found or not app.can_see_costs(e.shoot_id) then
    raise exception 'expense line % not found', p_id using errcode = 'P0002';
  end if;
  if e.status not in ('pending_approval', 'escalated') then
    raise exception 'this line is %, so there is nothing to approve', e.status using errcode = '22023';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'a reason is required to approve overspend' using errcode = '22023';
  end if;
  if e.variance > v_limit and not app.has_role('admin') then
    raise exception 'an overspend of % is above the operations limit of %: an admin must approve it', e.variance, v_limit
      using errcode = '42501';
  end if;
  update public.shoot_expenses
     set overspend_approved_for = actual_amount, overspend_approved_by = auth.uid(), overspend_approved_at = now(),
         overspend_approval_reason = btrim(p_reason)
   where id = p_id
   returning * into e;
  return jsonb_build_object('id', e.id, 'status', e.status, 'variance', e.variance);
end $$;

create function public.shoot_cost_summary(p_shoot uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not app.can_see_costs(p_shoot) then
    raise exception 'shoot % not found', p_shoot using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'approved', coalesce((select sum(approved_amount) from public.shoot_expenses where shoot_id = p_shoot), 0),
    'actual',   coalesce((select sum(actual_amount) from public.shoot_expenses where shoot_id = p_shoot), 0),
    'variance', coalesce((select sum(variance) from public.shoot_expenses where shoot_id = p_shoot and actual_amount is not null), 0),
    'unresolved', (select count(*) from public.shoot_expenses where shoot_id = p_shoot and status in ('pending_approval', 'escalated')),
    'by_category', coalesce((
      select jsonb_object_agg(category, jsonb_build_object('approved', a, 'actual', b))
      from (select category, sum(approved_amount) as a, coalesce(sum(actual_amount), 0) as b
            from public.shoot_expenses where shoot_id = p_shoot group by category) x), '{}'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- RLS and privileges
-- ---------------------------------------------------------------------------
alter table public.edit_releases  enable row level security;
alter table public.shoot_expenses enable row level security;

create policy edit_releases_read on public.edit_releases
  for select to authenticated using (app.is_internal_staff() and app.is_brand_member(brand_id));
create policy shoot_expenses_read on public.shoot_expenses
  for select to authenticated using (app.can_see_costs(shoot_id));

revoke all on public.edit_releases, public.shoot_expenses from authenticated, anon;
grant select on public.edit_releases, public.shoot_expenses to authenticated;

revoke all on function public.record_capture(uuid, integer, jsonb) from public, anon;
revoke all on function public.complete_shoot(uuid, integer, text) from public, anon;
revoke all on function public.submit_late_footage(uuid, text, integer, integer, uuid) from public, anon;
revoke all on function public.attach_existing_footage(uuid, text, text) from public, anon;
revoke all on function public.record_expense(uuid, uuid, jsonb) from public, anon;
revoke all on function public.approve_overspend(uuid, text) from public, anon;
revoke all on function public.shoot_cost_summary(uuid) from public, anon;
grant execute on function public.record_capture(uuid, integer, jsonb) to authenticated;
grant execute on function public.complete_shoot(uuid, integer, text) to authenticated;
grant execute on function public.submit_late_footage(uuid, text, integer, integer, uuid) to authenticated;
grant execute on function public.attach_existing_footage(uuid, text, text) to authenticated;
grant execute on function public.record_expense(uuid, uuid, jsonb) to authenticated;
grant execute on function public.approve_overspend(uuid, text) to authenticated;
grant execute on function public.shoot_cost_summary(uuid) to authenticated;
