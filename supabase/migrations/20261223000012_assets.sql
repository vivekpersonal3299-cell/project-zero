-- PROJECT ZERØ · Phase 5: editing and design work, asset versions, output specs (FR-28–31, 34–37)
--
-- An editor or designer opens a task whose brief is complete, submits immutable draft versions
-- (v1, v2, ...) and, at the end, final exports per required output (aspect ratio / size, language,
-- duration, variation). Every submitted version creates exactly one QC task that names that version.
-- A revision request keeps the earlier version and its feedback. Static work follows the design route
-- and never enters shoot stages (shoot linking already requires status 'talent_shoot').

create sequence public.asset_seq;

-- ---------------------------------------------------------------------------
-- Output spec catalogue (aspect ratios, banner sizes, durations, allowed formats)
-- ---------------------------------------------------------------------------
create table public.output_specs (
  id            uuid primary key default gen_random_uuid(),
  code          text not null unique check (code ~ '^[a-z0-9_]{2,40}$'),
  label         text not null check (btrim(label) <> ''),
  kind          text not null check (kind in ('video', 'static')),
  width         integer check (width > 0),
  height        integer check (height > 0),
  duration_sec  integer check (duration_sec > 0),
  formats       text[] not null check (cardinality(formats) > 0),
  max_size_mb   integer check (max_size_mb > 0),
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);
alter table public.output_specs enable row level security;
create policy output_specs_select on public.output_specs for select to authenticated
  using (app.is_internal_staff());

-- Required outputs per creative
create table public.creative_outputs (
  id           uuid primary key default gen_random_uuid(),
  creative_id  uuid not null references public.creatives (id),
  brand_id     uuid not null references public.brands (id),
  spec_id      uuid not null references public.output_specs (id),
  language     text not null default 'en' check (btrim(language) <> ''),
  variation    text not null default '',
  status       text not null default 'required' check (status in ('required', 'submitted', 'approved', 'removed')),
  created_by   uuid default auth.uid() references public.profiles (user_id),
  created_at   timestamptz not null default now(),
  unique (creative_id, spec_id, language, variation)
);
create index creative_outputs_creative_idx on public.creative_outputs (creative_id);

-- Immutable submitted versions
create table public.asset_versions (
  id           uuid primary key default gen_random_uuid(),
  human_id     text not null unique default 'A-' || lpad(nextval('public.asset_seq')::text, 5, '0'),
  creative_id  uuid not null references public.creatives (id),
  brand_id     uuid not null references public.brands (id),
  task_id      uuid not null references public.tasks (id),
  kind         text not null check (kind in ('draft', 'final')),
  output_id    uuid references public.creative_outputs (id),
  version_no   integer not null check (version_no > 0),
  filename     text not null check (btrim(filename) <> ''),
  format       text not null check (format ~ '^[a-z0-9]{2,5}$'),
  size_bytes   bigint not null check (size_bytes > 0),
  width        integer check (width > 0),
  height       integer check (height > 0),
  duration_sec numeric(8, 2) check (duration_sec > 0),
  url          text not null check (url ~* '^https?://'),
  notes        text,
  qc_task_id   uuid references public.tasks (id),
  uploaded_by  uuid not null default auth.uid() references public.profiles (user_id),
  uploaded_at  timestamptz not null default now(),
  constraint final_has_output check ((kind = 'final') = (output_id is not null))
);
create unique index asset_versions_draft_no  on public.asset_versions (creative_id, version_no) where kind = 'draft';
create unique index asset_versions_final_no  on public.asset_versions (output_id, version_no)   where kind = 'final';
create index asset_versions_creative_idx on public.asset_versions (creative_id, uploaded_at);

create table public.revision_requests (
  id               uuid primary key default gen_random_uuid(),
  task_id          uuid not null references public.tasks (id),
  creative_id      uuid not null references public.creatives (id),
  brand_id         uuid not null references public.brands (id),
  asset_version_id uuid references public.asset_versions (id),
  issues           text[] not null check (cardinality(issues) > 0),
  new_due_date     date,
  assigned_to      uuid references public.profiles (user_id),
  requested_by     uuid not null default auth.uid() references public.profiles (user_id),
  requested_at     timestamptz not null default now()
);

