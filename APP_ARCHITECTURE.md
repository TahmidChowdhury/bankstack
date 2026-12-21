# BankStack Architecture Notes

This file is the short, practical map of the app.
Use it as the first stop before exploring the full codebase.

## Golden Path

1. Run from root with `npm run dev`.
2. Frontend talks to backend at http://localhost:3000.
3. Backend reads and writes Postgres through Prisma.
4. Most planning quality depends on account metadata completeness.

## What Runs Where

- Backend app: `backend/src/main.ts`
- Backend modules: `backend/src/*`
- Frontend app routes: `frontend/src/app/app.routes.ts`
- Shared API typing on frontend: `frontend/src/app/services/api.service.ts`
- Appearance: semantic color tokens in `frontend/src/styles.scss`; `ThemeService` stores the browser's System/Light/Dark preference, and `index.html` applies it before Angular loads.

## Primary User Surfaces

- `/dashboard`: homeowner household review, per-account required funding before the next paycheck, bills, balances and monthly payment schedule
- `/previous-dashboard`: original operational dashboard and forecasts (original data)
- `/accounts`: account metadata quality control

## Secondary Surfaces

- `/transactions`: activity history (manual review only)
- `/debt-plan`: longer-range payoff simulation
- `/payoff-calculator`: strategy sandbox

## Recurring Monthly Obligations

- Household plans are immutable JSON versions in `HouseholdPlanVersion`; private handoffs are staged locally and require explicit activation. See `docs/HOMEOWNER_PLAN.md`.
- Original monthly recurring obligations are backend-first (`RecurringExpense` and cashflow computations), not dependent on frequent `/transactions` page use.
- The UI can de-emphasize manual transaction browsing while still preserving planning quality through recurring-expense data.

## Current Account Balance Rules

Credit accounts:

- `creditLimit` is the editable allowance.
- `currentBalance` is what is owed now.
- `availableBalance` is derived in UI save flow when `creditLimit` is present:
  - `availableBalance = creditLimit - currentBalance`
- Utilization uses limit first, then fallback estimate when needed.

Depository accounts:

- Difference between current and available is shown as pending/holds insight.

## Canonical Schema and Migrations

Reviewed financial-context transactions enter through `backend/src/financial-records/financial-records.transactions.ts` (lossless validation) and `financial-records.transactions.service.ts` (read-only preview and revision-protected approval). `FinancialSourceAccount` stores explicit identity links, `FinancialTransactionSource` preserves immutable evidence, and `Transaction.importedSourceId` links each approved native planner projection. Source namespaces remain separate from Plaid; imports never change household funding or imply complete coverage. See `docs/FINANCIAL_RECORDS_MIGRATION.md` for the additive migration and integration command.

- Runtime schema: `backend/prisma/schema.prisma`
- Migration history: `backend/prisma/migrations/`
- Keep root `prisma/schema.prisma` aligned if it is used by tooling/docs.

When schema changes:

1. Add migration.
2. Apply migration.
3. Run Prisma generate in backend.

## Why Accounts Sometimes "Fail To Load"

Most likely causes:

1. Backend is not running on port 3000.
2. Prisma client is stale after schema changes.
3. Frontend is up, backend is down.

Fast check:

- `curl http://localhost:3000/accounts`

If compile errors mention unknown Prisma fields, run:

- `cd backend && npx prisma generate`

## Keep It Simple Rules

- Prefer one blessed command per workflow.
- If a field is derived, render it read-only.
- Avoid introducing abstraction unless duplication appears repeatedly.
- Prioritize clarity in labels over adding controls.
- Add tests only around business rules that can regress.

## Simplification Initiative

See `docs/SIMPLIFICATION_INITIATIVE.md` for the current declutter plan that prioritizes:

- Accounts updates
- Dashboard calendar workflow
- Secondary treatment of advanced strategy tools

## Near-Term Risk Areas

- Two schema files can drift.
- Plaid enrichment for debt fields can be partial by institution.
- Incomplete account metadata weakens planning confidence.

## Minimal Weekly Hygiene

1. Confirm root `npm run dev` still starts both services.
2. Verify `/accounts` edits persist correctly.
3. Run one quick API check: `GET /accounts`.
4. Keep this file updated when behavior changes.

## Financial records rollout

See [the migration review](docs/FINANCIAL_RECORDS_MIGRATION.md). The financial-records and student-loan-group migrations were applied to local development on October 11, 2026 after verified backup and test deployment. Local account editing is enabled through `FINANCIAL_RECORDS_ENABLED=true`; other databases require separate review and deployment. Import previews cannot activate data. Legacy historical snapshots retain their original scope.

## Account-level funding checks

The read-only `/household/funding` endpoint reuses the household plan and account observation projection. Calculation is in `backend/src/household/household.funding.ts`; contracts/validation, service/controller, and the existing household component provide persistence and UI. Optional funding links, withdrawal dates, and checking buffers are stored in household JSON versions, with explicit review/confirmation. No additional table or migration is needed. See `docs/HOMEOWNER_PLAN.md` for freshness requirements and Phase 1 limitations. Legacy cashflow remains an aggregate strategy simulation, separate from this funding check.

## Cash allocation planner

`backend/src/household/household.planner.ts` calculates account-specific decimal timelines and gated debt allocations. `household.schedule.ts` supplies shared calendar/forecast dates. `household.payments.ts` projects append-only evidence; its service validates manual writes and serializes expected-revision checks. `debt/debt-ranking.ts` shares avalanche/snowball ordering with the existing monthly debt plan. The household module exposes read-only planner/history routes and a confirmed observation-write route.

`frontend/src/app/household/household-planner.component.*` provides the forecast, simulations and payment editor inside Dashboard. Household summary calendar labels use observed arrangements without treating enrollment or manual posted status as bank verification. Existing household draft activation stays separate.

See `docs/CASH_ALLOCATION_PLANNER.md` for migration, API and calculation rules. The default local ports remain 3000/4200; `PORT` and `FRONTEND_ORIGIN` support isolated QA. The test-only frontend server uses 4201 and response-time API URL substitution to reach a synthetic 3001 backend.
