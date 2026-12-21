# Database

- `migrations/`: ordered SQL. Schema, RLS, transition engine. Applied in filename order.
- `seed/seed.sql`: reference data (departments, settings placeholders, feature flags).
- `neon/00_roles.sql`: role bootstrap for Neon, run before the migrations (see ADR-005).
- `tests/`: Vitest + **PGlite** (Postgres in WASM). Runs every migration on a fresh database per test file, with no Docker needed.

```powershell
npm run test:db
```

`tests/support/supabase-stub.sql` stands in for the Neon Data API's `auth.uid()` and roles (`anon`, `authenticated`). It is only for tests and is never applied to a real database.

## Applying to a real Neon project (ADR-005)
1. In the Neon console, create a project, enable **Neon Auth** (turn email verification on) and the **Data API** (expose the `public` schema).
2. Put the owner connection string in `DATABASE_URL` (server-only, never in the browser) and run `npm run db:migrate:neon`. It applies `neon/00_roles.sql`, each migration once (tracked in `public.schema_migrations`) and the seed. `-- --dry-run` lists the steps.
3. Sign up the first admin at `/sign-up`, verify the email, copy their user id from the Neon console and run `node scripts/bootstrap-admin.mjs <user-id> "Full Name"`.
4. Set `VITE_NEON_AUTH_URL` and `VITE_NEON_DATA_API_URL` in Vercel (Production and Preview) and in `apps/web/.env.local`.

## Rules for new migrations
- Every new table: `enable row level security` plus explicit policies, and a negative test.
- Status columns change only through `public.transition()`. Register the entity in `entity_registry` and its rules in `state_transitions`.
- No UPDATE/DELETE on history tables. Fix mistakes with new correcting events.

## User lifecycle (Phase 1)
`admin_invite_user()` stores an invitation for an email → the person signs up (Neon Auth) and verifies that email → `claim_invitation()` creates their profile as `active` with the invited roles, brands and department. A login with no matching invitation has no access.
`admin_set_user_status(user, 'deactivated', reason)` cuts access at once, because every access check needs an active profile. It also queues `auth.revoke_sessions`; the worker runs an optional session-revoke hook (Neon has no documented ban call, so the token simply expires within about 15 minutes).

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