create table public.creative_handovers (
  id            uuid primary key default gen_random_uuid(),
  creative_id   uuid not null references public.creatives (id),
  brand_id      uuid not null references public.brands (id),
  output_asset_ids uuid[] not null,
  handed_by     uuid not null default auth.uid() references public.profiles (user_id),
  handed_at     timestamptz not null default now()
);

create trigger asset_versions_immutable before update or delete on public.asset_versions
  for each row execute function app.forbid_mutation();
create trigger revision_requests_immutable before update or delete on public.revision_requests
  for each row execute function app.forbid_mutation();
create trigger creative_handovers_immutable before update or delete on public.creative_handovers
  for each row execute function app.forbid_mutation();
create trigger creative_outputs_open_brand before insert on public.creative_outputs
  for each row execute function app.brand_must_accept_new_records();
create trigger asset_versions_open_brand before insert on public.asset_versions
  for each row execute function app.brand_must_accept_new_records();

-- Visibility must be a strict true/false. The original returned NULL (not false) for a person with no
-- link to the task, which row security treats as "no" but an `if not ...` in a function treats as "yes".
create or replace function app.can_see_task(t public.tasks) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    app.is_internal_staff()
    and app.is_brand_member(t.brand_id)
    and (auth.uid() in (t.owner_id, t.reviewer_id, t.blocked_owner_id)
         or app.is_task_lead(t.department_id)),
    false);
$$;

-- ---------------------------------------------------------------------------
-- Visibility: whoever can see a task on the creative can see its outputs and versions
-- ---------------------------------------------------------------------------
create function app.can_see_creative_work(p_creative uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.tasks t where t.creative_id = p_creative and app.can_see_task(t)
  );
$$;

alter table public.creative_outputs enable row level security;
alter table public.asset_versions   enable row level security;
alter table public.revision_requests enable row level security;
alter table public.creative_handovers enable row level security;
create policy creative_outputs_select  on public.creative_outputs  for select to authenticated using (app.can_see_creative_work(creative_id));
create policy asset_versions_select    on public.asset_versions    for select to authenticated using (app.can_see_creative_work(creative_id));
create policy revision_requests_select on public.revision_requests for select to authenticated using (app.can_see_creative_work(creative_id));
create policy creative_handovers_select on public.creative_handovers for select to authenticated using (app.can_see_creative_work(creative_id));
revoke all on public.output_specs, public.creative_outputs, public.asset_versions, public.revision_requests, public.creative_handovers from authenticated, anon;
grant select on public.output_specs, public.creative_outputs, public.asset_versions, public.revision_requests, public.creative_handovers to authenticated;

