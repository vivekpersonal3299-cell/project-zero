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

## Placeholders added in Phase 4 (change when D1 / D3 are answered)
| Rule | Placeholder used | Where |
|---|---|---|
| Who runs a shoot | Admin, Ops, the shoot's producer or creator, and the production lead. Another producer can see a shoot but not change it | `app.can_run_shoots()`, `app.can_edit_shoot()` |
| Readiness checklist | Eight items (setting `shoot_checklist`); all mandatory except props | `app.checklist_template()` |
| Ready override | Operations or admin only, with a reason that is recorded | `mark_shoot_ready()` |
| Who manages talent | Admin, Ops, talent manager. Producers can raise needs and place holds, not confirm | `app.can_manage_talent()`, `app.can_plan_talent()` |
| Who sees contact, rate and agreement | Same as who manages talent | `talent_private` policy |
| Booking override | An overlapping confirmation needs operations or admin and a reason | `confirm_booking()` |
| Fees above the requirement budget | Need operations or admin | `set_booking_fees()` |
| Rights warning window | 30 days (setting `rights_expiry_warning_days`) | `expiring_rights()` |
| Expense tolerance | 10 % over the approved amount; beyond that with no explanation it escalates to admin | setting `expense_policy` |
| Overspend approval limit | Ops up to ₹50,000 over; above that only admin | setting `expense_policy` |
| Who sets approved amounts | Operations and admin only. Producers record actuals, receipts and explanations | `record_expense()` |
| Who sees costs | Admin, Ops and the shoot's producer. Crew and other brands never | `app.can_see_costs()` |
| Edit hand-over | Only creatives with usable takes and a footage link, and an approved brief; the rest stay open | `release_edit_task()`, `complete_shoot()` |
| Asset formats accepted | mp4, mov, png, jpg, gif (setting `asset_formats`) | `submit_asset()` |
| Default outputs | Video: 9:16 reel; static: 1:1 (setting `default_outputs`). Leads can change per creative | `ensure_default_outputs()` |
| Output spec catalogue | 11 placeholder sizes (9:16, 4:5, 1:1, 16:9 video; 1:1, 4:5, 9:16 static; four banners) | `output_specs`, Output specs page |
| Duration tolerance | ±1 second against the spec | `submit_asset()` |
| Who requests revisions | Department lead, ops and admin only; reviewers cannot | `request_revision()` |
| QC checklists | One per format (video, static) with the four SRS groups; optional items may fail; a required item can be N/A only with a written reason | `qc_checklist_templates`, `submit_qc_review()` |
| Who reviews | An assigned QC reviewer (takes an open review) or the QC lead / operations; never the author | `claim_qc_task()`, `submit_qc_review()` |
| Client approval (D7 / G3) | Recorded by operations with an evidence link; no client portal in P0. Default is "required", operations can waive per creative with a reason | `record_client_approval()`, `set_client_approval_required()` |
| What counts as delivered | One delivery per creative (first delivery); corrections never count again | `record_delivery()`, unique index `one_primary_delivery` |
| Post-delivery defects | Reported by operations or the QC lead; any severity opens a correction | `report_delivery_defect()`, `record_correction_delivery()` |
| Working calendar for reminders | Monday to Saturday are working days, no holidays set; reminders wait out other days (D2) | `settings` key `work_calendar`, `run_task_reminders()` |
| Escalation timing | Reminder 24 h before the due day ends; escalation 4 h after it, to the department lead and operations (existing `escalation_sla`) | `run_task_reminders()` |
| Who can reassign | The department lead or operations / admin, to an active member of the same brand, always with a reason | `reassign_task()` |
| Dashboard scope | Staff only; every number comes from the same filtered task list; defaults to a 14-day shoot window | `dashboard()`, `task_list()` |

## Change history
| Date | Change | By |
|---|---|---|
| 2026-12-19 | Log created with defaults for Phase 0 | Dev team |
| 2026-12-20 | Phase 2 placeholders listed above | Dev team |
| 2026-12-20 | Phase 3 placeholders listed above | Dev team |
| 2026-12-22 | Phase 4 placeholders listed above | Dev team |
| 2026-12-23 | Phase 5 placeholders listed above | Dev team |
| 2026-12-24 | Phase 6 placeholders listed above | Dev team |
| 2026-12-25 | Phase 7 placeholders listed above | Dev team |
