-- PROJECT ZERØ · Phase 6: QC, client approval, delivery (FR-40–43)
--
-- A QC reviewer works through the checklist for ONE exact submitted version and passes or rejects it.
-- A rejection carries severity, category and feedback, reopens the creator's task and keeps all history.
-- Operations record client approval with evidence (client portal is a later decision, D7); a client
-- change request invalidates the approval and the new version goes back through QC.
-- Delivery is recorded once per creative (unique key); repeat attempts never count twice.
-- A defect found after delivery opens a correction incident; the original delivery is never deleted.

-- ---------------------------------------------------------------------------
-- Checklist templates by format (FR-40)
-- ---------------------------------------------------------------------------
create table public.qc_checklist_templates (
  id      uuid primary key default gen_random_uuid(),
  code    text not null unique check (code ~ '^[a-z0-9_]{2,40}$'),
  label   text not null check (btrim(label) <> ''),
  kind    text not null check (kind in ('video', 'static')),
  active  boolean not null default true
);
create unique index qc_one_active_template on public.qc_checklist_templates (kind) where active;

create table public.qc_checklist_items (
  id           uuid primary key default gen_random_uuid(),
  template_id  uuid not null references public.qc_checklist_templates (id),
  group_name   text not null check (group_name in ('brand_commercial', 'creative_content', 'technical', 'rights_approval')),
  label        text not null check (btrim(label) <> ''),
  required     boolean not null default true,
  position     integer not null default 0
);
create index qc_items_template_idx on public.qc_checklist_items (template_id, position);

-- Whether the client has to approve before delivery (default yes; operations can switch it per creative).
alter table public.creatives add column client_approval_required boolean not null default true;

-- ---------------------------------------------------------------------------
-- Reviews: one per submitted version, immutable (FR-40, FR-41)
-- ---------------------------------------------------------------------------
create table public.qc_reviews (
  id               uuid primary key default gen_random_uuid(),
  asset_version_id uuid not null unique references public.asset_versions (id),
  creative_id      uuid not null references public.creatives (id),
  brand_id         uuid not null references public.brands (id),
  qc_task_id       uuid not null references public.tasks (id),
  template_id      uuid not null references public.qc_checklist_templates (id),
  decision         text not null check (decision in ('pass', 'fail')),
  severity         text check (severity in ('minor', 'major', 'critical')),
  category         text check (category in ('brand_commercial', 'creative_content', 'technical', 'rights_approval')),
  feedback         text,
  reviewer_id      uuid not null default auth.uid() references public.profiles (user_id),
  reviewed_at      timestamptz not null default now(),
  constraint fail_needs_details check (decision = 'pass'
    or (severity is not null and category is not null and btrim(coalesce(feedback, '')) <> ''))
);
create index qc_reviews_creative_idx on public.qc_reviews (creative_id, reviewed_at);

create table public.qc_review_results (
  review_id  uuid not null references public.qc_reviews (id),
  item_id    uuid not null references public.qc_checklist_items (id),
  group_name text not null,
  label      text not null,
  required   boolean not null,
  result     text not null check (result in ('pass', 'fail', 'na')),
  note       text,
  primary key (review_id, item_id)
);

-- ---------------------------------------------------------------------------
-- Client approval with evidence (FR-42)
-- ---------------------------------------------------------------------------
create table public.client_approvals (
  id             uuid primary key default gen_random_uuid(),
  creative_id    uuid not null references public.creatives (id),
  brand_id       uuid not null references public.brands (id),
  decision       text not null check (decision in ('approved', 'changes_requested')),
  asset_ids      uuid[] not null default '{}',
  evidence_url   text not null check (evidence_url ~* '^https?://'),
  evidence_note  text,
  change_notes   text[],
  recorded_by    uuid not null default auth.uid() references public.profiles (user_id),
  recorded_at    timestamptz not null default now(),
  constraint approved_has_assets check (decision <> 'approved' or cardinality(asset_ids) > 0),
  constraint changes_have_notes check (decision <> 'changes_requested' or cardinality(coalesce(change_notes, '{}')) > 0)
);
create index client_approvals_creative_idx on public.client_approvals (creative_id, recorded_at);

