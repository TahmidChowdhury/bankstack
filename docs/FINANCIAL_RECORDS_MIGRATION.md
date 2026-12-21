# Financial records migration — review before applying

Local development status — October 11, 2026: the financial-records and student-loan-group migrations were approved and applied to local `bankstack`, after a custom-format backup was restored and row hashes verified. Both migrations were also deployed to a restored copy and a clean disposable test database. `FINANCIAL_RECORDS_ENABLED=true` is set in the ignored backend environment. Actual debt import remains a preview under ignored `notes/`; there is no debt-import activation endpoint.

## Reviewable SQL

`backend/prisma/migrations/20261010160000_financial_records/migration.sql` is generated from the previous schema plus reviewed constraints and append-only triggers. It:

- Adds account debt kind, USD currency compatibility default, owner, and archive metadata.
- Relaxes required provider identity and current balance to allow manual identities and unknown balances.
- Adds `AccountObservation`, `DebtRatePeriod`, versioned `MortgageDetails`, `FinancialImportBatch`, and `TransactionClassification`.
- Adds transaction provider-removal metadata.
- Adds uniqueness, indexes, restrictive foreign keys, input constraints, and immutable-history triggers.

There are **no row DELETE/UPDATE operations, table/column drops, Float-to-Decimal conversions, debt imports, or retrospective snapshot recomputations**. `DROP NOT NULL` only relaxes column requirements; it does not remove a column or its values. Existing indexes/provider IDs and all monetary values remain intact. Adding columns/constraints/indexes takes PostgreSQL locks; schedule deployment appropriately after target inspection and backup. New Decimal fields represent authoritative evidence; old Float fields are compatibility caches.

Existing legacy data lacks currency metadata. The USD compatibility default reflects this application's current scope; other currencies must not be combined with USD totals. Historical values cannot become bank-verified merely by copying them into an observation.

## Deployment boundary

`FINANCIAL_RECORDS_ENABLED` is false unless explicitly set to `true`. With it disabled, read paths select only legacy columns and do not access new tables. New financial writes and Plaid link/sync/account edits return an explicit migration-pending response. Local Plaid disconnect still preserves accounts/transactions and clears credentials. Do not enable the flag until the SQL has been approved and applied to the intended database. No migration is applied automatically at startup.

Before any migration, show the SQL and obtain the user's approval. Then validate against a disposable database ending `_test`, run both persistence suites there, and inspect the intended app database separately before rollout. The October 11 local-development approval covered backup verification, disposable database rehearsal, and local deployment. It did not authorize remote deployment or activation of the private debt import.

After approved migration deployment, regenerate the client and enable the feature. An application rollback can disable the flag and use legacy readers without dropping history tables. Do not reverse nullable columns once unknown/manual records exist; do not delete observations to roll back an import.

## Application behavior and compatibility

- Accounts, debt summaries, strategy inputs, and explicitly linked household records share `financialAccounts`. Monetary totals use Prisma Decimal and return exact strings alongside compatibility numbers.
- Known debt totals separate cards, student loans, mortgage, and non-mortgage debt. Unknown balances/minimums are listed as missing; sums are known subtotals. Full net worth remains unavailable without full asset coverage.
- Account observations append evidence with effective/recorded dates, source, verification, idempotency key, and supplied fields. Explicit null overrides older evidence as unknown; omitted fields retain their previous evidence. Effective date precedes recording date when resolving history; same-date bank verification wins.
- Plaid balance retrieval is provider-reported with retrieval date, not a lender-verified statement date. User debt snapshots are user-reported regardless of `user_confirmed` source.
- Manual account edits preserve a legacy baseline before recording new evidence. Idempotency keys cannot change facts. Corrections append records; database triggers reject UPDATE/DELETE of evidence.
- Plaid disconnect retains linked accounts, transactions, planned payments, bills, and snapshots. Sync provider removals mark transactions instead of deleting them. Provider corrections still refresh raw transaction fields; this change does not introduce a complete transaction-revision audit ledger.
- Saved household JSON remains valid without `accountId`. An explicit optional account ID connects a cash/debt record to authoritative balances and payment terms for a summary; duplicate debt links are rejected. Older unlinked household snapshots stay independent until reviewed links are approved. Saved plan JSON is never rewritten by summary reads.
- Mortgage principal remains an observation; versioned mortgage payment includes escrow/PMI once. Linked household mortgage summaries use the versioned total payment, not a card minimum. HOA remains a separate household record.
- Rate periods and mortgage terms have history APIs and manual append endpoints. Payoff simulations fail explicitly for accounts with rate-period records until a period-aware forecast is implemented; they do not assume a promotion lasts forever or use an unknown subsequent APR.
- Legacy forecasts fail with HTTP 422 and missing-field details when account inputs are unknown. Monthly obligations are no longer invented from balance percentages. These stricter errors are intentional compatibility changes.
- Historical aggregate snapshot rows are unchanged. Their API labels the original cash-minus-card-debt scope, which excludes loans and mortgage. New legacy snapshots are skipped if required balances are unknown.
- Reviewed transaction overlays exclude transfers, debt repayment, mortgage payment, escrow components, and renovation funding from purchase spending. Pending/provider-removed transactions are excluded. Unreviewed category/text rules remain suggestions, not an automatic reconciliation system. There is no automatic amount/date payment matching.
- Planned debt payments reduce the minimum still owed in the same simulated month; they are not automatically treated as additional payments above the same minimum. Legacy spending/budget tools still combine estimates and fixed commitments; they should not be treated as a reconciled safe-to-spend ledger.

