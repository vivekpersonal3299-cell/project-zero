# PROJECT ZERØ — Development Plan (P0 pilot, then P1)

Based on: `01_REQUIREMENTS_ANALYSIS.md` and SRS v1.0
Planning unit: 1-week sprints. Estimates assume 2–3 developers plus part-time QA. The plan is **dated relative to kickoff (W0)** until the competition and pilot dates are confirmed.

---

## 1. Architecture (follows SRS §16, with clearer boundaries)

```
┌──────────────────────────────┐
│ Web app (React + TypeScript) │  role-based views, boards, calendar, forms
│ responsive, accessible       │  NO business rules here
└──────────────┬───────────────┘
               │ supabase-js (user JWT)
┌──────────────▼──────────────────────────────────────────┐
│ Supabase                                                │
│  • Postgres: schema, constraints, RLS on every table    │
│  • RPC functions: transition(), submit_asset(),         │
│    decide_review(), approve_requirement(), ...          │
│    (one transaction: check state + role + version,      │
│     write audit event + activity + outbox row)          │
│  • Auth: invite, reset, deactivate, revoke sessions     │
│  • Storage or Drive links for assets                    │
└──────────────┬──────────────────────────────────────────┘
               │ notification_outbox / automation_runs
┌──────────────▼──────────────┐     ┌─────────────────────┐
│ Automation worker            │────▶│ LLM (approved model)│
│ (n8n, or Edge Functions +    │     │ structured JSON,    │
│  pg_cron) — idempotent,      │     │ no tools, no sends  │
│  retries, dead-letter queue  │     └─────────────────────┘
└─────────────────────────────┘
```

**Key design rules**
1. **Every state change goes through a database function.** The UI cannot write `status` directly (column privileges plus RLS).
2. **Outbox pattern:** side effects (notifications, AI drafts, sends) are written as outbox rows in the same transaction and run asynchronously with an idempotency key.
3. **Events never change:** `audit_events` and `activities` are insert-only. Mistakes are fixed with new correcting events.
4. **Versions never change:** `concept_versions` and `asset_versions` can't be updated after they are submitted. Approvals point to a `version_id`.
5. **Feature flags** in `settings` control every P1 or external integration.
6. **Lovable (or another builder) is allowed only for screens.** All rules live in SQL so they can be tested independently.

---

## 2. Proposed repository layout

```
project-zero/
├─ docs/                     SRS, analysis, plan, ADRs, decision log
├─ supabase/
│  ├─ migrations/            ordered SQL: schema, RLS, functions, triggers
│  ├─ seed/                  roles, departments, QC checklists, output specs, demo brands
│  └─ tests/                 pgTAP tests: RLS, transitions, invariants
├─ apps/web/                 React + Vite + TS, TanStack Query, shadcn/ui
├─ workers/                  outbox consumer, reminders, daily report drafter
├─ e2e/                      Playwright tests mapped to UAT-01..10
└─ .github/workflows/        lint, type-check, db tests, e2e on PR
```

---

## 3. Phase plan

### Phase 0 — Baseline, decisions, technical spike (W0–W1)
| Work | Output |
|---|---|
| Get answers to decisions D1–D7 (see analysis §8); record defaults wherever an answer is still pending | `docs/DECISIONS.md` |
| Pick 1–2 pilot brands and the pilot team; **start logging baseline time** (coordination, reporting, QC effort) | Baseline sheet (needed for the success metric) |
| Spike: Supabase RLS + RPC transition prototype; Drive link metadata; LLM structured output; n8n vs Edge Functions | ADR-001…004 |
| Map the real process with each department lead; check the required fields | Updated field list |
| CI skeleton, environments (dev / staging / pilot), secrets handling | Working pipeline |

**Exit gate:** product owner signs off scope, ADRs accepted, baseline logging running.

