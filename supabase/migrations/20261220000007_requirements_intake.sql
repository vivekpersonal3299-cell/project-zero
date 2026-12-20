-- PROJECT ZERØ · Phase 2b: requirement intake, approval gates, expansion, scope changes
-- FR-05 (validation, templates, duplicate warnings, accountable owner)
-- FR-06 (approval → exactly N creatives, each with a first ideation task, idempotent)
-- FR-08 (scope change with reason, versioned history, notifications)
-- §3 exception: missing offer or product blocks approval and raises a query for the requester.

-- ---------------------------------------------------------------------------
-- Extra requirement fields
-- ---------------------------------------------------------------------------
alter table public.requirements
  add column offer_asset_id           uuid references public.brand_assets (id),
  add column budget                   numeric(12, 2) check (budget is null or budget >= 0),
  add column budget_currency          text not null default 'INR' check (budget_currency ~ '^[A-Z]{3}$'),
  add column client_approval_required boolean not null default false,
  alter column owner_id set default auth.uid();

grant update (offer_asset_id, budget, budget_currency, client_approval_required)
  on public.requirements to authenticated;

create function app.requirements_check_offer() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.offer_asset_id is not null and not exists (
    select 1 from public.brand_assets a
    where a.id = new.offer_asset_id and a.brand_id = new.brand_id and a.kind = 'offer'
  ) then
    raise exception 'the offer must be an offer of the same brand' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger requirements_check_offer
  before insert or update of offer_asset_id, brand_id on public.requirements
  for each row execute function app.requirements_check_offer();

create table public.requirement_products (
  requirement_id  uuid not null references public.requirements (id) on delete cascade,
  asset_id        uuid not null references public.brand_assets (id),
  primary key (requirement_id, asset_id)
);

create function app.requirement_products_check() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (
    select 1 from public.brand_assets a
    join public.requirements r on r.id = new.requirement_id
    where a.id = new.asset_id and a.brand_id = r.brand_id and a.kind = 'product'
  ) then
    raise exception 'each product must be a product of the same brand' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger requirement_products_check before insert or update on public.requirement_products
  for each row execute function app.requirement_products_check();

alter table public.requirement_products enable row level security;

create policy requirement_products_read on public.requirement_products
  for select to authenticated
  using (exists (select 1 from public.requirements r where r.id = requirement_id));

create policy requirement_products_write on public.requirement_products
  for all to authenticated
  using (exists (
    select 1 from public.requirements r
    where r.id = requirement_id and r.status in ('draft', 'revision_requested')
      and app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[])))
  with check (exists (
    select 1 from public.requirements r
    where r.id = requirement_id and r.status in ('draft', 'revision_requested')
      and app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[])));

-- ---------------------------------------------------------------------------
-- Templates, queries and revision history
-- ---------------------------------------------------------------------------
create table public.requirement_templates (
  id          uuid primary key default gen_random_uuid(),
  brand_id    uuid references public.brands (id),     -- null = usable for any brand
  name        text not null check (btrim(name) <> ''),
  defaults    jsonb not null default '{}'::jsonb,     -- campaign, objective, brief, priority, lines[]
  active      boolean not null default true,
  created_by  uuid default auth.uid() references public.profiles (user_id),
  created_at  timestamptz not null default now()
);
create unique index requirement_templates_name
  on public.requirement_templates (coalesce(brand_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

alter table public.requirement_templates enable row level security;

create policy requirement_templates_read on public.requirement_templates
  for select to authenticated
  using (app.is_internal_staff() and (brand_id is null or app.is_brand_member(brand_id)));

create policy requirement_templates_write on public.requirement_templates
  for all to authenticated
  using (
    app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[])
    and (case when brand_id is null then app.has_any_role(array['admin', 'ops_manager']::public.app_role[])
              else app.is_brand_member(brand_id) end))
  with check (
    app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[])
    and (case when brand_id is null then app.has_any_role(array['admin', 'ops_manager']::public.app_role[])
              else app.is_brand_member(brand_id) end));

