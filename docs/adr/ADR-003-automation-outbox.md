# ADR-003: Side effects through a transactional outbox

- **Status:** Proposed
- **Date:** 2026-12-19

## Context
Notifications, AI drafts, reminders and (later) client sends must never be lost or duplicated (§12 "Workflow failure", FR-55, NFR-08). The SRS proposes n8n or an equivalent.

## Decision
- Business functions write a `notification_outbox` row **in the same transaction** as the state change, with a unique `idempotency_key` (e.g. `requirement:<id>:v3`).
- A worker claims due rows with `FOR UPDATE SKIP LOCKED`, runs an idempotent handler, and marks the row `sent`, `failed` (retry with exponential backoff: 1, 2, 4, 8 min, capped at 1h) or `dead` after 5 attempts (alert ops).
- Runner choice: **start with Supabase Edge Functions + pg_cron** (one platform, fewer credentials); n8n remains an option for no-code flows once D4 is settled. The worker contract (`workers/src/outbox.ts`) is the same either way.
- External sends are gated by the `external_sends` feature flag (off by default).

## Consequences
- A committed state change is never rolled back by a failed side effect, and retries can't double-send.
- Requires a dead-letter view on the ops dashboard (Phase 7).
