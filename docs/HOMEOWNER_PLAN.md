# Homeowner household plan

The Dashboard now reviews and operates a homeowner household plan. It separates mortgage and other payment obligations from outstanding balances, card-funded purchases, reserve allocations and incomplete information.

## Review and activation

1. Start Bankstack with `npm run dev` and open `/dashboard`.
2. Review the private handoff at `backend/prisma/household-handoff.json`. This file is gitignored; no real financial figures are embedded in source or migrations.
3. Edit unknown or changed facts in the Dashboard. Edits remain an in-memory draft until saved; reloading discards unsaved edits.
4. Choose **Review changes**. Compare with the last approved version and expand original Bankstack records for legacy comparisons.
5. Check the confirmation box and save. Activation creates a new immutable `HouseholdPlanVersion`; it never updates or deletes Account, IncomeSource, RecurringExpense or Transaction rows.

The original dashboard remains at `/previous-dashboard`. Its forecasts and advanced simulations still use the original data. Accounts and Plaid sync also operate on original records; household snapshots are independent and require explicit updates. No automatic matching by nickname is attempted.

Saved versions can be loaded as drafts and restored through the same review and confirmation flow. Concurrent approvals are serialized in Postgres; stale revisions are rejected rather than silently replacing a newer plan.

## Financial rules

- Unknown amount, principal, APR, minimum, date, funding account and contribution remain nullable. No default card minimum or inferred loan principal is inserted.
- Mortgage cash flow includes the total payment once. Escrow and PMI are descriptive components, validated against the payment total. HOA has its own effective start date.
- Confirmed zero obligations need no payment date and do not generate missing-payment warnings. Historical project commitments excluded from forecasts do not require monthly reserve amounts.
- Undated one-time payables are shown as outstanding commitments separately from monthly totals until a payment date is entered.
- Ended rent stays in history. Historical one-time payments do not become recurring expenses. Annual payments need an occurrence date; monthly bills with known amounts but unknown dates remain in totals and are listed as undated.
- Semimonthly income projects two deposits, with month-end dates clamped to the calendar. Imported inferred pay dates and renewal dates are labeled projected. Unverified spousal contributions and variable income are excluded.
- Card-funded bills are reported as new card charges separately from cash outflows. Card minimum payments count once as bank obligations. An unknown bill payment method is provisionally reserved as cash and flagged for review. Full statement payments can exceed the scheduled minimums.
- Balances are snapshots with source and verification metadata. Known cash excludes payment-mechanism accounts; known revolving debt excludes mortgage and other loan principals. Incomplete balances do not produce a net-worth claim.
- Budgets and maintenance reserves count only explicitly entered amounts. The amount remaining before unknown costs is not a safe-to-spend figure.
- Mortgage reconciliation requires matching bank debit and servicer payment for the selected month. Reported paid does not establish reconciliation. Current principal is required for the next twelve amortization estimates; original loan principal is not substituted.
- Owners identify contributions and obligations. Enter household income or household contributions consistently, without adding the same income twice. Shared bills are not automatically split.
- Posted 90-day spending suggestions exclude transfers, repayments, housing mechanisms, known subscriptions, pending transactions and refunds. Home-improvement purchases are separated using conservative category/merchant heuristics. Local history coverage and classification remain unverified; suggestions do not auto-populate budgets. Primary Plaid categories may combine groceries and dining.

## Endpoints and validation

- `GET /household`: active plan or local staged handoff, legacy comparison, recent history.
- `POST /household/preview`: validate draft and produce diff; no writes.
- `POST /household/summary?month=YYYY-MM`: monthly draft schedule, known totals and missing facts; no writes.
- `GET /household/spending-baseline?asOf=YYYY-MM-DD`: observed local spending suggestions; no writes.
- `GET /household/versions/:id`: historical plan.
- `POST /household/approve`: requires `confirm: true`, `expectedRevision` and valid `plan`; creates a version.

The additive migration creates only the household version table. Both schema files are aligned with the runtime Prisma 7 schema.

## Verification

