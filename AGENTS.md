# BankStack development guide

These instructions apply throughout this repository. Keep this guide current when commands, data boundaries, or workflows change. User instructions take precedence.

## Start here

- Read `docs/agent-context/BANKSTACK_CONTEXT.md` for product goals and financial-context rules.
- Read `docs/AGENT_CONTEXT.md` first for the current objective, dated verification, unresolved issues, and next step. Re-read it after context compaction. Treat it as a checkpoint, not proof of the current database or permission to perform an action.
- Read `README.md` for setup, `APP_ARCHITECTURE.md` for the code map, and `docs/HOMEOWNER_PLAN.md` for household planning rules.
- Consult `docs/SIMPLIFICATION_INITIATIVE.md` for product direction. Dashboard and Accounts are the primary surfaces; strategy tools stay secondary.
- Inspect `git status --short` before editing. Preserve existing changes and avoid unrelated cleanup.
- Check the implementation before relying on older documentation. Do not assume local account data, handoffs, or running services are present in a fresh checkout.

## Stack and code map

- Backend: NestJS, TypeScript, Prisma 7, PostgreSQL. Entry point: `backend/src/main.ts`; module registration: `backend/src/app.module.ts`.
- Frontend: Angular standalone components, TypeScript, SCSS. Routes: `frontend/src/app/app.routes.ts`.
- Original account API types: `frontend/src/app/services/api.service.ts`.
- Household contracts and business rules: `backend/src/household/household.types.ts`, `household.rules.ts`, `household.validation.ts`, and `household.spending.ts`.
- Household persistence and HTTP endpoints: `backend/src/household/household.service.ts` and `household.controller.ts`.
- Household frontend: `frontend/src/app/household/`. Its service imports backend household contracts as types only; do not import backend runtime dependencies into the browser.
- Plaid linking, sync, and original account updates: `backend/src/plaid/`.
- Cash allocation and payment verification: `backend/src/household/household.planner.ts`, `household.payments.ts`, and their services. See `docs/CASH_ALLOCATION_PLANNER.md`; enable payment storage only after the additive migration.
- Original forecasts and simulations: `backend/src/cashflow/`, `income/`, `paycheck/`, `debt/`, and `financial-plan/`.

## Development commands

Run these from the repository root unless indicated otherwise:

```sh
npm install --prefix backend
npm install --prefix frontend
npm run dev
```

The root launcher starts both services. Backend is at `http://localhost:3000`; frontend is at `http://localhost:4200`. Use HTTP locally. Frontend API URLs and backend CORS currently assume these addresses.

Configure `DATABASE_URL` and optional Plaid credentials locally. Check environment loading for the command's working directory; never print credentials to diagnose configuration.

```sh
npm run build --prefix backend
npm run test --prefix backend -- --runInBand
npm run build --prefix frontend
npm run test --prefix frontend -- --watch=false
```

Prisma commands must run from `backend/`, using `backend/prisma.config.ts`:

```sh
npx prisma migrate status
npx prisma migrate deploy
npx prisma generate
```

Avoid starting duplicate servers. Check listeners before launching services, and stop temporary test services when finished. A local connection failure may be caused by sandbox restrictions; distinguish that from an offline database before changing configuration.

## Data boundaries and privacy

