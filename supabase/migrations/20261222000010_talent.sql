-- PROJECT ZERØ · Phase 4b: talent (FR-15 profiles, FR-16 requirements, FR-17 bookings, FR-18 fees and rights)
--
-- Talent profiles split into a public part (name, category, city, languages, skills) that any internal
-- staff member can search, and a restricted part (contact, rates, agreement) in its own table that only
-- the talent team and operations can read, so unauthorised API responses never contain it (D3 default).
--
-- Rules enforced here:
--   * a talent requirement belongs to an approved brand requirement and to a shoot that already includes a
--     creative of that brand;
--   * confirming a booking is refused while the same talent is confirmed elsewhere in an overlapping time,
--     unless operations record an override with a reason (recorded in its own table, like a review);
--   * cancellation, replacement and no-show keep the original booking and reopen the requirement;
--   * fees above the requirement budget need operations; usage rights are append-only evidence with
--     dates, and creative_rights_gaps() says whether a creative may be delivered (Phase 6 attaches it).
--
-- PLACEHOLDERS (docs/DECISIONS.md, D1/D3): who manages talent (admin, ops, talent manager) and who can
-- see rates (the same people); who may place holds (also producers).

create sequence public.talent_seq;
create sequence public.talent_req_seq;
create sequence public.talent_booking_seq;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function app.can_manage_talent() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff() and app.has_any_role(array['admin', 'ops_manager', 'talent_manager']::public.app_role[]);
$$;

create function app.can_see_talent_private() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.can_manage_talent();
$$;

create function app.can_plan_talent() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff()
     and app.has_any_role(array['admin', 'ops_manager', 'talent_manager', 'producer']::public.app_role[]);
$$;

