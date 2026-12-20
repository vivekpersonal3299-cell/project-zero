-- PROJECT ZERØ · Phase 2a: brand reference data and monthly deliverable plans (FR-03, FR-04)
--
-- Brand assets hold guidelines, approved offers, logos, products and reference links, each with
-- effective dates. A name can have only ONE open-ended version; to change an offer, end-date the
-- old one and add the new one, so history stays and requirements point at the exact version used.
--
-- Monthly plans count unique creatives (never drafts). "Delivered" comes from creatives.delivered_at,
-- which is set once (Phase 6 record_delivery) and can never be changed afterwards.
-- Carry-over follows the `carryover_policy` setting (placeholder until decision D2 / gap G7).

alter table public.brands
  add column approval_route text not null default 'internal' check (approval_route in ('internal', 'client')),
  add column default_turnaround_days integer check (default_turnaround_days > 0);

-- ---------------------------------------------------------------------------
-- Brand assets
-- ---------------------------------------------------------------------------
create function app.brand_must_accept_new_records() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.brands b where b.id = new.brand_id and b.status = 'archived') then
    raise exception 'brand is archived and cannot receive new %', replace(tg_table_name, '_', ' ')
      using errcode = '23514';
  end if;
  return new;
end $$;

create table public.brand_assets (
  id              uuid primary key default gen_random_uuid(),
  brand_id        uuid not null references public.brands (id),
  kind            text not null check (kind in ('guideline', 'offer', 'logo', 'product', 'reference')),
  name            text not null check (btrim(name) <> ''),
  description     text,
  url             text check (url is null or url ~* '^https?://'),
  effective_from  date not null default (now() at time zone 'Asia/Kolkata')::date,
  effective_to    date,
  version         integer not null default 1,
  created_by      uuid default auth.uid() references public.profiles (user_id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint brand_assets_dates check (effective_to is null or effective_to >= effective_from)
);
create unique index brand_assets_one_current
  on public.brand_assets (brand_id, kind, lower(name)) where effective_to is null;
create index brand_assets_brand_idx on public.brand_assets (brand_id, kind);

create trigger brand_assets_open_brand before insert on public.brand_assets
  for each row execute function app.brand_must_accept_new_records();
create trigger brand_assets_bump_version before update on public.brand_assets
  for each row execute function app.bump_version();
create trigger audit_brand_assets after insert or update on public.brand_assets
  for each row execute function app.audit_row_change();

alter table public.brand_assets enable row level security;

create policy brand_assets_read on public.brand_assets
  for select to authenticated using (app.is_internal_staff() and app.is_brand_member(brand_id));
create policy brand_assets_insert on public.brand_assets
  for insert to authenticated
  with check (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]) and app.is_brand_member(brand_id));
create policy brand_assets_update on public.brand_assets
  for update to authenticated
  using (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]) and app.is_brand_member(brand_id))
  with check (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]) and app.is_brand_member(brand_id));

revoke update, delete on public.brand_assets from authenticated;
grant update (name, description, url, effective_to) on public.brand_assets to authenticated;

-- ---------------------------------------------------------------------------
-- Delivered once, never edited
-- ---------------------------------------------------------------------------
alter table public.creatives add column delivered_at timestamptz;

create function app.creatives_delivered_once() returns trigger
language plpgsql as $$
begin
  if old.delivered_at is not null and new.delivered_at is distinct from old.delivered_at then
    raise exception 'delivery of % is already recorded; record a correction incident instead', old.human_id
      using errcode = '23514';
  end if;
  return new;
end $$;

create trigger creatives_delivered_once before update of delivered_at on public.creatives
  for each row execute function app.creatives_delivered_once();

