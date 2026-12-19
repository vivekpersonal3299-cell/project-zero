# Traceability: requirement → test

Updated as each phase lands. DB tests live in `supabase/tests/`, worker tests in `workers/src/`, web tests in `apps/web/src/`.

| Requirement | Test(s) | Status |
|---|---|---|
| FR-01 least privilege / brand isolation | `requirements.test.ts` › UAT-01 block; `tasks.test.ts` › "who can see a task" (owner / reviewer / dept lead only; cross-department and cross-brand denied); invisible task gives "not found" even with the right version | ✅ (DB) |
| FR-02 invite, role change, deactivate, revoke sessions, keep history | `users.test.ts` (invite → accept, invited has no access, deactivation with reason + audit + revoke queued, admin-only, no self-deactivation, last admin protected, no direct status writes, no profile deletion); `tasks.test.ts` › deactivated owner's tasks remain; `workers/src/handlers/auth.test.ts` (ban / unban, retries on outage); `functions/admin-invite/validate.test.ts` | ✅ (DB + worker). Invite e-mail itself needs a real Supabase project |
| FR-03 archived brand blocks new work | `requirements.test.ts`, `tasks.test.ts` (`tasks_check_links`) | ✅ |
| FR-05 submission validation | `requirements.test.ts` › missing due date / quantity | ✅ |
| FR-06 expansion into creatives | `requirements.test.ts` › 10 + 5 → 15 | ✅ (initial tasks in Phase 2) |
| FR-45 task fields, links, dependencies, history | `tasks.test.ts` (lifecycle, separation of duties, dependencies + cycle check, blocked details, reassignment audit) | ✅ core |
| FR-46 personal queue / filters | `apps/web` QueuePage (RLS-scoped); `access.test.ts` (nav + next steps) | Partial: board and filters in Phase 7 |
| FR-48 reassignment with notification + audit | `tasks.test.ts` › reassignment | Partial: required reason + date revision in Phase 7 |
| §12 transition safeguards | `requirements.test.ts`, `tasks.test.ts` | ✅ |
| §13 "Blocked" needs reason, owner, target | `tasks.test.ts` › Blocked | ✅ |
| §15 append-only events | `requirements.test.ts` › audit immutable | ✅ |
| §12 workflow failure / retry | `workers/src/outbox.test.ts` | ✅ |
| NFR-01 no secrets in browser | `scripts/check-no-secrets.mjs` (CI) | ✅ |
| NFR-07 responsive / keyboard | Login checked at 375 px; focus styles; labelled controls | Partial: full check in Phase 9 |
| FR-04, FR-07–44, FR-47, FR-49–56, NFR-02–06, 08, 09 | — | Not started |