- The owner does not currently have paid Plaid access providing the live synchronization needed by BankStack. Do not assume live Plaid data is available or make Plaid connections a prerequisite for account editing, payment forecasts, or household planning. Preserve the existing integration for future use; deprioritize further Plaid development unless requested.
- Supported data sources for now are manual account observations and dated private `financial-context.json` exports. Support ChatGPT Finances snapshot ingestion through a validated read-only matching/field-change preview, followed by explicit approval of account identities and record changes. This describes the required workflow, not proof that an import adapter or activation endpoint already exists. Continue financial-record review and funding setup independently of Plaid.
- Preserve snapshot provenance, field observation dates, nullable unknowns, and existing history. Export generation/retrieval dates are not balance observation dates. An imported snapshot is user-reported evidence, not live bank data or proof that autopay is funded. Fresh available-funds evidence and complete payment inputs are still required.
- Use the latest available private `financial-context.json` for user-reported facts. Locate it without printing financial contents; compare explicit source/effective dates and revisions, not filesystem modification time alone. If no file exists, report the gap. Do not fabricate a replacement from remembered conversations or unrelated exports.
- Prefer verified Bankstack records for transaction and balance history. A stored record is not automatically verified. Resolve conflicts field by field using provenance, verification, and effective date; keep source date separate from retrieval/recording date. Report unresolved conflicts instead of silently overwriting financial records.
- Preserve undated legacy facts as fallback history. Their database timestamps and undated provider retrieval timestamps must not override dated financial observations, including explicitly unknown values. Apply this precedence per field; preserve fields omitted from a new observation.
- Never execute payments, transfers, or imports without explicit user approval for the action. Schema deployment, a preview, or approval of development work does not authorize financial import activation.
- Household plans are immutable JSON versions in `HouseholdPlanVersion`. The private handoff is staged until explicitly reviewed and activated. Draft-only approval must not create a `HouseholdPlanVersion`: the current table has no draft status and every inserted version becomes the selected active plan. Preserve draft-only approvals in ignored private review packages unless a distinct draft persistence workflow is explicitly implemented.
- General financial-context transaction ingestion uses `/financial-records/transactions/import/preview` and a separately confirmed `/approve`, after the additive source-history migration. It preserves exact source rows and explicit source-to-saved identity links, with native transactions for planner reads. It imports transactions only; balances, payment states and household funding settings need their own reviewed scope. Changed source IDs/facts and possible native duplicates are held for review. See `docs/FINANCIAL_RECORDS_MIGRATION.md`.
- The native payment supplement adapter uses schemaVersion 1 observation packages and `/household/payments/supplement/preview` plus a separately confirmed `/approve`. It covers payment observations only, not arbitrary account/loan exports. Preserve stable saved identities and source timestamps; never interpret the presence of a package or preview as import approval. See `docs/CASH_ALLOCATION_PLANNER.md`.
- Autopay enrollment/rule and occurrence payment status are independent. Prepaid coverage requires an explicitly reviewed date range and link to a historical one-time payment; do not infer coverage from a name or note.
- Preview and summary endpoints must remain read-only. Approval requires explicit confirmation and an expected revision. Retain concurrency protection so stale sessions cannot replace newer plans silently.
- Household activation and restoration create versions. They must not update or delete original `Account`, `IncomeSource`, `RecurringExpense`, `Transaction`, or snapshot records.
- Accounts and explicitly linked household records share the financial-account observation projection after the financial-records rollout. Older unlinked household snapshots remain independent. Never match records by nickname. See `docs/FINANCIAL_RECORDS_MIGRATION.md`; do not enable `FINANCIAL_RECORDS_ENABLED` before migration review/application approval. Import preview must never activate or write data.
- `/dashboard` uses the homeowner plan. `/previous-dashboard` and existing advanced simulations use original records; make that distinction clear wherever projections are shown.
- Preserve source, observation date, verification status, and field evidence when importing or editing facts. A retrieved snapshot without a source balance date is not a verified current balance. Household evidence uses `observedOn` for the source date, optional `updatedOn` for manual edits, and optional `retrievedOn` for retrieval. Older versions may omit the latter two. Keep account observation `effectiveAt` separate from `recordedAt` and Plaid `lastSyncedAt`; retrieval and manual edit timestamps must not become balance source dates.
- Private files include `.env` files, `backend/prisma/seed-data.json`, `backend/prisma/household-handoff.json`, and `notes/`. Keep them out of commits, fixtures, screenshots in tracked directories, and logs.
- Transaction CSV previews must preserve raw source categories/descriptions, source dates, file hashes and row identity. Without stable provider IDs, repeated/overlapping rows require fingerprint review and an approval receipt; never manufacture Plaid IDs or infer complete coverage from first/last transaction dates. Preserve detailed salary categories for employer deposit recognition, and keep unknown provider balance freshness separate from available-funds evidence.
- Personal financial exports, including `financial-context.json` and dated variants, must stay out of Git. Check ignore status and tracked files before handoff; `.gitignore` does not protect a file that is already tracked.
- Use synthetic financial data in tests. Do not copy the user's real balances, salary, bills, credentials, account identifiers, or pasted handoff into tracked source or documentation.
- Never run a database reset, destructive migration, wipe-mode seed, or overwrite financial records as routine setup. Inspect the target database and migration contents first; obtain authorization for destructive changes or actual-record overwrites.
- Plaid connectivity is optional. Do not initiate a live bank sync or change connection credentials merely to test an unrelated feature.

