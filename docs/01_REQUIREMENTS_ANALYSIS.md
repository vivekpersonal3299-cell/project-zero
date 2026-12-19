# PROJECT ZERØ — Requirements Analysis

Source: `docs/srs/PROJECT_ZERO_SRS_v1.0.docx` (v1.0 draft, 18 Dec 2026, Team Alpha for The Urban Media)
Analysis date: 19 Dec 2026

---

## 1. What the system is

An internal **operations system for a creative agency** that tracks every piece of creative work from client brief to delivery, then turns the verified work into a **daily, client-facing "value update"**.

**Main flow:**
Brand brief → Approved concept → Talent and shoot (videos only) → Editing or design → QC → Client approval (optional) → Delivery → Verified activity → Approved client report

**Core principle:** one requirement, one accountable owner at each stage, one verified source of truth. AI drafts things; people approve them.

**Out of scope:** Meta Ads / Marketing API, accounting, payroll, biometric attendance, contract generation, ecommerce, native mobile app, automatic external messaging (until approved), autonomous AI decisions.

---

## 2. Requirement inventory

| Group | IDs | P0 | P1 |
|---|---|---|---|
| Access control | FR-01–02 | 2 | 0 |
| Brands & intake | FR-03–08 | 5 | 1 (FR-07) |
| Ideation & scripts | FR-09–14 | 4 | 2 (FR-13, 14) |
| Talent | FR-15–20 | 4 | 2 (FR-19, 20) |
| Shoot & production | FR-21–27 | 6 | 1 (FR-27) |
| Video editing | FR-28–33 | 4 | 2 (FR-32, 33) |
| Graphic design | FR-34–39 | 4 | 2 (FR-38, 39) |
| QC & delivery | FR-40–44 | 4 | 1 (FR-44) |
| Tasks & dashboard | FR-45–50 | 4 | 2 (FR-49, 50) |
| Client value reports | FR-51–56 | 4 | 2 (FR-55, 56) |
| **Functional total** | **56** | **41** | **15** |
| Non-functional | NFR-01–09 | 6 (01–04, 07, 08) | 3 (05, 06, 09) |
| UAT scenarios | UAT-01–10 | — | — |

**P0** = pilot / competition scope. **P1** = the next increment.
Every P1 item is either an AI assist, a recommendation, a batch feature, or external messaging. So the P0 core is a **deterministic workflow engine plus one AI feature (FR-53: report wording)**.

---

## 3. Roles (9)

MD/Admin, Operations manager, Department lead, Ideation/scriptwriter, Talent manager, Shoot producer/crew, Editor/designer, QC reviewer, Client (optional).

Key access rules:
- Authorisation is checked **on the server for every record and action**. Hiding things in the UI is not enough.
- Access is limited by **brand membership** and **department**.
- **Separation of duties:** creators cannot approve their own work, and editors/designers cannot QC-approve or deliver their own creative.
- **Restricted fields:** talent contact details, rates and agreements; costs; internal QC notes. These must be missing from API responses for unauthorised users, not just hidden on screen.
- Clients only see their own approved, shareable assets.

---

## 4. Core domain: state machines

The system is mostly a set of state machines that hand work to each other. Each transition must, in one database transaction: check the current state, role, required inputs and dependent approvals; check the record version (to catch concurrent edits); and write an audit event (actor, from-state, to-state, time, reason, correlation ID).

| Entity | States |
|---|---|
| Requirement | Draft → Submitted → Approved → In production → Fulfilled → Closed (+ Revision requested, On hold, Cancelled) |
| Creative | Planned → Ideation → Approved concept → Talent/Shoot or Editing/Design → QC → Client approval? → Delivered → Archived (+ Blocked, Revision, Cancelled) |
| Task | Not started → Ready → In progress → Submitted → Approved/Completed (+ Blocked, Revision requested, Cancelled) |
| Shoot | Draft → Scheduled → Ready → In progress → Completed / Partially completed → Closed (+ Reschedule, Cancelled) |
| Talent booking | Shortlisted → Hold → Confirmed → Attended → Completed (+ Cancelled / No-show) |
| QC review | Pending → In review → Passed / Rejected (invalidated when the asset version changes) |
| Report | Draft → Review pending → Approved → Queued → Sent / Failed (+ Rejected / Superseded) |

**Automation triggers (§12):** requirement approved → create creatives and tasks; concept approved → route to shoot, edit or design; shoot completed → one edit task per usable creative; draft submitted → QC task for that exact version; QC rejected → reopen the creator's task; QC approved → client approval or delivery task; delivery → count once; deadlines → reminder, then escalation; daily cutoff → draft reports; failures → retry, dead-letter queue, alert.

---

## 5. Hard invariants (these drive the tests and must be enforced in the database)

1. **Counting:** monthly delivered count goes up once per unique approved deliverable. Drafts, revisions, reshoots and repeat delivery attempts do not count (FR-04, FR-43, unique delivery key).
2. **Expansion:** approving 10 videos + 5 statics creates exactly 15 creatives with the right first stages. Retries must not create duplicates (idempotency key).
3. **Approvals are tied to a version:** every approval points to an asset or concept version that cannot be changed. Changing an approved brief, offer or asset marks downstream approvals as stale.
4. **Routing:** static designs never enter talent or shoot stages. One approval creates exactly one downstream task.
5. **Handover gates:** no Ready-to-edit task without usable footage and an approved brief. A shoot can't be Ready while its checklist is incomplete (unless an authorised override is recorded). A creative can't be delivered if required outputs, sizes or usage rights are missing.
6. **Append-only history:** operational events and audit records are never edited. Mistakes are fixed with new correcting events.
7. **Grounded reports:** every claim in a client report links to verified activity event IDs. If nothing happened, the report says "no verified activity". It never invents work. Example: 15 captured concepts must not be called 15 delivered videos.
8. **Human gates:** external messages, budget exceptions, bookings and final creative approval always need a person. AI cannot change approvals.
9. **Brand isolation:** no data from one brand appears in another brand's report, search or AI context, even when brands share a shoot.