-- ---------------------------------------------------------------------------
-- Monthly deliverable plans
-- ---------------------------------------------------------------------------
create table public.deliverable_plans (
  id           uuid primary key default gen_random_uuid(),
  brand_id     uuid not null references public.brands (id),
  month        date not null check (month = date_trunc('month', month)::date),
  format       text not null check (format in ('video', 'static')),
  planned_qty  integer not null check (planned_qty >= 0),
  version      integer not null default 1,
  created_by   uuid default auth.uid() references public.profiles (user_id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (brand_id, month, format)
);

create trigger deliverable_plans_open_brand before insert on public.deliverable_plans
  for each row execute function app.brand_must_accept_new_records();
create trigger deliverable_plans_bump_version before update on public.deliverable_plans
  for each row execute function app.bump_version();
create trigger audit_deliverable_plans after insert or update on public.deliverable_plans
  for each row execute function app.audit_row_change();

alter table public.deliverable_plans enable row level security;

create policy deliverable_plans_read on public.deliverable_plans
  for select to authenticated using (app.is_internal_staff() and app.is_brand_member(brand_id));
create policy deliverable_plans_insert on public.deliverable_plans
  for insert to authenticated
  with check (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]) and app.is_brand_member(brand_id));
create policy deliverable_plans_update on public.deliverable_plans
  for update to authenticated
  using (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]) and app.is_brand_member(brand_id))
  with check (app.has_any_role(array['admin', 'ops_manager']::public.app_role[]) and app.is_brand_member(brand_id));

revoke update, delete on public.deliverable_plans from authenticated;
grant update (planned_qty) on public.deliverable_plans to authenticated;

-- ---------------------------------------------------------------------------
-- Progress for one brand and month, per format:
--   planned     = target set for the month
--   carried_in  = unfinished target from the previous month (when the carry-over policy says so)
--   approved    = non-cancelled creatives approved in the month (IST)
--   delivered   = unique creatives delivered in the month (IST)
--   remaining   = planned + carried_in - delivered, never below zero
-- Runs as the caller, so row-level security limits it to brands they can see.
-- ---------------------------------------------------------------------------
create function public.plan_progress(p_brand uuid, p_month date)
returns table (
  format       text,
  plan_month   date,
  planned      integer,
  carried_in   integer,
  target       integer,
  approved     integer,
  delivered    integer,
  remaining    integer
)
language sql stable
as $$
  with recursive params as (
    select date_trunc('month', p_month)::date as m_end,
           coalesce((select s.value ->> 'mode' from public.settings s
                      where s.scope = 'global' and s.setting_key = 'carryover_policy'), 'none') as mode
  ),
  base as (
    select dp.format, min(dp.month) as m_start
    from public.deliverable_plans dp, params p
    where dp.brand_id = p_brand and dp.month <= p.m_end
    group by dp.format
  ),
  months as (
    select b.format, g::date as m
    from base b, params p,
         generate_series(b.m_start::timestamp, p.m_end::timestamp, interval '1 month') g
  ),
  facts as (
    select mo.format, mo.m,
      coalesce((select sum(dp.planned_qty) from public.deliverable_plans dp
                 where dp.brand_id = p_brand and dp.format = mo.format and dp.month = mo.m), 0)::int as planned,
      (select count(*) from public.creatives c
         join public.requirements r on r.id = c.requirement_id
        where c.brand_id = p_brand and c.type = mo.format and c.status <> 'cancelled'
          and date_trunc('month', r.approved_at at time zone 'Asia/Kolkata')::date = mo.m)::int as approved,
      (select count(*) from public.creatives c
        where c.brand_id = p_brand and c.type = mo.format and c.delivered_at is not null
          and date_trunc('month', c.delivered_at at time zone 'Asia/Kolkata')::date = mo.m)::int as delivered
    from months mo
  ),
  chain as (
    select f.format, f.m, f.planned, 0 as carried_in, f.approved, f.delivered
    from facts f join base b on b.format = f.format and b.m_start = f.m
    union all
    select f.format, f.m, f.planned,
           case when (select mode from params) = 'carry_unfinished_to_next_month'
                then greatest(0, c.planned + c.carried_in - c.delivered) else 0 end,
           f.approved, f.delivered
    from chain c
    join facts f on f.format = c.format and f.m = (c.m + interval '1 month')::date
  )
  select ch.format, ch.m, ch.planned, ch.carried_in, ch.planned + ch.carried_in,
         ch.approved, ch.delivered, greatest(0, ch.planned + ch.carried_in - ch.delivered)
  from chain ch, params p
  where ch.m = p.m_end
  order by ch.format;
$$;

revoke all on function public.plan_progress(uuid, date) from public, anon;
grant execute on function public.plan_progress(uuid, date) to authenticated;