## Financial invariants

- Funding checks and cash allocation use `/household/funding` and `/household/planner`, separately by stable funding account ID. Never pool savings/checking, substitute ledger balance for available funds, or credit a projected paycheck before same-day withdrawals. Checking buffers remain unset until a reviewed recommendation is accepted or overridden; the cash-allocation planner also requires an explicit protected savings buffer before allocating savings; explicit zero is different from unknown. Buffer estimates are not available cash. Numeric recommendations require explicitly reviewed 90-day transaction coverage, enough semimonthly spending/payroll samples, and complete obligation inputs. Changing coverage dates invalidates the coverage confirmation. Preferred funding and intermediary fields are draft household settings, never automatic account matching or external autopay changes.
- Keep `fundingAccountId` (withdrawal/deposit account) separate from `accountId` (creditor/balance observations). Withdrawal dates are separate from due dates. Funding settings remain in immutable household plan JSON; previews do not activate mappings or write observations.
- Funding checks use today's date in America/New_York and require same-day dated available-balance evidence for complete results. Stale/legacy balances and unresolved earlier payments make safety incomplete. General payment states are append-only observations. User-reported posting requires separate bank-debit/creditor evidence and pending-balance inclusion review; status alone never establishes settlement. Read the context file for current authorization.
- Plaid `/accounts/get` balances are cached. Preserve a valid supplied provider balance timestamp; absent/invalid/future timestamps use `provider_undated` evidence and cannot establish current available funds. A successful transaction sync or retrieval timestamp is not a balance source date. Report balance-refresh failures separately; do not advance transaction cursors past unmatched accounts.
- Populated payment/reserve amounts and withdrawal dates do not establish completeness when their field evidence (or fallback record evidence) is estimated, outdated, or unknown. An unverified zero must not remove an obligation from funding checks.

- Unknown amounts, principal balances, APRs, minimums, dates, contributions, and funding accounts remain nullable. Do not convert unknowns to zero or invent fallback minimums in household planning.
- Keep outstanding debt balances separate from monthly payment obligations. Keep known cash separate from payment-mechanism accounts. Incomplete balances cannot support a complete net-worth figure.
- Count the mortgage total once. Taxes, insurance escrow, and PMI are included components; HOA is a separate obligation with its own effective dates.
- Keep ended rent and historical one-time payments in history. Respect start/end dates, annual occurrence dates, and month-end clamping. Known amounts with unknown due dates belong in totals and an undated list, not on an invented calendar date.
- Semimonthly means twice per month; biweekly means every two weeks. Do not treat them as interchangeable. Label inferred dates and future deposit amounts as projections.
- Exclude unverified household contributions and variable income from reliable-income forecasts. Avoid counting a spouse's full income and the same household contribution twice.
- Separate card-funded purchases from cash repayments. Card minimums are bank outflows, not additional purchases. Flag unknown payment methods and distinguish minimum-only planning from paying statements in full.
- Transfers, refunds, reimbursements, and housing-payment credits are not employment income.
- Reported mortgage payment is not reconciliation. Reconciliation requires matching bank debit and servicer posting for the selected month; amortization requires current principal rather than substituting original loan principal.
- Enter budgets and maintenance reserves explicitly. Do not present the remainder before missing costs as safe-to-spend money.
- Spending baselines are suggestions from observed posted transactions. Exclude transfers, repayments, pending entries, and housing mechanisms; keep renovation costs separate. Coverage and category heuristics need review, and must not auto-fill budgets.

