# Database

- `migrations/`: ordered SQL. Schema, RLS, transition engine. Applied in filename order.
- `seed/seed.sql`: reference data (departments, settings placeholders, feature flags).
- `tests/`: Vitest + **PGlite** (Postgres in WASM). Runs every migration on a fresh database per test file, with no Docker needed.

```powershell
npm run test:db
```

`tests/support/supabase-stub.sql` stands in for Supabase's `auth.uid()` and roles (`anon`, `authenticated`, `service_role`). It is only for tests and is never applied to a real project.

## Applying to a real Supabase project (once D4 is decided)
1. Install the Supabase CLI and run `supabase init` here. Keep the existing `migrations/` and `seed/` folders.
2. `supabase link --project-ref <ref>` and then `supabase db push`.
3. Run the seed: `psql "$DATABASE_URL" -f seed/seed.sql` (or set it as the CLI seed file).

## Rules for new migrations
- Every new table: `enable row level security` plus explicit policies, and a negative test.
- Status columns change only through `public.transition()`. Register the entity in `entity_registry` and its rules in `state_transitions`.
- No UPDATE/DELETE on history tables. Fix mistakes with new correcting events.
