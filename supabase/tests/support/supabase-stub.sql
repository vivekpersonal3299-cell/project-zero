-- Minimal stand-in for the parts of Neon (Data API + Neon Auth) the migrations rely on, so they can
-- be tested in PGlite (Postgres in WASM) without a Neon project. NOT applied to a real database.
-- Keep the role section identical to neon/00_roles.sql.
create role anon nologin;
create role authenticated nologin;

create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;

grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables    to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