create table public.requirement_queries (
  id              uuid primary key default gen_random_uuid(),
  requirement_id  uuid not null references public.requirements (id) on delete cascade,
  brand_id        uuid not null references public.brands (id),
  raised_by       uuid references public.profiles (user_id),
  assigned_to     uuid references public.profiles (user_id),
  question        text not null,
  status          text not null default 'open' check (status in ('open', 'resolved')),
  created_at      timestamptz not null default now(),
  resolved_at     timestamptz
);
create index requirement_queries_req_idx on public.requirement_queries (requirement_id, status);

alter table public.requirement_queries enable row level security;
create policy requirement_queries_read on public.requirement_queries
  for select to authenticated
  using (app.is_internal_staff() and app.is_brand_member(brand_id));
revoke insert, update, delete on public.requirement_queries from authenticated;

create table public.requirement_revisions (
  id              bigint generated always as identity primary key,
  requirement_id  uuid not null references public.requirements (id),
  revision_no     integer not null,
  changed_by      uuid references public.profiles (user_id),
  reason          text not null,
  before          jsonb not null,
  after           jsonb not null,
  created_at      timestamptz not null default now(),
  unique (requirement_id, revision_no)
);

create trigger requirement_revisions_append_only
  before update or delete on public.requirement_revisions
  for each row execute function app.forbid_mutation();

alter table public.requirement_revisions enable row level security;
create policy requirement_revisions_read on public.requirement_revisions
  for select to authenticated
  using (app.is_internal_staff() and exists (select 1 from public.requirements r where r.id = requirement_id));
revoke insert, update, delete on public.requirement_revisions from authenticated;

-- A query is resolved when the requester resubmits the requirement.
create function app.requirements_resolve_queries() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'submitted' and old.status = 'revision_requested' then
    update public.requirement_queries
       set status = 'resolved', resolved_at = now()
     where requirement_id = new.id and status = 'open';
  end if;
  return null;
end $$;

create trigger requirements_resolve_queries
  after update of status on public.requirements
  for each row execute function app.requirements_resolve_queries();

-- ---------------------------------------------------------------------------
-- Submission and approval guards
-- ---------------------------------------------------------------------------
create or replace function app.guard_requirement_submit(p_id uuid) returns void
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
  if r.owner_id is null
     or not exists (select 1 from public.profiles where user_id = r.owner_id and status = 'active') then
    raise exception 'an active accountable owner is required' using errcode = '23502';
  end if;
  if btrim(coalesce(r.objective, '')) = '' then
    raise exception 'the objective is required before submission' using errcode = '23502';
  end if;
  if btrim(coalesce(r.brief, '')) = '' then
    raise exception 'the brief is required before submission' using errcode = '23502';
  end if;
  if exists (select 1 from public.brands where id = r.brand_id and status <> 'active') then
    raise exception 'brand is not active' using errcode = '23514';
  end if;
end $$;

-- What is missing for approval. Used by the guard (raises) and approve_requirement() (raises a query).
create function app.requirement_approval_gaps(p_id uuid) returns text[]
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  r     public.requirements%rowtype;
  a     public.brand_assets%rowtype;
  gaps  text[] := '{}';
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select * into r from public.requirements where id = p_id;
  if r.offer_asset_id is null then
    gaps := array_append(gaps, 'an approved offer must be selected');
  else
    select * into a from public.brand_assets where id = r.offer_asset_id;
    if a.effective_to is not null and a.effective_to < today then
      gaps := array_append(gaps, format('the offer "%s" expired on %s', a.name, a.effective_to));
    end if;
  end if;
  if not exists (select 1 from public.requirement_products where requirement_id = p_id) then
    gaps := array_append(gaps, 'at least one product must be selected');
  end if;
  return gaps;
end $$;

