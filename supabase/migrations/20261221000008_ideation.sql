-- PROJECT ZERØ · Phase 3: ideation (FR-09 concept library, FR-10 versions, FR-11 review, FR-12 routing)
--
-- One concept per creative. Content lives in numbered versions that are frozen once submitted, so an
-- approval always points at text that can no longer change (rule 3). Reviews are recorded by
-- review_concept(); the plain transition cannot approve or reject without one. Approval creates exactly
-- one downstream task (shoot, edit or design) and closes the ideation task. A changed offer sends
-- approved/submitted concepts back for revision.
--
-- PLACEHOLDERS (docs/DECISIONS.md, D1): who writes concepts (admin, ops, ideation staff, ideation lead)
-- and who reviews them (admin, ops, ideation lead); shoot work goes to PROD; an offer "change" is a new
-- name/description/link or an earlier end date.

create sequence public.concept_seq;

-- ---------------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------------
create function app.normalize_tags(t text[]) returns text[]
language sql immutable as $$
  select coalesce(array(select distinct lower(btrim(x)) from unnest(coalesce(t, '{}'::text[])) as x
                        where btrim(x) <> '' order by 1), '{}'::text[]);
$$;

create function app.tags_ok(t text[]) returns boolean
language sql immutable as $$
  select cardinality(t) <= 10
     and not exists (select 1 from unnest(t) as x where length(x) > 40);
$$;

create function app.in_department_code(p_code text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.profiles p
    join public.departments d on d.id = p.department_id
    where p.user_id = auth.uid() and p.status = 'active' and d.code = p_code
  );
$$;

create function app.can_write_concepts() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff() and (
    app.has_any_role(array['admin', 'ops_manager', 'ideation']::public.app_role[])
    or (app.has_role('dept_lead') and app.in_department_code('IDEATION'))
  );
$$;

create function app.is_concept_reviewer() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff() and (
    app.has_any_role(array['admin', 'ops_manager']::public.app_role[])
    or (app.has_role('dept_lead') and app.in_department_code('IDEATION'))
  );
$$;

create function app.brand_leads(p_brand uuid, p_dept_code text) returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(p.user_id), '{}'::uuid[])
  from public.profiles p
  join public.user_roles ur on ur.user_id = p.user_id and ur.role = 'dept_lead'
  join public.departments d on d.id = p.department_id and d.code = p_dept_code
  join public.brand_memberships m on m.user_id = p.user_id and m.brand_id = p_brand
  where p.status = 'active';
$$;