-- ---------------------------------------------------------------------------
-- Brief completeness (FR-28, FR-35)
-- ---------------------------------------------------------------------------
-- Put the default required outputs on a creative that has none yet.
create function app.ensure_default_outputs(p_creative uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cr public.creatives%rowtype;
  v_codes jsonb;
begin
  select * into cr from public.creatives where id = p_creative;
  if exists (select 1 from public.creative_outputs where creative_id = p_creative and status <> 'removed') then
    return;
  end if;
  select value -> cr.type into v_codes from public.settings where scope = 'global' and setting_key = 'default_outputs';
  insert into public.creative_outputs (creative_id, brand_id, spec_id)
  select cr.id, cr.brand_id, s.id
  from jsonb_array_elements_text(coalesce(v_codes, '[]'::jsonb)) c
  join public.output_specs s on s.code = c and s.active
  on conflict do nothing;
end $$;

-- What is still missing before the work can start. Empty array = complete.
create function app.brief_missing(p_creative uuid) returns text[]
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  cr  public.creatives%rowtype;
  v   public.concept_versions%rowtype;
  out text[] := '{}';
begin
  select * into cr from public.creatives where id = p_creative;
  select v2.* into v from public.concepts c
    join public.concept_versions v2 on v2.id = c.approved_version_id
   where c.creative_id = p_creative and c.status = 'approved';
  if not found then
    return array['approved brief'];
  end if;
  if v.production_route = 'design' and coalesce(btrim(v.static_brief), '') = '' then
    out := array_append(out, 'design brief text');
  end if;
  if v.production_route <> 'design' and not exists (select 1 from public.edit_releases where creative_id = p_creative) then
    out := array_append(out, 'source footage');
  end if;
  if v.offer_asset_id is not null and exists (
       select 1 from public.brand_assets a
       where a.id = v.offer_asset_id and a.effective_to is not null and a.effective_to < (now() at time zone 'Asia/Kolkata')::date) then
    out := array_append(out, 'a current offer (the approved offer has expired)');
  end if;
  return out;
end $$;

-- The brief an editor or designer works from: approved concept version, current guidelines and offer,
-- source footage, required outputs and what is still missing.
create function public.creative_brief(p_creative uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  cr      public.creatives%rowtype;
  v       public.concept_versions%rowtype;
  v_miss  text[];
begin
  if not app.can_see_creative_work(p_creative) then
    raise exception 'creative not found' using errcode = 'P0002';
  end if;
  select * into cr from public.creatives where id = p_creative;
  select v2.* into v from public.concepts c
    join public.concept_versions v2 on v2.id = c.approved_version_id
   where c.creative_id = p_creative and c.status = 'approved';
  v_miss := app.brief_missing(p_creative);

  return jsonb_build_object(
    'creative', jsonb_build_object('id', cr.id, 'human_id', cr.human_id, 'type', cr.type, 'status', cr.status),
    'concept', case when v.id is null then null else jsonb_build_object(
        'version_no', v.version_no, 'hook', v.hook, 'script', v.script, 'storyboard', v.storyboard,
        'static_brief', v.static_brief, 'route', v.production_route, 'offer_snapshot', v.offer_snapshot) end,
    'offer_now', (select jsonb_build_object('name', a.name, 'url', a.url, 'version', a.version, 'effective_to', a.effective_to)
                    from public.brand_assets a where a.id = v.offer_asset_id),
    'guidelines', coalesce((select jsonb_agg(jsonb_build_object('kind', a.kind, 'name', a.name, 'url', a.url, 'version', a.version) order by a.kind, a.name)
                    from public.brand_assets a
                   where a.brand_id = cr.brand_id and a.kind in ('guideline', 'logo', 'product', 'reference') and a.effective_to is null), '[]'::jsonb),
    'source', (select jsonb_build_object('source', r.source, 'footage_url', r.footage_url, 'usable_takes', r.usable_takes)
                 from public.edit_releases r where r.creative_id = p_creative),
    'outputs', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'status', o.status, 'language', o.language,
                    'variation', o.variation, 'spec', s.label, 'width', s.width, 'height', s.height, 'duration_sec', s.duration_sec,
                    'formats', s.formats) order by s.label, o.language, o.variation)
                 from public.creative_outputs o join public.output_specs s on s.id = o.spec_id
                where o.creative_id = p_creative and o.status <> 'removed'), '[]'::jsonb),
    'missing', to_jsonb(v_miss),
    'complete', cardinality(v_miss) = 0
  );
end $$;