Run backend unit tests and frontend tests/builds as usual. For the database integration test, first migrate a disposable database named with the `_test` suffix, then run `npm run test:household:integration` with that `DATABASE_URL`. The test uses synthetic fixtures and checks confirmation, concurrent approvals, nullable data, immutable history, and unchanged legacy records. It refuses the normal application database.

## Payment calendar

The household Dashboard leads with monthly planning totals and a compact schedule list. A List / Calendar switch opens the month grid. Plan details contains expandable editing categories; History & tools contains saved versions and original-record comparisons. Manual payments needing confirmation and payments with unknown autopay have separate attention lists. Autopay settings never mark a payment paid. Mortgage reported-paid labels require the selected reconciliation month; matching bank/servicer amounts are labeled separately.

Unknown payment amounts remain on known due dates as “Amount unknown.” Bills with missing dates stay in a date-needed list, including those with unknown amounts. Known subtotals do not treat unknown amounts as real zero obligations. Calendar entries open the existing draft editor; review and confirmation requirements remain unchanged.

Optional `dueOn` records an exact next occurrence and overrides monthly due-day inference. It is not repeated into other months. Older saved plans without this field remain valid; clearing it returns to the record's configured recurring schedule. Explicitly linked account observations can supply an exact due date. Scheduled events are not proof a bill is unpaid or overdue. The new debt import remains staged separately until account mapping and activation approval; these calendar changes do not import that data.

### Contextual editors and freshness

Editors show the essentials for the record type first. Advanced options, source verification, effective dates, and mortgage or loan-group history remain collapsible. Household **Save draft** refreshes the selected month and its attention items; the separate review and explicit confirmation still create the saved immutable version. Cancel leaves the previous facts intact.

Needs attention uses stable record IDs and field names. Unlinked records open the household editor with the missing field focused; explicitly linked accounts open Accounts. Accounts has a four-field debt editor, including loans, and submits only changed facts. Account editing and loan-group history retain the financial-record rollout gate; these UI changes do not enable the rollout or apply migrations.

A source balance date, bank sync timestamp, and manual edit timestamp are distinct. Older versions without new optional evidence dates remain valid. Editing a balance clears its previous source date unless the user explicitly supplies a new balance date; editing another field preserves the balance evidence. Legacy and provider-retrieved balances without a verified source date display **Balance date unknown**, even after a recent sync. Unlinked household snapshots remain independent of Accounts.

## Phase 1: Required before next paycheck

The Overview funding panel is independent of the selected planning month: it checks today through the next confirmed semimonthly payday (15th and calendar month end), in America/New_York. A payday withdrawal is reserved before any projected deposit. Each saved bank account is projected separately; savings are not automatically transferred or pooled with checking. No discretionary-spending amount is returned.

Existing household records have optional backward-compatible fields: `fundingAccountId` selects the actual withdrawal/deposit Account ID, `withdrawalOn` supplies one exact withdrawal, `withdrawalDay` supplies a confirmed monthly day, and a cash record's `minimumBuffer` configures its linked checking account. Buffers remain unset until the owner accepts a supported recommendation or enters an override; an explicit zero is allowed. The funding link is separate from `accountId`, which optionally connects a debt record to creditor observations. Both choices remain draft changes until explicit household review and confirmation; no imported records or mappings were activated during development.

Use the payroll editor to choose the deposit account; bill/debt editors to select funding accounts and withdrawal schedules; and cash editors to associate checking buffers. For card-funded purchases, select the credit account: purchases do not also become bank withdrawals. Their debt-payment records cover bank repayments. The advanced creditor selector supports explicit matching without matching nicknames or overwriting the stored household snapshot.

Available funds come from dated account observations. Ledger/current balance and legacy baseline timestamps are insufficient. The Accounts editor offers available funds as an essential field and an explicit checkbox to record a freshly checked, unchanged value. Manual entries remain user-reported, not bank-verified. Manual/provider retrieval timestamps identify when available funds were observed; they do not establish a lender statement date. Older snapshots are shown with their date, but complete funding checks require evidence from today.