-- Queue one outbox message per recipient (never the person who caused it). Safe to repeat.
create function app.notify_users(p_type text, p_users uuid[], p_payload jsonb, p_key text) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.notification_outbox (message_type, recipient_user_id, payload, idempotency_key)
  select p_type, s.u, p_payload, p_key || ':' || s.u
  from (select distinct unnest(p_users) as u) s
  where s.u is not null and s.u is distinct from auth.uid()
  on conflict (idempotency_key) do nothing;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.concepts (
  id                 uuid primary key default gen_random_uuid(),
  human_id           text not null unique default 'C-' || lpad(nextval('public.concept_seq')::text, 5, '0'),
  brand_id           uuid not null references public.brands (id),
  requirement_id     uuid not null references public.requirements (id),
  creative_id        uuid not null unique references public.creatives (id),
  format             text not null check (format in ('video', 'static')),
  angle              text,
  product_asset_id   uuid references public.brand_assets (id),
  tags               text[] not null default '{}' check (app.tags_ok(tags)),
  status             text not null default 'draft'
                     check (status in ('draft', 'submitted', 'approved', 'rejected', 'change_requested', 'cancelled')),
  approved_version_id uuid,
  approved_at        timestamptz,
  version            integer not null default 1,
  created_by         uuid not null default auth.uid() references public.profiles (user_id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint concepts_approved_has_version check (status <> 'approved' or approved_version_id is not null)
);
create index concepts_brand_idx on public.concepts (brand_id, status);

create table public.concept_versions (
  id                  uuid primary key default gen_random_uuid(),
  concept_id          uuid not null references public.concepts (id),
  version_no          integer not null check (version_no > 0),
  hook                text,
  script              text,
  storyboard          text,
  static_brief        text,
  production_route    text check (production_route in ('shoot', 'existing_footage', 'design')),
  offer_asset_id      uuid references public.brand_assets (id),
  source_verified     boolean not null default false,
  source_verified_by  uuid references public.profiles (user_id),
  source_verified_at  timestamptz,
  source_note         text,
  change_note         text,
  offer_snapshot      jsonb,
  created_by          uuid not null default auth.uid() references public.profiles (user_id),
  created_at          timestamptz not null default now(),
  submitted_at        timestamptz,
  unique (concept_id, version_no)
);

alter table public.concepts
  add constraint concepts_approved_version_fk foreign key (approved_version_id) references public.concept_versions (id);

create table public.concept_reviews (
  id                  uuid primary key default gen_random_uuid(),
  concept_id          uuid not null references public.concepts (id),
  version_id          uuid not null unique references public.concept_versions (id),
  decision            text not null check (decision in ('approved', 'rejected')),
  feedback            text,
  decided_by          uuid not null default auth.uid() references public.profiles (user_id),
  decided_at          timestamptz not null default now(),
  route               text,
  task_id             uuid references public.tasks (id),
  invalidated_at      timestamptz,
  invalidated_reason  text,
  constraint rejection_needs_feedback check (decision <> 'rejected' or btrim(coalesce(feedback, '')) <> ''),
  constraint only_approvals_route check (decision = 'approved' or (route is null and task_id is null and invalidated_at is null))
);

create table public.concept_links (
  id           uuid primary key default gen_random_uuid(),
  concept_id   uuid not null references public.concepts (id),
  url          text not null check (url ~* '^https?://'),
  label        text,
  approved     boolean not null default false,
  approved_by  uuid references public.profiles (user_id),
  approved_at  timestamptz,
  added_by     uuid not null default auth.uid() references public.profiles (user_id),
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Integrity triggers
-- ---------------------------------------------------------------------------
create function app.concepts_check() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' and not exists (
       select 1 from public.creatives c
       where c.id = new.creative_id and c.brand_id = new.brand_id
         and c.requirement_id = new.requirement_id and c.type = new.format) then
    raise exception 'creative does not match the concept''s brand, requirement and format' using errcode = '23514';
  end if;
  if new.product_asset_id is not null and not exists (
       select 1 from public.brand_assets a
       where a.id = new.product_asset_id and a.kind = 'product' and a.brand_id = new.brand_id) then
    raise exception 'the product must be a product asset of this brand' using errcode = '23514';
  end if;
  new.tags := app.normalize_tags(new.tags);
  return new;
end $$;

create trigger concepts_check before insert or update on public.concepts
  for each row execute function app.concepts_check();
create trigger concepts_brand_open before insert on public.concepts
  for each row execute function app.brand_must_accept_new_records();
create trigger concepts_bump_version before update on public.concepts
  for each row execute function app.bump_version();
create trigger concepts_no_delete before delete on public.concepts
  for each row execute function app.forbid_mutation();
create trigger audit_concepts after insert or update on public.concepts
  for each row execute function app.audit_row_change();

-- Approval stamps the exact version that was approved.
create function app.concepts_stamp_approval() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    select id into new.approved_version_id
      from public.concept_versions where concept_id = new.id order by version_no desc limit 1;
    new.approved_at := now();
  end if;
  return new;
end $$;

create trigger concepts_stamp_approval before update of status on public.concepts
  for each row execute function app.concepts_stamp_approval();

create function app.offer_snapshot(p_offer uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', a.id, 'name', a.name, 'description', a.description, 'url', a.url,
                            'effective_from', a.effective_from, 'effective_to', a.effective_to)
  from public.brand_assets a where a.id = p_offer;
$$;

create function app.concept_versions_check() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  con public.concepts%rowtype;
begin
  select * into con from public.concepts where id = new.concept_id;

  if tg_op = 'UPDATE' then
    if old.submitted_at is not null then
      raise exception 'version % of this concept was submitted and is locked; create a revision instead', old.version_no
        using errcode = '42501';
    end if;
    if (new.concept_id, new.version_no, new.created_by, new.created_at)
       is distinct from (old.concept_id, old.version_no, old.created_by, old.created_at) then
      raise exception 'a version''s identity cannot be changed' using errcode = '42501';
    end if;
  end if;

  if con.format = 'static' then
    if new.production_route is not null and new.production_route <> 'design' then
      raise exception 'a static brief goes to design; it has no shoot or edit route' using errcode = '23514';
    end if;
    new.production_route := 'design';
  elsif new.production_route = 'design' then
    raise exception 'a video concept needs a shoot or existing-footage route' using errcode = '23514';
  end if;

  if new.offer_asset_id is not null and not exists (
       select 1 from public.brand_assets a
       where a.id = new.offer_asset_id and a.kind = 'offer' and a.brand_id = con.brand_id) then
    raise exception 'the offer must be an offer asset of this brand' using errcode = '23514';
  end if;

  -- Who verified the source, and when.
  if new.source_verified then
    if tg_op = 'INSERT' or not old.source_verified then
      new.source_verified_by := auth.uid();
      new.source_verified_at := now();
    end if;
  else
    new.source_verified_by := null;
    new.source_verified_at := null;
  end if;
  return new;
end $$;

create trigger concept_versions_check before insert or update on public.concept_versions
  for each row execute function app.concept_versions_check();
create trigger concept_versions_no_delete before delete on public.concept_versions
  for each row execute function app.forbid_mutation();

create function app.concept_reviews_guard() returns trigger
language plpgsql as $$
begin
  if (new.concept_id, new.version_id, new.decision, new.feedback, new.decided_by, new.decided_at)
     is distinct from (old.concept_id, old.version_id, old.decision, old.feedback, old.decided_by, old.decided_at) then
    raise exception 'a review decision cannot be edited' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger concept_reviews_guard before update on public.concept_reviews
  for each row execute function app.concept_reviews_guard();
create trigger concept_reviews_no_delete before delete on public.concept_reviews
  for each row execute function app.forbid_mutation();

create function app.concept_links_stamp() returns trigger
language plpgsql as $$
begin
  if new.approved and (tg_op = 'INSERT' or not old.approved) then
    new.approved_by := auth.uid();
    new.approved_at := now();
  elsif not new.approved then
    new.approved_by := null;
    new.approved_at := null;
  end if;
  return new;
end $$;

create trigger concept_links_stamp before insert or update on public.concept_links
  for each row execute function app.concept_links_stamp();
create trigger audit_concept_links after insert or update or delete on public.concept_links
  for each row execute function app.audit_row_change();

-- ---------------------------------------------------------------------------
-- Visibility: approved concepts are shared with the brand's staff; work in progress is limited to
-- the ideation side and to people holding a task on that creative.
-- ---------------------------------------------------------------------------
create function app.can_see_concept(c public.concepts) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff()
     and app.is_brand_member(c.brand_id)
     and (c.status = 'approved'
          or app.can_write_concepts()
          or exists (select 1 from public.tasks t where t.creative_id = c.creative_id and t.owner_id = auth.uid()));
$$;

create function app.can_see_concept_id(p_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select app.can_see_concept(c) from public.concepts c where c.id = p_id), false);
$$;