## Schema and implementation conventions

- `backend/prisma/schema.prisma` is the runtime schema. Keep `prisma/schema.prisma` aligned; migrations live in `backend/prisma/migrations/`.
- Add a new migration for schema changes; do not rewrite applied migration history. Prefer additive changes that preserve existing financial data.
- Generate the Prisma client after schema edits. Apply migrations to a disposable database first when changes affect persistence.
- Household JSON is not validated by Prisma's relational schema. Update TypeScript contracts, runtime validation, business rules, frontend controls, and tests together. Handle older saved versions explicitly if the JSON shape changes.
- Follow the existing NestJS module/service/controller organization and Angular standalone component patterns. Validate inputs on the server even when the frontend has constraints.
- Use clear product labels, familiar controls, and read-only rendering for derived values. Avoid exposing implementation details in normal financial workflows.
- Preserve nullable values when number/date controls are cleared. Invalidate prior review/confirmation when a draft changes.
- Ensure asynchronous UI changes render correctly. The household component uses `ChangeDetectorRef.markForCheck()` after asynchronous work; guard against older responses replacing a newer selected month.
- Keep changes focused. Reuse existing code where it helps; avoid abstractions or dependencies without a concrete need.
- Search with `rg`. Format touched files with the installed Prettier; avoid repository-wide formatting. Backend `lint` includes `--fix`, so inspect its changes if used.

## Verification and handoff

- Update `docs/AGENT_CONTEXT.md` before handing off meaningful work: record the outcome, evidence/date, outstanding issues, and next step. Replace stale entries instead of accumulating a conversation transcript. Separate implemented, verified, proposed, and blocked work; never mark a proposal complete or carry forward a test pass as a new verification.
- Keep the context file free of actual financial figures, credentials, account identifiers, and private handoff contents. Reference ignored private sources by path when necessary. If a fact cannot be verified, state that explicitly; do not fill gaps from memory. Current user instructions take precedence over historical context, and historical approvals must not be expanded to new actions or environments.
- Run relevant backend tests/builds for rules, endpoints, or persistence changes; frontend tests/builds for UI and contract changes. Backend tests use Jest; frontend tests use Vitest, not Jasmine spies.
- Test financial behavior that can regress: nullable unknowns, effective dates, payroll cadence, escrow totals, card-charge separation, source metadata, confirmation, concurrent approvals, and unchanged history.
- For database behavior, use `backend/test/household.integration.cjs` through `npm run test:household:integration`, `backend/test/financial-records.integration.cjs` through `npm run test:financial:integration`, `backend/test/planner.integration.cjs` through `npm run test:planner:integration`, and `backend/test/transaction-import.integration.cjs` through `npm run test:transactions:integration` from `backend/`, with `DATABASE_URL` pointing to a migrated disposable database whose name ends in `_test`. The test creates synthetic records; never point it at the normal app database.
- Visually verify meaningful UI changes, including loading, empty, error, draft-review, and confirmation states. Do not activate the user's actual handoff just to test the save flow.
- Documentation-only edits need content review and `git diff --check`, not app builds or new tests.
- Check `git diff --check` and ensure private data remains ignored before handing off. Do not commit or push unless requested.
- Summarize what changed, how it was verified, and any material limitation. State whether financial data is staged or approved and whether household views are independent of original records.