### Phase 1 — Foundation (W2–W3) · FR-01, 02, 45 (core), NFR-01, 04
- Schema core: users, roles, departments, memberships, brands, settings, audit_events, activities, notification_outbox, automation_runs.
- Auth flows: invite, reset password, change role, deactivate, revoke sessions. Past ownership is kept.
- RLS policy library: `is_brand_member()`, `has_role()`, `in_department()`; restricted-column views for talent and cost data.
- **Generic transition engine:** a `state_transitions` table (entity, from, to, allowed roles, guard function) plus `transition(entity, id, to, expected_version, reason, evidence)`.
- App shell: login, navigation by role, admin screens for users and roles.
- Tests: cross-brand and cross-role negative tests (pgTAP + API), checks that no secrets reach the browser.

**Exit:** UAT-01 passes.

### Phase 2 — Brands, plans, requirements (W4) · FR-03, 04, 05, 06, 08
- Brand CRUD with active/paused/archived status; brand assets with effective dates.
- Monthly deliverable plans (planned / approved / delivered / carried-over).
- Requirement form with validation, templates and duplicate warning.
- `approve_requirement()` → expands the quantity into creatives and first tasks (idempotent).
- Scope change with reason, versioned history and notifications.

**Exit:** UAT-02 passes (10+5 → exactly 15; archived brand blocks new tasks).

### Phase 3 — Ideation (W5) · FR-09, 10, 11, 12
- Concept versions (hook, script, storyboard, static brief), offer/source verification flag.
- Submit, approve, reject (feedback required) and revise; the approved version is locked.
- Routing on approval: shoot / edit / design (exactly one downstream task).
- Concept library search, filtered by brand.
- Offer changes invalidate approvals ("change requested").

**Exit:** UAT-03 passes.

### Phase 4 — Talent and shoot (W6–W7) · FR-15–18, 21–26
- Talent profiles (restricted fields), requirements, bookings, overlap detection, override with reason.
- Fees and usage rights with expiry flags; missing rights block delivery.
- Shoots: link several creatives, conflict calendar, configurable checklist that gates Ready, call sheet (regenerated when the plan changes).
- Completion per creative (partial completion), footage links, reshoot as a linked item.
- Expenses approved vs actual, overspend escalation.
- Edit-task release gate (footage + approved brief).

**Exit:** UAT-04 and UAT-05 pass (8 of 10 captured → only 8 handed over).

### Phase 5 — Editing, design, asset versions (W8) · FR-28–31, 34–37
- Personal queue (blocked if the brief is incomplete).
- `submit_asset()`: new version that can't be changed afterwards (filename, format, size, dimensions, link, uploader) → automatically creates a QC task for that version.
- Output spec catalogue (aspect ratios, banner sizes, durations); final handover checks completeness.
- Design route never enters shoot stages.

**Exit:** UAT-06 passes.

### Phase 6 — QC, client approval, delivery (W9) · FR-40–43
- QC checklist templates by format; pass / fail / N/A per item; approval blocked if any required item failed or was left blank.
- Reject with severity, category and feedback → creator's task reopens.
- Client approval: recorded by ops with evidence (or portal, if D7 says so); a client change invalidates the final approval.
- `record_delivery()` with a unique delivery key → monthly count goes up exactly once; post-delivery defect → correction incident.

**Exit:** UAT-07 passes.

### Phase 7 — Tasks and management dashboard (W10) · FR-45–48
- List, board and personal queue; filters by brand, department and due date.
- Dashboard: workload, blocked items, overdue items, pending approvals, shoot calendar, monthly progress. **Totals built from the same SQL views as the task lists**, so they always match.
- Reassign and change dates with reason, notification and audit entry.
- Reminder and escalation worker (calendar-aware, no duplicates).

**Exit:** UAT-08 passes.

### Phase 8 — Client Value Tracker (W11–W12) · FR-51–54
- Activity events written by every gate function (concept approved, talent confirmed, shoot completed, submitted, QC passed, delivered).
- Daily cutoff job → builds a factual snapshot per brand (completed / in progress / pending approval) → `report_drafts`.
- **AI wording layer:** input = snapshot of activity IDs only; output = JSON `{sentences:[{text, activity_ids[]}]}` → server checks that each sentence cites valid activity IDs for that brand, and that counts and nouns match the snapshot; if the AI fails, a template-based draft is used instead.
- "No verified activity" status plus a review alert.
- Edit, preview, approve or reject, then export/copy (the V1 sending method). Any edit after approval needs approval again.
- Filter that strips private data (staff names, costs, internal QC notes).