-- ---------------------------------------------------------------------------
-- Gap checks shared by submission and approval
-- ---------------------------------------------------------------------------
create function app.concept_gaps(p_version uuid, p_include_content boolean) returns text[]
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  ver     public.concept_versions%rowtype;
  con     public.concepts%rowtype;
  gaps    text[] := '{}';
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select * into ver from public.concept_versions where id = p_version;
  select * into con from public.concepts where id = ver.concept_id;

  if p_include_content then
    if con.format = 'video' then
      if btrim(coalesce(ver.hook, '')) = '' then gaps := array_append(gaps, 'add the hook'); end if;
      if btrim(coalesce(ver.script, '')) = '' then gaps := array_append(gaps, 'add the script'); end if;
      if ver.production_route is null then gaps := array_append(gaps, 'choose shoot or existing footage'); end if;
    elsif btrim(coalesce(ver.static_brief, '')) = '' then
      gaps := array_append(gaps, 'add the static design brief');
    end if;
    if ver.version_no > 1 and btrim(coalesce(ver.change_note, '')) = '' then
      gaps := array_append(gaps, 'describe what changed from the previous version');
    end if;
  end if;

  if ver.offer_asset_id is null then
    gaps := array_append(gaps, 'select the offer this concept promotes');
  elsif not exists (
      select 1 from public.brand_assets a
      where a.id = ver.offer_asset_id and a.effective_from <= v_today
        and (a.effective_to is null or a.effective_to >= v_today)) then
    gaps := array_append(gaps, 'the selected offer is not in effect today');
  end if;
  if not ver.source_verified then
    gaps := array_append(gaps, 'confirm the offer and source have been verified');
  end if;
  return gaps;
end $$;