-- Staff who work with talent on a brand, plus crew of the shoot (they need booking details, not rates).
create function app.can_see_talent_ops(p_brand uuid, p_shoot uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_internal_staff() and app.is_brand_member(p_brand) and (
    app.has_any_role(array['admin', 'ops_manager', 'talent_manager', 'producer', 'dept_lead']::public.app_role[])
    or exists (select 1 from public.shoot_crew c where c.shoot_id = p_shoot and c.user_id = auth.uid())
  );
$$;

create function app.jsonb_text_array(j jsonb) returns text[]
language sql immutable as $$
  select case when jsonb_typeof(j) = 'array'
              then coalesce(array(select jsonb_array_elements_text(j)), '{}'::text[])
              else '{}'::text[] end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.talents (
  id            uuid primary key default gen_random_uuid(),
  human_id      text not null unique default 'TL-' || lpad(nextval('public.talent_seq')::text, 5, '0'),
  display_name  text not null check (btrim(display_name) <> ''),
  category      text not null check (btrim(category) <> ''),
  city          text,
  languages     text[] not null default '{}' check (app.tags_ok(languages)),
  skills        text[] not null default '{}' check (app.tags_ok(skills)),
  brand_fit     text[] not null default '{}' check (app.tags_ok(brand_fit)),
  portfolio_url text check (portfolio_url is null or portfolio_url ~* '^https?://'),
  status        text not null default 'active' check (status in ('active', 'inactive')),
  version       integer not null default 1,
  created_by    uuid default auth.uid() references public.profiles (user_id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Restricted: contact, rates, agreement. Separate table so ordinary reads cannot return it.
create table public.talent_private (
  talent_id     uuid primary key references public.talents (id),
  contact_phone text,
  contact_email text,
  rate_amount   numeric(12, 2) check (rate_amount >= 0),
  rate_currency text not null default 'INR',
  agreement_ref text,
  notes         text,
  updated_by    uuid references public.profiles (user_id),
  updated_at    timestamptz not null default now()
);

create table public.talent_requirements (
  id             uuid primary key default gen_random_uuid(),
  human_id       text not null unique default 'TR-' || lpad(nextval('public.talent_req_seq')::text, 5, '0'),
  brand_id       uuid not null references public.brands (id),
  requirement_id uuid not null references public.requirements (id),
  concept_id     uuid references public.concepts (id),
  shoot_id       uuid not null references public.shoots (id),
  role           text not null check (btrim(role) <> ''),
  quantity       integer not null check (quantity > 0),
  needed_from    timestamptz not null,
  needed_to      timestamptz not null,
  budget         numeric(12, 2) check (budget >= 0),
  currency       text not null default 'INR',
  usage_required boolean not null default true,
  usage_territory text,
  usage_media    text[] not null default '{}',
  usage_months   integer check (usage_months > 0),
  status         text not null default 'open' check (status in ('open', 'fulfilled', 'cancelled')),
  version        integer not null default 1,
  created_by     uuid not null default auth.uid() references public.profiles (user_id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint talent_req_window check (needed_to > needed_from)
);
create index talent_req_shoot_idx on public.talent_requirements (shoot_id);

create table public.talent_bookings (
  id              uuid primary key default gen_random_uuid(),
  human_id        text not null unique default 'TB-' || lpad(nextval('public.talent_booking_seq')::text, 5, '0'),
  brand_id        uuid not null references public.brands (id),
  requirement_id  uuid not null references public.talent_requirements (id),
  shoot_id        uuid not null references public.shoots (id),
  talent_id       uuid not null references public.talents (id),
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  status          text not null default 'hold'
                  check (status in ('hold', 'confirmed', 'cancelled', 'replaced', 'attended', 'no_show')),
  replaced_by     uuid references public.talent_bookings (id),
  checked_in_at   timestamptz,
  checked_in_by   uuid references public.profiles (user_id),
  version         integer not null default 1,
  created_by      uuid not null default auth.uid() references public.profiles (user_id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint booking_window check (ends_at > starts_at)
);
create unique index talent_bookings_one_live on public.talent_bookings (requirement_id, talent_id)
  where status in ('hold', 'confirmed', 'attended');
create index talent_bookings_talent_idx on public.talent_bookings (talent_id, starts_at);
create index talent_bookings_shoot_idx on public.talent_bookings (shoot_id);

-- An override of an overlapping confirmation, recorded as its own fact (like a review).
create table public.talent_booking_overrides (
  id          uuid primary key default gen_random_uuid(),
  booking_id  uuid not null references public.talent_bookings (id),
  reason      text not null check (btrim(reason) <> ''),
  overlapping text not null,
  decided_by  uuid not null default auth.uid() references public.profiles (user_id),
  decided_at  timestamptz not null default now()
);

create table public.talent_booking_fees (
  booking_id        uuid primary key references public.talent_bookings (id),
  brand_id          uuid not null references public.brands (id),
  approved_fee      numeric(12, 2) not null check (approved_fee >= 0),
  travel_charges    numeric(12, 2) not null default 0 check (travel_charges >= 0),
  other_charges     numeric(12, 2) not null default 0 check (other_charges >= 0),
  currency          text not null default 'INR',
  payment_due_date  date,
  payment_reference text,
  notes             text,
  approved_by       uuid not null default auth.uid() references public.profiles (user_id),
  approved_at       timestamptz not null default now()
);

-- Evidence that a talent agreed to a brand using their image: territory, media and dates. Append-only;
-- a renewal is a new row.
create table public.talent_usage_rights (
  id            uuid primary key default gen_random_uuid(),
  talent_id     uuid not null references public.talents (id),
  brand_id      uuid not null references public.brands (id),
  booking_id    uuid references public.talent_bookings (id),
  territory     text not null check (btrim(territory) <> ''),
  media         text[] not null default '{}',
  rights_start  date not null,
  rights_end    date not null,
  evidence_url  text not null check (evidence_url ~* '^https?://'),
  agreement_ref text,
  recorded_by   uuid not null default auth.uid() references public.profiles (user_id),
  created_at    timestamptz not null default now(),
  constraint rights_dates check (rights_end >= rights_start)
);
create index talent_rights_idx on public.talent_usage_rights (talent_id, brand_id, rights_end);

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
create function app.talents_normalise() returns trigger
language plpgsql as $$
begin
  new.languages := app.normalize_tags(new.languages);
  new.skills := app.normalize_tags(new.skills);
  new.brand_fit := app.normalize_tags(new.brand_fit);
  return new;
end $$;

create trigger talents_normalise before insert or update on public.talents
  for each row execute function app.talents_normalise();
create trigger talents_bump_version before update on public.talents
  for each row execute function app.bump_version();
create trigger talents_no_delete before delete on public.talents
  for each row execute function app.forbid_mutation();
create trigger audit_talents after insert or update on public.talents
  for each row execute function app.audit_row_change();
create trigger talent_private_no_delete before delete on public.talent_private
  for each row execute function app.forbid_mutation();
create trigger audit_talent_private after insert or update on public.talent_private
  for each row execute function app.audit_row_change();

create trigger talent_req_bump_version before update on public.talent_requirements
  for each row execute function app.bump_version();
create trigger talent_req_no_delete before delete on public.talent_requirements
  for each row execute function app.forbid_mutation();
create trigger audit_talent_req after insert or update on public.talent_requirements
  for each row execute function app.audit_row_change();

create trigger talent_bookings_bump_version before update on public.talent_bookings
  for each row execute function app.bump_version();
create trigger talent_bookings_no_delete before delete on public.talent_bookings
  for each row execute function app.forbid_mutation();
create trigger audit_talent_bookings after insert or update on public.talent_bookings
  for each row execute function app.audit_row_change();

create trigger talent_overrides_immutable before update or delete on public.talent_booking_overrides
  for each row execute function app.forbid_mutation();
create trigger audit_talent_overrides after insert on public.talent_booking_overrides
  for each row execute function app.audit_row_change();
create trigger talent_fees_no_delete before delete on public.talent_booking_fees
  for each row execute function app.forbid_mutation();
create trigger audit_talent_fees after insert or update on public.talent_booking_fees
  for each row execute function app.audit_row_change();
create trigger talent_rights_immutable before update or delete on public.talent_usage_rights
  for each row execute function app.forbid_mutation();
create trigger audit_talent_rights after insert on public.talent_usage_rights
  for each row execute function app.audit_row_change();

-- Check-in is stamped when a booking becomes "attended".
create function app.bookings_stamp_checkin() returns trigger
language plpgsql as $$
begin
  if new.status = 'attended' and old.status is distinct from 'attended' then
    new.checked_in_at := now();
    new.checked_in_by := auth.uid();
  end if;
  return new;
end $$;
create trigger talent_bookings_checkin before update of status on public.talent_bookings
  for each row execute function app.bookings_stamp_checkin();

-- ---------------------------------------------------------------------------
-- Visibility
-- ---------------------------------------------------------------------------
create function app.can_see_booking_id(p_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select app.can_see_talent_ops(b.brand_id, b.shoot_id) from public.talent_bookings b where b.id = p_id), false);
$$;

-- ---------------------------------------------------------------------------
-- Profiles (FR-15)
-- ---------------------------------------------------------------------------
create function public.save_talent(p_id uuid, p_expected_version integer, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.talents%rowtype;
begin
  if not app.can_manage_talent() then
    raise exception 'only the talent team and operations can edit talent profiles' using errcode = '42501';
  end if;

  if p_id is null then
    insert into public.talents (display_name, category, city, languages, skills, brand_fit, portfolio_url, status)
    values (btrim(p_data ->> 'display_name'), btrim(p_data ->> 'category'), nullif(btrim(p_data ->> 'city'), ''),
            app.jsonb_text_array(p_data -> 'languages'), app.jsonb_text_array(p_data -> 'skills'),
            app.jsonb_text_array(p_data -> 'brand_fit'), nullif(btrim(p_data ->> 'portfolio_url'), ''),
            coalesce(p_data ->> 'status', 'active'))
    returning * into t;
    insert into public.talent_private (talent_id) values (t.id);
  else
    select * into t from public.talents where id = p_id for update;
    if not found then
      raise exception 'talent % not found', p_id using errcode = 'P0002';
    end if;
    if t.version <> p_expected_version then
      raise exception 'stale version: expected %, current %', p_expected_version, t.version
        using errcode = '40001', hint = 'Refresh the record and retry';
    end if;
    update public.talents set
      display_name  = case when p_data ? 'display_name'  then btrim(p_data ->> 'display_name') else display_name end,
      category      = case when p_data ? 'category'      then btrim(p_data ->> 'category') else category end,
      city          = case when p_data ? 'city'          then nullif(btrim(p_data ->> 'city'), '') else city end,
      languages     = case when p_data ? 'languages'     then app.jsonb_text_array(p_data -> 'languages') else languages end,
      skills        = case when p_data ? 'skills'        then app.jsonb_text_array(p_data -> 'skills') else skills end,
      brand_fit     = case when p_data ? 'brand_fit'     then app.jsonb_text_array(p_data -> 'brand_fit') else brand_fit end,
      portfolio_url = case when p_data ? 'portfolio_url' then nullif(btrim(p_data ->> 'portfolio_url'), '') else portfolio_url end,
      status        = case when p_data ? 'status'        then p_data ->> 'status' else status end
    where id = p_id
    returning * into t;
  end if;

  update public.talent_private set
    contact_phone = case when p_data ? 'contact_phone' then nullif(btrim(p_data ->> 'contact_phone'), '') else contact_phone end,
    contact_email = case when p_data ? 'contact_email' then nullif(btrim(p_data ->> 'contact_email'), '') else contact_email end,
    rate_amount   = case when p_data ? 'rate_amount'   then (p_data ->> 'rate_amount')::numeric else rate_amount end,
    rate_currency = case when p_data ? 'rate_currency' then coalesce(p_data ->> 'rate_currency', 'INR') else rate_currency end,
    agreement_ref = case when p_data ? 'agreement_ref' then nullif(btrim(p_data ->> 'agreement_ref'), '') else agreement_ref end,
    notes         = case when p_data ? 'notes'         then nullif(btrim(p_data ->> 'notes'), '') else notes end,
    updated_by = auth.uid(), updated_at = now()
  where talent_id = t.id;

  return jsonb_build_object('id', t.id, 'human_id', t.human_id, 'version', t.version);
end $$;

-- Searchable list. Reads only the public part; rows and columns follow the caller's access.
create function public.search_talents(
  p_q text default null, p_category text default null, p_city text default null, p_language text default null,
  p_skill text default null, p_status text default 'active', p_limit integer default 25, p_offset integer default 0
) returns setof public.talents
language sql stable security invoker set search_path = public, pg_temp as $$
  select t.* from public.talents t
  where (p_status is null or t.status = p_status)
    and (nullif(btrim(p_category), '') is null or lower(t.category) = lower(btrim(p_category)))
    and (nullif(btrim(p_city), '') is null or lower(coalesce(t.city, '')) = lower(btrim(p_city)))
    and (nullif(btrim(p_language), '') is null or lower(btrim(p_language)) = any (t.languages))
    and (nullif(btrim(p_skill), '') is null or lower(btrim(p_skill)) = any (t.skills))
    and (nullif(btrim(p_q), '') is null
         or position(lower(btrim(p_q)) in lower(t.display_name || ' ' || t.category || ' ' || coalesce(t.city, ''))) > 0)
  order by t.display_name
  limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0);
$$;

-- ---------------------------------------------------------------------------
-- Requirements (FR-16)
-- ---------------------------------------------------------------------------
create function public.create_talent_requirement(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_brand   uuid := (p_data ->> 'brand_id')::uuid;
  v_req     public.requirements%rowtype;
  v_shoot   public.shoots%rowtype;
  v_concept uuid := nullif(p_data ->> 'concept_id', '')::uuid;
  v_from    timestamptz;
  v_to      timestamptz;
  r         public.talent_requirements%rowtype;
begin
  if not app.can_plan_talent() then
    raise exception 'only the talent team, producers and operations can raise talent requirements' using errcode = '42501';
  end if;
  if v_brand is null or not app.is_brand_member(v_brand) then
    raise exception 'brand not found' using errcode = 'P0002';
  end if;

  select * into v_req from public.requirements where id = (p_data ->> 'requirement_id')::uuid and brand_id = v_brand;
  if not found or v_req.status not in ('approved', 'in_production') then
    raise exception 'talent can only be requested for an approved requirement of this brand' using errcode = '23514';
  end if;

  select * into v_shoot from public.shoots where id = (p_data ->> 'shoot_id')::uuid;
  if not found or not app.can_see_shoot(v_shoot.id) then
    raise exception 'shoot not found' using errcode = 'P0002';
  end if;
  if v_shoot.status not in ('planned', 'ready') then
    raise exception 'this shoot is %, so talent cannot be requested for it', v_shoot.status using errcode = '22023';
  end if;
  if not exists (select 1 from public.shoot_creatives sc
                 where sc.shoot_id = v_shoot.id and sc.brand_id = v_brand and sc.status <> 'removed') then
    raise exception 'link a creative of this brand to the shoot before requesting talent for it' using errcode = '23514';
  end if;

  if v_concept is not null and not exists (
       select 1 from public.concepts c where c.id = v_concept and c.requirement_id = v_req.id and c.status = 'approved') then
    raise exception 'the concept must be an approved concept of this requirement' using errcode = '23514';
  end if;

  v_from := coalesce((p_data ->> 'needed_from')::timestamptz, v_shoot.starts_at);
  v_to   := coalesce((p_data ->> 'needed_to')::timestamptz, v_shoot.ends_at);

  insert into public.talent_requirements
    (brand_id, requirement_id, concept_id, shoot_id, role, quantity, needed_from, needed_to, budget,
     usage_required, usage_territory, usage_media, usage_months)
  values (v_brand, v_req.id, v_concept, v_shoot.id, btrim(p_data ->> 'role'), (p_data ->> 'quantity')::integer, v_from, v_to,
          (p_data ->> 'budget')::numeric, coalesce((p_data ->> 'usage_required')::boolean, true),
          nullif(btrim(p_data ->> 'usage_territory'), ''), app.normalize_tags(app.jsonb_text_array(p_data -> 'usage_media')),
          (p_data ->> 'usage_months')::integer)
  returning * into r;
  return jsonb_build_object('id', r.id, 'human_id', r.human_id, 'version', r.version);
end $$;

create function app.refresh_talent_requirement(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  q public.talent_requirements%rowtype;
  n integer;
begin
  select * into q from public.talent_requirements where id = p_id for update;
  if not found or q.status = 'cancelled' then return; end if;
  select count(*) into n from public.talent_bookings where requirement_id = p_id and status in ('confirmed', 'attended');
  update public.talent_requirements set status = case when n >= q.quantity then 'fulfilled' else 'open' end
   where id = p_id and status is distinct from case when n >= q.quantity then 'fulfilled' else 'open' end;
end $$;

-- ---------------------------------------------------------------------------
-- Bookings (FR-17)
-- ---------------------------------------------------------------------------
create function app.talent_overlaps(p_booking uuid, p_statuses text[]) returns setof public.talent_bookings
language sql stable security definer set search_path = public, pg_temp as $$
  select o.* from public.talent_bookings b
  join public.talent_bookings o on o.talent_id = b.talent_id and o.id <> b.id
  where b.id = p_booking and o.status = any (p_statuses)
    and tstzrange(o.starts_at, o.ends_at) && tstzrange(b.starts_at, b.ends_at);
$$;

create function public.create_booking_hold(p_requirement uuid, p_talent uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  q public.talent_requirements%rowtype;
  t public.talents%rowtype;
  b public.talent_bookings%rowtype;
begin
  if not app.can_plan_talent() then
    raise exception 'only the talent team, producers and operations can place holds' using errcode = '42501';
  end if;
  select * into q from public.talent_requirements where id = p_requirement for update;
  if not found or not app.can_see_talent_ops(q.brand_id, q.shoot_id) then
    raise exception 'talent requirement % not found', p_requirement using errcode = 'P0002';
  end if;
  if q.status <> 'open' then
    raise exception 'this requirement is %, so it cannot take another booking', q.status using errcode = '22023';
  end if;
  select * into t from public.talents where id = p_talent;
  if not found or t.status <> 'active' then
    raise exception 'that talent is not available for booking' using errcode = '23514';
  end if;
  if exists (select 1 from public.talent_bookings where requirement_id = q.id and talent_id = p_talent
             and status in ('hold', 'confirmed', 'attended')) then
    raise exception '% is already booked for this requirement', t.display_name using errcode = '23505';
  end if;
  insert into public.talent_bookings (brand_id, requirement_id, shoot_id, talent_id, starts_at, ends_at)
  values (q.brand_id, q.id, q.shoot_id, p_talent, q.needed_from, q.needed_to)
  returning * into b;
  return jsonb_build_object('id', b.id, 'human_id', b.human_id, 'version', b.version, 'status', b.status);
end $$;

-- Other bookings of the same talent that overlap this one. Shows only the other booking and shoot numbers.
create function public.booking_conflicts(p_booking uuid)
returns table (other_booking_id uuid, other_human_id text, other_status text, other_shoot_human_id text,
               other_starts_at timestamptz, other_ends_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not app.can_see_booking_id(p_booking) then
    raise exception 'booking % not found', p_booking using errcode = 'P0002';
  end if;
  return query
    select o.id, o.human_id, o.status, s.human_id, o.starts_at, o.ends_at
    from app.talent_overlaps(p_booking, array['hold', 'confirmed', 'attended']) o
    join public.shoots s on s.id = o.shoot_id
    order by o.starts_at;
end $$;

-- Confirm needs: a free slot (or a recorded override), and room in the requirement.
create function app.guard_booking_confirm(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  b public.talent_bookings%rowtype;
  q public.talent_requirements%rowtype;
  t public.talents%rowtype;
  o public.talent_bookings%rowtype;
begin
  select * into b from public.talent_bookings where id = p_id;
  select * into q from public.talent_requirements where id = b.requirement_id;
  select * into t from public.talents where id = b.talent_id;
  if t.status <> 'active' then
    raise exception '% is not active', t.display_name using errcode = '23514';
  end if;
  if q.status = 'cancelled' then
    raise exception 'this talent requirement was cancelled' using errcode = '22023';
  end if;
  if (select count(*) from public.talent_bookings
       where requirement_id = q.id and status in ('confirmed', 'attended')) >= q.quantity then
    raise exception 'this requirement already has all % talent confirmed', q.quantity using errcode = '23514';
  end if;

  select * into o from app.talent_overlaps(p_id, array['confirmed', 'attended']) limit 1;
  if found and not exists (
       select 1 from public.talent_booking_overrides ov
       where ov.booking_id = p_id and ov.decided_at = now() and ov.decided_by = auth.uid()) then
    raise exception '% is already confirmed on % at this time', t.display_name, o.human_id
      using errcode = '23P01', hint = 'Operations can confirm anyway with a recorded reason';
  end if;
end $$;

create function public.confirm_booking(p_id uuid, p_expected_version integer, p_override_reason text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o public.talent_bookings%rowtype;
begin
  if not app.can_manage_talent() then
    raise exception 'only the talent team and operations can confirm bookings' using errcode = '42501';
  end if;
  if app.can_see_booking_id(p_id) then
    select * into o from app.talent_overlaps(p_id, array['confirmed', 'attended']) limit 1;
    if found and coalesce(btrim(p_override_reason), '') <> '' then
      if not app.is_ops_or_admin() then
        raise exception 'only operations can override a booking conflict' using errcode = '42501';
      end if;
      insert into public.talent_booking_overrides (booking_id, reason, overlapping)
      values (p_id, btrim(p_override_reason), o.human_id);
    end if;
  end if;
  return public.transition('talent_booking', p_id, 'confirmed', p_expected_version, null);
end $$;

create function public.replace_booking(p_id uuid, p_expected_version integer, p_new_talent uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  old public.talent_bookings%rowtype;
  t   public.talents%rowtype;
  nb  public.talent_bookings%rowtype;
begin
  if not app.can_manage_talent() then
    raise exception 'only the talent team and operations can replace talent' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'a reason is required to replace talent' using errcode = '22023';
  end if;
  select * into old from public.talent_bookings where id = p_id for update;
  if not found or not app.can_see_booking_id(p_id) then
    raise exception 'booking % not found', p_id using errcode = 'P0002';
  end if;
  if old.version <> p_expected_version then
    raise exception 'stale version: expected %, current %', p_expected_version, old.version using errcode = '40001';
  end if;
  if old.status not in ('hold', 'confirmed') then
    raise exception 'a % booking cannot be replaced', old.status using errcode = '22023';
  end if;
  select * into t from public.talents where id = p_new_talent;
  if not found or t.status <> 'active' then
    raise exception 'that talent is not available for booking' using errcode = '23514';
  end if;
  if exists (select 1 from public.talent_bookings where requirement_id = old.requirement_id and talent_id = p_new_talent
             and status in ('hold', 'confirmed', 'attended')) then
    raise exception '% is already booked for this requirement', t.display_name using errcode = '23505';
  end if;

  update public.talent_bookings set status = 'replaced' where id = old.id;
  insert into public.talent_bookings (brand_id, requirement_id, shoot_id, talent_id, starts_at, ends_at)
  values (old.brand_id, old.requirement_id, old.shoot_id, p_new_talent, old.starts_at, old.ends_at)
  returning * into nb;
  update public.talent_bookings set replaced_by = nb.id where id = old.id;

  insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after, reason)
  values (auth.uid(), 'booking.replaced', 'talent_bookings', old.id,
          jsonb_build_object('status', old.status, 'talent_id', old.talent_id),
          jsonb_build_object('status', 'replaced', 'replaced_by', nb.id, 'talent_id', p_new_talent), btrim(p_reason));
  perform app.refresh_talent_requirement(old.requirement_id);
  perform app.notify_users('talent.booking_replaced', app.shoot_people(old.shoot_id),
    jsonb_build_object('booking_id', old.id, 'new_booking_id', nb.id, 'shoot_id', old.shoot_id, 'reason', btrim(p_reason),
                       'actor_id', auth.uid()),
    format('talent.booking_replaced:%s', old.id));
  return jsonb_build_object('id', nb.id, 'human_id', nb.human_id, 'version', nb.version, 'status', nb.status,
                            'replaced', old.id);
end $$;

-- After a status change: keep the requirement honest and tell the producer.
create function app.bookings_after_status() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sh public.shoots%rowtype;
begin
  select * into v_sh from public.shoots where id = new.shoot_id;
  perform app.refresh_talent_requirement(new.requirement_id);
  if new.status in ('cancelled', 'no_show') then
    perform app.notify_users('talent.booking_lost',
      app.shoot_people(new.shoot_id) || app.users_with_role('talent_manager'),
      jsonb_build_object('booking_id', new.id, 'human_id', new.human_id, 'shoot_id', new.shoot_id,
                         'shoot_human_id', v_sh.human_id, 'status', new.status, 'requirement_id', new.requirement_id,
                         'actor_id', auth.uid()),
      format('talent.booking_lost:%s:%s', new.id, new.status));
  elsif new.status = 'confirmed' then
    perform app.notify_users('talent.booking_confirmed', array[v_sh.producer_id, new.created_by],
      jsonb_build_object('booking_id', new.id, 'human_id', new.human_id, 'shoot_id', new.shoot_id, 'actor_id', auth.uid()),
      format('talent.booking_confirmed:%s', new.id));
  end if;
  return null;
end $$;
create trigger talent_bookings_after_status after update of status on public.talent_bookings
  for each row when (new.status is distinct from old.status)
  execute function app.bookings_after_status();

-- A cancelled shoot cancels its live bookings and requirements (the records stay).
create function app.shoot_cancelled_release_talent() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  b record;
begin
  for b in select id, status from public.talent_bookings where shoot_id = new.id and status in ('hold', 'confirmed') loop
    update public.talent_bookings set status = 'cancelled' where id = b.id;
    insert into public.audit_events (actor_id, action, entity_type, entity_id, before, after, reason)
    values (auth.uid(), 'booking.cancelled_with_shoot', 'talent_bookings', b.id,
            jsonb_build_object('status', b.status), jsonb_build_object('status', 'cancelled'), new.cancel_reason);
  end loop;
  update public.talent_requirements set status = 'cancelled' where shoot_id = new.id and status <> 'cancelled';
  return null;
end $$;
create trigger shoots_cancel_release_talent after update of status on public.shoots
  for each row when (new.status = 'cancelled' and old.status is distinct from 'cancelled')
  execute function app.shoot_cancelled_release_talent();

-- Booking transitions through the generic engine (version, role, reason, audit, notification).
insert into public.entity_registry (entity, table_name, visibility_fn)
values ('talent_booking', 'public.talent_bookings', 'app.can_see_booking_id');

insert into public.state_transitions (entity, from_state, to_state, allowed_roles, requires_reason, guard_fn) values
  ('talent_booking', 'hold',      'confirmed', '{admin,ops_manager,talent_manager}',          false, 'app.guard_booking_confirm'),
  ('talent_booking', 'hold',      'cancelled', '{admin,ops_manager,talent_manager,producer}', true,  null),
  ('talent_booking', 'confirmed', 'cancelled', '{admin,ops_manager,talent_manager,producer}', true,  null),
  ('talent_booking', 'confirmed', 'attended',  '{admin,ops_manager,talent_manager,producer}', false, null),
  ('talent_booking', 'confirmed', 'no_show',   '{admin,ops_manager,talent_manager,producer}', true,  null);

-- ---------------------------------------------------------------------------
-- Fees (FR-18)
-- ---------------------------------------------------------------------------
create function public.set_booking_fees(p_booking uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  b     public.talent_bookings%rowtype;
  q     public.talent_requirements%rowtype;
  v_fee numeric(12, 2) := (p_data ->> 'approved_fee')::numeric;
  v_trv numeric(12, 2) := coalesce((p_data ->> 'travel_charges')::numeric, 0);
  v_oth numeric(12, 2) := coalesce((p_data ->> 'other_charges')::numeric, 0);
begin
  if not app.can_manage_talent() then
    raise exception 'only the talent team and operations can record fees' using errcode = '42501';
  end if;
  select * into b from public.talent_bookings where id = p_booking;
  if not found or not app.can_see_booking_id(p_booking) then
    raise exception 'booking % not found', p_booking using errcode = 'P0002';
  end if;
  if b.status in ('cancelled', 'replaced') then
    raise exception 'a % booking takes no fees', b.status using errcode = '22023';
  end if;
  select * into q from public.talent_requirements where id = b.requirement_id;
  if q.budget is not null and v_fee + v_trv + v_oth > q.budget and not app.is_ops_or_admin() then
    raise exception 'fees of % exceed the requirement budget of %: operations must approve', v_fee + v_trv + v_oth, q.budget
      using errcode = '42501';
  end if;
  insert into public.talent_booking_fees
    (booking_id, brand_id, approved_fee, travel_charges, other_charges, currency, payment_due_date, payment_reference, notes)
  values (b.id, b.brand_id, v_fee, v_trv, v_oth, coalesce(p_data ->> 'currency', q.currency),
          (p_data ->> 'payment_due_date')::date, nullif(btrim(p_data ->> 'payment_reference'), ''), nullif(btrim(p_data ->> 'notes'), ''))
  on conflict (booking_id) do update set
    approved_fee = excluded.approved_fee, travel_charges = excluded.travel_charges, other_charges = excluded.other_charges,
    currency = excluded.currency, payment_due_date = excluded.payment_due_date,
    payment_reference = excluded.payment_reference, notes = excluded.notes,
    approved_by = auth.uid(), approved_at = now();
  return jsonb_build_object('booking_id', b.id, 'total', v_fee + v_trv + v_oth);
end $$;

-- ---------------------------------------------------------------------------
-- Usage rights (FR-18)
-- ---------------------------------------------------------------------------
create function public.record_usage_rights(p_talent uuid, p_brand uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.talent_usage_rights%rowtype;
begin
  if not app.can_manage_talent() then
    raise exception 'only the talent team and operations can record usage rights' using errcode = '42501';
  end if;
  if not app.is_brand_member(p_brand) then
    raise exception 'brand not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.talents where id = p_talent) then
    raise exception 'talent % not found', p_talent using errcode = 'P0002';
  end if;
  insert into public.talent_usage_rights (talent_id, brand_id, booking_id, territory, media, rights_start, rights_end, evidence_url, agreement_ref)
  values (p_talent, p_brand, nullif(p_data ->> 'booking_id', '')::uuid, btrim(p_data ->> 'territory'),
          app.normalize_tags(app.jsonb_text_array(p_data -> 'media')), (p_data ->> 'rights_start')::date,
          (p_data ->> 'rights_end')::date, btrim(p_data ->> 'evidence_url'), nullif(btrim(p_data ->> 'agreement_ref'), ''))
  returning * into r;
  return jsonb_build_object('id', r.id, 'rights_end', r.rights_end);
end $$;

-- What stops this creative being delivered: for each confirmed/attended booking that needs usage rights on
-- a shoot this creative is part of, is there valid evidence on the given day?
create function public.creative_rights_gaps(p_creative uuid, p_on date default null)
returns table (booking_id uuid, booking_human_id text, talent_name text, gap text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  cr   public.creatives%rowtype;
  v_on date := coalesce(p_on, (now() at time zone 'Asia/Kolkata')::date);
begin
  select * into cr from public.creatives where id = p_creative;
  if not found or not app.is_internal_staff() or not app.is_brand_member(cr.brand_id) then
    raise exception 'creative % not found', p_creative using errcode = 'P0002';
  end if;
  return query
    select b.id, b.human_id, t.display_name,
           (case
              when not exists (select 1 from public.talent_usage_rights r where r.talent_id = b.talent_id and r.brand_id = cr.brand_id)
                then 'missing'
              when not exists (select 1 from public.talent_usage_rights r
                               where r.talent_id = b.talent_id and r.brand_id = cr.brand_id and r.rights_end >= v_on)
                then 'expired'
              else 'not_covering'
            end)::text
    from public.talent_bookings b
    join public.talent_requirements q on q.id = b.requirement_id
    join public.talents t on t.id = b.talent_id
    where b.status in ('confirmed', 'attended') and q.usage_required
      and exists (select 1 from public.shoot_creatives sc
                  where sc.shoot_id = b.shoot_id and sc.creative_id = cr.id and sc.status in ('planned', 'captured'))
      and not exists (
        select 1 from public.talent_usage_rights r
        where r.talent_id = b.talent_id and r.brand_id = cr.brand_id
          and r.rights_start <= v_on and r.rights_end >= v_on
          and (coalesce(cardinality(q.usage_media), 0) = 0 or q.usage_media <@ r.media)
          and (q.usage_territory is null or lower(btrim(r.territory)) in (lower(btrim(q.usage_territory)), 'worldwide')))
    order by b.human_id;
end $$;

create function public.creative_rights_ok(p_creative uuid, p_on date default null) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (select 1 from public.creative_rights_gaps(p_creative, p_on));
$$;

-- Delivery (Phase 6) calls this before a creative can be delivered.
create function app.guard_creative_rights(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  g record;
begin
  select * into g from public.creative_rights_gaps(p_id) limit 1;
  if found then
    raise exception 'usage rights are % for % (%): record valid rights or replace the talent', g.gap, g.talent_name, g.booking_human_id
      using errcode = '23514';
  end if;
end $$;

-- Rights that end soon or already ended, newest evidence only. Restricted like the agreements themselves.
create function public.expiring_rights(p_days integer default null)
returns table (rights_id uuid, talent_name text, brand_code text, territory text, rights_end date, days_left integer, state text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_days  integer := coalesce(p_days, (select (value ->> 'days')::integer from public.settings
                                       where setting_key = 'rights_expiry_warning_days' limit 1), 30);
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not app.can_see_talent_private() then
    raise exception 'only the talent team and operations can see usage rights' using errcode = '42501';
  end if;
  return query
    select r.id, t.display_name, b.code, r.territory, r.rights_end, (r.rights_end - v_today)::integer,
           (case when r.rights_end < v_today then 'expired' else 'expiring' end)::text
    from public.talent_usage_rights r
    join public.talents t on t.id = r.talent_id
    join public.brands b on b.id = r.brand_id
    where r.rights_end <= v_today + v_days and app.is_brand_member(r.brand_id)
      and not exists (select 1 from public.talent_usage_rights n
                      where n.talent_id = r.talent_id and n.brand_id = r.brand_id and n.rights_end > r.rights_end)
    order by r.rights_end;
end $$;

-- ---------------------------------------------------------------------------
-- Shoot conflicts now include talent double-booking
-- ---------------------------------------------------------------------------
create or replace function public.shoot_conflicts(p_shoot uuid)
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
      and tstzrange(o.starts_at, o.ends_at) && tstzrange(s.starts_at, s.ends_at)
    union all
    select 'talent'::text, (t.display_name || ' is also booked on ' || o.human_id || ' (' || ob.status || ')')::text,
           o.id, o.human_id, o.starts_at, o.ends_at
    from public.talent_bookings b
    join public.talent_bookings ob on ob.talent_id = b.talent_id and ob.id <> b.id and ob.shoot_id <> b.shoot_id
         and ob.status in ('hold', 'confirmed', 'attended')
         and tstzrange(ob.starts_at, ob.ends_at) && tstzrange(b.starts_at, b.ends_at)
    join public.shoots o on o.id = ob.shoot_id and o.status in ('planned', 'ready')
    join public.talents t on t.id = b.talent_id
    where b.shoot_id = s.id and b.status in ('hold', 'confirmed');
end $$;

-- ---------------------------------------------------------------------------
-- Call sheet (FR-23): always built from the current approved plan, so it cannot be out of date.
-- Brand isolation: only creatives and talent of brands the viewer belongs to; contacts only for those
-- allowed to see them.
-- ---------------------------------------------------------------------------
create function public.call_sheet(p_shoot uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  s        public.shoots%rowtype;
  v_priv   boolean := app.can_see_talent_private();
  v_hidden integer;
begin
  select * into s from public.shoots where id = p_shoot;
  if not found or not app.can_see_shoot(p_shoot) then
    raise exception 'shoot % not found', p_shoot using errcode = 'P0002';
  end if;
  select count(*) into v_hidden from public.shoot_creatives sc
   where sc.shoot_id = p_shoot and sc.status <> 'removed' and not app.is_brand_member(sc.brand_id);

  return jsonb_build_object(
    'shoot', jsonb_build_object(
      'id', s.id, 'human_id', s.human_id, 'title', s.title, 'location', s.location, 'starts_at', s.starts_at,
      'ends_at', s.ends_at, 'status', s.status, 'plan_revision', s.plan_revision,
      'producer', (select full_name from public.profiles where user_id = s.producer_id)),
    'creatives', coalesce((
      select jsonb_agg(jsonb_build_object(
               'creative', cr.human_id, 'brand', br.code, 'status', sc.status, 'concept', con.human_id,
               'angle', con.angle, 'hook', v.hook, 'script', v.script, 'shot_list', v.storyboard, 'product', pa.name)
             order by cr.human_id)
      from public.shoot_creatives sc
      join public.creatives cr on cr.id = sc.creative_id
      join public.brands br on br.id = sc.brand_id
      left join public.concepts con on con.creative_id = cr.id and con.status = 'approved'
      left join public.concept_versions v on v.id = con.approved_version_id
      left join public.brand_assets pa on pa.id = con.product_asset_id
      where sc.shoot_id = p_shoot and sc.status <> 'removed' and app.is_brand_member(sc.brand_id)), '[]'::jsonb),
    'other_brand_creatives', v_hidden,
    'crew', coalesce((
      select jsonb_agg(jsonb_build_object('name', pr.full_name, 'role', c.crew_role) order by pr.full_name)
      from public.shoot_crew c join public.profiles pr on pr.user_id = c.user_id
      where c.shoot_id = p_shoot), '[]'::jsonb),
    'talent', coalesce((
      select jsonb_agg(
               jsonb_build_object('name', t.display_name, 'role', q.role, 'status', b.status,
                                  'call_from', b.starts_at, 'call_to', b.ends_at)
               || case when v_priv then jsonb_build_object('phone', tp.contact_phone) else '{}'::jsonb end
             order by t.display_name)
      from public.talent_bookings b
      join public.talents t on t.id = b.talent_id
      join public.talent_requirements q on q.id = b.requirement_id
      left join public.talent_private tp on tp.talent_id = t.id
      where b.shoot_id = p_shoot and b.status in ('hold', 'confirmed', 'attended') and app.is_brand_member(b.brand_id)), '[]'::jsonb),
    'checklist', coalesce((
      select jsonb_agg(jsonb_build_object('item', label, 'done', done, 'mandatory', mandatory) order by label)
      from public.shoot_checklist_items where shoot_id = p_shoot), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- RLS and privileges
-- ---------------------------------------------------------------------------
alter table public.talents                  enable row level security;
alter table public.talent_private           enable row level security;
alter table public.talent_requirements      enable row level security;
alter table public.talent_bookings          enable row level security;
alter table public.talent_booking_overrides enable row level security;
alter table public.talent_booking_fees      enable row level security;
alter table public.talent_usage_rights      enable row level security;

create policy talents_read on public.talents
  for select to authenticated using (app.is_internal_staff());
create policy talent_private_read on public.talent_private
  for select to authenticated using (app.can_see_talent_private());
create policy talent_req_read on public.talent_requirements
  for select to authenticated using (app.can_see_talent_ops(brand_id, shoot_id));
create policy talent_bookings_read on public.talent_bookings
  for select to authenticated using (app.can_see_talent_ops(brand_id, shoot_id));
create policy talent_overrides_read on public.talent_booking_overrides
  for select to authenticated using (app.can_see_booking_id(booking_id) and app.can_see_talent_private());
create policy talent_fees_read on public.talent_booking_fees
  for select to authenticated using (app.can_see_talent_private() and app.is_brand_member(brand_id));
create policy talent_rights_read on public.talent_usage_rights
  for select to authenticated using (app.can_see_talent_private() and app.is_brand_member(brand_id));

revoke all on public.talents, public.talent_private, public.talent_requirements, public.talent_bookings,
  public.talent_booking_overrides, public.talent_booking_fees, public.talent_usage_rights from authenticated, anon;
grant select on public.talents, public.talent_private, public.talent_requirements, public.talent_bookings,
  public.talent_booking_overrides, public.talent_booking_fees, public.talent_usage_rights to authenticated;

revoke all on function public.save_talent(uuid, integer, jsonb) from public, anon;
revoke all on function public.search_talents(text, text, text, text, text, text, integer, integer) from public, anon;
revoke all on function public.create_talent_requirement(jsonb) from public, anon;
revoke all on function public.create_booking_hold(uuid, uuid) from public, anon;
revoke all on function public.booking_conflicts(uuid) from public, anon;
revoke all on function public.confirm_booking(uuid, integer, text) from public, anon;
revoke all on function public.replace_booking(uuid, integer, uuid, text) from public, anon;
revoke all on function public.set_booking_fees(uuid, jsonb) from public, anon;
revoke all on function public.record_usage_rights(uuid, uuid, jsonb) from public, anon;
revoke all on function public.creative_rights_gaps(uuid, date) from public, anon;
revoke all on function public.creative_rights_ok(uuid, date) from public, anon;
revoke all on function public.expiring_rights(integer) from public, anon;
revoke all on function public.call_sheet(uuid) from public, anon;
grant execute on function public.save_talent(uuid, integer, jsonb) to authenticated;
grant execute on function public.search_talents(text, text, text, text, text, text, integer, integer) to authenticated;
grant execute on function public.create_talent_requirement(jsonb) to authenticated;
grant execute on function public.create_booking_hold(uuid, uuid) to authenticated;
grant execute on function public.booking_conflicts(uuid) to authenticated;
grant execute on function public.confirm_booking(uuid, integer, text) to authenticated;
grant execute on function public.replace_booking(uuid, integer, uuid, text) to authenticated;
grant execute on function public.set_booking_fees(uuid, jsonb) to authenticated;
grant execute on function public.record_usage_rights(uuid, uuid, jsonb) to authenticated;
grant execute on function public.creative_rights_gaps(uuid, date) to authenticated;
grant execute on function public.creative_rights_ok(uuid, date) to authenticated;
grant execute on function public.expiring_rights(integer) to authenticated;
grant execute on function public.call_sheet(uuid) to authenticated;
