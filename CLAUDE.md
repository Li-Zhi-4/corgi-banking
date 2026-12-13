# CLAUDE.md — corgi-banking

## What this is

A 48-hour work trial for Corgi: a **business banking platform** with two roles, a business **owner** and an **ops** reviewer.

| External service | Role |
|---|---|
| **Increase sandbox** | The bank and the system of record for money |
| **Plaid sandbox** | Links the owner's external bank, which becomes the outbound ACH payee |

Key docs, in order of authority (highest first):

1. `docs/SPIKE.md`: real sandbox behaviour (once it exists).
2. `docs/PLAN.md`: the build plan. §D (data model, ledger, states, idempotency, reconciliation) is binding.
3. `DECISIONS.md`: the dated decision log. Append to it, never rewrite it.

Before starting a new build block (PLAN §F), say which block you're starting and confirm with me.

## Stack

| Area | Choice |
|---|---|
| Framework | Next.js 16 App Router, TypeScript, `src/` layout, import alias `@/*` |
| UI | Tailwind and shadcn/ui |
| Database access | Drizzle ORM with postgres.js |
| Database and auth | Supabase Postgres and Supabase Auth |
| Hosting | Vercel |
| Tests | Vitest against Docker Postgres (`docker compose up -d db`, port 54329) |
| Package manager | pnpm |

**Next.js 16:** the request-interception file is `src/proxy.ts` and it exports a `proxy` function. Do not create `middleware.ts`.

**Supabase keys:**

| Variable | Where it's used |
|---|---|
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser and SSR |
| `SUPABASE_SECRET_KEY` | Server only (admin, seeding) |

**Database connections:**

| Variable | Use | Notes |
|---|---|---|
| `DATABASE_URL` | App runtime | Supabase transaction pooler, port 6543. Must use `prepare: false` and a small pool. |
| `DIRECT_URL` | Migrations | Session pooler, port 5432 |
| `TEST_DATABASE_URL` | Tests | Docker Postgres |

**Webhook route:** use `export const runtime = 'nodejs'` and read the raw body with `await req.text()` before parsing.

## Money rules (non-negotiable)

1. **Integer cents everywhere.** Use `bigint` columns (Drizzle `{ mode: 'number' }`). Never use floats. Convert to dollars only for display, with `formatCents()`.
2. **The ledger is append-only.** Never `UPDATE` or `DELETE` rows in `journal_entries` or `ledger_lines`; DB triggers enforce this. To correct something, post a new journal linked through `corrects_journal_id`.
3. **All ledger writes go through `postJournal()`** in `src/lib/ledger/`.
   - It asserts that the lines sum to zero.
   - It requires an `idempotency_key`.
   - It inserts with `ON CONFLICT (idempotency_key) DO NOTHING`.
4. **Increase is the source of truth.** A webhook body is only IDs. To process an event, fetch the current object from Increase and converge our state to it. Never compute amounts from event content.
5. **One DB transaction per event:** the event row, the mirror upsert (locked with `FOR UPDATE`) and the journals together.
6. **Signs are from the customer's point of view:** + means more money for the customer. Every journal's lines sum to zero.
7. **Two timestamps.** `effective_at` is the Increase object's timestamp. `recorded_at` is `now()`.
8. **Balances are derived** with `SUM` over `ledger_lines`. Never store or cache them.
9. **Sandbox only.** The Increase client must refuse any base URL other than `https://sandbox.increase.com`.

## Engineering rules

- **Tests before UI** for the ledger, ingestion and reconciliation code. `pnpm test` must pass before any commit that touches `src/lib/{ledger,increase,recon}`.
- **Commits:** small, conventional messages. Pushing to `main` deploys to Vercel.
- **Roles:** every server action and route handler checks the role (`owner` or `ops`) on the server. Never trust the client for this.
- **Secrets:**
  - Never print, log or commit secrets. `.env.local` stays local.
  - In fixtures, mask account numbers to the last 4 digits and strip any tokens.
- **Dependencies:** add none beyond PLAN §C without saying why first.
- **When reality contradicts the plan:** if real API behaviour contradicts `docs/PLAN.md`, stop, explain it, and propose a diff. Add a DECISIONS.md entry once I agree.
- **UI:** follow the Corgi design: Corgi's orange accent on a Mercury-style shell (left sidebar that collapses to icons, 64px top bar, a right rail that widens into a 400px sheet that pushes content, dashed section dividers with diamond markers). Reuse the shared pieces in `src/components/owner/` (`Band`, `Sheet`/`SheetSlot`, `StatusPill`, `Timeline`, `FigureCard`) instead of one-off styling. Keep money labels clear (ledger, available, holds, pending incoming).
- **Sandbox controls:** anything that simulates the outside world lives in the "Sandbox controls" drawer and is labelled as simulated.

## Commands

`pnpm dev` · `pnpm dev:local` (next dev against local Docker `corgi_test`, with the stand-in owner) · `pnpm build` · `pnpm lint` · `pnpm typecheck` · `pnpm test` · `pnpm db:generate` · `pnpm db:migrate` · `pnpm db:migrate:test` · `pnpm spike`

## Layout

```
src/app/(owner)/app/...       owner UI
src/app/(ops)/ops/...         ops UI
src/app/api/webhooks/increase webhook endpoint
src/app/api/health            health check (also the Supabase keep-alive cron)
src/lib/ledger                postJournal, balances, category mapping, hold convergence
src/lib/increase              SDK client wrapper, webhook verification, ingestion
src/lib/plaid                 Plaid client
src/lib/recon                 reconciliation engine
src/lib/db                    drizzle client + schema
db/migrations                 drizzle-kit output
scripts/                      spike.ts, seed.ts, replay.ts
fixtures/increase/            real sandbox objects recorded by the spike (used by tests)
tests/                        vitest
docs/                         PLAN.md, SPIKE.md, evidence/
```