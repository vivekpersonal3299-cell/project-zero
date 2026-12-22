# PROJECT ZERØ: full context and handover

One document with the whole story so far (how the project got here, what was decided, how it is built, how it was tested) plus everything the next person needs to continue. A shorter checklist version is in `docs/HANDOVER.md`.

Repository: https://github.com/vivekpersonal3299-cell/project-zero (public). Default branch: `feat/phase-7-tasks-dashboard`.

---

## 1. What the project is
An operations system for **The Urban Media**, a creative agency, built from `PROJECT_ZERO_SRS_v1.0` (requirements are FR-xx and NFR-xx, acceptance tests are UAT-xx). It follows one piece of work end to end:

brief (requirement) → ideation → shoot / edit / design → QC → client approval → delivery, with a management dashboard, a client value report (planned) and an audit trail throughout.

Working method: the SRS was analysed (`docs/01_REQUIREMENTS_ANALYSIS.md`), turned into a phased plan (`docs/02_DEVELOPMENT_PLAN.md`), and built one phase at a time. Every requirement maps to its tests in `docs/TRACEABILITY.md`.

## 2. Timeline of what was done
| Step | What | Commit / branch |
|---|---|---|
| Analysis and plan | Requirements analysis and development plan written from the SRS | docs |
| Phase 0 | Repo skeleton (npm workspaces, CI, secret check, ADRs) | `chore/phase-0-skeleton` |
| Phase 1 | Foundation: users and roles, brands, tasks, status-change engine, audit | `feat/phase-1-foundation` |
| Phase 2 | Brand assets, monthly plans, requirement intake, approval gate, scope changes | `feat/phase-2-requirements` |
| Phase 3 | Ideation: concepts, review, routing, library | `feat/phase-3-ideation` |
| Phase 4 | Talent and usage rights, shoots, capture, expenses, release to edit | `feat/phase-4-talent-production` |
| Port | Backend moved from Supabase to Neon (Auth + Data API) with Vercel hosting (ADR-005) | `feat/neon-vercel` |
| Phase 5 | Editing and design, asset versions, output specs, revisions, new UI (Tailwind, shadcn-style, dark Urban Media theme), test-users panel on sign-in | `feat/phase-5-editing-design` |
| Phase 6 | QC checklists, rejection, client approval with evidence, delivery counted once, correction incidents, rights gate | `feat/phase-6-qc-delivery` |
| Phase 7 | Task list and board, management dashboard, reassignment with reason, reminders and escalation | `feat/phase-7-tasks-dashboard` |
| Publishing | Public GitHub repo created, all nine branches pushed, handover docs added | this repo |

Each branch was created from the previous phase's commit, so the latest branch contains everything. Nothing has been merged to a `main` branch.

## 3. Current state
- Typecheck, production build and all tests pass: **284 database, 61 web, 12 worker**.
- Phases 0 to 7 are built. UAT-07 (QC to delivery) and UAT-08 (tasks and dashboard) pass at database level.
- **Nothing has run against a real Neon project.** Screens were checked in a browser only against a throwaway local mock API kept outside the repo. ADR-005's assumptions about Neon Auth and the Data API are unverified.
- Remaining plan: Phase 8 Client Value Tracker with AI-worded report (FR-51 to 54); Phase 9 hardening, UAT, pilot readiness; Phase 10 three-week pilot run by the team; Phase 11 P1 increment (for example FR-44 QC ageing alerts, FR-49 workload plan versus actual).

## 4. Architecture
- **Monorepo (npm workspaces):**
  - `apps/web`: React 19, Vite, TypeScript, react-router, Tailwind v4 (theme and utilities only, no preflight), cva / clsx / tailwind-merge components in `components/ui`. Older page CSS lives in a lower `@layer legacy` so Tailwind variants override it.
  - `supabase/`: SQL migrations (in order), seed, and database tests.
  - `workers/`: outbox processing and the reminder runner.
- **Business rules live in Postgres**, not the web app:
  - Row-level security on everything.
  - SECURITY DEFINER functions for actions.
  - One status-change engine, `public.transition(entity, id, to, expected_version, reason)`, driven by the `state_transitions` table, with optional guard functions and `entity_registry.visibility_fn` so people who cannot see a record get "not found".
  - Optimistic concurrency through a `version` column.
  - Audit events on every change; immutable tables for reviews, approvals and change logs.
- **Notifications:** actions write rows to `notification_outbox` (idempotency key per message). Worker handlers exist only for auth messages. Nothing shows or sends the others yet.
- **Backend target:** Neon (Auth + Data API) hosted with Vercel, per ADR-005.
- **Roles:** admin, ops_manager, dept_lead, ideation, talent_manager, producer, editor, designer, qc_reviewer, client.

### Main database objects by phase
- Phase 1: `tasks`, `task_dependencies`, `state_transitions`, `audit_events`, `settings`, `notification_outbox`.
- Phase 5: `asset_versions`, `output_specs`, `revision_requests`, `submit_asset()`.
- Phase 6: `qc_checklist_templates` / `items`, `qc_reviews`, `qc_review_results`, `client_approvals`, `client_approval_invalidations`, `deliveries`, `correction_incidents`; functions `claim_qc_task`, `qc_queue`, `qc_context`, `submit_qc_review`, `record_client_approval`, `record_delivery`, `report_delivery_defect`, `record_correction_delivery`, `delivery_summary`.
- Phase 7: `task_changes` (permanent change log), view `task_facts`, `task_list(filters)`, `dashboard(filters)`, `reassign_task()`, `task_history()`, `run_task_reminders()` (not callable by app users).

