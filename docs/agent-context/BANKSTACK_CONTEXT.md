# BankStack product and financial context

Last updated: 2026-12-20.

## Product goals

BankStack is a personal, single-user finance application. Its purpose is to help the owner save money, stay on top of finances, avoid missed payments, and prevent autopay withdrawals from overdrawing an account.

Priorities:

1. Never miss mortgage, credit card, student loan, or utility payments.
2. Avoid overdrafts and failed autopay withdrawals.
3. Know what must remain in each checking account before the next paycheck.
4. Reduce high-interest debt.
5. Build savings while managing homeownership costs.

Dashboard and Accounts are the primary surfaces. Reuse household planning, account observations, reserve targets, and transactions. Prefer the smallest reliable workflow over additional features or architectural complexity.

## Supported financial data sources

The owner confirmed on 2026-10-12 that paid Plaid access providing the required live financial synchronization is not currently available. BankStack must be usable without a paid bank-data provider. Plaid connections are not prerequisites for account editing, payment forecasting, or household planning. Keep the existing Plaid implementation available for future use; additional Plaid development is deprioritized.

Manual account observations and dated private `financial-context.json` exports are the supported sources for now. ChatGPT Finances snapshots must enter through a reviewed, read-only account-matching and field-change preview, then explicit approval before activation. Preserve provenance, per-field observation dates, nullable unknowns, and financial history. Treat exported facts as user-reported unless independent evidence establishes stronger verification; do not assign bank verification based on the export's origin or a `confirmed` label.

Snapshot import does not establish live bank coverage or prove an autopay withdrawal is funded. Forecasts still require appropriately dated available balances, funding links, payment amounts, withdrawal schedules, and reviewed buffers. BankStack recommends an account-specific buffer when sufficient reviewed transaction history and payment schedules exist; the owner can accept or override it. Withhold numeric recommendations when evidence is incomplete. Required bills, normal spending, variability and payroll-delay contingency must remain separately explained; an estimate never establishes available cash or funded autopay. Continue the existing account-matching review and payment-safety setup independently of Plaid. The review adapter/import approval workflow is a delivery requirement; the existing private preview alone is not an implemented activation endpoint.

## Financial context rules

- Use the latest private `financial-context.json` for user-reported facts. Select evidence by explicit source/effective dates and revisions; a newer file timestamp alone does not establish newer financial facts.
- Prefer verified BankStack records for transaction and balance history. Inspect verification and field provenance rather than assuming database storage means verification.
- Never assume a recent sync means a balance is current. Keep source/effective dates distinct from retrieval, recording, and manual-edit dates.
- Never replace unknown values with zero. Known subtotals and incomplete account coverage cannot establish safe-to-spend money.
- Resolve conflicting records by source, verification, and effective date. Preserve history and report unresolved discrepancies; do not silently merge independent household snapshots with account observations.
- Never execute payments, transfers, or imports without explicit approval for the action. Development approval and schema deployment do not imply import activation.
- If financial context is missing, report the gap instead of guessing. Read available evidence only within the current task's scope.
- Keep personal financial exports out of Git, tracked documentation, synthetic fixtures, and logs. Verify ignore status; already-tracked exports require attention even after an ignore rule is added.

## Private context

Check for private dated exports and ignored review packages under `notes/review/` on the current machine. Earlier exports may contain observation dates and detailed history omitted from later revisions. Keep approval receipts private and verify the target environment independently. No private export or receipt is included in a fresh clone.

## Enrollment and preferred funding

User-confirmed autopay enrollment is separate from withdrawal timing, the actual debited account and creditor posting. Preserve confirmed enrollment when those other facts are unknown. An approved preferred funding arrangement is not evidence of an existing autopay’s debit account. Verify saved bank identities using explicit account confirmation or independent identifiers before activating stable links; a sole nickname match or seed record is insufficient. Draft-only approval never authorizes activating an entire household plan.