-- ---------------------------------------------------------------------------
-- Guards used by the transition engine
-- ---------------------------------------------------------------------------
create function app.guard_concept_submit(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  con  public.concepts%rowtype;
  v_id uuid;
  gaps text[];
begin
  select * into con from public.concepts where id = p_id;
  if not (con.created_by = auth.uid() or app.is_concept_reviewer()) then
    raise exception 'only the author or an ideation lead can submit this concept' using errcode = '42501';
  end if;
  -- A revision may be submitted while earlier approved work is still under way, but not once the creative
  -- has finished or been cancelled.
  if exists (select 1 from public.creatives
              where id = con.creative_id and status in ('delivered', 'archived', 'cancelled')) then
    raise exception 'the creative is already finished or cancelled' using errcode = '23514';
  end if;
  if exists (select 1 from public.brands where id = con.brand_id and status <> 'active') then
    raise exception 'brand is not active' using errcode = '23514';
  end if;
  select id into v_id from public.concept_versions where concept_id = p_id order by version_no desc limit 1;
  gaps := app.concept_gaps(v_id, true);
  if cardinality(gaps) > 0 then
    raise exception 'cannot submit: %', array_to_string(gaps, '; ') using errcode = '23502';
  end if;
end $$;

create function app.guard_concept_approve(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  con  public.concepts%rowtype;
  ver  public.concept_versions%rowtype;
  gaps text[];
begin
  select * into con from public.concepts where id = p_id;
  if not app.is_concept_reviewer() then
    raise exception 'only an ideation lead or operations can review concepts' using errcode = '42501';
  end if;
  select * into ver from public.concept_versions where concept_id = p_id order by version_no desc limit 1;
  if not exists (
      select 1 from public.concept_reviews r
      where r.version_id = ver.id and r.decision = 'approved'
        and r.decided_by = auth.uid() and r.decided_at = now()) then
    raise exception 'approve concepts through review_concept()' using errcode = '22023';
  end if;
  if auth.uid() in (con.created_by, ver.created_by) then
    raise exception 'you cannot approve your own concept' using errcode = '42501';
  end if;
  gaps := app.concept_gaps(ver.id, false);
  if cardinality(gaps) > 0 then
    raise exception 'cannot approve: %', array_to_string(gaps, '; ') using errcode = '23514';
  end if;
  if (ver.offer_snapshot - 'effective_from' - 'effective_to')
     is distinct from (app.offer_snapshot(ver.offer_asset_id) - 'effective_from' - 'effective_to') then
    raise exception 'the offer changed after submission; revise the concept and resubmit' using errcode = '23514';
  end if;
end $$;

create function app.guard_concept_reject(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
begin
  if not app.is_concept_reviewer() then
    raise exception 'only an ideation lead or operations can review concepts' using errcode = '42501';
  end if;
  select id into v_id from public.concept_versions where concept_id = p_id order by version_no desc limit 1;
  if not exists (
      select 1 from public.concept_reviews r
      where r.version_id = v_id and r.decision = 'rejected'
        and r.decided_by = auth.uid() and r.decided_at = now()) then
    raise exception 'reject concepts through review_concept()' using errcode = '22023';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Routing on approval (FR-12): exactly one downstream task per approval
-- ---------------------------------------------------------------------------
create function app.route_approved_concept(p_concept uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  con      public.concepts%rowtype;
  ver      public.concept_versions%rowtype;
  cr       public.creatives%rowtype;
  rq       public.requirements%rowtype;
  v_code   text;
  v_status text;
  v_title  text;
  v_dept   uuid;
  v_task   uuid;
begin
  select * into con from public.concepts where id = p_concept;
  select * into ver from public.concept_versions where id = con.approved_version_id;
  select * into cr  from public.creatives where id = con.creative_id;
  select * into rq  from public.requirements where id = con.requirement_id;

  v_code   := case ver.production_route when 'shoot' then 'PROD' when 'existing_footage' then 'EDIT' else 'DESIGN' end;
  v_status := case ver.production_route when 'shoot' then 'talent_shoot' when 'existing_footage' then 'editing' else 'design' end;
  v_title  := case ver.production_route
                when 'shoot' then 'Plan shoot for ' || cr.human_id
                when 'existing_footage' then 'Edit ' || cr.human_id || ' from existing footage'
                else 'Design ' || cr.human_id end;

  -- If downstream work on this creative is already open, the approval attaches to it instead of duplicating it.
  select t.id into v_task
  from public.tasks t join public.departments d on d.id = t.department_id
  where t.creative_id = cr.id and d.code in ('TALENT', 'PROD', 'EDIT', 'DESIGN')
    and t.status not in ('completed', 'cancelled')
  order by t.created_at limit 1;

  if v_task is null then
    select id into v_dept from public.departments where code = v_code;
    insert into public.tasks (brand_id, requirement_id, creative_id, department_id, title, description, priority, due_date)
    values (con.brand_id, con.requirement_id, cr.id, v_dept, v_title,
            format('Approved concept %s (version %s)', con.human_id, ver.version_no),
            rq.priority, rq.due_date)
    returning id into v_task;
  end if;

  update public.concept_reviews
     set route = ver.production_route, task_id = v_task
   where version_id = ver.id and decision = 'approved';

  -- The ideation task has done its job.
  update public.tasks t set status = 'completed'
    from public.departments d
   where t.creative_id = cr.id and d.id = t.department_id and d.code = 'IDEATION'
     and t.status not in ('completed', 'cancelled');

  update public.creatives
     set status = v_status, version = version + 1, updated_at = now()
   where id = cr.id and status = 'ideation';

  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after)
  values (auth.uid(), 'creative.routed', 'creative', cr.id,
          jsonb_build_object('status', cr.status),
          jsonb_build_object('status', v_status, 'route', ver.production_route,
                             'task_id', v_task, 'concept_version', ver.version_no));

  perform app.notify_users('concept.approved',
    array[con.created_by, ver.created_by, rq.owner_id] || app.brand_leads(con.brand_id, v_code),
    jsonb_build_object('concept_id', con.id, 'human_id', con.human_id, 'creative_id', cr.id,
                       'brand_id', con.brand_id, 'route', ver.production_route, 'task_id', v_task,
                       'actor_id', auth.uid()),
    format('concept.approved:%s:v%s', con.id, ver.version_no));
end $$;

-- Send an approved or submitted concept back for revision because something it relies on changed.
create function app.send_concept_back(p_concept uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  con      public.concepts%rowtype;
  rq       public.requirements%rowtype;
  v_was    text;
  v_dept   uuid;
  v_owners uuid[];
begin
  select * into con from public.concepts where id = p_concept for update;
  if con.status not in ('approved', 'submitted') then return; end if;
  v_was := con.status;
  select * into rq from public.requirements where id = con.requirement_id;

  update public.concepts set status = 'change_requested' where id = con.id;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after, reason)
  values (auth.uid(), 'transition', 'concept', con.id,
          jsonb_build_object('status', v_was, 'version', con.version),
          jsonb_build_object('status', 'change_requested', 'version', con.version + 1), p_reason);

  if v_was = 'approved' then
    update public.concept_reviews
       set invalidated_at = now(), invalidated_reason = p_reason
     where concept_id = con.id and decision = 'approved' and invalidated_at is null;

    -- Unstarted downstream work is withdrawn; work already under way is left for people to decide.
    update public.tasks t set status = 'cancelled'
      from public.departments d
     where t.creative_id = con.creative_id and d.id = t.department_id
       and d.code in ('TALENT', 'PROD', 'EDIT', 'DESIGN') and t.status in ('not_started', 'ready');

    if not exists (
        select 1 from public.tasks t join public.departments d on d.id = t.department_id
        where t.creative_id = con.creative_id and d.code in ('TALENT', 'PROD', 'EDIT', 'DESIGN')
          and t.status not in ('completed', 'cancelled')) then
      update public.creatives
         set status = 'ideation', version = version + 1, updated_at = now()
       where id = con.creative_id and status in ('talent_shoot', 'editing', 'design', 'approved_concept');
      insert into public.audit_events (actor_id, action, entity_type, entity_id, after, reason)
      values (auth.uid(), 'creative.reopened', 'creative', con.creative_id,
              jsonb_build_object('status', 'ideation'), p_reason);
    end if;
  end if;

  -- The revision needs a place on someone's queue.
  if not exists (
      select 1 from public.tasks t join public.departments d on d.id = t.department_id
      where t.creative_id = con.creative_id and d.code = 'IDEATION' and t.status not in ('completed', 'cancelled'))
     and exists (select 1 from public.brands b where b.id = con.brand_id and b.status <> 'archived') then
    select id into v_dept from public.departments where code = 'IDEATION';
    insert into public.tasks (brand_id, requirement_id, creative_id, department_id, title, description, priority, due_date)
    select con.brand_id, con.requirement_id, con.creative_id, v_dept,
           'Revise concept for ' || c.human_id, p_reason, rq.priority, rq.due_date
    from public.creatives c where c.id = con.creative_id;
  end if;

  select array_agg(distinct s.u) into v_owners from (
    select t.owner_id as u from public.tasks t
     where t.creative_id = con.creative_id and t.status not in ('completed', 'cancelled')
    union
    select t.reviewer_id from public.tasks t
     where t.creative_id = con.creative_id and t.status not in ('completed', 'cancelled')
  ) s where s.u is not null;

  perform app.notify_users('concept.approval_withdrawn',
    array[con.created_by, rq.owner_id] || app.brand_leads(con.brand_id, 'IDEATION') || coalesce(v_owners, '{}'::uuid[]),
    jsonb_build_object('concept_id', con.id, 'human_id', con.human_id, 'brand_id', con.brand_id,
                       'creative_id', con.creative_id, 'was', v_was, 'reason', p_reason,
                       'actor_id', auth.uid()),
    format('concept.approval_withdrawn:%s:v%s', con.id, con.version + 1));
end $$;

-- Status side effects, in one place.
create function app.concepts_after_status() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_ver  public.concept_versions%rowtype;
  v_rq   uuid;
  v_fb   text;
begin
  if new.status = 'submitted' and old.status is distinct from 'submitted' then
    select * into v_ver from public.concept_versions where concept_id = new.id order by version_no desc limit 1;
    update public.concept_versions
       set submitted_at = now(), offer_snapshot = app.offer_snapshot(offer_asset_id)
     where id = v_ver.id;
    select owner_id into v_rq from public.requirements where id = new.requirement_id;
    perform app.notify_users('concept.submitted',
      app.brand_leads(new.brand_id, 'IDEATION') || array[v_rq],
      jsonb_build_object('concept_id', new.id, 'human_id', new.human_id, 'brand_id', new.brand_id,
                         'creative_id', new.creative_id, 'version_no', v_ver.version_no, 'actor_id', auth.uid()),
      format('concept.submitted:%s:v%s', new.id, v_ver.version_no));

  elsif new.status = 'approved' and old.status is distinct from 'approved' then
    perform app.route_approved_concept(new.id);

  elsif new.status = 'rejected' and old.status is distinct from 'rejected' then
    select * into v_ver from public.concept_versions where concept_id = new.id order by version_no desc limit 1;
    select feedback into v_fb from public.concept_reviews where version_id = v_ver.id;
    perform app.notify_users('concept.rejected', array[new.created_by, v_ver.created_by],
      jsonb_build_object('concept_id', new.id, 'human_id', new.human_id, 'brand_id', new.brand_id,
                         'creative_id', new.creative_id, 'version_no', v_ver.version_no,
                         'feedback', v_fb, 'actor_id', auth.uid()),
      format('concept.rejected:%s:v%s', new.id, v_ver.version_no));
  end if;
  return null;
end $$;

create trigger concepts_after_status after update of status on public.concepts
  for each row execute function app.concepts_after_status();

-- A changed offer sends dependent approvals (and pending reviews) back. A "change" is new wording or
-- link, or an earlier end date; extending the dates changes nothing.
create function app.brand_assets_offer_changed() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c record;
begin
  if new.kind <> 'offer' then return null; end if;
  if (new.name, new.description, new.url) is not distinct from (old.name, old.description, old.url)
     and not (new.effective_to is not null and (old.effective_to is null or new.effective_to < old.effective_to)) then
    return null;
  end if;

  for c in
    select con.id
    from public.concepts con
    join public.concept_versions v on v.id = case when con.status = 'approved' then con.approved_version_id
      else (select x.id from public.concept_versions x where x.concept_id = con.id order by x.version_no desc limit 1) end
    where con.status in ('approved', 'submitted') and v.offer_asset_id = new.id
  loop
    perform app.send_concept_back(c.id, format('Offer "%s" was changed', new.name));
  end loop;
  return null;
end $$;

create trigger brand_assets_offer_changed after update on public.brand_assets
  for each row execute function app.brand_assets_offer_changed();

-- Cancelling a creative cancels its unfinished concept (an approved concept stays as library history).
create function app.creatives_cancel_concepts() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.concepts set status = 'cancelled'
   where creative_id = new.id and status in ('draft', 'submitted', 'rejected', 'change_requested');
  return null;
end $$;

create trigger creatives_cancel_concepts after update of status on public.creatives
  for each row
  when (new.status = 'cancelled' and old.status is distinct from 'cancelled')
  execute function app.creatives_cancel_concepts();

-- ---------------------------------------------------------------------------
-- Transition rules
-- ---------------------------------------------------------------------------
insert into public.entity_registry (entity, table_name, visibility_fn)
values ('concept', 'public.concepts', 'app.can_see_concept_id');

insert into public.state_transitions (entity, from_state, to_state, allowed_roles, requires_reason, guard_fn) values
  ('concept', 'draft',     'submitted', '{admin,ops_manager,dept_lead,ideation}', false, 'app.guard_concept_submit'),
  ('concept', 'submitted', 'approved',  '{admin,ops_manager,dept_lead}',          false, 'app.guard_concept_approve'),
  ('concept', 'submitted', 'rejected',  '{admin,ops_manager,dept_lead}',          true,  'app.guard_concept_reject');

-- ---------------------------------------------------------------------------
-- RLS and privileges (all writes go through the functions below)
-- ---------------------------------------------------------------------------
alter table public.concepts         enable row level security;
alter table public.concept_versions enable row level security;
alter table public.concept_reviews  enable row level security;
alter table public.concept_links    enable row level security;

create policy concepts_read on public.concepts
  for select to authenticated using (app.can_see_concept(concepts));
create policy concept_versions_read on public.concept_versions
  for select to authenticated using (exists (select 1 from public.concepts c where c.id = concept_id));
create policy concept_reviews_read on public.concept_reviews
  for select to authenticated using (exists (select 1 from public.concepts c where c.id = concept_id));
create policy concept_links_read on public.concept_links
  for select to authenticated using (exists (select 1 from public.concepts c where c.id = concept_id));

create policy concept_links_insert on public.concept_links
  for insert to authenticated
  with check (
    app.can_write_concepts() and added_by = auth.uid() and approved = false
    and exists (select 1 from public.concepts c where c.id = concept_id and c.status <> 'cancelled'));
create policy concept_links_approve on public.concept_links
  for update to authenticated
  using (app.is_concept_reviewer() and exists (select 1 from public.concepts c where c.id = concept_id))
  with check (app.is_concept_reviewer());
create policy concept_links_delete on public.concept_links
  for delete to authenticated
  using (exists (select 1 from public.concepts c where c.id = concept_id)
         and ((added_by = auth.uid() and not approved) or app.is_concept_reviewer()));

revoke all on public.concepts, public.concept_versions, public.concept_reviews, public.concept_links
  from authenticated, anon;
grant select on public.concepts, public.concept_versions, public.concept_reviews, public.concept_links to authenticated;
grant insert (concept_id, url, label) on public.concept_links to authenticated;
grant update (approved) on public.concept_links to authenticated;
grant delete on public.concept_links to authenticated;

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------

-- Create the concept for a creative, or edit its open draft. Keys present in p_data are applied.
create function public.save_concept(p_creative uuid, p_expected_version integer, p_data jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor   uuid := auth.uid();
  cr        public.creatives%rowtype;
  con       public.concepts%rowtype;
  ver       public.concept_versions%rowtype;
  rq        public.requirements%rowtype;
  v_tags    text[];
  v_product uuid;
  v_offer   uuid;
begin
  if v_actor is null or not app.is_internal_staff() then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  p_data := coalesce(p_data, '{}'::jsonb);

  select * into cr from public.creatives where id = p_creative;
  if not found or not app.is_brand_member(cr.brand_id) then
    raise exception 'creative % not found', p_creative using errcode = 'P0002';
  end if;
  if not app.can_write_concepts() then
    raise exception 'your role cannot write concepts' using errcode = '42501';
  end if;

  if p_data ? 'tags' then
    if jsonb_typeof(p_data -> 'tags') <> 'array' then
      raise exception 'tags must be a list' using errcode = '22023';
    end if;
    select array(select jsonb_array_elements_text(p_data -> 'tags')) into v_tags;
  end if;

  select * into con from public.concepts where creative_id = p_creative for update;

  if not found then
    if cr.status <> 'ideation' then
      raise exception 'a concept can only be started while the creative is in ideation (it is %)', cr.status
        using errcode = '23514';
    end if;
    select * into rq from public.requirements where id = cr.requirement_id;

    -- Start from what the requirement already says about the product and offer.
    v_product := case when p_data ? 'product_asset_id' then nullif(p_data ->> 'product_asset_id', '')::uuid
      else (select rp.asset_id from public.requirement_products rp
             where rp.requirement_id = cr.requirement_id
               and (select count(*) from public.requirement_products x where x.requirement_id = cr.requirement_id) = 1) end;
    v_offer := case when p_data ? 'offer_asset_id' then nullif(p_data ->> 'offer_asset_id', '')::uuid
      else rq.offer_asset_id end;

    insert into public.concepts (brand_id, requirement_id, creative_id, format, angle, product_asset_id, tags)
    values (cr.brand_id, cr.requirement_id, cr.id, cr.type,
            nullif(btrim(p_data ->> 'angle'), ''), v_product, coalesce(v_tags, '{}'))
    returning * into con;

    insert into public.concept_versions
      (concept_id, version_no, hook, script, storyboard, static_brief, production_route,
       offer_asset_id, source_verified, source_note, change_note)
    values (con.id, 1,
            nullif(btrim(p_data ->> 'hook'), ''), nullif(btrim(p_data ->> 'script'), ''),
            nullif(btrim(p_data ->> 'storyboard'), ''), nullif(btrim(p_data ->> 'static_brief'), ''),
            nullif(p_data ->> 'production_route', ''), v_offer,
            coalesce((p_data ->> 'source_verified')::boolean, false),
            nullif(btrim(p_data ->> 'source_note'), ''), null)
    returning * into ver;
  else
    if con.version is distinct from p_expected_version then
      raise exception 'stale version: expected %, current %', p_expected_version, con.version
        using errcode = '40001', hint = 'Refresh the concept and retry';
    end if;
    if con.status <> 'draft' then
      raise exception 'a % concept cannot be edited here; %', replace(con.status, '_', ' '),
        case when con.status in ('rejected', 'change_requested') then 'revise it to start a new version'
             when con.status = 'submitted' then 'it is waiting for review'
             else 'it is final' end
        using errcode = '23514';
    end if;
    if not (con.created_by = v_actor or app.is_concept_reviewer()) then
      raise exception 'only the author or an ideation lead can edit this draft' using errcode = '42501';
    end if;

    select * into ver from public.concept_versions where concept_id = con.id order by version_no desc limit 1 for update;

    update public.concept_versions set
      hook             = case when p_data ? 'hook' then nullif(btrim(p_data ->> 'hook'), '') else hook end,
      script           = case when p_data ? 'script' then nullif(btrim(p_data ->> 'script'), '') else script end,
      storyboard       = case when p_data ? 'storyboard' then nullif(btrim(p_data ->> 'storyboard'), '') else storyboard end,
      static_brief     = case when p_data ? 'static_brief' then nullif(btrim(p_data ->> 'static_brief'), '') else static_brief end,
      production_route = case when p_data ? 'production_route' then nullif(p_data ->> 'production_route', '') else production_route end,
      offer_asset_id   = case when p_data ? 'offer_asset_id' then nullif(p_data ->> 'offer_asset_id', '')::uuid else offer_asset_id end,
      source_verified  = case when p_data ? 'source_verified' then coalesce((p_data ->> 'source_verified')::boolean, false) else source_verified end,
      source_note      = case when p_data ? 'source_note' then nullif(btrim(p_data ->> 'source_note'), '') else source_note end,
      change_note      = case when p_data ? 'change_note' then nullif(btrim(p_data ->> 'change_note'), '') else change_note end
    where id = ver.id
    returning * into ver;

    update public.concepts set
      angle            = case when p_data ? 'angle' then nullif(btrim(p_data ->> 'angle'), '') else angle end,
      product_asset_id = case when p_data ? 'product_asset_id' then nullif(p_data ->> 'product_asset_id', '')::uuid else product_asset_id end,
      tags             = coalesce(v_tags, tags)
    where id = con.id
    returning * into con;
  end if;

  return jsonb_build_object('concept_id', con.id, 'human_id', con.human_id, 'version', con.version,
                            'version_id', ver.id, 'version_no', ver.version_no, 'status', con.status);
end $$;

-- Start a new version from a rejected or change-requested concept. The earlier versions stay as they were.
create function public.revise_concept(p_concept uuid, p_expected_version integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  con     public.concepts%rowtype;
  prev    public.concept_versions%rowtype;
  ver     public.concept_versions%rowtype;
begin
  if v_actor is null or not app.is_internal_staff() then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  select * into con from public.concepts where id = p_concept for update;
  if not found or not app.can_see_concept(con) then
    raise exception 'concept % not found', p_concept using errcode = 'P0002';
  end if;
  if not app.can_write_concepts() then
    raise exception 'your role cannot write concepts' using errcode = '42501';
  end if;
  if con.version is distinct from p_expected_version then
    raise exception 'stale version: expected %, current %', p_expected_version, con.version
      using errcode = '40001', hint = 'Refresh the concept and retry';
  end if;
  if con.status not in ('rejected', 'change_requested') then
    raise exception 'only a rejected or change-requested concept can be revised (it is %)', replace(con.status, '_', ' ')
      using errcode = '23514';
  end if;
  if not (con.created_by = v_actor or app.is_concept_reviewer()) then
    raise exception 'only the author or an ideation lead can revise this concept' using errcode = '42501';
  end if;

  select * into prev from public.concept_versions where concept_id = con.id order by version_no desc limit 1;
  insert into public.concept_versions
    (concept_id, version_no, hook, script, storyboard, static_brief, production_route,
     offer_asset_id, source_verified, source_note)
  values (con.id, prev.version_no + 1, prev.hook, prev.script, prev.storyboard, prev.static_brief,
          prev.production_route, prev.offer_asset_id, false, prev.source_note)
  returning * into ver;

  update public.concepts set status = 'draft' where id = con.id returning * into con;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after)
  values (v_actor, 'concept.revised', 'concept', con.id,
          jsonb_build_object('version_no', prev.version_no),
          jsonb_build_object('version_no', ver.version_no));

  return jsonb_build_object('concept_id', con.id, 'human_id', con.human_id, 'version', con.version,
                            'version_id', ver.id, 'version_no', ver.version_no, 'status', con.status);
end $$;

-- Approve or reject a submitted concept. Rejection needs feedback. The decision is recorded against the
-- exact version, and the status change runs through the guarded transition.
create function public.review_concept(p_id uuid, p_expected_version integer, p_decision text, p_feedback text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  con      public.concepts%rowtype;
  ver      public.concept_versions%rowtype;
  v_result jsonb;
  v_route  text;
  v_task   uuid;
begin
  if auth.uid() is null or not app.is_internal_staff() then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_decision not in ('approved', 'rejected') then
    raise exception 'decision must be approved or rejected' using errcode = '22023';
  end if;

  select * into con from public.concepts where id = p_id for update;
  if not found or not app.is_brand_member(con.brand_id) or not app.can_see_concept(con) then
    raise exception 'concept % not found', p_id using errcode = 'P0002';
  end if;
  if con.version is distinct from p_expected_version then
    raise exception 'stale version: expected %, current %', p_expected_version, con.version
      using errcode = '40001', hint = 'Refresh the concept and retry';
  end if;
  if con.status <> 'submitted' then
    raise exception 'only a submitted concept can be reviewed (it is %)', replace(con.status, '_', ' ')
      using errcode = '22023';
  end if;
  if p_decision = 'rejected' and btrim(coalesce(p_feedback, '')) = '' then
    raise exception 'feedback is required when rejecting a concept' using errcode = '22023';
  end if;

  select * into ver from public.concept_versions where concept_id = con.id order by version_no desc limit 1;
  insert into public.concept_reviews (concept_id, version_id, decision, feedback)
  values (con.id, ver.id, p_decision, nullif(btrim(p_feedback), ''));

  v_result := public.transition('concept', con.id, p_decision, p_expected_version, nullif(btrim(p_feedback), ''));

  if p_decision = 'approved' then
    select route, task_id into v_route, v_task
      from public.concept_reviews where version_id = ver.id and decision = 'approved';
    v_result := v_result || jsonb_build_object('route', v_route, 'task_id', v_task, 'version_no', ver.version_no);
  end if;
  return v_result;
end $$;

-- Withdraw an approval by hand (for example when the brief behind it changed).
create function public.withdraw_concept_approval(p_id uuid, p_expected_version integer, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  con public.concepts%rowtype;
begin
  if auth.uid() is null or not app.is_internal_staff() then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  select * into con from public.concepts where id = p_id for update;
  if not found or not app.is_brand_member(con.brand_id) or not app.can_see_concept(con) then
    raise exception 'concept % not found', p_id using errcode = 'P0002';
  end if;
  if not app.is_concept_reviewer() then
    raise exception 'only an ideation lead or operations can withdraw an approval' using errcode = '42501';
  end if;
  if con.version is distinct from p_expected_version then
    raise exception 'stale version: expected %, current %', p_expected_version, con.version
      using errcode = '40001', hint = 'Refresh the concept and retry';
  end if;
  if con.status <> 'approved' then
    raise exception 'only an approved concept can be withdrawn (it is %)', replace(con.status, '_', ' ')
      using errcode = '22023';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'a reason is required to withdraw an approval' using errcode = '22023';
  end if;

  perform app.send_concept_back(con.id, btrim(p_reason));
  select * into con from public.concepts where id = p_id;
  return jsonb_build_object('concept_id', con.id, 'status', con.status, 'version', con.version);
end $$;

-- Concept library (FR-09). Runs as the caller, so row-level security limits it to concepts they may see.
-- "Date" is the approval date for approved concepts and the creation date for the rest.
create function public.search_concepts(
  p_brand    uuid    default null,
  p_q        text    default null,
  p_angle    text    default null,
  p_product  uuid    default null,
  p_format   text    default null,
  p_approved boolean default null,
  p_tag      text    default null,
  p_from     date    default null,
  p_to       date    default null,
  p_limit    integer default 50,
  p_offset   integer default 0
) returns table (
  concept_id uuid, human_id text, brand_id uuid, brand_code text, creative_human_id text,
  format text, angle text, product_name text, tags text[], status text, approved boolean,
  approved_at timestamptz, created_at timestamptz, updated_at timestamptz,
  headline text, version_no integer
)
language sql stable as $$
  select c.id, c.human_id, c.brand_id, b.code, cr.human_id, c.format, c.angle, pa.name, c.tags, c.status,
         (c.status = 'approved'), c.approved_at, c.created_at, c.updated_at,
         left(coalesce(nullif(btrim(v.hook), ''), nullif(btrim(v.static_brief), ''), ''), 160), v.version_no
  from public.concepts c
  join public.brands b on b.id = c.brand_id
  join public.creatives cr on cr.id = c.creative_id
  left join public.brand_assets pa on pa.id = c.product_asset_id
  join lateral (
    select x.* from public.concept_versions x
    where x.concept_id = c.id and (c.status <> 'approved' or x.id = c.approved_version_id)
    order by x.version_no desc limit 1
  ) v on true
  where (p_brand is null or c.brand_id = p_brand)
    and (p_format is null or c.format = p_format)
    and (p_product is null or c.product_asset_id = p_product)
    and (p_approved is null or (c.status = 'approved') = p_approved)
    and (p_angle is null or btrim(p_angle) = '' or position(lower(btrim(p_angle)) in lower(coalesce(c.angle, ''))) > 0)
    and (p_tag is null or btrim(p_tag) = '' or lower(btrim(p_tag)) = any (c.tags))
    and (p_from is null or ((coalesce(c.approved_at, c.created_at) at time zone 'Asia/Kolkata')::date) >= p_from)
    and (p_to   is null or ((coalesce(c.approved_at, c.created_at) at time zone 'Asia/Kolkata')::date) <= p_to)
    and (p_q is null or btrim(p_q) = '' or exists (
          select 1 from unnest(array[c.human_id, cr.human_id, coalesce(c.angle, ''), array_to_string(c.tags, ' '),
                                     coalesce(v.hook, ''), coalesce(v.script, ''), coalesce(v.static_brief, ''),
                                     coalesce(pa.name, '')]) as s
          where position(lower(btrim(p_q)) in lower(s)) > 0))
  order by (c.status = 'approved') desc, coalesce(c.approved_at, c.updated_at) desc, c.human_id
  limit least(greatest(coalesce(p_limit, 50), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.save_concept(uuid, integer, jsonb) from public, anon;
revoke all on function public.revise_concept(uuid, integer) from public, anon;
revoke all on function public.review_concept(uuid, integer, text, text) from public, anon;
revoke all on function public.withdraw_concept_approval(uuid, integer, text) from public, anon;
revoke all on function public.search_concepts(uuid, text, text, uuid, text, boolean, text, date, date, integer, integer) from public, anon;
grant execute on function public.save_concept(uuid, integer, jsonb) to authenticated;
grant execute on function public.revise_concept(uuid, integer) to authenticated;
grant execute on function public.review_concept(uuid, integer, text, text) to authenticated;
grant execute on function public.withdraw_concept_approval(uuid, integer, text) to authenticated;
grant execute on function public.search_concepts(uuid, text, text, uuid, text, boolean, text, date, date, integer, integer) to authenticated;
