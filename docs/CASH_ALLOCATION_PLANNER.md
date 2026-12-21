# Cash allocation and debt payoff planner

Implemented October 14, 2026. The development authorization covers the complete application workflow, but does not authorize importing personal evidence, activating household drafts, changing autopay, or executing financial transactions. `DECISIONS.md` was not present during the audit; existing repository conventions and product context were used.

## Use the planner

Run `npm run dev` and open Dashboard. The default addresses remain backend `http://localhost:3000` and frontend `http://localhost:4200`.

1. Review source-dated available funds in Accounts. Current/ledger balance and retrieval time do not establish available funds. Manual observations retain user-reported provenance.
2. Maintain household obligations, explicit creditor/funding links, income schedules, budgets and reserves through the existing draft editor. Weekly/biweekly schedules require an anchor; semimonthly uses two calendar days; monthly uses a calendar day. Annual and semiannual use an occurrence date. Every income cadence accepts individual dated deposit overrides and destination accounts, including explicit unknown amounts. Overrides replace the template only on their stated date; multiple same-day deposits remain separate. Irregular income uses the supplied dated deposits. Multiple earners use separate income records. Amount adjustments and exact one-time deposits remain reviewed household facts.
3. Use **Record payment evidence** from Dashboard, Accounts, or an obligation/calendar editor. Select the billing identity and cycle. Record statement requirements separately from payment attempts. A distinct attempt identity is required for a split payment or replacement; update the same attempt to record rescheduling, cancellation or settlement.
4. Supply source and observation timestamp, review the field diff, explicitly confirm, and save. Updates append history. Saving an observation neither activates the household draft nor schedules an external payment.
5. Review complete household coverage for the horizon, including groceries, transportation and maintenance. The coverage control changes the draft only. Household activation continues to require its separate review, confirmation and expected revision. Changing household facts invalidates coverage review.
6. Select a 30, 60 or 90 day horizon and funding account. Review account-specific timelines, unknown arrangements and earliest shortfalls. Each cash record can provide a planner protected buffer, including savings; old checking `minimumBuffer` remains the fallback. An unset buffer is different from explicit zero.
7. Test an extra payment, payroll delay, unexpected expense, altered obligation, buffer or snowball strategy in **Hypothetical simulation**. These requests are read-only.

The application never executes payments or transfers, changes bank links, or enrolls autopay. Explicitly linked household debts use account observations and reviewed billing occurrences. Unlinked household snapshots remain independent. The existing private funding draft was not activated or changed by development.

## Persistence and migration

Runtime schema: `backend/prisma/schema.prisma`; the root schema is aligned.

`20261014180000_payment_observations` creates only:

- `PaymentOccurrence`: stable creditor/household identity and billing cycle.
- `PaymentObservation`: append-only, field-specific statement or payment-attempt observations.

It adds a restricting occurrence foreign key, lookup indexes and unique identity/idempotency keys. Monetary columns use `Decimal(20,2)`. Existing migration history and financial rows are untouched. Statement balance, current balance, minimum due and scheduled amount are separate concepts.

`fields` distinguishes omitted data from explicit null. `observedAt` is the source timestamp; `recordedAt` is the storage timestamp. Manual writes are always `user_reported`. A manually entered posted status or linked transaction never promotes the observation to bank verification. Bank transaction references, when supplied, must match the posted debit's account, date and amount. Independent bank evidence can be preserved by the projection; this release does not create a new bank ingestion adapter.

Writes require confirmation, expected occurrence revision and idempotency key. A PostgreSQL advisory lock serializes observation writes. Identical retries return existing history; conflicting retries and stale edits are rejected. Recorded revisions are ordered monotonically. Financial accounts, observations, transactions and household versions are not changed by this API.

After safe migration review/application, enable `PAYMENT_RECORDS_ENABLED=true` in the backend environment and restart the backend. Financial-records deployment retains its separate `FINANCIAL_RECORDS_ENABLED` gate. Neither flag approves financial imports.