-- An approval is never edited; a later client change adds an invalidation row.
create table public.client_approval_invalidations (
  approval_id uuid primary key references public.client_approvals (id),
  reason      text not null check (btrim(reason) <> ''),
  invalidated_by uuid not null default auth.uid() references public.profiles (user_id),
  invalidated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Deliveries (FR-43) and correction incidents
-- ---------------------------------------------------------------------------
create sequence public.delivery_seq;

create table public.correction_incidents (
  id            uuid primary key default gen_random_uuid(),
  creative_id   uuid not null references public.creatives (id),
  brand_id      uuid not null references public.brands (id),
  severity      text not null check (severity in ('minor', 'major', 'critical')),
  description   text not null check (btrim(description) <> ''),
  status        text not null default 'open' check (status in ('open', 'resolved')),
  reported_by   uuid not null default auth.uid() references public.profiles (user_id),
  reported_at   timestamptz not null default now(),
  resolved_by   uuid references public.profiles (user_id),
  resolved_at   timestamptz
);
create unique index one_open_incident_per_creative on public.correction_incidents (creative_id) where status = 'open';

create table public.deliveries (
  id            uuid primary key default gen_random_uuid(),
  human_id      text not null unique default 'D-' || lpad(nextval('public.delivery_seq')::text, 5, '0'),
  creative_id   uuid not null references public.creatives (id),
  brand_id      uuid not null references public.brands (id),
  kind          text not null default 'delivery' check (kind in ('delivery', 'correction')),
  delivery_key  text not null unique check (btrim(delivery_key) <> ''),
  destination   text not null check (btrim(destination) <> ''),
  evidence_url  text not null check (evidence_url ~* '^https?://'),
  note          text,
  asset_ids     uuid[] not null check (cardinality(asset_ids) > 0),
  approval_id   uuid references public.client_approvals (id),
  incident_id   uuid references public.correction_incidents (id),
  delivered_by  uuid not null default auth.uid() references public.profiles (user_id),
  delivered_at  timestamptz not null default now(),
  constraint correction_has_incident check ((kind = 'correction') = (incident_id is not null))
);
-- The count: exactly one primary delivery per creative, whatever key is used.
create unique index one_primary_delivery on public.deliveries (creative_id) where kind = 'delivery';

alter table public.correction_incidents add column resolved_delivery_id uuid references public.deliveries (id);

create trigger qc_reviews_immutable before update or delete on public.qc_reviews
  for each row execute function app.forbid_mutation();
create trigger qc_review_results_immutable before update or delete on public.qc_review_results
  for each row execute function app.forbid_mutation();
create trigger client_approvals_immutable before update or delete on public.client_approvals
  for each row execute function app.forbid_mutation();
create trigger client_approval_invalidations_immutable before update or delete on public.client_approval_invalidations
  for each row execute function app.forbid_mutation();
create trigger deliveries_immutable before update or delete on public.deliveries
  for each row execute function app.forbid_mutation();
create trigger deliveries_open_brand before insert on public.deliveries
  for each row execute function app.brand_must_accept_new_records();

-- ---------------------------------------------------------------------------
-- Visibility. Whoever can see the work can see its reviews, approvals and deliveries.
-- A client sees only assets that carry an active client approval for their own brand.
-- ---------------------------------------------------------------------------
create function app.has_active_client_approval(p_creative uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.client_approvals a
    where a.creative_id = p_creative and a.decision = 'approved'
      and not exists (select 1 from public.client_approval_invalidations i where i.approval_id = a.id));
$$;

alter table public.qc_checklist_templates enable row level security;
alter table public.qc_checklist_items     enable row level security;
alter table public.qc_reviews             enable row level security;
alter table public.qc_review_results      enable row level security;
alter table public.client_approvals       enable row level security;
alter table public.client_approval_invalidations enable row level security;
alter table public.deliveries             enable row level security;
alter table public.correction_incidents   enable row level security;

create policy qc_templates_select on public.qc_checklist_templates for select to authenticated using (app.is_internal_staff());
create policy qc_items_select     on public.qc_checklist_items     for select to authenticated using (app.is_internal_staff());
create policy qc_reviews_select   on public.qc_reviews             for select to authenticated using (app.can_see_creative_work(creative_id));
create policy qc_results_select   on public.qc_review_results      for select to authenticated
  using (exists (select 1 from public.qc_reviews r where r.id = review_id and app.can_see_creative_work(r.creative_id)));
create policy client_approvals_select on public.client_approvals   for select to authenticated using (app.can_see_creative_work(creative_id));
create policy approval_invalidations_select on public.client_approval_invalidations for select to authenticated
  using (exists (select 1 from public.client_approvals a where a.id = approval_id and app.can_see_creative_work(a.creative_id)));
create policy deliveries_select   on public.deliveries             for select to authenticated using (app.can_see_creative_work(creative_id));
create policy incidents_select    on public.correction_incidents   for select to authenticated using (app.can_see_creative_work(creative_id));

-- Clients: only client-approved, shareable final files of their own brand.
-- (A definer function, because a client cannot read the approval rows themselves.)
create function app.client_can_see_asset(p_asset uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    app.has_role('client')
    and exists (
      select 1 from public.asset_versions v
      join public.client_approvals a on a.creative_id = v.creative_id and a.decision = 'approved' and v.id = any (a.asset_ids)
      where v.id = p_asset and v.kind = 'final' and app.is_brand_member(v.brand_id)
        and not exists (select 1 from public.client_approval_invalidations i where i.approval_id = a.id)),
    false);
$$;
create policy asset_versions_client_select on public.asset_versions for select to authenticated
  using (app.client_can_see_asset(id));

revoke all on public.qc_checklist_templates, public.qc_checklist_items, public.qc_reviews, public.qc_review_results,
              public.client_approvals, public.client_approval_invalidations, public.deliveries, public.correction_incidents
  from authenticated, anon;
grant select on public.qc_checklist_templates, public.qc_checklist_items, public.qc_reviews, public.qc_review_results,
                public.client_approvals, public.client_approval_invalidations, public.deliveries, public.correction_incidents
  to authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- The latest final file of each live required output, with its QC verdict.
create function app.final_status(p_creative uuid)
returns table (output_id uuid, asset_id uuid, version_no integer, reviewed boolean, passed boolean, reviewed_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select o.id, f.id, f.version_no, r.id is not null, coalesce(r.decision = 'pass', false), r.reviewed_at
  from public.creative_outputs o
  left join lateral (select a.* from public.asset_versions a where a.output_id = o.id and a.kind = 'final'
                      order by a.version_no desc limit 1) f on true
  left join public.qc_reviews r on r.asset_version_id = f.id
  where o.creative_id = p_creative and o.status <> 'removed';
$$;

create function app.work_status_for(p_creative uuid) returns text
language sql stable set search_path = public, pg_temp as $$
  select case c.type when 'video' then 'editing' else 'design' end from public.creatives c where c.id = p_creative;
$$;

-- ---------------------------------------------------------------------------
-- Take an unassigned QC task (FR-40)
-- ---------------------------------------------------------------------------
create function public.claim_qc_task(p_task uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t      public.tasks%rowtype;
  v_code text;
  v_by   uuid;
begin
  select * into t from public.tasks where id = p_task for update;
  if not found then raise exception 'task not found' using errcode = 'P0002'; end if;
  select code into v_code from public.departments where id = t.department_id;
  if v_code <> 'QC' then raise exception 'only QC tasks can be claimed' using errcode = '22023'; end if;
  if not (app.has_role('qc_reviewer') and app.is_brand_member(t.brand_id)) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  if t.owner_id is not null and t.owner_id <> auth.uid() then
    raise exception 'this review is already assigned to someone else' using errcode = '23514';
  end if;
  if t.status not in ('ready', 'in_progress') then
    raise exception 'this review is no longer open (status is %)', t.status using errcode = '23514';
  end if;
  select uploaded_by into v_by from public.asset_versions where qc_task_id = t.id;
  if v_by = auth.uid() or exists (select 1 from public.tasks w
       where w.creative_id = t.creative_id and w.owner_id = auth.uid() and w.id <> t.id
         and w.department_id in (select id from public.departments where code in ('EDIT', 'DESIGN'))) then
    raise exception 'you cannot review work you did yourself' using errcode = '42501';
  end if;
  update public.tasks set owner_id = auth.uid(), status = 'in_progress' where id = t.id;
  return jsonb_build_object('task_id', t.id);
end $$;

-- ---------------------------------------------------------------------------
-- What the reviewer needs on one screen
-- ---------------------------------------------------------------------------
create function public.qc_context(p_task uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  t   public.tasks%rowtype;
  av  public.asset_versions%rowtype;
  cr  public.creatives%rowtype;
  tpl public.qc_checklist_templates%rowtype;
begin
  select * into t from public.tasks where id = p_task;
  if not found or not app.can_see_task(t) then raise exception 'task not found' using errcode = 'P0002'; end if;
  select * into av from public.asset_versions where qc_task_id = t.id;
  if not found then raise exception 'this task has no submitted version to review' using errcode = '22023'; end if;
  select * into cr from public.creatives where id = av.creative_id;
  select * into tpl from public.qc_checklist_templates where kind = cr.type and active;
  return jsonb_build_object(
    'task_id', t.id,
    'creative', jsonb_build_object('id', cr.id, 'human_id', cr.human_id, 'type', cr.type, 'status', cr.status),
    'version', to_jsonb(av),
    'latest', (case when av.kind = 'draft'
                    then not exists (select 1 from public.asset_versions x where x.creative_id = av.creative_id and x.kind = 'draft' and x.version_no > av.version_no)
                    else not exists (select 1 from public.asset_versions x where x.output_id = av.output_id and x.kind = 'final' and x.version_no > av.version_no) end),
    'review', (select to_jsonb(r) from public.qc_reviews r where r.asset_version_id = av.id),
    'template', jsonb_build_object('id', tpl.id, 'label', tpl.label),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'group', i.group_name, 'label', i.label, 'required', i.required) order by i.position)
                        from public.qc_checklist_items i where i.template_id = tpl.id), '[]'::jsonb),
    'rights_gaps', coalesce((select jsonb_agg(to_jsonb(g)) from public.creative_rights_gaps(cr.id) g), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- Pass or reject one exact version (FR-40, FR-41)
-- ---------------------------------------------------------------------------
create function public.submit_qc_review(
  p_task uuid, p_expected_version integer, p_decision text, p_results jsonb,
  p_severity text default null, p_category text default null, p_feedback text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t        public.tasks%rowtype;
  v_code   text;
  av       public.asset_versions%rowtype;
  cr       public.creatives%rowtype;
  w        public.tasks%rowtype;
  tpl      public.qc_checklist_templates%rowtype;
  it       public.qc_checklist_items%rowtype;
  r        jsonb;
  v_res    text;
  v_note   text;
  v_review uuid;
  v_issues text[] := '{}';
  v_work   text;
  v_next   text;
  v_all_ok boolean;
begin
  select * into t from public.tasks where id = p_task for update;
  if not found or not app.can_see_task(t) then raise exception 'task not found' using errcode = 'P0002'; end if;
  if t.version <> p_expected_version then
    raise exception 'this task was changed by someone else; reload and try again' using errcode = '40001';
  end if;
  select code into v_code from public.departments where id = t.department_id;
  if v_code <> 'QC' then raise exception 'reviews are recorded on QC tasks' using errcode = '22023'; end if;
  if p_decision is null or p_decision not in ('pass', 'fail') then raise exception 'decision must be pass or fail' using errcode = '22023'; end if;
  if t.status not in ('ready', 'in_progress') then
    raise exception 'this review is no longer open (status is %)', t.status using errcode = '23514';
  end if;

  select * into av from public.asset_versions where qc_task_id = t.id for update;
  if not found then raise exception 'this task has no submitted version to review' using errcode = '22023'; end if;
  if exists (select 1 from public.qc_reviews where asset_version_id = av.id) then
    raise exception 'this version was already reviewed' using errcode = '23505';
  end if;
  select * into cr from public.creatives where id = av.creative_id for update;

  -- Reviewer rules: assigned to this review (or the QC lead / operations), never the author.
  if not (t.owner_id = auth.uid() or app.is_task_lead(t.department_id)) then
    raise exception 'only the assigned reviewer or the QC lead can review this' using errcode = '42501';
  end if;
  if av.uploaded_by = auth.uid() or exists (
       select 1 from public.tasks x where x.creative_id = cr.id and x.owner_id = auth.uid()
          and x.department_id in (select id from public.departments where code in ('EDIT', 'DESIGN'))) then
    raise exception 'you cannot review work you did yourself' using errcode = '42501';
  end if;

  -- Exact version: a newer upload replaces this one.
  if (av.kind = 'draft' and exists (select 1 from public.asset_versions x where x.creative_id = av.creative_id and x.kind = 'draft' and x.version_no > av.version_no))
     or (av.kind = 'final' and exists (select 1 from public.asset_versions x where x.output_id = av.output_id and x.kind = 'final' and x.version_no > av.version_no)) then
    raise exception 'a newer version has been submitted; review that one instead' using errcode = '23514';
  end if;

  select * into tpl from public.qc_checklist_templates where kind = cr.type and active;
  if not found then raise exception 'no QC checklist is set up for % work', cr.type using errcode = '23514'; end if;

  if jsonb_typeof(coalesce(p_results, '[]'::jsonb)) <> 'array' then
    raise exception 'results must be a list' using errcode = '22023';
  end if;
  -- Every recorded line must belong to this checklist, once.
  for r in select * from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) loop
    if not exists (select 1 from public.qc_checklist_items i where i.id = nullif(r ->> 'item_id', '')::uuid and i.template_id = tpl.id) then
      raise exception 'a checklist line does not belong to the % checklist', tpl.label using errcode = '22023';
    end if;
    if coalesce(r ->> 'result', '') not in ('pass', 'fail', 'na') then
      raise exception 'each checklist line must be pass, fail or na' using errcode = '22023';
    end if;
  end loop;
  if (select count(distinct r2 ->> 'item_id') from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) r2)
       <> jsonb_array_length(coalesce(p_results, '[]'::jsonb)) then
    raise exception 'a checklist line was recorded twice' using errcode = '22023';
  end if;

  if p_decision = 'pass' then
    -- Cannot approve when a required check failed or was left unrecorded; N/A on a required check needs a note.
    for it in select * from public.qc_checklist_items where template_id = tpl.id and required order by position loop
      select x ->> 'result', nullif(btrim(x ->> 'note'), '') into v_res, v_note
        from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) x where (x ->> 'item_id')::uuid = it.id;
      if v_res is null then
        raise exception 'cannot approve: required check not recorded: %', it.label using errcode = '23514';
      elsif v_res = 'fail' then
        raise exception 'cannot approve: required check failed: %', it.label using errcode = '23514';
      elsif v_res = 'na' and v_note is null then
        raise exception 'a required check can only be N/A with a reason: %', it.label using errcode = '23514';
      end if;
    end loop;
    if av.kind = 'final' then perform app.guard_creative_rights(cr.id); end if;
  else
    if p_severity is null or p_severity not in ('minor', 'major', 'critical') then
      raise exception 'rejecting needs a severity (minor, major or critical)' using errcode = '22023';
    end if;
    if p_category is null or p_category not in ('brand_commercial', 'creative_content', 'technical', 'rights_approval') then
      raise exception 'rejecting needs a defect category' using errcode = '22023';
    end if;
    if btrim(coalesce(p_feedback, '')) = '' then
      raise exception 'rejecting needs feedback the creator can act on' using errcode = '22023';
    end if;
  end if;

  insert into public.qc_reviews (asset_version_id, creative_id, brand_id, qc_task_id, template_id, decision, severity, category, feedback)
  values (av.id, cr.id, cr.brand_id, t.id, tpl.id, p_decision,
          case when p_decision = 'fail' then p_severity end, case when p_decision = 'fail' then p_category end,
          case when p_decision = 'fail' then btrim(p_feedback) end)
  returning id into v_review;

  insert into public.qc_review_results (review_id, item_id, group_name, label, required, result, note)
  select v_review, i.id, i.group_name, i.label, i.required, x ->> 'result', nullif(btrim(x ->> 'note'), '')
    from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) x
    join public.qc_checklist_items i on i.id = (x ->> 'item_id')::uuid;

  update public.tasks set status = 'completed', owner_id = coalesce(owner_id, auth.uid()) where id = t.id;

  select * into w from public.tasks where id = av.task_id for update;
  v_work := app.work_status_for(cr.id);

  if p_decision = 'pass' then
    if av.kind = 'draft' then
      -- Draft approved: the creator can now export the finals.
      update public.tasks set status = 'approved' where id = w.id and status = 'submitted';
      update public.creatives set status = v_work, version = version + 1, updated_at = now()
       where id = cr.id and status = 'qc';
    else
      update public.creative_outputs set status = 'approved' where id = av.output_id;
      select bool_and(passed) and count(*) > 0 into v_all_ok from app.final_status(cr.id);
      if v_all_ok then
        update public.tasks set status = 'completed' where id = w.id and status in ('in_progress', 'approved');
        v_next := case when cr.client_approval_required then 'client_approval' else 'ready_for_delivery' end;
        update public.creatives set status = v_next, version = version + 1, updated_at = now()
         where id = cr.id and status in ('qc', 'editing', 'design', 'revision_requested');
      end if;
    end if;
  else
    select coalesce(array_agg(x.label || case when x.note is not null then ': ' || x.note else '' end), '{}')
      into v_issues
      from public.qc_review_results x where x.review_id = v_review and x.result = 'fail';
    v_issues := array_prepend(format('[%s · %s] %s', p_severity, p_category, btrim(p_feedback)), v_issues);
    insert into public.revision_requests (task_id, creative_id, brand_id, asset_version_id, issues)
    values (w.id, cr.id, cr.brand_id, av.id, v_issues);
    if av.kind = 'final' then
      update public.creative_outputs set status = 'required' where id = av.output_id;
    end if;
    update public.tasks set status = 'revision_requested' where id = w.id and status in ('submitted', 'approved', 'completed');
    update public.creatives set status = v_work, version = version + 1, updated_at = now()
     where id = cr.id and status in ('qc', 'client_approval', 'ready_for_delivery');
  end if;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'qc.' || p_decision, 'asset_versions', av.id,
          jsonb_build_object('review_id', v_review, 'creative_id', cr.id, 'version_no', av.version_no, 'kind', av.kind,
                             'severity', p_severity, 'category', p_category));

  perform app.notify_users(case when p_decision = 'pass' then 'qc.approved' else 'qc.rejected' end,
    array[av.uploaded_by, w.owner_id],
    jsonb_build_object('asset_id', av.id, 'creative_id', cr.id, 'creative_human_id', cr.human_id, 'kind', av.kind,
                       'version_no', av.version_no, 'severity', p_severity, 'category', p_category, 'issues', to_jsonb(v_issues),
                       'brand_id', cr.brand_id, 'actor_id', auth.uid()),
    'qc.' || p_decision || ':' || av.id);

  return jsonb_build_object('review_id', v_review, 'decision', p_decision, 'asset_id', av.id, 'creative_status',
                            (select status from public.creatives where id = cr.id));