-- Editing and design tasks need a complete brief before they can be marked ready (FR-28, FR-34).
create or replace function app.guard_task_ready(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.tasks%rowtype;
  v_code text;
  v_missing text[];
begin
  perform app.guard_task_lead(p_id);
  select * into t from public.tasks where id = p_id;
  select code into v_code from public.departments where id = t.department_id;
  if v_code = 'EDIT' and t.creative_id is not null
     and not exists (select 1 from public.edit_releases r where r.creative_id = t.creative_id) then
    raise exception 'link usable footage and the approved brief before editing can start' using errcode = '23514';
  end if;
  if v_code in ('EDIT', 'DESIGN') and t.creative_id is not null then
    perform app.ensure_default_outputs(t.creative_id);
    v_missing := app.brief_missing(t.creative_id);
    if v_code = 'DESIGN' then
      v_missing := array_remove(v_missing, 'source footage');
    end if;
    if cardinality(v_missing) > 0 then
      raise exception 'the brief is incomplete: %', array_to_string(v_missing, ', ') using errcode = '23514';
    end if;
  end if;
  if t.owner_id is null then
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

-- ---------------------------------------------------------------------------
-- Output spec admin and required outputs
-- ---------------------------------------------------------------------------
create function public.save_output_spec(p_id uuid, p_input jsonb) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
  v_formats text[];
begin
  if not app.is_ops_or_admin() then
    raise exception 'only operations or an admin can change output specs' using errcode = '42501';
  end if;
  v_formats := coalesce(array(select lower(btrim(x)) from jsonb_array_elements_text(coalesce(p_input -> 'formats', '[]'::jsonb)) x), '{}');
  if cardinality(v_formats) = 0 then
    raise exception 'at least one file format is required' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.output_specs (code, label, kind, width, height, duration_sec, formats, max_size_mb, active)
    values (p_input ->> 'code', p_input ->> 'label', p_input ->> 'kind',
            nullif(p_input ->> 'width', '')::int, nullif(p_input ->> 'height', '')::int,
            nullif(p_input ->> 'duration_sec', '')::int, v_formats,
            nullif(p_input ->> 'max_size_mb', '')::int, coalesce((p_input ->> 'active')::boolean, true))
    returning id into v_id;
  else
    update public.output_specs set
      label = coalesce(p_input ->> 'label', label), width = nullif(p_input ->> 'width', '')::int,
      height = nullif(p_input ->> 'height', '')::int, duration_sec = nullif(p_input ->> 'duration_sec', '')::int,
      formats = v_formats, max_size_mb = nullif(p_input ->> 'max_size_mb', '')::int,
      active = coalesce((p_input ->> 'active')::boolean, active)
    where id = p_id returning id into v_id;
    if v_id is null then raise exception 'output spec not found' using errcode = 'P0002'; end if;
  end if;
  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'output_spec.saved', 'output_specs', v_id, p_input);
  return v_id;
end $$;

-- Replace the required outputs of a creative. Items: [{spec_code, language?, variation?}].
-- An output that already has a final file cannot be removed.
create function public.set_required_outputs(p_creative uuid, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cr     public.creatives%rowtype;
  it     jsonb;
  s      public.output_specs%rowtype;
  v_keep uuid[] := '{}';
  v_id   uuid;
  v_lang text;
  v_var  text;
  v_dept uuid;
begin
  select * into cr from public.creatives where id = p_creative;
  if not found or not app.can_see_creative_work(p_creative) and not app.is_ops_or_admin() then
    raise exception 'creative not found' using errcode = 'P0002';
  end if;
  select id into v_dept from public.departments where code = case cr.type when 'video' then 'EDIT' else 'DESIGN' end;
  if not (app.is_ops_or_admin() or (app.has_role('dept_lead') and app.in_department(v_dept))) then
    raise exception 'only operations or the department lead can set required outputs' using errcode = '42501';
  end if;
  if cr.status in ('delivered', 'archived', 'cancelled') then
    raise exception 'this creative is closed' using errcode = '23514';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'at least one required output is needed' using errcode = '22023';
  end if;

  for it in select * from jsonb_array_elements(p_items) loop
    select * into s from public.output_specs where code = it ->> 'spec_code' and active;
    if not found then
      raise exception 'unknown output spec %', coalesce(it ->> 'spec_code', '(none)') using errcode = '22023';
    end if;
    if s.kind <> cr.type then
      raise exception 'spec % is for % work, not %', s.code, s.kind, cr.type using errcode = '22023';
    end if;
    v_lang := lower(coalesce(nullif(btrim(it ->> 'language'), ''), 'en'));
    v_var  := coalesce(btrim(it ->> 'variation'), '');
    insert into public.creative_outputs (creative_id, brand_id, spec_id, language, variation)
    values (cr.id, cr.brand_id, s.id, v_lang, v_var)
    on conflict (creative_id, spec_id, language, variation)
      do update set status = case when creative_outputs.status = 'removed' then 'required' else creative_outputs.status end
    returning id into v_id;
    v_keep := array_append(v_keep, v_id);
  end loop;

  if exists (select 1 from public.creative_outputs o
              where o.creative_id = cr.id and o.status <> 'removed' and o.id <> all (v_keep)
                and exists (select 1 from public.asset_versions a where a.output_id = o.id)) then
    raise exception 'an output that already has a final file cannot be removed' using errcode = '23514';
  end if;
  update public.creative_outputs set status = 'removed'
   where creative_id = cr.id and status <> 'removed' and id <> all (v_keep);

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'creative.outputs_set', 'creative', cr.id, p_items);
  return jsonb_build_object('creative_id', cr.id, 'outputs', cardinality(v_keep));
