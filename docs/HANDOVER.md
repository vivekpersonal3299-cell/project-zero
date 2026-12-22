# Handover: continuing PROJECT ZERØ

For the person taking this project over. Read this first, then `docs/02_DEVELOPMENT_PLAN.md`.

## What this is
An operations system for The Urban Media creative agency, built from `docs/srs/PROJECT_ZERO_SRS_v1.0` (requirements are FR-xx, tests are UAT-xx). Brief → ideation → shoot / edit / design → QC → client approval → delivery, with a management dashboard.

## Where things stand
| Phase | Scope | Branch |
|---|---|---|
| 0 | Repo skeleton | `chore/phase-0-skeleton` |
| 1 | Foundation: roles, tasks, transition engine | `feat/phase-1-foundation` |
| 2 | Brand assets, plans, requirements | `feat/phase-2-requirements` |
| 3 | Ideation, review, library | `feat/phase-3-ideation` |
| 4 | Talent, shoots, capture, expenses | `feat/phase-4-talent-production` |
| – | Port to Neon + Vercel | `feat/neon-vercel` |
| 5 | Editing / design, asset versions | `feat/phase-5-editing-design` |
| 6 | QC, client approval, delivery | `feat/phase-6-qc-delivery` |
| 7 | Tasks, dashboard, reassignment, reminders | `feat/phase-7-tasks-dashboard` |

Each branch builds on the previous one, so the latest branch holds everything. `docs/TRACEABILITY.md` maps every requirement to its tests and status.

**Next:** Phase 8 Client Value Tracker with AI-worded report (FR-51–54), Phase 9 hardening / UAT / pilot readiness, Phase 10 three-week pilot run by the team, Phase 11 P1 increment (FR-49, FR-44 and others).

## How it is built
- npm workspaces: `apps/web` (React 19, Vite, TypeScript, Tailwind v4, shadcn-style components in `components/ui`), `supabase/` (SQL migrations, seed, database tests), `workers/` (outbox and reminder runners).
- Business rules live in Postgres: row-level security everywhere, SECURITY DEFINER functions for actions, and one status-change engine `public.transition(entity, id, to, expected_version, reason)`. The web app is thin; do not move rules into it.
- Backend target is Neon (Auth + Data API) on Vercel (`docs/adr`, ADR-005). **This has never run against a real Neon project.** Tests use PGlite with a stub.

## Run and check
```
npm install
npm run typecheck
npm test            # web + worker tests
npm run test:db     # database tests (PGlite, no Docker needed), run from the repo root
npm run build
```
Current counts: 284 database, 61 web, 12 worker tests, all passing.
To look at screens without a backend, the sign-in page has a "Test users" panel (dev/demo mode only, `apps/web/src/lib/demo.ts`). It needs an API; the earlier local mock was a throwaway outside the repo.

## First things to do
1. Create the Neon project, set the Auth URL and Data API URL in the web environment, run migrations in order from `supabase/migrations`, then run the seed. Fix whatever ADR-005 assumptions turn out wrong.
2. Never commit `.env*` files or tokens (they are git-ignored). Do not reuse the demo passwords anywhere real.
3. Decide the open product questions D1–D8 in `docs/DECISIONS.md`. The build uses placeholders (QC checklists, working calendar, reminder timings, who approves for the client).
4. Build an in-app inbox: notifications are only queued in `notification_outbox`, nothing shows or sends them yet.
5. Invite emails are not sent; the client portal is not built (operations record client approval with evidence).

## Conventions and gotchas
- One branch per phase, created from the previous phase's commit. Commit messages explain the why.
- Test the rules, not only the happy path. We broke each rule on purpose (mutation check) and confirmed a test failed; do the same for new rules.
- plpgsql traps that hit us more than once: a boolean helper returning NULL makes `if not f(x)` pass (coalesce to false); `x not in (...)` with a NULL x is NULL so the check silently passes (use `x is null or x not in (...)`).
- A client user cannot read approval rows, so anything they may see goes through a SECURITY DEFINER helper.
- A guard that raises rolls back everything, so flows that must refuse and also record something need a wrapper function.
- Old global CSS sits in a lower layer so Tailwind variants can override it.
- Changing an existing task owner or due date needs a reason and goes through `reassign_task`.

## Known gaps
No real-backend verification, no in-app notifications, no sent emails, no client portal, shoot calendar shown as a list, QC checklists and calendars are placeholders, no SQL demo-user seed.
