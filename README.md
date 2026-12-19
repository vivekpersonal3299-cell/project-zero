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
```

To connect a backend, copy `.env.example` to `apps/web/.env.local` and fill in the Supabase URL and anon key.

## Docs
- [SRS v1.0](docs/srs/PROJECT_ZERO_SRS_v1.0.docx) · [plain text](docs/srs/PROJECT_ZERO_SRS_v1.0.txt)
- [Requirements analysis](docs/01_REQUIREMENTS_ANALYSIS.md) · [Development plan](docs/02_DEVELOPMENT_PLAN.md)
- [Decision log](docs/DECISIONS.md) · [ADRs](docs/adr) · [Traceability](docs/TRACEABILITY.md) · [Baseline logging](docs/baseline/README.md)

## Status (19 Dec 2026)
**Phase 0 in progress.** Repo skeleton, foundation schema and transition-engine spike are in place and tested. Waiting on decisions D1–D8.