Potential API changes: nullable currentBalance/provider IDs/net worth; payoff time and interest savings can be null; exact decimal fields serialize as strings; missing-input forecasts return 422; manual planned payments fall back to their stable internal account ID. The frontend renders unknown balances and read-only loan principals and prevents local payoff simulations from inventing terms.

## Endpoints

- `GET /financial-records/summary`: exact known totals and missing account IDs.
- `POST /financial-records/import-preview`: `{ snapshot, mappings }`; read-only, deterministic hash, no batch creation and no activation.
- `POST /financial-records/transactions/:id/classification`: explicitly confirmed append-only classification; expected revision prevents stale edits.
- `POST /financial-records/accounts`: manual identity only, initially unknown balance.
- `GET /financial-records/accounts/:id/history`: observations, rates, and mortgage versions.
- `POST /financial-records/accounts/:id/rate-periods`: manually reported rate evidence.
- `POST /financial-records/accounts/:id/mortgage-details`: manually reported mortgage terms; omitted fields retain prior effective terms.

For the debt snapshot `import-preview`, mapping keys are source row indexes and values are stable local Account IDs. Provider matching requires provider account ID and institution. Display names only label source rows. A missing candidate requires explicit manual identity creation; preview never creates one. Older inputs and same-date inputs conflicting with bank-verified evidence are highlighted as blocked. Real approvals remain separate from schema approval.

## Financial-context transaction import

`backend/prisma/migrations/20261022210000_financial_transaction_sources/migration.sql` adds `FinancialSourceAccount`, `FinancialTransactionSource` and the optional unique `Transaction.importedSourceId` relation. It preserves existing rows and provider identities. Source identity links, original transaction evidence and imported native projections have database triggers rejecting updates and deletes. Review the SQL, rehearse against a migrated disposable `_test` database, and verify a backup before deploying to another database.

The transaction adapter accepts the complete private financial-context JSON with `schema_version: "1.0"` as `rawUTF8`. It validates account references, unique source transaction IDs, USD amounts and sign convention, original dates, pending indicators, declared counts/ranges and reciprocal transfer links. Exact source text, file/row hashes, raw categories, source item/account IDs and transfer relationships remain evidence. Decimal source amounts accompany the native Float compatibility projection. The `chatgpt_finances` source namespace remains separate from Plaid; exported identifiers never populate `plaidAccountId` or `plaidTransactionId`.

- `POST /financial-records/transactions/import/preview` accepts `{ rawUTF8, mappings }` in a read-only database transaction. It returns a review revision, proposed identity choices, row counts, conflicts, duplicate candidates and unreviewed coverage; it creates no accounts, batches or transactions.
- `mappings` uses source provider-account IDs as keys. Each value selects `{ accountId: "saved-id" }` or explicitly requests `{ create: true }`. New identities require approval and begin with unknown balances. Unresolved, incompatible or conflicting mappings block approval; names never establish identity. Existing source links cannot be silently reassigned.
- `POST /financial-records/transactions/import/approve` additionally requires `confirm: true` and the preview's `expectedRevision`. Approval serializes writes and rechecks saved identities, transactions and the selected household version before adding the batch, source evidence and native projections. An unchanged retry is idempotent. Changed facts under an existing source ID or possible duplicate native rows are held for review instead of replacing history.
- `GET /financial-records/transactions/imports` reports imported/projected rows, pending rows and exported date bounds by source account. These bounds describe observed activity, not continuous coverage or verified zero-activity periods.