create function app.guard_requirement_approve(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  gaps text[];
begin
  if exists (select 1 from public.requirements r join public.brands b on b.id = r.brand_id
              where r.id = p_id and b.status <> 'active') then
    raise exception 'brand is not active' using errcode = '23514';
  end if;
  gaps := app.requirement_approval_gaps(p_id);
  if cardinality(gaps) > 0 then
    raise exception 'cannot approve: %', array_to_string(gaps, '; ') using errcode = '23514';
  end if;
end $$;

update public.state_transitions
   set guard_fn = 'app.guard_requirement_approve'::regproc
 where entity = 'requirement' and from_state = 'submitted' and to_state = 'approved';

-- ---------------------------------------------------------------------------
-- Expansion: approved quantity → creatives, each with its first (ideation) task.
-- Works from "quantity minus live creatives", so running it twice creates nothing new.
-- ---------------------------------------------------------------------------
create function app.expand_requirement_creatives(p_req uuid) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r         public.requirements%rowtype;
  v_dept    uuid;
  l         record;
  v_have    integer;
  v_max     integer;
  k         integer;
  v_hid     text;
  v_id      uuid;
  v_created integer := 0;
begin
  select * into r from public.requirements where id = p_req;
  select id into v_dept from public.departments where code = 'IDEATION';

  for l in select format, quantity from public.requirement_lines where requirement_id = p_req order by format loop
    select count(*) filter (where status <> 'cancelled'), coalesce(max(seq), 0)
      into v_have, v_max
      from public.creatives where requirement_id = p_req and type = l.format;

    for k in 1 .. greatest(l.quantity - v_have, 0) loop
      v_hid := r.human_id || '-' || upper(left(l.format, 1)) || lpad((v_max + k)::text, 3, '0');
      insert into public.creatives (human_id, requirement_id, brand_id, type, seq, status)
      values (v_hid, p_req, r.brand_id, l.format, v_max + k, 'ideation')
      returning id into v_id;

      insert into public.tasks (brand_id, requirement_id, creative_id, department_id, title, priority, due_date)
      values (r.brand_id, p_req, v_id, v_dept, 'Develop concept for ' || v_hid, r.priority, r.due_date);

      v_created := v_created + 1;
    end loop;
  end loop;
  return v_created;
end $$;

create or replace function app.expand_requirement() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_created integer;
begin
  v_created := app.expand_requirement_creatives(new.id);

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'requirement.expanded', 'requirement', new.id,
          jsonb_build_object('created', v_created,
                             'creatives', (select count(*) from public.creatives c
                                            where c.requirement_id = new.id and c.status <> 'cancelled')));

  -- Tell the accountable owner and the ideation leads who work on this brand.
  insert into public.notification_outbox (message_type, recipient_user_id, payload, idempotency_key)
  select 'requirement.approved', u.user_id,
         jsonb_build_object('requirement_id', new.id, 'human_id', new.human_id,
                            'brand_id', new.brand_id, 'creatives_created', v_created),
         format('requirement.approved:%s:%s', new.id, u.user_id)
  from (
    select new.owner_id as user_id where new.owner_id is not null
    union
    select p.user_id
    from public.profiles p
    join public.user_roles ur on ur.user_id = p.user_id and ur.role = 'dept_lead'
    join public.departments d on d.id = p.department_id and d.code = 'IDEATION'
    join public.brand_memberships m on m.user_id = p.user_id and m.brand_id = new.brand_id
    where p.status = 'active'
  ) u
  on conflict (idempotency_key) do nothing;
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------

-- Atomic draft save (requirement + lines + products in one transaction). Runs as the caller,
-- so row-level security and column privileges apply exactly as for direct table writes.
create function public.save_requirement(p_id uuid, p_expected_version integer, p_data jsonb)
returns jsonb
language plpgsql
as $$
declare
  v_id     uuid := p_id;
  v_ver    integer;
  v_hid    text;
  v_rows   integer;
  v_line   jsonb;
  v_prod   jsonb;
  v_status text;
  v_cur    integer;