end $$;

-- ---------------------------------------------------------------------------
-- Client approval, recorded by operations with evidence (FR-42)
-- ---------------------------------------------------------------------------
create function public.set_client_approval_required(p_creative uuid, p_required boolean, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cr public.creatives%rowtype;
begin
  select * into cr from public.creatives where id = p_creative for update;
  if not found or not app.is_brand_member(cr.brand_id) or not app.is_ops_or_admin() then
    raise exception 'creative not found' using errcode = 'P0002';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'give a reason' using errcode = '22023'; end if;
  if cr.status in ('ready_for_delivery', 'delivered', 'archived', 'cancelled') then
    raise exception 'this can no longer be changed (status is %)', cr.status using errcode = '23514';
  end if;
  update public.creatives set client_approval_required = p_required, updated_at = now() where id = cr.id;
  -- If it was only waiting on the client, it can move on straight away.
  if not p_required and cr.status = 'client_approval' then
    update public.creatives set status = 'ready_for_delivery', version = version + 1 where id = cr.id;
  end if;
  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'creative.client_approval_required', 'creative', cr.id,
          jsonb_build_object('required', p_required, 'reason', btrim(p_reason)));
end $$;

create function public.record_client_approval(
  p_creative uuid, p_decision text, p_evidence_url text, p_evidence_note text default null,
  p_change_notes text[] default null, p_output_ids uuid[] default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cr      public.creatives%rowtype;
  v_ids   uuid[];
  v_notes text[];
  v_appr  uuid;
  w       public.tasks%rowtype;
  v_out   uuid[];
  v_work  text;
  v_n     integer;
begin
  select * into cr from public.creatives where id = p_creative for update;
  if not found or not app.is_brand_member(cr.brand_id) or not app.is_ops_or_admin() then
    raise exception 'creative not found' using errcode = 'P0002';
  end if;
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'decision must be approved or changes_requested' using errcode = '22023';
  end if;
  if coalesce(p_evidence_url, '') !~* '^https?://' then
    raise exception 'evidence is required: paste a link to the client''s message or approval' using errcode = '22023';
  end if;
  v_work := app.work_status_for(cr.id);

  if p_decision = 'approved' then
    if cr.status <> 'client_approval' then
      raise exception 'this creative is not waiting for client approval (status is %)', cr.status using errcode = '23514';
    end if;
    -- Only files that passed QC can be approved by the client.
    if exists (select 1 from app.final_status(cr.id) where not passed) or not exists (select 1 from app.final_status(cr.id)) then
      raise exception 'every required output needs a QC-approved final before the client can approve' using errcode = '23514';
    end if;
    select array_agg(asset_id) into v_ids from app.final_status(cr.id);
    insert into public.client_approvals (creative_id, brand_id, decision, asset_ids, evidence_url, evidence_note)
    values (cr.id, cr.brand_id, 'approved', v_ids, btrim(p_evidence_url), nullif(btrim(p_evidence_note), ''))
    returning id into v_appr;
    update public.creatives set status = 'ready_for_delivery', version = version + 1, updated_at = now() where id = cr.id;
    insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
    values (auth.uid(), 'client.approved', 'creative', cr.id, jsonb_build_object('approval_id', v_appr, 'assets', v_ids));
    return jsonb_build_object('approval_id', v_appr, 'decision', 'approved', 'creative_status', 'ready_for_delivery');
  end if;

  -- Change request: allowed while waiting on the client or before delivery.
  if cr.status not in ('client_approval', 'ready_for_delivery') then
    raise exception 'changes can be requested before delivery (status is %); after delivery report a defect', cr.status using errcode = '23514';
  end if;
  v_notes := coalesce(array(select btrim(x) from unnest(p_change_notes) x where btrim(x) <> ''), '{}');
  if cardinality(v_notes) = 0 then
    raise exception 'list what the client wants changed' using errcode = '22023';
  end if;
  select array_agg(output_id) into v_out from app.final_status(cr.id)
   where p_output_ids is null or output_id = any (p_output_ids);
  if v_out is null then raise exception 'no matching outputs to reopen' using errcode = '22023'; end if;

  insert into public.client_approvals (creative_id, brand_id, decision, asset_ids, evidence_url, evidence_note, change_notes)
  values (cr.id, cr.brand_id, 'changes_requested', '{}', btrim(p_evidence_url), nullif(btrim(p_evidence_note), ''), v_notes)
  returning id into v_appr;

  -- A client change invalidates the active approval.
  insert into public.client_approval_invalidations (approval_id, reason)
  select a.id, 'Client requested changes: ' || v_notes[1]
    from public.client_approvals a
   where a.creative_id = cr.id and a.decision = 'approved'
     and not exists (select 1 from public.client_approval_invalidations i where i.approval_id = a.id);
  get diagnostics v_n = row_count;

  update public.creative_outputs set status = 'required' where id = any (v_out);
  select * into w from public.tasks
   where creative_id = cr.id and department_id in (select id from public.departments where code in ('EDIT', 'DESIGN'))
   order by created_at desc limit 1 for update;
  if found then
    insert into public.revision_requests (task_id, creative_id, brand_id, asset_version_id, issues)
    values (w.id, cr.id, cr.brand_id,
            (select asset_id from app.final_status(cr.id) where output_id = v_out[1]),
            array_prepend('[client] ' || v_notes[1], v_notes[2:]));
    update public.tasks set status = 'revision_requested' where id = w.id and status in ('completed', 'approved', 'submitted');
  end if;
  update public.creatives set status = v_work, version = version + 1, updated_at = now() where id = cr.id;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'client.changes_requested', 'creative', cr.id,
          jsonb_build_object('approval_id', v_appr, 'notes', v_notes, 'invalidated', v_n, 'outputs', v_out));
  perform app.notify_users('client.changes_requested', array[w.owner_id],
    jsonb_build_object('creative_id', cr.id, 'creative_human_id', cr.human_id, 'notes', to_jsonb(v_notes), 'brand_id', cr.brand_id, 'actor_id', auth.uid()),
    'client.changes:' || v_appr);
  return jsonb_build_object('approval_id', v_appr, 'decision', 'changes_requested', 'invalidated', v_n, 'creative_status', v_work);