---

## 6. Data model summary (§14–15)

About 30 tables. Core: `users, roles, departments*, memberships, brands, brand_assets, deliverable_plans, requirements, creatives, concept_versions, tasks, task_dependencies, talents, talent_bookings, shoots, shoot_creatives, expense_records, asset_versions, approvals, qc_reviews, qc_checklist_templates*, deliveries, activities`.
Support: `client_contacts, report_drafts, report_activity_links, notification_outbox, audit_events, automation_runs, capacity_calendar, settings`.
(* = needed but not listed explicitly in the SRS.)

Conventions: UUID primary keys plus unique human-readable IDs, soft archive, row-level security, money stored as decimal plus currency, times stored in UTC and shown in IST.

---

## 7. Gaps, ambiguities and inconsistencies found

| # | Issue | Where | Impact / suggestion |
|---|---|---|---|
| G1 | **There is no `departments`, `output_specs` or `qc_checklist_templates` table**, but FR-01, FR-36 and FR-40 depend on them | §14 | Add them to the schema |
| G2 | **The creative lifecycle has no "Ready for delivery" state**, but FR-31 uses it | §13 vs FR-31 | Add the state, or define it as "QC passed + all outputs approved" |
| G3 | **Client approval is P0 (FR-42), but the client role is "optional"** | §2 vs FR-42 | Decide: client portal in P0, or ops records client approval with evidence (recommended for the pilot) |
| G4 | **P0 needs notifications (FR-08, 30, 41, 48), but external messaging is deferred** | §1, FR-55 | P0 = in-app notifications (plus internal email if approved); WhatsApp/client sends = P1 |
| G5 | **The only P0 AI feature (FR-53) depends on Decision D4 (model choice), which is still pending** | §19 | Build a template-based fallback that needs no AI, so P0 isn't blocked |
| G6 | **The complexity scale is undefined** ("weighted by complexity", "estimated complexity") | FR-10, 32, §7 | Define it, e.g. S/M/L/XL with point weights in `settings` |
| G7 | **Carryover policy is undefined** for monthly plans | FR-04 | Needed before dashboard totals can be checked against task data |
| G8 | **Brands have a `timezone` field, but the SRS says all times are IST** | §1, §3 | Store it now; IST is the only one used in V1 |
| G9 | **Google Drive links can't guarantee unchangeable versions or checksums** | §14, §16 | Record link + file ID + revision ID + metadata; treat checksum as optional |
| G10 | **Shoots can include several brands, but brand isolation is required** | §14 | Shoot calendar shows only permitted brand details; shared shoot = explicit linking |
| G11 | **Who approves which expenses ("within authority") depends on spend limits not yet set** | §2, D3 | Make it configurable in `settings`, with a placeholder threshold for the pilot |
| G12 | **Before/after measurement needs a baseline captured before go-live** | §19 | Start time-logging the baseline in Sprint 0, not after the build |
| G13 | **"Lovable or equivalent" UI builder** | §16 | Fine for screens, but all business rules must live in the database or server functions, never in generated UI code |
| G14 | **The contents table lists page numbers that don't match the actual document** | Contents | Cosmetic; fix before sign-off |

---

## 8. Decisions needed before build (from §19, plus the gaps above)

| ID | Decision | Owner | Blocks |
|---|---|---|---|
| D1 | Teams, roles, headcount, approval hierarchy, client approval rules | Ops | RBAC seed data, FR-42 |
| D2 | Deliverable definitions, working calendar, cutoff time, escalation SLA, revision policy, **carryover**, **complexity scale** | Ops | FR-04, 47, reminders |
| D3 | Talent rates, spend limits, rights evidence, access rules | Mgmt | FR-15–18, 25 |
| D4 | File storage, **AI model**, tool budget, hosting, retention, backups | Tech + Mgmt | Architecture, FR-53 |
| D5 | Communication channel, consent, recipient mapping | Ops | FR-55–56 (P1) |
| D6 | Pilot brands (1–2) and pilot team | Mgmt | Sprint 0 baseline |
| D7 | Client portal in P0? (G3) | Mgmt | FR-42 scope |

---

## 9. Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Business rules end up in the UI (low-code builder), so RLS and gates can be bypassed | High | Critical | All transitions through `transition()` database functions; automated negative tests through the API |
| AI report invents work | Medium | High (client trust) | Structured output that references activity IDs; check every claim against `report_activity_links`; human approval |
| Prompt injection via brand references or briefs | Medium | High | Treat retrieved text as untrusted; AI has no tools or send rights; output schema validation |
| Duplicate side effects (counts, sends, tasks) | Medium | High | Idempotency keys, outbox pattern, unique constraints |
| Decisions D1–D4 stall the build | High | Medium | Configurable settings with placeholder defaults; mark assumptions clearly |
| Pilot users keep reporting twice (old process + new system) | Medium | Medium | EOD summaries generated from system activity; drop the old reports for pilot brands |
| Scope creep into P1 AI features | Medium | Medium | Feature flags; P1 only after the P0 release gate |
