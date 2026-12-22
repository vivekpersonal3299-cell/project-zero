# PROJECT ZERØ

Creative-agency operations system for The Urban Media: brief → concept → talent/shoot → edit/design → QC → delivery → grounded daily client value report.

## Repository layout
| Path | What |
|---|---|
| `apps/web` | React + Vite + TypeScript web app (screens only, no business rules) |
| `supabase` | Postgres migrations, RLS, transition engine, seed, DB tests (PGlite) |
| `workers` | Outbox worker: notifications, reminders, report drafting (idempotent, retries) |
| `e2e` | Playwright UAT scripts (from Phase 1) |
| `docs` | SRS, analysis, dev plan, decisions, ADRs, baseline logging, traceability |

## Getting started
Requires Node 22+.

```powershell
npm install
npm run test:db       # migrations + RLS + transition engine tests
npm test              # all tests
npm run dev           # web app on http://localhost:5173
npm run check:secrets # no server keys in browser code
```

To connect a backend, copy `.env.example` to `apps/web/.env.local` and fill in the Neon Auth URL and Data API URL (see `supabase/README.md` and `docs/adr/ADR-005-neon-vercel.md`). Deploy the web app on Vercel with `vercel.json`.

## Docs
- [SRS v1.0](docs/srs/PROJECT_ZERO_SRS_v1.0.docx) · [plain text](docs/srs/PROJECT_ZERO_SRS_v1.0.txt)
- [Requirements analysis](docs/01_REQUIREMENTS_ANALYSIS.md) · [Development plan](docs/02_DEVELOPMENT_PLAN.md)
- [Decision log](docs/DECISIONS.md) · [ADRs](docs/adr) · [Traceability](docs/TRACEABILITY.md) · [Baseline logging](docs/baseline/README.md)

## Status (19 Dec 2026)
- **Phase 0:** skeleton, foundation schema and transition-engine spike done. Still waiting on decisions D1–D8, a real Neon project, and baseline time logging.
- **Phase 1 (Foundation):** user lifecycle (invite → accept → deactivate with session revocation), last-admin protection, generic audit, optimistic concurrency, task model with owner/reviewer/lead visibility, separation of duties, dependencies and blocked handling. Web shell: sign-in, set password, role-based navigation, My queue, Brands, Users & roles. **UAT-01 passes at database level.** Screens beyond the login page need a real backend to check.
- **Phase 2 (Brands, plans, requirements):** brand assets with effective dates, monthly plan progress (planned / carried in / approved / delivered / remaining), requirement intake with duplicate warnings and templates, approval gate that raises a query when offer or product is missing, approval expanding into creatives with a first ideation task each, scope changes with numbered history and notifications. New screens: Requirements (list, form, detail) and Brand page. **UAT-02 passes at database level.**
- **Phase 3 (Ideation):** one concept per creative with numbered versions that lock on submit, offer and source verification, review with required feedback (the author cannot approve), routing on approval to production, editing or design with exactly one task, withdrawal of approvals, offer changes that send concepts back, and a searchable concept library. New screens: Ideation, Concept and Library. **UAT-03 passes at database level.**
- **Phase 4 (Talent and shoots):** talent profiles with restricted contact, rate and agreement; shoots with crew, linked creatives, clash warnings and a readiness checklist with an ops-only override; talent requirements, holds, confirmation with overlap detection, replacement, fees and usage rights that block delivery; a call sheet that is always built from the live plan; capture and completion that hands only usable footage to editing; reshoots and late footage; expenses with variance and overspend approval. New screens: Shoots, Shoot detail and Talent. **UAT-04 and UAT-05 pass at database level.**
- **Phase 5 (Editing and design):** the brief shown with each editing or design task (concept, current offer, guidelines, source footage) with an incomplete brief blocking the work; draft and final submissions as permanent versions, each creating one QC task; required outputs with spec checks (format, size, dimensions, duration); revision requests that keep every earlier version; completeness and final handover. New screens: Work page, Output specs. **UAT-06 passes at database level.** QC outcomes and the rights gate arrive in Phase 6.
- **Phase 6 (QC, client approval, delivery):** per-format QC checklists with pass / fail / N/A on one exact version (required checks cannot be skipped); rejection with severity, category and feedback that reopens the creator's task; client approval recorded with evidence and invalidated by a later client change; delivery recorded once per creative with a unique key; post-delivery defects open a correction without touching the original delivery; the usage-rights gate now blocks final approval and delivery. New screens: QC queue, QC review, Delivery. **UAT-07 passes at database level.**
- **Phase 7 (tasks and dashboard):** one shared task list with filters (brand, department, owner, due dates, mine, overdue, blocked, open) used by both the Tasks screen (list and board) and the management Dashboard, so dashboard totals always equal the rows behind them; reassignment and date changes with a required reason, a permanent change log, audit and notices; a reminders and escalation runner that respects a working calendar. **UAT-08 passes at database level.** Changing an existing owner or due date now needs a reason, so direct edits are refused.
- **Look and test logins:** a dark Urban Media style with shadcn-style components (`apps/web/src/components/ui`, `cn`). The sign-in page has a Test users panel with one demo account per role, shown only when running locally or when `VITE_DEMO_MODE=true`; the production build contains no demo passwords. The demo accounts need a demo backend (they do not exist on a real Neon project until created).
