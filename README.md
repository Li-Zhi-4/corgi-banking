# Corgi Banking

## 1. Track

**Business banking platform.**

_Summary: to be written._

## 2. Live links

_App URL, demo video and evidence folder: to be added._

## 3. Demo credentials

_To be added._

## 4. Run the scenario yourself

_To be added._

## 5. Architecture

_To be added._

## 6. How money is modelled

_To be added._

## 7. Integrations: live vs simulated

_To be added._

## 8. Assumptions and simplifications

_To be added: a decisions document will accompany the final submission._

## 9. What I left out and why

_To be added._

## 10. How to run locally

_More to be added._

- Sign-in is Supabase Auth (email and password); the role (`owner` or `ops`) is in `profiles`.
- `pnpm seed --db=supabase` (or `--db=local` for `pnpm dev:local`) creates one owner and two ops users with the Supabase admin API. Their generated passwords go to `.env.seed.local`, which is git-ignored.

## 11. Known limitations

_More to be added._

- **Plaid access tokens are stored in plain text** in `external_accounts.plaid_access_token`. This is acceptable only because everything here is Plaid **sandbox**. A real deployment would encrypt them at rest (or keep them in a secrets store) and restrict who can read the column. They are never sent to the browser, logged or written to the audit log.
