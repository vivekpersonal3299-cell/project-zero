-- Run once on a Neon database BEFORE the migrations (as the project owner role).
-- Neon's Data API uses the roles `authenticated` and `anonymous`; the migrations also mention
-- `anon` (revokes only), so create it as an unused login-less role if it is missing.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end $$;
