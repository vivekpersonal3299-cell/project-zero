# ADR-005: Neon (Postgres + Neon Auth + Data API) and Vercel instead of Supabase

Status: accepted for the `feat/neon-vercel` branch (supersedes the Supabase parts of ADR-001, ADR-003).
Decided by: product owner ("use Vercel + Neon").

## Decision
- **Database:** Neon Postgres. All business rules stay in SQL (RLS, `SECURITY DEFINER` RPCs, the transition engine).
- **API:** Neon Data API (PostgREST-compatible `.from()` / `.rpc()`), reached with `@neon/neon-js/supabase`, which keeps the familiar auth calls.
- **Login:** Neon Auth (email + password, verification, reset).
- **Hosting:** the Vite web app on Vercel (`vercel.json`). No server code is needed on Vercel today.

## What changed from the Supabase version
| Area | Supabase | Neon |
|---|---|---|
| Users table | `auth.users` + trigger created a profile | none; `profiles.user_id` = token `sub`, no foreign key |
| Invites | Edge Function + Supabase invite e-mail | `admin_invite_user()` stores an invitation; the person signs up at `/sign-up`; `claim_invitation()` creates the profile when their **verified** email matches |
| Roles | `anon`, `authenticated`, `service_role` | `authenticated` (+ unused `anon`, created by `supabase/neon/00_roles.sql`) |
| Sign-out on deactivation | admin ban API | not documented by Neon. The database already blocks a deactivated user; the token expires in about 15 minutes. `workers/src/handlers/auth.ts` has an optional hook |
| Migrations | `supabase db push` | `npm run db:migrate:neon` (owner connection string) |

## Security properties kept
- A login without a profile has no access: every RLS helper needs an active profile.
- Only an exact, verified email can claim an invitation; invitations are one-time and revocable.
- Browser code holds only the two public URLs. `DATABASE_URL` is server-only and the secret scanner rejects it in browser code.

## Assumptions to verify on a real Neon project (not verifiable from here)
1. The Data API exposes token claims as `request.jwt.claims` (used by `app.jwt_email()`), including `email` and `email_verified`.
2. `SECURITY DEFINER` functions with `grant execute ... to authenticated` work through the Data API (the whole rule set depends on it).
3. Neon Auth's user id (`sub`) is a UUID so `auth.uid()` works, and email verification is switched on.
4. The Data API exposes the `public` schema and the functions the app calls.
If (1) is wrong, only `app.jwt_email()` needs changing.

## Consequences
- The 229 database tests run on a Neon-shaped stand-in (PGlite), not on Neon itself.
- Invitation e-mails are not sent by the system: the admin tells the person to sign up. An e-mail provider can be added later.
