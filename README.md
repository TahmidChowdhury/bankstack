# BankStack

BankStack is a personal finance workspace centered on a practical weekly loop:

1. Review and confirm the household handoff on Dashboard.
2. Update household payment facts and review the monthly schedule.
3. Use advanced tools only when needed.

## Current UX Direction

Primary surfaces:

- Dashboard
- Accounts

BankStack opens in **Dark** mode by default. Use **Theme** in the navigation to choose **System**, **Light**, or **Dark**. The choice is saved in this browser; System follows your device's appearance.

Secondary surfaces (reachable from Dashboard "Advanced Tools"):

- Transactions
- Payoff Calculator
- Debt Plan

## Stack

- Backend: NestJS + Prisma + PostgreSQL
- Frontend: Angular
- Bank connectivity: Plaid (optional, sandbox/development)

## Quick Start

### 1. Install dependencies

```bash
cd backend && npm install
cd ../frontend && npm install
cd ..
```

### 2. Configure environment

Create a root `.env` and set at least:

```env
DATABASE_URL=postgresql://postgres:password@localhost:5432/bankstack
PLAID_CLIENT_ID=...
PLAID_SECRET=...
PLAID_ENV=sandbox
```

### 3. Run migrations

```bash
cd backend
npx prisma migrate deploy
npx prisma generate
```

### 4. Start the app

```bash
npm run dev
```

This starts:

- Backend: http://localhost:3000
- Frontend: http://localhost:4200

Use HTTP for local frontend access (not HTTPS).

## Common Commands

Root:

```bash
npm run dev
npm run start
npm run start:backend
npm run start:frontend
```

Backend:

```bash
cd backend
npm run dev
npm run build
npm run test
npx prisma generate
```

Frontend:

```bash
cd frontend
npm run start
npm run build
npm run test
```

## Canonical Docs

Use these as source of truth:

- Architecture and operational map: APP_ARCHITECTURE.md
- Product simplification roadmap: docs/SIMPLIFICATION_INITIATIVE.md

Local-only notes (gitignored):

- notes/

## Notes

- Snapshot-based debt progress is available from backend snapshots.
- Manual account updates can still drive progress tracking via snapshot capture.
- The homeowner Dashboard uses a versioned household plan with explicit review and confirmation; see docs/HOMEOWNER_PLAN.md.
- Original Accounts, Plaid sync, recurring-expense logic and advanced forecasts remain available separately; they do not automatically sync household snapshots.

## Financial records rollout

See [the migration review](docs/FINANCIAL_RECORDS_MIGRATION.md). The financial-records and student-loan-group migrations were applied to local development on October 11, 2026 after verified backup and test deployment. Local account editing is enabled through `FINANCIAL_RECORDS_ENABLED=true`; other databases require separate review and deployment. Import previews cannot activate data. Legacy historical snapshots retain their original scope.

## Payment funding safety

Financial-context transaction history has a read-only preview and separately confirmed approval flow after its additive migration. Explicit source account mappings preserve saved identities; exact source rows and native planner transactions retain dates, pending indicators and transfer evidence. Imports do not confirm continuous coverage, update balances or change household funding. See [transaction import setup and tests](docs/FINANCIAL_RECORDS_MIGRATION.md#financial-context-transaction-import).

Dashboard includes a per-account **Required before next paycheck** check. It uses dated available funds, explicit withdrawal/deposit account links, separate withdrawal dates, and user-chosen checking buffers. Incomplete evidence produces an incomplete forecast, never a discretionary-spending amount. See [the workflow and limitations](docs/HOMEOWNER_PLAN.md#phase-1-required-before-next-paycheck). Payment verification is deferred until Phase 1 review.

## Cash allocation and debt payoff planner

Dashboard now includes manual payment verification, 30/60/90-day account timelines, protected reserves, avalanche allocation and read-only simulations. Accounts and calendar editors link to payment observations. Weekly, biweekly, semimonthly, monthly and irregular income remain separate from current cash.

See [the planner guide](docs/CASH_ALLOCATION_PLANNER.md) for setup, endpoints, evidence requirements and limits. The additive payment migration was backed up and applied locally on October 14, 2026 with existing financial-row hashes unchanged; other environments require separate migration review. `PAYMENT_RECORDS_ENABLED=true` enables the new storage only after deployment. No private evidence was imported and no funding draft was activated.
