# Traceability: requirement → test

Updated as each phase lands. DB tests live in `supabase/tests/`, worker tests in `workers/src/`, web tests in `apps/web/src/`.

| Requirement | Test(s) | Status |
|---|---|---|
| FR-01 least privilege / brand isolation | `requirements.test.ts` › UAT-01 block; `tasks.test.ts` › "who can see a task" (owner / reviewer / dept lead only; cross-department and cross-brand denied); invisible task gives "not found" even with the right version | ✅ (DB) |
| FR-02 invite, role change, deactivate, revoke sessions, keep history | `users.test.ts` (invite → accept, invited has no access, deactivation with reason + audit + revoke queued, admin-only, no self-deactivation, last admin protected, no direct status writes, no profile deletion); `tasks.test.ts` › deactivated owner's tasks remain; `workers/src/handlers/auth.test.ts` (ban / unban, retries on outage); `functions/admin-invite/validate.test.ts` | ✅ (DB + worker). Invite e-mail itself needs a real Supabase project |
| FR-03 brands, assets with effective dates, archived brand blocks new work | `intake.test.ts` › FR-03 (read/write rights, one open version per name, date and link checks, archived brand: no assets, plans, requirements or tasks, history readable); `requirements.test.ts`, `tasks.test.ts` | ✅ (DB) · Brand page built |
| FR-04 monthly plan: planned / approved / delivered / carried over | `intake.test.ts` › FR-04 (progress numbers across two months, cancelled not counted, delivery counted once and date immutable, other brands get nothing, plan write rights) | ✅ (DB). Delivered comes from `creatives.delivered_at`; Phase 6 sets it |
| FR-05 validation, duplicate warning, templates, accountable owner | `intake.test.ts` › FR-05 (atomic save, stale version, role and brand limits, each missing field blocks submission, owner must be active, same-brand offer and products, duplicate warnings, templates); `requirements.test.ts`; `apps/web` `requirements.test.ts` (form checks) | ✅ |
| §3 exception: missing offer/product blocks approval and raises a query | `intake.test.ts` › §3 exception (query for the requester, sent back, resolved on resubmission, plain transition can't bypass, expired offer, only operations approve) | ✅ |
| FR-06 expansion into creatives + first tasks | `requirements.test.ts` › 10 + 5 → 15 in ideation, 15 tasks; `intake.test.ts` › FR-06 (unique IDs, one unowned ideation task each, idempotent, owner and ideation lead notified once, visibility) | ✅ |
| FR-08 scope change: reason, history, notification | `intake.test.ts` › FR-08 (deadline change with before/after, open task dates move, owners notified, numbered history that can't be edited, quantity up/down rules, started or delivered work can't be cancelled, reason/real change/valid date/version/ops-only) | ✅ (DB) · Detail page built. Notifications are queued, not yet shown to users |
| FR-09 concept library: search and filter | `ideation.test.ts` › FR-09 (brand, text, angle, product, format, approved, tag, date filters; literal matching; approved headline; only visible concepts returned) | ✅ (DB) · Library page built |
| FR-10 concept drafting, versions, offer and source check | `ideation.test.ts` › FR-10 (numbered versions, submitted versions locked, static forces design route, same-brand offer in effect, source verified before submit, defaults from requirement) | ✅ (DB) · Concept page built |
| FR-11 concept review: approve or reject with feedback | `ideation.test.ts` › FR-11 (review record required, author cannot approve, feedback required to reject, revision after reject, plain transition cannot bypass) | ✅ (DB) · Review panel built |
| FR-12 routing on approval | `ideation.test.ts` › FR-12 + withdrawal (shoot to PROD, existing footage to EDIT, static to DESIGN, exactly one task, ideation tasks closed, withdrawal cancels unstarted work and reopens) | ✅ (DB) |
| UAT-03 concept approval routes work and offer changes invalidate approvals | `ideation.test.ts` › offer changes (approved and submitted concepts sent back, extending an end date is not a change, safety-net test) | ✅ (DB) · Notifications queued, not yet shown to users |
| FR-45 task fields, links, dependencies, history | `tasks.test.ts` (lifecycle, separation of duties, dependencies + cycle check, blocked details, reassignment audit) | ✅ core |
| FR-46 personal queue / filters | `apps/web` QueuePage (RLS-scoped); `access.test.ts` (nav + next steps) | Partial: board and filters in Phase 7 |
| FR-48 reassignment with notification + audit | `tasks.test.ts` › reassignment | Partial: required reason + date revision in Phase 7 |
| §12 transition safeguards | `requirements.test.ts`, `tasks.test.ts` | ✅ |
| §13 "Blocked" needs reason, owner, target | `tasks.test.ts` › Blocked | ✅ |
| §15 append-only events | `requirements.test.ts` › audit immutable | ✅ |
| §12 workflow failure / retry | `workers/src/outbox.test.ts` | ✅ |
| NFR-01 no secrets in browser | `scripts/check-no-secrets.mjs` (CI) | ✅ |
| NFR-07 responsive / keyboard | Login, brand page checked at 375 px (tables stack with column labels); focus styles; labelled controls | Partial: full check in Phase 9 |
| FR-07, FR-13–44, FR-47, FR-49–56, NFR-02–06, 08, 09 | — | Not started |
