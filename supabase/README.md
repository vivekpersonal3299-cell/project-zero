# Database

- `migrations/`: ordered SQL. Schema, RLS, transition engine. Applied in filename order.
- `seed/seed.sql`: reference data (departments, settings placeholders, feature flags).
- `functions/`: Edge Functions (Deno). `admin-invite` sends invites using the service role after checking that the caller is an admin.
- `tests/`: Vitest + **PGlite** (Postgres in WASM). Runs every migration on a fresh database per test file, with no Docker needed.

```powershell
npm run test:db
```

`tests/support/supabase-stub.sql` stands in for Supabase's `auth.uid()` and roles (`anon`, `authenticated`, `service_role`). It is only for tests and is never applied to a real project.

## Applying to a real Supabase project (once D4 is decided)
1. Install the Supabase CLI and run `supabase init` here. Keep the existing `migrations/` and `seed/` folders.
2. `supabase link --project-ref <ref>` and then `supabase db push`.
3. Deploy functions: `supabase functions deploy admin-invite`, and set `APP_ORIGIN` with `supabase secrets set`.
4. Run the seed: `psql "$DATABASE_URL" -f seed/seed.sql` (or set it as the CLI seed file).

## Rules for new migrations
- Every new table: `enable row level security` plus explicit policies, and a negative test.
- Status columns change only through `public.transition()`. Register the entity in `entity_registry` and its rules in `state_transitions`.
- No UPDATE/DELETE on history tables. Fix mistakes with new correcting events.

## User lifecycle (Phase 1)
Admin invites (Edge Function) → profile `invited` (auth trigger) → user sets password → `accept_invite()` → `active`.
`admin_set_user_status(user, 'deactivated', reason)` cuts access at once, because every access check needs an active profile. It also queues `auth.revoke_sessions`, which the worker turns into a Supabase Auth ban, so the person is signed out everywhere.

## Requirement flow (Phase 2)
`save_requirement()` (atomic draft save) → `transition(... 'submitted')` (checks owner, objective, brief, due date, quantity) → `approve_requirement()`.
If the offer or product is missing or expired, approval sends the requirement back to its requester with a query. Otherwise it expands the approved quantity into creatives, each with one ideation task, and notifies the owner and the ideation leads.
After approval, only `revise_requirement()` can change scope. It records who, why, before and after, and cancels only creatives whose work has not started.

## Ideation flow (Phase 3)
- `save_concept` creates or edits the draft; `transition('concept', …, 'submitted')` locks the version.
- `review_concept` records the decision (feedback required to reject) and, on approval, routes work through `route_approved_concept`.
- `revise_concept` starts version n+1 after a rejection or a send-back; `withdraw_concept_approval` cancels unstarted downstream work.
- `search_concepts` powers the library. A change to an offer asset sends approved and submitted concepts to `change_requested`.

## Shoot and talent flow (Phase 4)
- `create_shoot` plans a shoot and links approved shoot-route creatives (one live shoot per creative). `set_checklist_item` and `mark_shoot_ready` gate readiness; changing the plan of a Ready shoot sends it back to Planned.
- Talent: `create_talent_requirement` → `create_booking_hold` → `confirm_booking` (overlaps blocked unless operations override with a reason) → check in. Cancelling, a no-show or `replace_booking` reopens the requirement.
- `record_capture` logs takes and footage per creative; `complete_shoot` hands only creatives with usable takes and a footage link to editing (`release_edit_task`). `submit_late_footage` covers footage that arrives afterwards. An editing task cannot become Ready without a release.
- Expenses: `record_expense`, `approve_overspend`, `shoot_cost_summary`. `creative_rights_gaps` is ready for the Phase 6 delivery gate.
- Shoots span brands, so they use their own state checks; talent bookings use the transition engine.

