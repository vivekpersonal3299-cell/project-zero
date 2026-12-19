-- PROJECT ZERØ · Generic state-transition engine (§12 "State transition safeguards")
-- Every status change goes through public.transition(), which in ONE transaction:
--   1. locks the row and checks brand access (without revealing other brands' records)
--   2. checks the record version to catch concurrent edits (stale → SQLSTATE 40001)
--   3. checks the from→to rule, the caller's role, a required reason and an optional guard function
--   4. updates status + version, writes an audit event, and queues an outbox message (idempotent key)
-- Entity tables must have: id uuid, brand_id uuid, status text, version int, updated_at timestamptz.

create table public.entity_registry (
  entity         text primary key,
  table_name     regclass not null unique,
  -- Optional finer visibility than brand membership: fn(p_id uuid) returns boolean.
  -- Callers who cannot see the record get "not found", never a version or rule error.
  visibility_fn  regproc
);

create table public.state_transitions (
  entity           text not null references public.entity_registry (entity),
  from_state       text not null,
  to_state         text not null,
  allowed_roles    public.app_role[] not null,
  requires_reason  boolean not null default false,
  guard_fn         regproc,   -- fn(p_id uuid) returns void; raise to block
  primary key (entity, from_state, to_state)
);

alter table public.entity_registry   enable row level security;
alter table public.state_transitions enable row level security;
create policy entity_registry_read on public.entity_registry
  for select to authenticated using (app.is_internal_staff());
create policy state_transitions_read on public.state_transitions
  for select to authenticated using (app.is_internal_staff());
revoke insert, update, delete on public.entity_registry, public.state_transitions from authenticated;

create function public.transition(
  p_entity            text,
  p_id                uuid,
  p_to                text,
  p_expected_version  integer,
  p_reason            text default null,
  p_correlation_id    uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor    uuid := auth.uid();
  v_corr     uuid := coalesce(p_correlation_id, gen_random_uuid());
  v_table    regclass;
  v_from     text;
  v_version  integer;
  v_brand    uuid;
  v_rule     public.state_transitions%rowtype;
  v_visfn    regproc;
  v_visible  boolean := true;
begin
  if v_actor is null or not app.is_active_user() then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  select table_name, visibility_fn into v_table, v_visfn
  from public.entity_registry where entity = p_entity;
  if v_table is null then
    raise exception 'unknown entity %', p_entity using errcode = '22023';
  end if;

  execute format('select status, version, brand_id from %s where id = $1 for update', v_table)
    into v_from, v_version, v_brand
    using p_id;

  if v_from is not null and v_visfn is not null then
    execute format('select %s($1)', v_visfn) into v_visible using p_id;
  end if;

  -- Same error for "missing" and "not yours" so other people's record IDs are not revealed.
  if v_from is null or not app.is_brand_member(v_brand) or not coalesce(v_visible, false) then
    raise exception '% % not found', p_entity, p_id using errcode = 'P0002';
  end if;

  if v_version <> p_expected_version then
    raise exception 'stale version: expected %, current %', p_expected_version, v_version
      using errcode = '40001', hint = 'Refresh the record and retry';
  end if;

  select * into v_rule
  from public.state_transitions
  where entity = p_entity and from_state = v_from and to_state = p_to;
  if not found then
    raise exception 'transition % → % is not allowed for %', v_from, p_to, p_entity
      using errcode = '22023';
  end if;

  if not app.has_any_role(v_rule.allowed_roles) then
    raise exception 'your role cannot move % from % to %', p_entity, v_from, p_to
      using errcode = '42501';
  end if;

  if v_rule.requires_reason and coalesce(btrim(p_reason), '') = '' then
    raise exception 'a reason is required for % → %', v_from, p_to using errcode = '22023';
  end if;

  if v_rule.guard_fn is not null then
    execute format('select %s($1)', v_rule.guard_fn) using p_id;
  end if;

  execute format(
    'update %s set status = $1, version = version + 1, updated_at = now() where id = $2',
    v_table
  ) using p_to, p_id;

  insert into public.audit_events
    (actor_id, action, entity_type, entity_id, before, after, reason, correlation_id)
  values
    (v_actor, 'transition', p_entity, p_id,
     jsonb_build_object('status', v_from, 'version', v_version),
     jsonb_build_object('status', p_to, 'version', v_version + 1),
     p_reason, v_corr);

  insert into public.notification_outbox (message_type, payload, idempotency_key)
  values (
    p_entity || '.transitioned',
    jsonb_build_object('entity', p_entity, 'id', p_id, 'brand_id', v_brand,
                       'from', v_from, 'to', p_to, 'version', v_version + 1,
                       'actor_id', v_actor, 'correlation_id', v_corr),
    format('%s:%s:v%s', p_entity, p_id, v_version + 1)
  )
  on conflict (idempotency_key) do nothing;

  return jsonb_build_object(
    'entity', p_entity, 'id', p_id, 'from', v_from, 'to', p_to,
    'version', v_version + 1, 'correlation_id', v_corr
  );
end $$;

revoke all on function public.transition(text, uuid, text, integer, text, uuid) from public, anon;
grant execute on function public.transition(text, uuid, text, integer, text, uuid) to authenticated;