**Exit:** UAT-09 passes (except the send-retry part, which is P1; tested here as a simulated outbox item).

### Phase 9 — Hardening, UAT, pilot readiness (W13–W14) · NFR-02, 03, 07, 08 (+ 05, 06 measured)
- Prompt-injection test set; outage tests (AI or worker down → no lost work, no duplicate sends).
- Mobile viewport and keyboard checks; error messages.
- Load test at 25 concurrent users; rehearse a backup restore.
- Full UAT-01…10 run with pilot users; release-gate review with management.

**Exit (P0 release gate):** all P0 tests pass, no critical security or data-integrity defects, management has signed off sample reports and permissions.

### Phase 10 — Pilot and competition (W15–W17)
- Run real work for the pilot brands; collect timing logs; compare with the baseline:
  `Time saved % = (baseline − pilot) / baseline × 100` (report raw numbers and sample size).
- Fix defects weekly; save anonymised screenshots and activity history for the demo.

### Phase 11 — P1 increment (after pilot)
FR-07 (meeting-note intake), 13/39 (AI copy and hooks), 14/38 (batches), 19 (talent recommendation), 20/55/56 (approved external sends + consent), 27 (shoot grouping), 32/49 (allocation and workload recommendations), 33 (AI pre-QC checks), 44 (QC ageing alerts), 50 (EOD summaries), NFR-05/06/09 targets.

---

## 4. Timeline summary

| Weeks | Phase | UAT gate |
|---|---|---|
| W0–W1 | Baseline, decisions, spike | — |
| W2–W3 | Foundation | UAT-01 |
| W4 | Brands and requirements | UAT-02 |
| W5 | Ideation | UAT-03 |
| W6–W7 | Talent and shoot | UAT-04, 05 |
| W8 | Editing and design | UAT-06 |
| W9 | QC and delivery | UAT-07 |
| W10 | Tasks and dashboard | UAT-08 |
| W11–W12 | Client Value Tracker | UAT-09 |
| W13–W14 | Hardening and UAT | UAT-10 + release gate |
| W15–W17 | Pilot and competition | Success metrics |

**If the competition deadline is fixed and earlier,** the smallest end-to-end demo path is: Phases 1 → 2 → 3 → **5 → 6** (design route only, no shoot) → 8, with talent and shoot (Phase 4) added afterwards. That shows brief → concept → design → QC → delivery → grounded client report in about 8 weeks.

---

## 5. Testing strategy

| Layer | Tool | Covers |
|---|---|---|
| Database | pgTAP | RLS policies (brand isolation, restricted columns), every transition guard, invariants (15-creative expansion, count-once, stale approvals) |
| API / RPC | Vitest + supabase-js with real JWTs for each role | Negative tests: direct API calls across brands and roles |
| AI | Saved fixture set + injection corpus | Grounding check, no made-up counts, injection can't change output scope |
| E2E | Playwright (desktop + mobile viewport) | UAT-01…10 scripts |
| Non-functional | k6 load test; restore rehearsal | NFR-05, 06 |

The traceability matrix (FR → test IDs) is kept in `docs/TRACEABILITY.md`, and the CI build fails if a P0 FR has no test.

---

## 6. Definition of done (per feature)
- Server-side guard and RLS in place, with negative tests.
- Audit event and activity event written; outbox used for side effects.
- Linked UAT step passes in staging.
- No restricted fields in responses for unauthorised roles.
- Docs and seed data updated.

---

## 7. Immediate next steps
1. Product owner reviews `01_REQUIREMENTS_ANALYSIS.md` §7–8 and answers D1–D7.
2. Confirm the competition and pilot dates. Choose the full plan or the compressed demo path.
3. Set up the repository skeleton plus Supabase project (dev), then start Phase 0 spikes.
4. Start baseline time-logging with the pilot team now.