The migration was tested on disposable databases and applied to the existing local development database after backup. All sixteen pre-existing table hashes matched before/after; both new payment tables remained empty locally. Backup and verification manifest are ignored under `notes/backups/payment-planner-2026-10-14/`. Production/remote deployment was not performed.

## API

| Endpoint                                   | Behavior                                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `GET /household/payments`                  | Project current statement/attempt evidence and append-only history; no writes                         |
| `POST /household/payments/observations`    | Confirmed, revision-protected manual observation append                                               |
| `POST /household/planner`                  | Read-only forecast/allocation/simulation; HTTP 200                                                    |
| Existing household preview/summary/approve | Existing review/version workflow; summary calendar now displays observed arrangements with provenance |

Planner body: `{ plan?, options? }`. Omit `plan` to use the currently loaded household plan. Options include `asOf`, `horizonDays`, `proposedOn`, `fundingAccountId`, `mode`, `strategy`, `payrollDelayDays`, `extraPayment`, `unexpectedExpense`, `bufferOverride`, and `obligationChanges: [{ recordId, amount }]`. Monetary options accept decimal strings; invalid precision and negative values are rejected. Only today's New York date establishes the opening balance. Dates must be in the horizon. Scenario overrides require hypothetical mode; snowball is a hypothetical alternative.

Observation body includes `plan` for a household-record identity, `householdRecordId`, `creditorAccountId`, `name`, `cycleKey`, nullable `attemptKey`, `facts`, `source`, `observedAt`, `expectedRevision`, `idempotencyKey`, and `confirm: true`. `cycleKey` is YYYY-MM or an exact date. Statement facts are `statementBalance`, `minimumDue`, `dueOn`, `autopay`, `autopayRule`. The optional rule is `minimum`, `statement`, `fixed`, or `unknown` (also nullable); it never sets an occurrence status. Attempt facts are scheduled amount/date/funding, status, bank debit/posting evidence and `pendingIncluded`. Omitted fields retain prior evidence; null explicitly clears a fact. Statuses are `unknown`, `not_scheduled`, `scheduled`, `pending`, `posted`, `failed`, `canceled`.

## Calculation rules

All new planner money arithmetic uses Prisma Decimal. Dates are deterministic calendar dates; the opening source day uses America/New_York for manual available-funds observations. Financial and payment evidence retain their own source dates.

The household response separates `knownRequiredBeforePaycheck` (known dated outflows through payday, including payday withdrawals before deposits) from `requiredBeforePaycheck` (a complete reviewed total). The dashboard displays the known subtotal when the complete total is unavailable, with an explicit review label. An empty known subtotal can be zero while unresolved amounts/dates remain unknown; missing payday leaves the subtotal null. `nextPaycheckAmount` is the projected inflow on that pay date, remains null if any included amount is unknown, and never reduces the required-payment subtotal or establishes available cash.