The panel shows known withdrawals, entered buffers, protected monthly budgets/reserves, the required total when complete, and the earliest known potential shortfall with the affected account/payment. Full entered monthly reserve amounts are protected conservatively; a savings goal is not automatically treated as an immediate withdrawal. Unknown amounts, dates, payment methods, links, coverage, or available funds make the calculation incomplete. Unlinked original debts are flagged instead of assumed covered.

Populated amounts and withdrawal schedules also require confirmed evidence. Field-specific evidence overrides record evidence; historical, estimated, or unknown evidence prevents a complete required total. An unverified zero does not remove an obligation. Entered schedules remain visible for review, without establishing funding safety or a spending recommendation.

Exact withdrawal dates do not repeat. With an exact due occurrence, supply an exact withdrawal; recurring monthly withdrawal days are not substituted across unrelated months. Annual, one-time, and other nonmonthly obligations need an exact expected withdrawal per occurrence. Past exact dates need review for settlement and the next occurrence.

`GET /household/funding?asOf=YYYY-MM-DD` checks the loaded plan; `POST` at the same URL with `{ plan }` checks a validated draft. Both are read-only and require today's New York date. They reuse the observation projection and household scheduling rules, without adding another service or schema migration.

### Limits pending Phase 1 review

Phase 2 has not started. General payment occurrences do not yet have transaction-linked processing/debited/creditor-posted states. Earlier unreconciled payments stay unresolved rather than recommending another payment or deducting them twice. Existing reconciled mortgage occurrences are excluded from repeated reservation. Pending holds already reflected in available balance cannot yet be matched to projected withdrawals; known schedules may conservatively reserve those funds again. The UI calls these potential shortfalls, not instructions to pay or transfer.

Drafts remain in memory and can be lost on refresh. This phase does not implement bank synchronization, import activation, automatic transfers, or autopay changes. The previous dashboard remains an aggregate strategy simulation, not the funding-safety source; its projected savings deductions now persist across subsequent days and paychecks.

## Checking buffer recommendations

The read-only funding response includes a recommendation per checking account, recalculated from current observations, household inputs and posted transactions on refresh. Optional cash-record fields `spendingHistoryStartsOn`, `spendingHistoryEndsOn` and `spendingHistoryReviewed` declare explicitly reviewed coverage, rather than inferring completeness from transaction timestamps. Changing either date clears that confirmation in the editor. Older household versions remain valid; no migration is required.

A numeric recommendation requires complete reviewed coverage over the last 90 days through yesterday, at least four complete semimonthly periods and four identifiable employment deposits to the confirmed payroll account, and complete obligation amounts/schedules/coverage. Transfers, refunds, repayments, pending/removed transactions and project/renovation expenses are excluded. Classification heuristics require review; unmatched deposits or unclassified spending can prevent a recommendation. Each account is analyzed independently.

The breakdown shows median normal spending until payday, the offset for budgets already protected, the positive 90th-percentile spending difference, and spending plus scheduled bills during a payroll-delay scenario. That scenario uses the greater of observed delay and two business days, includes weekends, and does not model holidays. Confidence is moderate at most. Available balances are still required to establish funding safety even when an estimated buffer can be calculated.

Review suggested buffer opens the existing cash editor. Accepting or overriding it follows normal draft review and explicit household confirmation. Refreshing recommendations never overwrites the chosen threshold. `preferredFundingAccount` labels a single explicitly linked checking record, and `paymentIntermediary` preserves routing separately from the bank funding account. Neither confirms external enrollment. Undated withdrawals are shown separately; bill due dates never substitute for withdrawal evidence.

## Cash allocation planner (October 14, 2026)

The full application implementation was authorized on October 14, superseding the earlier phase-by-phase development gate. Dashboard now includes payment-observation review, account-specific 30/60/90-day forecasts, payroll schedules, protected reserves, avalanche allocation and hypothetical simulations. See [the planner guide](CASH_ALLOCATION_PLANNER.md) for the migration, APIs, evidence rules and limits. Existing `/household/funding` remains the separate next-paycheck check and buffer suggestion surface; its earlier limitations do not describe the new planner's payment observation model. Actual financial evidence import and existing-draft activation remain separate approval boundaries.