end $$;

-- ---------------------------------------------------------------------------
-- Submit a draft or final version (FR-29, FR-30, FR-36, FR-37)
-- ---------------------------------------------------------------------------
create function public.submit_asset(p_task uuid, p_expected_version integer, p_input jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t        public.tasks%rowtype;
  cr       public.creatives%rowtype;
  o        public.creative_outputs%rowtype;
  s        public.output_specs%rowtype;
  v_code   text;
  v_kind   text := coalesce(p_input ->> 'kind', 'draft');
  v_format text := lower(regexp_replace(coalesce(p_input ->> 'format', ''), '^\.', ''));
  v_size   bigint := nullif(p_input ->> 'size_bytes', '')::bigint;
  v_w      integer := nullif(p_input ->> 'width', '')::integer;
  v_h      integer := nullif(p_input ->> 'height', '')::integer;
  v_dur    numeric := nullif(p_input ->> 'duration_sec', '')::numeric;
  v_allowed jsonb;
  v_missing text[];
  v_no     integer;
  v_qc     uuid;
  v_asset  uuid;
  v_human  text;
  v_qcdept uuid;
begin
  select * into t from public.tasks where id = p_task for update;
  if not found or not app.can_see_task(t) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  if t.version <> p_expected_version then
    raise exception 'this task was changed by someone else; reload and try again' using errcode = '40001';
  end if;
  select code into v_code from public.departments where id = t.department_id;
  if v_code not in ('EDIT', 'DESIGN') or t.creative_id is null then
    raise exception 'assets are submitted on editing or design tasks' using errcode = '22023';
  end if;
  if not (t.owner_id = auth.uid() or app.is_task_lead(t.department_id)) then
    raise exception 'only the task owner or their lead can submit work' using errcode = '42501';
  end if;
  if v_kind not in ('draft', 'final') then
    raise exception 'kind must be draft or final' using errcode = '22023';
  end if;
  if t.status <> 'in_progress' and not (v_kind = 'final' and t.status = 'approved') then
    raise exception 'start the task before submitting work (status is %)', t.status using errcode = '23514';
  end if;

  select * into cr from public.creatives where id = t.creative_id;
  v_missing := app.brief_missing(cr.id);
  if v_code = 'DESIGN' then v_missing := array_remove(v_missing, 'source footage'); end if;
  if cardinality(v_missing) > 0 then
    raise exception 'the brief is incomplete: %', array_to_string(v_missing, ', ') using errcode = '23514';
  end if;

  if coalesce(btrim(p_input ->> 'filename'), '') = '' then
    raise exception 'filename is required' using errcode = '22023';
  end if;
  if coalesce(p_input ->> 'url', '') !~* '^https?://' then
    raise exception 'a link to the file (http or https) is required' using errcode = '22023';
  end if;
  if v_size is null or v_size <= 0 then
    raise exception 'file size is required' using errcode = '22023';
  end if;
  if v_format !~ '^[a-z0-9]{2,5}$' then
    raise exception 'file format is required (for example mp4 or png)' using errcode = '22023';
  end if;

  if v_kind = 'draft' then
    select value -> cr.type into v_allowed from public.settings where scope = 'global' and setting_key = 'asset_formats';
    if v_allowed is not null and not (v_allowed ? v_format) then
      raise exception 'format % is not allowed for % work (allowed: %)', v_format, cr.type,
        (select string_agg(x, ', ') from jsonb_array_elements_text(v_allowed) x) using errcode = '23514';
    end if;
    select coalesce(max(version_no), 0) + 1 into v_no from public.asset_versions where creative_id = cr.id and kind = 'draft';
  else
    select * into o from public.creative_outputs where id = nullif(p_input ->> 'output_id', '')::uuid and creative_id = cr.id and status <> 'removed';
    if not found then
      raise exception 'choose one of this creative''s required outputs for a final file' using errcode = '22023';
    end if;
    select * into s from public.output_specs where id = o.spec_id;
    if not (v_format = any (s.formats)) then
      raise exception 'format % does not match %: allowed %', v_format, s.label, array_to_string(s.formats, ', ') using errcode = '23514';
    end if;
    if s.max_size_mb is not null and v_size > s.max_size_mb::bigint * 1048576 then
      raise exception 'file is larger than the % MB limit for %', s.max_size_mb, s.label using errcode = '23514';
    end if;
    if s.width is not null and (v_w is distinct from s.width or v_h is distinct from s.height) then
      raise exception 'size must be exactly %x% for % (got %x%)', s.width, s.height, s.label,
        coalesce(v_w::text, '?'), coalesce(v_h::text, '?') using errcode = '23514';
    end if;
    if s.duration_sec is not null and (v_dur is null or abs(v_dur - s.duration_sec) > 1) then
      raise exception 'duration must be % seconds (±1) for %', s.duration_sec, s.label using errcode = '23514';
    end if;
    select coalesce(max(version_no), 0) + 1 into v_no from public.asset_versions where output_id = o.id and kind = 'final';
  end if;

  -- One QC task that names this exact version.
  select id into v_qcdept from public.departments where code = 'QC';
  insert into public.tasks (brand_id, requirement_id, creative_id, department_id, title, description, priority, due_date, status)
  values (t.brand_id, t.requirement_id, t.creative_id, v_qcdept,
          format('QC %s · %s v%s', cr.human_id, case when v_kind = 'final' then 'final' else 'draft' end, v_no),
          format('Review exactly this version: %s (%s). File: %s', p_input ->> 'filename', p_input ->> 'url', v_kind),
          t.priority, t.due_date, 'ready')
  returning id into v_qc;

  insert into public.asset_versions (creative_id, brand_id, task_id, kind, output_id, version_no, filename, format,
                                     size_bytes, width, height, duration_sec, url, notes, qc_task_id)
  values (cr.id, cr.brand_id, t.id, v_kind, o.id, v_no, btrim(p_input ->> 'filename'), v_format, v_size, v_w, v_h, v_dur,
          p_input ->> 'url', nullif(btrim(p_input ->> 'notes'), ''), v_qc)
  returning id, human_id into v_asset, v_human;

  update public.tasks set description = description || format(' [%s]', v_human) where id = v_qc;

  if v_kind = 'draft' then
    update public.tasks set status = 'submitted' where id = t.id;
    update public.creatives set status = 'qc', version = version + 1, updated_at = now()
     where id = cr.id and status in ('editing', 'design', 'revision_requested');
  else
    update public.creative_outputs set status = 'submitted' where id = o.id;
  end if;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'asset.submitted', 'asset_versions', v_asset,
          jsonb_build_object('creative_id', cr.id, 'kind', v_kind, 'version_no', v_no, 'qc_task_id', v_qc));

  perform app.notify_users('asset.submitted', app.brand_leads(cr.brand_id, 'QC'),
    jsonb_build_object('asset_id', v_asset, 'human_id', v_human, 'creative_id', cr.id, 'creative_human_id', cr.human_id,
                       'kind', v_kind, 'version_no', v_no, 'qc_task_id', v_qc, 'brand_id', cr.brand_id, 'actor_id', auth.uid()),
    'asset.submitted:' || v_asset);

  return jsonb_build_object('asset_id', v_asset, 'human_id', v_human, 'version_no', v_no, 'kind', v_kind, 'qc_task_id', v_qc);