end $$;

-- ---------------------------------------------------------------------------
-- Delivery: once per creative; repeat attempts are harmless (FR-43)
-- ---------------------------------------------------------------------------
create function public.record_delivery(
  p_creative uuid, p_key text, p_destination text, p_evidence_url text, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cr     public.creatives%rowtype;
  d      public.deliveries%rowtype;
  v_ids  uuid[];
  v_appr uuid;
begin
  select * into cr from public.creatives where id = p_creative for update;
  if not found or not app.is_brand_member(cr.brand_id) or not app.is_ops_or_admin() then
    raise exception 'creative not found' using errcode = 'P0002';
  end if;
  if btrim(coalesce(p_key, '')) = '' then raise exception 'a delivery key is required' using errcode = '22023'; end if;

  -- The same key again is the same delivery, whoever repeats it.
  select * into d from public.deliveries where delivery_key = btrim(p_key);
  if found then
    if d.creative_id <> cr.id then
      raise exception 'this delivery key belongs to a different creative' using errcode = '23505';
    end if;
    return jsonb_build_object('delivery_id', d.id, 'human_id', d.human_id, 'duplicate', true);
  end if;

  if cr.status = 'delivered' then
    raise exception '% was already delivered; use a correction if it needs fixing', cr.human_id using errcode = '23505';
  end if;
  if cr.status <> 'ready_for_delivery' then
    raise exception '% is not ready for delivery (status is %)', cr.human_id, cr.status using errcode = '23514';
  end if;
  if btrim(coalesce(p_destination, '')) = '' then raise exception 'say where it was delivered' using errcode = '22023'; end if;
  if coalesce(p_evidence_url, '') !~* '^https?://' then
    raise exception 'delivery evidence is required: paste a link to the sent message or shared folder' using errcode = '22023';
  end if;

  if not exists (select 1 from app.final_status(cr.id)) or exists (select 1 from app.final_status(cr.id) where not passed) then
    raise exception 'every required output needs a QC-approved final before delivery' using errcode = '23514';
  end if;
  if cr.client_approval_required then
    select a.id into v_appr from public.client_approvals a
     where a.creative_id = cr.id and a.decision = 'approved'
       and not exists (select 1 from public.client_approval_invalidations i where i.approval_id = a.id)
     order by a.recorded_at desc limit 1;
    if v_appr is null then raise exception 'client approval is required before delivery' using errcode = '23514'; end if;
  end if;
  perform app.guard_creative_rights(cr.id);

  select array_agg(asset_id) into v_ids from app.final_status(cr.id);
  insert into public.deliveries (creative_id, brand_id, kind, delivery_key, destination, evidence_url, note, asset_ids, approval_id)
  values (cr.id, cr.brand_id, 'delivery', btrim(p_key), btrim(p_destination), btrim(p_evidence_url), nullif(btrim(p_note), ''), v_ids, v_appr)
  returning * into d;

  -- The monthly "delivered" number reads this date; it can be set only once.
  update public.creatives set delivered_at = d.delivered_at, status = 'delivered', version = version + 1, updated_at = now() where id = cr.id;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'creative.delivered', 'creative', cr.id,
          jsonb_build_object('delivery_id', d.id, 'key', d.delivery_key, 'destination', d.destination, 'assets', v_ids));
  perform app.notify_users('creative.delivered', app.brand_leads(cr.brand_id, 'EDIT') || app.brand_leads(cr.brand_id, 'DESIGN'),
    jsonb_build_object('creative_id', cr.id, 'creative_human_id', cr.human_id, 'delivery_id', d.id, 'brand_id', cr.brand_id, 'actor_id', auth.uid()),
    'creative.delivered:' || cr.id);
  return jsonb_build_object('delivery_id', d.id, 'human_id', d.human_id, 'duplicate', false);
