# Decision log

Status values: **Pending** (no answer yet) · **Default** (we are building on a placeholder; can change) · **Decided**.
Placeholder values live in `supabase/seed/seed.sql` (`settings` table), so changing a default needs no code change.

| ID | Decision | Owner | Status | Working default used in the build | Blocks |
|---|---|---|---|---|---|
| D1 | Teams, roles, headcount, approval hierarchy, client approval rules | Operations | Pending | 10 roles from SRS §2. Admin + Ops manager see all brands; everyone else by brand membership. Only Admin/Ops approve requirements. | RBAC seed, FR-42 |
| D2 | Deliverable definitions, working calendar, report cutoff, escalation SLA, revision policy, carryover, complexity scale | Operations | Pending | Mon–Sat 10:00–19:00 IST; cutoff 18:30; remind 24h before due, escalate 4h after; complexity S1/M2/L3/XL5; unfinished work carries to next month | FR-04, FR-47, reminders |
| D3 | Talent rates, spend limits, rights evidence, access rules | Management | Pending | Rates/contacts visible only to Admin, Ops, Talent manager | FR-15–18, FR-25 |
| D4 | File storage, AI model, tool budget, hosting, retention, backups | Tech + Management | Pending | Supabase (Postgres/Auth/RLS) — see ADR-001; Drive links for assets — ADR-002; AI wording off by default with a template fallback — ADR-004 | Architecture, FR-53 |
| D5 | Communication channel, client consent, recipient mapping | Operations | Pending | No external sends; copy/export only (`external_sends=false`) | FR-55–56 (P1) |
| D6 | Pilot brands (1–2) and pilot team | Management | Pending | — | Baseline logging |
| D7 | Client portal in P0, or ops records client approval with evidence? | Management | Pending | Ops records client approval with evidence (`client_portal=false`) | FR-42 scope |
| D8 | Competition and pilot dates; full plan vs compressed 8-week demo path | Product owner | Pending | Full plan (W0–W17) | Sprint planning |

## Placeholders added in Phase 2 (change when D2 / D1 are answered)
| Rule | Placeholder used | Where |
|---|---|---|
| Carry-over (gap G7) | Unfinished target carries into the next month (`carryover_policy`) | `plan_progress()` reads the setting |
| Approved month | Month of `approved_at`, India time | `plan_progress()` |
| Delivered month | Month of `delivered_at`, India time; counted once per creative | `plan_progress()` |
| First task of each creative | One ideation task, no owner, due on the requirement's due date | `expand_requirement_creatives()` |
| Who approves requirements and scope changes | Admin and Operations manager only | `state_transitions`, `approve_requirement()`, `revise_requirement()` |
| Offer validity | An offer whose end date has passed counts as missing | `requirement_approval_gaps()` |
| Mandatory at submission | Brand, title, objective, brief, due date, a quantity, an active owner | `guard_requirement_submit()` |

## Placeholders added in Phase 3 (change when D1 / D2 are answered)
| Rule | Placeholder used | Where |
|---|---|---|
| Who writes concepts | Admin, Ops manager, ideation role, Dept lead in IDEATION | `app.can_write_concepts()` |
| Who reviews concepts | Admin, Ops manager, Dept lead in IDEATION; never the author | `app.is_concept_reviewer()`, `guard_concept_approve()` |
| One concept per creative | Versions are numbered and frozen once submitted | `concept_versions_check()` |
| Where approved work goes | Shoot to PROD, existing footage to EDIT, static to DESIGN; one task | `route_approved_concept()` |
| What counts as an offer change | New name, description or URL, or a shortened or newly set end date. Extending the end date is not a change | `brand_assets_offer_changed()` |
| Who sees a concept | Approved: all brand staff. Other states: writers, ops, admin and owners of tasks on that creative | `app.can_see_concept()` |
| Library date | Approval date for approved concepts, otherwise the date started (India time) | `search_concepts()` |

## Change history
| Date | Change | By |
|---|---|---|
| 2026-12-19 | Log created with defaults for Phase 0 | Dev team |
| 2026-12-20 | Phase 2 placeholders listed above | Dev team |
| 2026-12-20 | Phase 3 placeholders listed above | Dev team |