end $$;

-- ---------------------------------------------------------------------------
-- Revision request with an issue list (FR-30, FR-37)
-- ---------------------------------------------------------------------------
create function public.request_revision(
  p_task uuid, p_expected_version integer, p_issues text[], p_new_due date default null, p_assignee uuid default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t        public.tasks%rowtype;
  v_issues text[];
  v_asset  uuid;
  v_ver    integer;
  v_code   text;
  v_creative_status text;
begin
  select * into t from public.tasks where id = p_task for update;
  if not found or not app.can_see_task(t) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  if t.version <> p_expected_version then
    raise exception 'this task was changed by someone else; reload and try again' using errcode = '40001';
  end if;
  if not app.is_task_lead(t.department_id) then
    raise exception 'only the department lead or operations can request a revision' using errcode = '42501';
  end if;
  select code into v_code from public.departments where id = t.department_id;
  if v_code not in ('EDIT', 'DESIGN') or t.creative_id is null then
    raise exception 'revisions are requested on editing or design tasks' using errcode = '22023';
  end if;
  if t.status <> 'submitted' then
    raise exception 'only submitted work can be sent back (status is %)', t.status using errcode = '23514';
  end if;
  v_issues := coalesce(array(select btrim(x) from unnest(p_issues) x where btrim(x) <> ''), '{}');
  if cardinality(v_issues) = 0 then
    raise exception 'list at least one issue to fix' using errcode = '22023';
  end if;
  if p_new_due is not null and p_new_due < (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'the revised due date cannot be in the past' using errcode = '22023';
  end if;
  if p_assignee is not null and not exists (select 1 from public.profiles where user_id = p_assignee and status = 'active') then
    raise exception 'the assignee must be an active user' using errcode = '23514';
  end if;

  select id into v_asset from public.asset_versions
   where creative_id = t.creative_id and kind = 'draft' order by version_no desc limit 1;

  insert into public.revision_requests (task_id, creative_id, brand_id, asset_version_id, issues, new_due_date, assigned_to)
  values (t.id, t.creative_id, t.brand_id, v_asset, v_issues, p_new_due, p_assignee);

  -- The version under review goes back, so its QC task is no longer needed.
  update public.tasks q set status = 'cancelled'
   where q.id = (select qc_task_id from public.asset_versions where id = v_asset)
     and q.status in ('not_started', 'ready');

  update public.tasks
     set due_date = coalesce(p_new_due, due_date), owner_id = coalesce(p_assignee, owner_id)
   where id = t.id;
  select version into v_ver from public.tasks where id = t.id;

  perform public.transition('task', t.id, 'revision_requested', v_ver, 'Revision requested: ' || v_issues[1]);

  v_creative_status := case v_code when 'EDIT' then 'editing' else 'design' end;
  update public.creatives set status = v_creative_status, version = version + 1, updated_at = now()
   where id = t.creative_id and status = 'qc';

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'task.revision_requested', 'tasks', t.id,
          jsonb_build_object('issues', v_issues, 'new_due_date', p_new_due, 'assignee', p_assignee, 'asset_version_id', v_asset));

  perform app.notify_users('revision.requested', array[coalesce(p_assignee, t.owner_id)],
    jsonb_build_object('task_id', t.id, 'creative_id', t.creative_id, 'issues', to_jsonb(v_issues),
                       'new_due_date', p_new_due, 'actor_id', auth.uid()),
    'revision.requested:' || t.id || ':' || coalesce(v_asset::text, 'none') || ':' || extract(epoch from now())::bigint);

  return jsonb_build_object('task_id', t.id, 'issues', cardinality(v_issues));
end $$;

-- ---------------------------------------------------------------------------
-- Completeness of required outputs and the final handover check (FR-31, FR-36)
-- ---------------------------------------------------------------------------
create function public.output_completeness(p_creative uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_rows jsonb;
begin
  if not app.can_see_creative_work(p_creative) then
    raise exception 'creative not found' using errcode = 'P0002';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'output_id', o.id, 'label', s.label, 'language', o.language, 'variation', o.variation, 'status', o.status,
           'final_asset_id', f.id, 'final_version', f.version_no, 'final_url', f.url, 'final_filename', f.filename,
           'state', case when f.id is null then 'missing' else o.status end)
           order by s.label, o.language, o.variation), '[]'::jsonb)
    into v_rows
  from public.creative_outputs o
  join public.output_specs s on s.id = o.spec_id
  left join lateral (select a.* from public.asset_versions a where a.output_id = o.id and a.kind = 'final'
                      order by a.version_no desc limit 1) f on true
  where o.creative_id = p_creative and o.status <> 'removed';
  return jsonb_build_object(
    'outputs', v_rows,
    'complete', jsonb_array_length(v_rows) > 0 and not exists (select 1 from jsonb_array_elements(v_rows) r where r ->> 'state' = 'missing'));