end $$;

-- ---------------------------------------------------------------------------
-- Post-delivery defect and corrected delivery (FR-43 exception)
-- ---------------------------------------------------------------------------
create function public.report_delivery_defect(
  p_creative uuid, p_severity text, p_description text, p_output_ids uuid[] default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cr  public.creatives%rowtype;
  w   public.tasks%rowtype;
  v_inc uuid;
  v_out uuid[];
begin
  select * into cr from public.creatives where id = p_creative for update;
  if not found or not app.is_brand_member(cr.brand_id)
     or not (app.is_ops_or_admin() or (app.has_role('dept_lead') and app.in_department_code('QC'))) then
    raise exception 'creative not found' using errcode = 'P0002';
  end if;
  if cr.status <> 'delivered' then
    raise exception 'only delivered creatives can have a post-delivery defect (status is %)', cr.status using errcode = '23514';
  end if;
  if p_severity is null or p_severity not in ('minor', 'major', 'critical') then raise exception 'severity must be minor, major or critical' using errcode = '22023'; end if;
  if btrim(coalesce(p_description, '')) = '' then raise exception 'describe the defect' using errcode = '22023'; end if;
  if exists (select 1 from public.correction_incidents where creative_id = cr.id and status = 'open') then
    raise exception 'there is already an open correction for %', cr.human_id using errcode = '23505';
  end if;

  insert into public.correction_incidents (creative_id, brand_id, severity, description)
  values (cr.id, cr.brand_id, p_severity, btrim(p_description)) returning id into v_inc;

  select array_agg(output_id) into v_out from app.final_status(cr.id) where p_output_ids is null or output_id = any (p_output_ids);
  update public.creative_outputs set status = 'required' where id = any (coalesce(v_out, '{}'));
  select * into w from public.tasks
   where creative_id = cr.id and department_id in (select id from public.departments where code in ('EDIT', 'DESIGN'))
   order by created_at desc limit 1 for update;
  if found then
    insert into public.revision_requests (task_id, creative_id, brand_id, issues)
    values (w.id, cr.id, cr.brand_id, array['[post-delivery ' || p_severity || '] ' || btrim(p_description)]);
    update public.tasks set status = 'revision_requested' where id = w.id and status in ('completed', 'approved', 'submitted');
  end if;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'delivery.defect_reported', 'creative', cr.id, jsonb_build_object('incident_id', v_inc, 'severity', p_severity));
  perform app.notify_users('delivery.defect', array[w.owner_id],
    jsonb_build_object('incident_id', v_inc, 'creative_id', cr.id, 'creative_human_id', cr.human_id, 'severity', p_severity, 'brand_id', cr.brand_id, 'actor_id', auth.uid()),
    'delivery.defect:' || v_inc);
  return jsonb_build_object('incident_id', v_inc);