begin
  if not app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[]) then
    raise exception 'your role cannot create or edit requirements' using errcode = '42501';
  end if;

  if v_id is null then
    insert into public.requirements
      (brand_id, title, campaign, objective, brief, due_date, priority, budget, budget_currency,
       client_approval_required, owner_id, offer_asset_id)
    values (
      (p_data ->> 'brand_id')::uuid,
      coalesce(p_data ->> 'title', ''),
      p_data ->> 'campaign', p_data ->> 'objective', p_data ->> 'brief',
      nullif(p_data ->> 'due_date', '')::date,
      coalesce(p_data ->> 'priority', 'normal'),
      nullif(p_data ->> 'budget', '')::numeric,
      coalesce(p_data ->> 'budget_currency', 'INR'),
      coalesce((p_data ->> 'client_approval_required')::boolean, false),
      coalesce(nullif(p_data ->> 'owner_id', '')::uuid, auth.uid()),
      nullif(p_data ->> 'offer_asset_id', '')::uuid
    ) returning id, version, human_id into v_id, v_ver, v_hid;
  else
    update public.requirements set
      title = coalesce(p_data ->> 'title', title),
      campaign = p_data ->> 'campaign',
      objective = p_data ->> 'objective',
      brief = p_data ->> 'brief',
      due_date = nullif(p_data ->> 'due_date', '')::date,
      priority = coalesce(p_data ->> 'priority', priority),
      budget = nullif(p_data ->> 'budget', '')::numeric,
      client_approval_required = coalesce((p_data ->> 'client_approval_required')::boolean, client_approval_required),
      owner_id = coalesce(nullif(p_data ->> 'owner_id', '')::uuid, owner_id),
      offer_asset_id = nullif(p_data ->> 'offer_asset_id', '')::uuid
    where id = v_id and version = p_expected_version
    returning version, human_id into v_ver, v_hid;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      select status, version into v_status, v_cur from public.requirements where id = v_id;
      if v_status is null then
        raise exception 'requirement not found' using errcode = 'P0002';
      elsif v_status not in ('draft', 'revision_requested') then
        raise exception 'a % requirement cannot be edited here; use a scope change instead', v_status
          using errcode = '22023';
      else
        raise exception 'stale version: expected %, current %', p_expected_version, v_cur
          using errcode = '40001', hint = 'Refresh the record and retry';
      end if;
    end if;
    delete from public.requirement_lines where requirement_id = v_id;
    delete from public.requirement_products where requirement_id = v_id;
  end if;

  for v_line in select * from jsonb_array_elements(coalesce(p_data -> 'lines', '[]'::jsonb)) loop
    insert into public.requirement_lines (requirement_id, format, quantity)
    values (v_id, v_line ->> 'format', (v_line ->> 'quantity')::integer);
  end loop;

  for v_prod in select * from jsonb_array_elements(coalesce(p_data -> 'product_ids', '[]'::jsonb)) loop
    insert into public.requirement_products (requirement_id, asset_id)
    values (v_id, (v_prod #>> '{}')::uuid);
  end loop;

  return jsonb_build_object('id', v_id, 'human_id', v_hid, 'version', v_ver);
end $$;

-- Warn (never block) about similar open work for the same brand.
create function public.requirement_duplicates(
  p_brand uuid, p_title text, p_campaign text default null, p_offer uuid default null, p_exclude uuid default null
) returns table (id uuid, human_id text, title text, status text, due_date date)
language sql stable
as $$
  select r.id, r.human_id, r.title, r.status, r.due_date
  from public.requirements r
  where r.brand_id = p_brand
    and r.status not in ('closed', 'cancelled')
    and (p_exclude is null or r.id <> p_exclude)
    and (
      lower(btrim(r.title)) = lower(btrim(p_title))
      or (nullif(btrim(coalesce(p_campaign, '')), '') is not null
          and lower(btrim(coalesce(r.campaign, ''))) = lower(btrim(p_campaign))
          and p_offer is not null and r.offer_asset_id = p_offer)
    )
  order by r.created_at desc
  limit 10;
$$;

create function public.create_requirement_from_template(
  p_template uuid, p_brand uuid, p_title text, p_due_date date
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t      public.requirement_templates%rowtype;
  v_id   uuid;
  v_hid  text;
  v_ver  integer;
  v_line jsonb;
begin
  if not app.has_any_role(array['admin', 'ops_manager', 'dept_lead']::public.app_role[]) then
    raise exception 'your role cannot create requirements' using errcode = '42501';
  end if;
  if not app.is_brand_member(p_brand) then
    raise exception 'brand not found' using errcode = 'P0002';
  end if;
  select * into t from public.requirement_templates where id = p_template and active;
  if not found or (t.brand_id is not null and t.brand_id <> p_brand) then
    raise exception 'template not found for this brand' using errcode = 'P0002';
  end if;

  insert into public.requirements (brand_id, title, campaign, objective, brief, due_date, priority)
  values (p_brand, coalesce(nullif(btrim(p_title), ''), t.name), t.defaults ->> 'campaign',
          t.defaults ->> 'objective', t.defaults ->> 'brief', p_due_date,
          coalesce(t.defaults ->> 'priority', 'normal'))
  returning id, human_id, version into v_id, v_hid, v_ver;

  for v_line in select * from jsonb_array_elements(coalesce(t.defaults -> 'lines', '[]'::jsonb)) loop
    insert into public.requirement_lines (requirement_id, format, quantity)
    values (v_id, v_line ->> 'format', (v_line ->> 'quantity')::integer);
  end loop;

  return jsonb_build_object('id', v_id, 'human_id', v_hid, 'version', v_ver);
end $$;

-- Approve, or raise a query for the requester when offer / product information is missing.
create function public.approve_requirement(p_id uuid, p_expected_version integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r      public.requirements%rowtype;
  gaps   text[];
  res    jsonb;
  v_q    uuid;
begin
  if auth.uid() is null or not app.is_active_user() then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not app.has_any_role(array['admin', 'ops_manager']::public.app_role[]) then
    raise exception 'only operations can approve requirements' using errcode = '42501';
  end if;

  select * into r from public.requirements where id = p_id for update;
  if not found or not app.is_brand_member(r.brand_id) then
    raise exception 'requirement % not found', p_id using errcode = 'P0002';
  end if;
  if r.version <> p_expected_version then
    raise exception 'stale version: expected %, current %', p_expected_version, r.version
      using errcode = '40001', hint = 'Refresh the record and retry';
  end if;
  if r.status <> 'submitted' then
    raise exception 'only a submitted requirement can be approved' using errcode = '22023';
  end if;

  gaps := app.requirement_approval_gaps(p_id);
  if cardinality(gaps) = 0 then
    res := public.transition('requirement', p_id, 'approved', p_expected_version);
    return jsonb_build_object('approved', true, 'version', (res ->> 'version')::integer);
  end if;

  res := public.transition('requirement', p_id, 'revision_requested', p_expected_version,
                           'Missing information: ' || array_to_string(gaps, '; '));

  insert into public.requirement_queries (requirement_id, brand_id, raised_by, assigned_to, question)
  values (p_id, r.brand_id, auth.uid(), r.requester_id,
          'Please add the missing information before approval: ' || array_to_string(gaps, '; '))
  returning id into v_q;

  insert into public.notification_outbox (message_type, recipient_user_id, payload, idempotency_key)
  values ('requirement.query_raised', r.requester_id,
          jsonb_build_object('requirement_id', p_id, 'human_id', r.human_id, 'query_id', v_q, 'gaps', to_jsonb(gaps)),
          'requirement.query:' || v_q);

  return jsonb_build_object('approved', false, 'version', (res ->> 'version')::integer,
                            'query_id', v_q, 'gaps', to_jsonb(gaps));
end $$;

-- What a scope change records and compares.
create function app.requirement_snapshot(p_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'due_date', r.due_date, 'priority', r.priority, 'objective', r.objective,
    'brief', r.brief, 'budget', r.budget,
    'lines', coalesce((select jsonb_object_agg(l.format, l.quantity) from public.requirement_lines l
                        where l.requirement_id = r.id), '{}'::jsonb),
    'creatives', (select count(*) from public.creatives c where c.requirement_id = r.id and c.status <> 'cancelled')
  )
  from public.requirements r where r.id = p_id;
$$;

-- FR-08: change an approved requirement. Records who, why, before and after; moves open task
-- due dates that matched the old deadline; adds creatives for increases; cancels only unstarted
-- creatives for decreases; notifies everyone with open work on it. Deliveries and expenses stay.
create function public.revise_requirement(
  p_id uuid, p_expected_version integer, p_reason text, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor    uuid := auth.uid();
  r          public.requirements%rowtype;
  v_today    date := (now() at time zone 'Asia/Kolkata')::date;
  v_before   jsonb;
  v_after    jsonb;
  v_new_due  date;
  v_rev      integer;
  v_unknown  text;
  v_line     jsonb;
  v_fmt      text;
  v_qty      integer;
  v_have     integer;
  v_cut      integer;
  v_ids      uuid[];
begin
  if v_actor is null or not app.is_active_user() then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not app.has_any_role(array['admin', 'ops_manager']::public.app_role[]) then
    raise exception 'only operations can change an approved requirement' using errcode = '42501';
  end if;

  select * into r from public.requirements where id = p_id for update;
  if not found or not app.is_brand_member(r.brand_id) then
    raise exception 'requirement % not found', p_id using errcode = 'P0002';
  end if;
  if r.version <> p_expected_version then
    raise exception 'stale version: expected %, current %', p_expected_version, r.version
      using errcode = '40001', hint = 'Refresh the record and retry';
  end if;
  if r.status not in ('approved', 'in_production', 'on_hold') then
    raise exception 'only an approved requirement can be revised (current status: %)', r.status
      using errcode = '22023';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'a reason is required for a scope change' using errcode = '22023';
  end if;

  select k into v_unknown from jsonb_object_keys(coalesce(p_changes, '{}'::jsonb)) k
   where k not in ('due_date', 'priority', 'objective', 'brief', 'budget', 'lines') limit 1;
  if v_unknown is not null then
    raise exception 'cannot change "%" after approval', v_unknown using errcode = '22023';
  end if;

  v_before := app.requirement_snapshot(p_id);

  if p_changes ? 'due_date' then
    v_new_due := (p_changes ->> 'due_date')::date;
    if v_new_due is null or v_new_due < v_today then
      raise exception 'the revised due date cannot be in the past' using errcode = '23514';
    end if;
  end if;

  -- Quantities: reductions first (only unstarted creatives can be cancelled), then increases.
  if p_changes ? 'lines' then
    for v_line in select * from jsonb_array_elements(p_changes -> 'lines') loop
      v_fmt := v_line ->> 'format';
      v_qty := (v_line ->> 'quantity')::integer;
      if v_fmt not in ('video', 'static') or v_qty is null or v_qty < 0 or v_qty > 500 then
        raise exception 'invalid line: format must be video or static and quantity 0–500' using errcode = '22023';
      end if;

      select count(*) into v_have from public.creatives
       where requirement_id = p_id and type = v_fmt and status <> 'cancelled';

      if v_qty < v_have then
        v_cut := v_have - v_qty;
        select array_agg(id) into v_ids from (
          select c.id from public.creatives c
           where c.requirement_id = p_id and c.type = v_fmt and c.status in ('planned', 'ideation')
             and not exists (select 1 from public.tasks t
                              where t.creative_id = c.id
                                and t.status not in ('not_started', 'ready', 'cancelled'))
           order by c.seq desc
           limit v_cut) s;
        if coalesce(cardinality(v_ids), 0) < v_cut then
          raise exception 'cannot reduce % to %: only % creative(s) are still unstarted (work in progress or delivered stays)',
            v_fmt, v_qty, coalesce(cardinality(v_ids), 0) using errcode = '23514';
        end if;
        update public.tasks set status = 'cancelled'
         where creative_id = any (v_ids) and status in ('not_started', 'ready');
        update public.creatives set status = 'cancelled', updated_at = now() where id = any (v_ids);
      end if;

      if v_qty = 0 then
        delete from public.requirement_lines where requirement_id = p_id and format = v_fmt;
      else
        insert into public.requirement_lines (requirement_id, format, quantity)
        values (p_id, v_fmt, v_qty)
        on conflict (requirement_id, format) do update set quantity = excluded.quantity;
      end if;
    end loop;
  end if;

  update public.requirements set
    due_date  = coalesce(v_new_due, due_date),
    priority  = coalesce(p_changes ->> 'priority', priority),
    objective = coalesce(p_changes ->> 'objective', objective),
    brief     = coalesce(p_changes ->> 'brief', brief),
    budget    = case when p_changes ? 'budget' then (p_changes ->> 'budget')::numeric else budget end
  where id = p_id;

  if p_changes ? 'lines' then
    perform app.expand_requirement_creatives(p_id);
  end if;

  if v_new_due is not null and v_new_due is distinct from r.due_date then
    update public.tasks set due_date = v_new_due
     where requirement_id = p_id and due_date is not distinct from r.due_date
       and status not in ('approved', 'completed', 'cancelled');
  end if;

  v_after := app.requirement_snapshot(p_id);
  if v_after = v_before then
    raise exception 'nothing was changed' using errcode = '22023';
  end if;

  select coalesce(max(revision_no), 0) + 1 into v_rev from public.requirement_revisions where requirement_id = p_id;
  insert into public.requirement_revisions (requirement_id, revision_no, changed_by, reason, before, after)
  values (p_id, v_rev, v_actor, p_reason, v_before, v_after);

  insert into public.notification_outbox (message_type, recipient_user_id, payload, idempotency_key)
  select 'requirement.revised', u.user_id,
         jsonb_build_object('requirement_id', p_id, 'human_id', r.human_id, 'revision_no', v_rev,
                            'reason', p_reason, 'before', v_before, 'after', v_after, 'actor_id', v_actor),
         format('requirement.revised:%s:%s:%s', p_id, v_rev, u.user_id)
  from (
    select r.owner_id as user_id
    union select r.requester_id
    union select t.owner_id from public.tasks t
           where t.requirement_id = p_id and t.status not in ('approved', 'completed', 'cancelled')
    union select t.reviewer_id from public.tasks t
           where t.requirement_id = p_id and t.status not in ('approved', 'completed', 'cancelled')
  ) u
  where u.user_id is not null and u.user_id <> v_actor
  on conflict (idempotency_key) do nothing;

  return jsonb_build_object(
    'revision_no', v_rev,
    'version', (select version from public.requirements where id = p_id),
    'before', v_before, 'after', v_after);
end $$;

revoke all on function public.save_requirement(uuid, integer, jsonb)                          from public, anon;
revoke all on function public.requirement_duplicates(uuid, text, text, uuid, uuid)            from public, anon;
revoke all on function public.create_requirement_from_template(uuid, uuid, text, date)        from public, anon;
revoke all on function public.approve_requirement(uuid, integer)                              from public, anon;
revoke all on function public.revise_requirement(uuid, integer, text, jsonb)                  from public, anon;
grant execute on function public.save_requirement(uuid, integer, jsonb)                       to authenticated;
grant execute on function public.requirement_duplicates(uuid, text, text, uuid, uuid)         to authenticated;
grant execute on function public.create_requirement_from_template(uuid, uuid, text, date)    to authenticated;
grant execute on function public.approve_requirement(uuid, integer)                           to authenticated;
grant execute on function public.revise_requirement(uuid, integer, text, jsonb)               to authenticated;