end $$;

-- Record that every required output has a final file. A missing output blocks it.
create function public.final_handover(p_creative uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cr      public.creatives%rowtype;
  v_state jsonb;
  v_miss  text;
  v_ids   uuid[];
  v_dept  uuid;
begin
  select * into cr from public.creatives where id = p_creative;
  if not found or not app.can_see_creative_work(p_creative) then
    raise exception 'creative not found' using errcode = 'P0002';
  end if;
  select id into v_dept from public.departments where code = case cr.type when 'video' then 'EDIT' else 'DESIGN' end;
  if not (app.is_ops_or_admin() or (app.has_role('dept_lead') and app.in_department(v_dept))
          or exists (select 1 from public.tasks t where t.creative_id = cr.id and t.owner_id = auth.uid() and t.department_id = v_dept)) then
    raise exception 'only the assigned editor or designer, their lead or operations can hand over' using errcode = '42501';
  end if;

  v_state := public.output_completeness(p_creative);
  if jsonb_array_length(v_state -> 'outputs') = 0 then
    raise exception 'no required outputs are defined for %', cr.human_id using errcode = '23514';
  end if;
  select string_agg(r ->> 'label' || ' (' || (r ->> 'language') || case when r ->> 'variation' <> '' then ', ' || (r ->> 'variation') else '' end || ')', '; ')
    into v_miss from jsonb_array_elements(v_state -> 'outputs') r where r ->> 'state' = 'missing';
  if v_miss is not null then
    raise exception 'final handover is blocked, missing: %', v_miss using errcode = '23514';
  end if;

  select array_agg((r ->> 'final_asset_id')::uuid) into v_ids from jsonb_array_elements(v_state -> 'outputs') r;
  insert into public.creative_handovers (creative_id, brand_id, output_asset_ids) values (cr.id, cr.brand_id, v_ids);
  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'creative.final_handover', 'creative', cr.id, jsonb_build_object('assets', v_ids));
  return jsonb_build_object('creative_id', cr.id, 'outputs', cardinality(v_ids));
end $$;

revoke all on function public.creative_brief(uuid)                                    from public, anon;
revoke all on function public.save_output_spec(uuid, jsonb)                           from public, anon;
revoke all on function public.set_required_outputs(uuid, jsonb)                       from public, anon;
revoke all on function public.submit_asset(uuid, integer, jsonb)                      from public, anon;
revoke all on function public.request_revision(uuid, integer, text[], date, uuid)     from public, anon;
revoke all on function public.output_completeness(uuid)                               from public, anon;
revoke all on function public.final_handover(uuid)                                    from public, anon;
grant execute on function public.creative_brief(uuid)                                 to authenticated;
grant execute on function public.save_output_spec(uuid, jsonb)                        to authenticated;
grant execute on function public.set_required_outputs(uuid, jsonb)                    to authenticated;
grant execute on function public.submit_asset(uuid, integer, jsonb)                   to authenticated;
grant execute on function public.request_revision(uuid, integer, text[], date, uuid)  to authenticated;
grant execute on function public.output_completeness(uuid)                            to authenticated;
grant execute on function public.final_handover(uuid)                                 to authenticated;