### Web screens
Sign-in (with demo Test users panel), My queue, Tasks (list and board), Task detail with reassign, Dashboard, Requirements, Ideation, Library, QC queue and review, Delivery, Shoots, Talent, Brands, Output specs, Users and roles.

## 5. Key rules and decisions (summary)
Full list and the pending product questions are in `docs/DECISIONS.md` (D1 to D8 are still open; the build uses placeholders).
- A task cannot be approved by its own owner (separation of duties).
- "Blocked" always carries a reason, an owner and a target date.
- Rights gate: final QC approval and delivery are blocked when talent or asset usage rights are missing or expired.
- QC: one review per asset version, immutable; required checks cannot be skipped; N/A on a required check needs a note; the author cannot review their own work; only the newest version can be reviewed.
- Client approval is recorded by operations with an evidence link (no client portal yet, decision D7). It is invalidated by a later client change request. It is required by default and can be waived per creative with a reason.
- Delivery: one counted delivery per creative; a repeated key is a no-op; corrections after a defect never add to the count.
- Reassignment or date change: lead or operations only, to an active member of the brand, always with a reason; the old owner stays in the change log and audit trail. Direct edits of an existing owner or due date are refused.
- Reminders: 24 hours before the due day ends, escalation 4 hours after, to department lead and operations, once per task per due date, skipping non-working days (placeholder calendar Monday to Saturday).
- Dashboard totals and the Tasks list use the same view and function, so they reconcile by construction.

## 6. How it was tested
- Database tests run all migrations in **PGlite** (no Docker, Supabase CLI or psql on the original machine) with a stub that fakes the auth user and roles.
- **Mutation checks:** for each phase's rules, a rule was deliberately broken, a test was confirmed to fail, and the file was restored and compared byte for byte. Survivors led to new tests (for example "someone who can merely see the review task cannot decide it"). Phase 6: 23 of 23 caught; Phase 7: 15 of 15.
- Some defence-in-depth checks are never reached by the happy path; reach them by forcing the inconsistent state in a test.
- Run database tests from the repo root.

## 7. Gotchas learned (read before writing SQL)
- A plpgsql boolean helper that returns NULL makes `if not f(x)` pass. Coalesce to false.
- `x not in (...)` with a NULL `x` is NULL, so validation silently passes. Use `x is null or x not in (...)`.
- `coalesce(t.owner_id = auth.uid(), false)` for a "mine" flag.
- `text[] || 'literal'` tries to parse the literal as an array; use `array_append()`.
- A guard that raises rolls back everything, including any row you meant to keep. Flows that must refuse and also record need a wrapper function plus the same check as a raising guard.
- A SQL function body is checked at create time, so a helper reading a table must be defined after that table in the migration.
- A client cannot read approval rows, so anything they may see goes through a SECURITY DEFINER helper.
- Large shell heredocs fail on Windows; write big files with an editor tool.

## 8. Run, test, build
```
npm install
npm run typecheck
npm test
npm run test:db
npm run build
```
Demo logins (dev or demo mode only) are listed on the sign-in page and defined in `apps/web/src/lib/demo.ts`. They are demo passwords and must never be reused for anything real. The production build was checked and contains none of them unless demo mode is switched on.

## 9. Security and hygiene
- `.env*` files and `*.local` are git-ignored. A `.env.local` with a Vercel token exists only on the original machine and was never committed. `scripts/check-no-secrets.mjs` is part of the checks.
- The repository is public. Before pushing, tracked files and all commit authors were scanned: no tokens, authors are a GitHub noreply address.
- `apps/web/.env.development.local` on the original machine points the dev app at a local mock. Delete it before using a real backend.
- GitHub login on that machine has the `workflow` permission, needed to push `.github/workflows/ci.yml`.

## 10. What the next person should do first
1. Give the new person access: add them as a collaborator on the repository, or they create their own empty repo and the project is pushed there.
2. Create the Neon project. Put the Auth URL and Data API URL in the web environment. Run the migrations in order from `supabase/migrations`, then the seed. Fix whatever ADR-005 assumptions fail.
3. Decide the open product questions (D1 to D8 in `docs/DECISIONS.md`): QC checklist contents, working calendar and reminder timings, who approves for the client, roles.
4. Build an in-app inbox so queued notifications are visible, and wire the reminder runner (`workers/src/reminders.ts`, every 15 minutes) to a real scheduler.
5. Build Phase 8 (Client Value Tracker with AI-worded report), then harden and run UAT (Phase 9) before the pilot.
6. Conventions: one branch per phase from the previous phase's commit, descriptive commit messages, mutation-check every new rule.

## 11. Known gaps
- No verification against a real Neon project.
- Notifications queued only; invite emails not sent.
- No client portal; no SQL demo-user seed (demo users only exist as sign-ups or in the throwaway mock).
- Shoot calendar is a list, not a calendar grid; workload plan versus actual (FR-49) and QC ageing alerts (FR-44) not built.
- QC checklists, working calendar and reminder timings are placeholders.
- A throwaway local mock API (outside the repo) was used for screen checks; it is not part of the project.

## 12. Where to look
| Need | File |
|---|---|
| Requirements and acceptance tests | `docs/srs/`, `docs/01_REQUIREMENTS_ANALYSIS.md` |
| Plan and phases | `docs/02_DEVELOPMENT_PLAN.md` |
| Requirement to test map | `docs/TRACEABILITY.md` |
| Decisions and placeholders | `docs/DECISIONS.md`, `docs/adr/` |
| Short handover checklist | `docs/HANDOVER.md` |
| Migrations and tests | `supabase/migrations/`, `supabase/tests/` |