- Each statement requirement is associated with its billing identity. Active split attempts cover the requirement together. Scheduled statement payments replace their covered minimum instead of being added to it. Failed/canceled attempts do not discharge a requirement. An uncovered remainder remains visible and blocks extra allocation.
- Enrollment alone never establishes scheduling. Unknown amounts, due/withdrawal dates, funding sources and settlement remain blockers. Statement/attempt evidence older than 45 days needs review; debt balance evidence older than 31 days prevents definitive allocation. These conservative freshness policies are separate from same-day available-funds requirements. Newer conflicting account and statement evidence requires review.
- User-reported creditor posting requires separate debit/credit amounts and dates. Same-day debit inclusion must be established; a prior bank debit is represented in today's fresh opening balance. Pending inclusion requires same-day review. Unknown inclusion blocks allocation rather than silently deducting twice or suppressing a debit.
- Withdrawals precede projected deposits when same-day ordering is unknown. Transfers use explicit outgoing and incoming accounts/dates. Projected arrivals cannot fund today's extra payment. Earlier transfers with unresolved settlement block allocation rather than being assumed debited.
- Confirmed mode excludes future inflows. Expected mode includes separately labeled projected income. Posted historical payroll can supply employer/category evidence and observed-delay protection after enough samples; its amount is a review suggestion, never an automatic replacement for unknown income. Historic deposits are already represented in opening available funds and are not credited again.
- Budgets and maintenance reserves are protected in full for each calendar month touched by the horizon. They are not also deducted as synthetic withdrawals. Savings do not automatically cover checking. A required funding shortfall elsewhere blocks allocation from another account.
- Today's safe cash capacity is the minimum headroom above buffers/reserves throughout the conservative timeline without future income. Complete inputs with no capacity produce numeric zero; missing inputs produce null and explicit blockers.
- Future-date hypothetical capacity can include earlier projected income, with withdrawals ordered before same-day deposits. It is never actionable until fresh available funds establish arrival. A preceding funding shortfall prevents that hypothetical recommendation.
- Eligible nonmortgage debts are ranked using the shared avalanche/snowball comparator. Required payments are protected first, and allocations are capped after existing scheduled/pending commitments across funding accounts. The next eligible target receives any remaining capacity. Account-only payment observations project creditor repayment dates without activating household links; later billing cycles still require reviewed requirements and arrangements. Weekly and other multiple-occurrence schedules retain their separate requirements. Unknown balances/APRs, stale or undated debt evidence, unsupported currency, and incomplete promotional terms block definitive ordering.

## Verification and limits

Run backend/frontend unit tests and builds as in `AGENTS.md`. Use only migrated disposable databases ending in `_test` for:

- `npm run test:planner:integration`
- `npm run test:household:integration`
- `npm run test:financial:integration`

Planner integration covers history, duplicate/conflicting requests, concurrent edits, and original-record/version preservation. Synthetic unit cases cover shortfalls, unknowns, overlapping payments, reserves, pending inclusion, payroll cadence/delays, transfers, APR eligibility and simulations. UI fixture/server scripts are test-only and use isolated ports 3001/4201; stop them after visual QA. Optional `PORT`/`FRONTEND_ORIGIN` retain existing defaults.

Payoff results are illustrative monthly-compounding estimates with current minimums held constant, no new purchases/fees, and a one-time extra allocation. They are not lender payoff quotes. Known whole-balance promotional periods with subsequent APRs are supported. An expired, fully known period uses its recorded subsequent APR for ranking and estimates; the ending day itself still uses the promotional APR. Historical period ordering does not change the calculation. Missing terms, overlapping periods, mixed rate scopes and deferred-interest liabilities block definitive ranking/payoff calculations; the engine does not fabricate retroactive interest. Mortgage amortization remains in the existing household view. Payroll timing uses entered calendar schedules and observed delays, not an invented holiday calendar. Conservative monthly reserves can exceed the remaining actual spending need; reviewing them remains a household decision.

### Guided dashboard workflow

Overview keeps a compact cash/payment summary and the next review action above the date-grouped payment schedule. **Cash flow & debt** shows a prioritized checklist when inputs are incomplete and the engine's ranked extra-payment allocation when available. Review links open the existing payment editor, account funds editor, household settings or coverage review. Known zero capacity is distinct from unavailable capacity. Hypothetical amounts retain simulation labels in both views. Forecast settings, detailed evidence and scenario tools open on demand; review and approval boundaries are unchanged.

Draft persistence remains the existing in-memory/private-review workflow. Development did not migrate private drafts into active household versions. Actual local recommendations remain unavailable until stored planner inputs have reviewed coverage, current available funds, stable links, payment observations, buffers and sufficient debt evidence. Previously supplied private evidence was not imported.

### Final verification on October 14, 2026

