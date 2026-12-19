# ADR-001: Supabase Postgres as the backend, with business rules in the database

- **Status:** Proposed (Phase 0 spike passed; needs D4 sign-off on hosting/budget)
- **Date:** 2026-12-19

## Context
The SRS (§16) proposes Supabase or an equivalent, and needs strict server-side authorisation (FR-01, NFR-01), versioned approvals, transactional state changes (§12) and append-only history (§15). The UI may be built with a low-code tool (Lovable), so the UI cannot be trusted to enforce anything.

## Decision
- Use **Supabase**: Postgres, Auth, row-level security (RLS) and RPC functions.
- **Every state change goes through `public.transition()`**, a `SECURITY DEFINER` function driven by the `state_transitions` table. In one transaction it checks brand access, record version, role, reason and an optional guard function, then writes `audit_events` and a `notification_outbox` row.
- The browser gets **column-level UPDATE rights only on content fields**. `status`, `version` and approval stamps cannot be written directly.
- `audit_events` and `activities` are **append-only** (a trigger blocks UPDATE/DELETE, even for the owner).
- Admin and Ops manager see all brands; other roles need a `brand_memberships` row (pending D1).

## Evidence (spike)
`supabase/tests/requirements.test.ts` runs the migrations in PGlite (real Postgres compiled to WASM) and passes 18 tests: 10+5 → exactly 15 creatives, submission guard, stale-version rejection, role checks, required reasons, audit + outbox written, cross-brand read/write/transition denied, direct status writes denied, anonymous denied, audit history can't be changed. A deliberately broken check was caught by the tests.

## Consequences
- Business rules are testable without the UI, and stay identical whatever frontend is used.
- More SQL/plpgsql skill is needed on the team; migrations must be reviewed carefully.
- PGlite has no Supabase services (Auth, Storage, Realtime). A thin stub (`tests/support/supabase-stub.sql`) stands in for `auth.uid()` and the roles. Before Phase 1 ends, the same tests must also run against a real Supabase instance (local CLI or a staging project).