end $$;

create function public.record_correction_delivery(
  p_incident uuid, p_key text, p_destination text, p_evidence_url text, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inc public.correction_incidents%rowtype;
  cr  public.creatives%rowtype;
  d   public.deliveries%rowtype;
  v_ids uuid[];
begin
  select * into inc from public.correction_incidents where id = p_incident for update;
  if not found then raise exception 'incident not found' using errcode = 'P0002'; end if;
  select * into cr from public.creatives where id = inc.creative_id for update;
  if not app.is_brand_member(cr.brand_id) or not app.is_ops_or_admin() then
    raise exception 'incident not found' using errcode = 'P0002';
  end if;
  if btrim(coalesce(p_key, '')) = '' then raise exception 'a delivery key is required' using errcode = '22023'; end if;

  select * into d from public.deliveries where delivery_key = btrim(p_key);
  if found then
    if d.incident_id is distinct from inc.id then raise exception 'this delivery key is already used' using errcode = '23505'; end if;
    return jsonb_build_object('delivery_id', d.id, 'human_id', d.human_id, 'duplicate', true);
  end if;
  if inc.status <> 'open' then raise exception 'this correction is already resolved' using errcode = '23514'; end if;
  if btrim(coalesce(p_destination, '')) = '' then raise exception 'say where it was delivered' using errcode = '22023'; end if;
  if coalesce(p_evidence_url, '') !~* '^https?://' then
    raise exception 'delivery evidence is required' using errcode = '22023';
  end if;
  -- The corrected files must have passed QC after the defect was reported.
  if exists (select 1 from app.final_status(cr.id) f where not f.passed or f.reviewed_at <= inc.reported_at)
     or not exists (select 1 from app.final_status(cr.id)) then
    raise exception 'the corrected files have not passed QC since the defect was reported' using errcode = '23514';
  end if;
  perform app.guard_creative_rights(cr.id);

  select array_agg(asset_id) into v_ids from app.final_status(cr.id);
  insert into public.deliveries (creative_id, brand_id, kind, delivery_key, destination, evidence_url, note, asset_ids, incident_id)
  values (cr.id, cr.brand_id, 'correction', btrim(p_key), btrim(p_destination), btrim(p_evidence_url), nullif(btrim(p_note), ''), v_ids, inc.id)
  returning * into d;
  update public.correction_incidents set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(), resolved_delivery_id = d.id
   where id = inc.id;
  insert into public.audit_events (actor_id, action, entity_type, entity_id, after)
  values (auth.uid(), 'delivery.corrected', 'creative', cr.id, jsonb_build_object('delivery_id', d.id, 'incident_id', inc.id));
  return jsonb_build_object('delivery_id', d.id, 'human_id', d.human_id, 'duplicate', false);
end $$;

-- Everything the delivery page needs for one creative.
create function public.delivery_summary(p_creative uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  cr public.creatives%rowtype;
begin
  select * into cr from public.creatives where id = p_creative;
  if not found or not app.can_see_creative_work(p_creative) then raise exception 'creative not found' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'creative', jsonb_build_object('id', cr.id, 'human_id', cr.human_id, 'type', cr.type, 'status', cr.status,
                                   'client_approval_required', cr.client_approval_required, 'delivered_at', cr.delivered_at),
    'outputs', coalesce((select jsonb_agg(jsonb_build_object('output_id', f.output_id, 'asset_id', f.asset_id, 'version_no', f.version_no,
                                                              'reviewed', f.reviewed, 'passed', f.passed)) from app.final_status(cr.id) f), '[]'::jsonb),
    'client_approval_active', app.has_active_client_approval(cr.id),
    'rights_gaps', coalesce((select jsonb_agg(to_jsonb(g)) from public.creative_rights_gaps(cr.id) g), '[]'::jsonb));
end $$;

-- The QC waiting list: open reviews a reviewer can take, plus the ones already assigned to them.
create function public.qc_queue()
returns table (task_id uuid, human_id text, title text, brand_code text, creative_human_id text, kind text, version_no integer,
               due_date date, owner_id uuid, owner_name text, waiting_since timestamptz, mine boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (app.has_role('qc_reviewer') or app.is_ops_or_admin() or (app.has_role('dept_lead') and app.in_department_code('QC'))) then
    raise exception 'the QC queue is for QC reviewers, the QC lead and operations' using errcode = '42501';
  end if;
  return query
    select t.id, t.human_id, t.title, b.code, c.human_id, av.kind, av.version_no, t.due_date, t.owner_id, p.full_name,
           av.uploaded_at, coalesce(t.owner_id = auth.uid(), false)
    from public.tasks t
    join public.departments d on d.id = t.department_id and d.code = 'QC'
    join public.asset_versions av on av.qc_task_id = t.id
    join public.creatives c on c.id = t.creative_id
    join public.brands b on b.id = t.brand_id
    left join public.profiles p on p.user_id = t.owner_id
    where t.status in ('ready', 'in_progress') and app.is_brand_member(t.brand_id)
      and (t.owner_id is null or t.owner_id = auth.uid() or app.is_task_lead(t.department_id))
    order by av.uploaded_at;
end $$;

revoke all on function public.claim_qc_task(uuid)                                       from public, anon;
revoke all on function public.qc_context(uuid)                                          from public, anon;
revoke all on function public.submit_qc_review(uuid, integer, text, jsonb, text, text, text) from public, anon;
revoke all on function public.set_client_approval_required(uuid, boolean, text)         from public, anon;
revoke all on function public.record_client_approval(uuid, text, text, text, text[], uuid[]) from public, anon;
revoke all on function public.record_delivery(uuid, text, text, text, text)             from public, anon;
revoke all on function public.report_delivery_defect(uuid, text, text, uuid[])          from public, anon;
revoke all on function public.record_correction_delivery(uuid, text, text, text, text) from public, anon;
revoke all on function public.delivery_summary(uuid)                                    from public, anon;
grant execute on function public.claim_qc_task(uuid)                                       to authenticated;
grant execute on function public.qc_queue()                                                to authenticated;
revoke all on function public.qc_queue() from public, anon;
grant execute on function public.qc_context(uuid)                                          to authenticated;
grant execute on function public.submit_qc_review(uuid, integer, text, jsonb, text, text, text) to authenticated;
grant execute on function public.set_client_approval_required(uuid, boolean, text)         to authenticated;
grant execute on function public.record_client_approval(uuid, text, text, text, text[], uuid[]) to authenticated;
grant execute on function public.record_delivery(uuid, text, text, text, text)             to authenticated;
grant execute on function public.report_delivery_defect(uuid, text, text, uuid[])          to authenticated;
grant execute on function public.record_correction_delivery(uuid, text, text, text, text) to authenticated;
grant execute on function public.delivery_summary(uuid)                                    to authenticated;