145 backend tests across 12 suites and 28 frontend tests across 4 files passed. Backend/frontend builds and explicit backend/frontend app/spec TypeScript checks passed. Prisma validation and migrated-test-database schema drift checks passed. Household, financial-records and planner integration suites passed on disposable databases. Browser QA verified desktop/mobile layout, no document overflow at 390px, unsafe simulations, append-only statement corrections and recalculation, and calendar user-reported scheduling labels. A synthetic desktop screenshot is ignored at `notes/screenshots/planner-desktop-synthetic-2026-10-14.jpg`. Temporary QA services were stopped. The original dashboard stylesheet retains its existing size-budget warning.


## Reviewed supplement and reconciliation follow-up — October 14, 2026

`20261014200000_payment_autopay_rule` adds one nullable column to `PaymentObservation`. It was deployed to migrated disposable test databases and then the local development database after a fully readable private backup; all eighteen pre-existing tables retained their rows unchanged. Backup/manifest: ignored `notes/backups/payment-rule-2026-10-14/`. It does not import facts or activate household plans.

The calendar projects recorded enrollment and rule separately from occurrence status. An earlier inferred card cycle with a newer dated requirement gets a reconciliation label, rather than asking again for that newer minimum/date. Unresolved earlier settlement still blocks allocation. An uncertain attempt already reserved in the timeline does not add its minimum again.

Optional household `prepaidCoverage` entries contain `startsOn`, `endsOn`, `sourceRecordId`, and `evidence`. The source must be a separate, positive one-time payment excluded from future forecasting. Coverage must have dated confirmation; it is never derived from a nickname or free-text note. The calendar, next-paycheck funding and main planner exclude covered obligations without deleting historical payments. A separately recorded billing occurrence conflicting with coverage still needs reconciliation. Later rate changes remain separate effective-dated records. The editor changes drafts only; activation keeps the existing review/revision guard.

### Payment supplement contract

- `POST /household/payments/supplement/preview` accepts `{ supplement }` and never writes.
- `POST /household/payments/supplement/approve` accepts `{ supplement, expectedPreviewHash, confirm: true }`.
- `supplement` is `{ schemaVersion: 1, observations: [...] }`. Each observation provides explicit `householdRecordId` and `creditorAccountId` (nullable where appropriate), `cycleKey`, nullable `attemptKey`, `source`, timezone-qualified `observedAt`, and a `facts` object using the manual payment contract above. Separate requirement/enrollment and attempt changes. Omitted fields preserve prior evidence; null is an explicit unknown.
- Review matches against existing local identities and the saved household plan, never names or the staged funding draft. The API does not create accounts, import loan groups, rewrite balances, activate household versions or set external autopay.
- Prior identical fields are skipped regardless of package hash, so previously imported evidence is not replayed. Older conflicting evidence is skipped with an explicit reason; bank-evidence conflicts block approval. Conflicting billing identities and new attempt keys on existing payments require reconciliation or the manual editor.
- The preview hash includes normalized content, the household revision, payment revisions and account identities. Approval rechecks under household/financial/payment locks, appends changes atomically, and records an immutable `FinancialImportBatch` receipt. Identical retries return the receipt; revised or stale previews require a new review. Preview matching and history checks also detect repeats originating outside this adapter.
- This is a **payment-observation supplement adapter**, not a parser for arbitrary ChatGPT financial exports. Complete source exports still require explicit field/date/identity normalization; incomplete pasted fragments cannot be imported directly. Bank transaction matching stays in the separate manual payment workflow.

Cash flow groups warnings into a few expandable topics and records, keeping history reconciliation separate from facts to supply. All underlying blockers remain available and continue to gate allocation. UI supplement review shows changes, skipped fields and provenance, requires explicit confirmation, and invalidates review on input changes.

Follow-up verification: 153 backend tests, 31 frontend tests, both builds, backend TypeScript, Prisma validation, and all three disposable-database integration suites passed. Browser QA exercised invalid JSON, reviewed synthetic import, replay detection, enrollment/status calendar rendering, and 390px layout without document overflow. Actual data review verified six expandable topics and an unconfirmed supplement preview; no actual financial facts were imported. All eighteen actual application tables still match the pre-follow-up data. The pre-existing original-dashboard stylesheet budget warning remains.