Transaction approval does not apply balances, payment statuses, funding settings or household versions. The planner can read approved native transactions with their detailed categories and transfer evidence, while coverage review, spending classification and available-funds checks remain separate requirements. An import never confirms payment settlement or enables an extra-payment recommendation by itself.

## Verification

Backend unit tests use synthetic data for decimal precision, unknowns, effective ordering, verified precedence, preview idempotency/no writes, key collisions, debt scope, payoff budget limits, classification, and disconnect retention. Frontend tests cover nullable saves and unknown loan rendering. Builds do not connect to or migrate the database.

`npm run test:financial:integration --prefix backend` checks actual decimal persistence, nulls, unique retry behavior, and immutable-history triggers using synthetic records. SQL fixtures roll back; service-level account-save fixtures remain only in the disposable test database. It requires an already migrated disposable `_test` database. It passed on the migrated synthetic `_test` database, including nullable account saves, preserved field provenance, immutable history, and twelve synthetic groups with two zero balances. `test:household:integration` must also run there before deployment.

`npm run test:transactions:integration --prefix backend` requires a migrated disposable `_test` database in `DATABASE_URL` and `FINANCIAL_RECORDS_ENABLED=true`. It checks read-only previews, explicit confirmation, stale revisions after intervening writes, source fidelity, stable mappings, unknown new-account balances, sign/date/pending/transfer preservation, idempotent retries, conflicts and immutable evidence/projections. All synthetic approval writes roll back, and hashes verify every public table is restored. This suite passed against the migrated disposable database on October 22, 2026; that result does not establish an actual import's approval or activation.

## Student loan group extension

`backend/prisma/migrations/20261010170000_student_loan_groups/migration.sql` follows the financial-records migration. It creates `StudentLoanGroup` and immutable `StudentLoanGroupObservation` with decimal balances/APRs, nullable dated facts and payments, source/verification dates, batch references, and stable unique `(accountId, servicerGroupId)` identity. Restrictive foreign keys and an append-only trigger retain history. It does not alter existing account values or import group data. The previously incomplete, unapplied student-group SQL was repaired to create both tables, indexes, and restrictive foreign keys before adding its triggers and constraints. Both pending migrations now have transaction boundaries. Local rollout is complete; other databases still require their own approval and backup.

Groups are separate detail records under a parent Account, not additional Accounts. Existing account debt totals therefore count the parent once. The account history endpoint returns all groups and observations, including known zero balances. Individual group minimums remain unknown unless evidence supplies an allocation; aggregate historical payments are never allocated automatically. Parent APR is not replaced by an inferred blended APR.

Import preview accepts a standalone servicer group snapshot or `student_loan_details` nested under a debt row. It validates group identity, amounts, APRs, dates and exact reconciliation with the parent. The user-provided screenshot transcription is user-reported evidence; its original precision and source date are retained privately. `monthly_payment_current_required: null` overrides the old current minimum as unknown in the proposal; `monthly_payment_last_observed` stays a distinct historical value with unknown original observation date. `next_due_date` is preserved as an exact date, not an inferred recurring schedule. The source and all prior draft revisions remain private. No activation route is added.

## Historical deployment checkpoint — October 11, 2026

The following status describes the original deployment. Consult `docs/AGENT_CONTEXT.md` for later scoped approvals, imports and current verification.

No existing financial rows were rewritten by deployment. Legacy table row hashes matched before and after deployment, and a full backup restore reproduced the original rows. The household migration was already applied; approved household version history remained intact. The original handoff remains staged until explicitly confirmed.

Account editing is enabled locally, and unknown balances and terms stay nullable. Loan-group persistence and read-only history are available. Neither the private debt preview nor Aidvantage group observations have been activated; stable account mappings and a missing parent loan identity still need review. Automatic bank synchronization remains unresolved.

This rollout does not make legacy cashflow or paycheck allocations reliable autopay safety forecasts: those aggregate bank balances, do not track creditor processing, and cannot establish current available funds from undated snapshots. Phase 1 now models withdrawal dates and per-account checking buffers in optional household JSON fields and adds a separate read-only funding check; see `docs/HOMEOWNER_PLAN.md`. This required no further database migration and did not activate actual imports or mappings. Legacy cashflow remains separate from the new check.
