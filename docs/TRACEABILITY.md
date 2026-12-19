# Traceability: requirement → test

Updated as each phase lands. CI should fail if a P0 requirement has no test (to be automated in Phase 1).

| Requirement | Test(s) | Status |
|---|---|---|
| FR-01 least privilege / brand isolation | `supabase/tests/requirements.test.ts` › UAT-01 block (cross-brand read, write, transition; direct status write; anon) | Spike ✅ |
| FR-02 deactivated user | › "deactivated users cannot transition" | Partial (sign-in/session revocation in Phase 1) |
| FR-03 archived brand blocks new work | › "archived brand cannot receive new requirements" | Spike ✅ |
| FR-05 submission validation | › "missing due date / missing quantity blocks submission" | Spike ✅ |
| FR-06 expansion into creatives | › "approving 10 videos + 5 statics creates exactly 15 creatives" | Spike ✅ (initial tasks in Phase 2) |
| §12 transition safeguards | › stale version, role, undefined transition, reason, audit + outbox | Spike ✅ |
| §15 append-only events | › "audit events cannot be edited or deleted" | Spike ✅ |
| §12 workflow failure / retry | `workers/src/outbox.test.ts` | Spike ✅ |
| FR-04, FR-07–FR-56, NFR-02–09 | — | Not started |
