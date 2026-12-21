# BankStack Simplification Initiative

## Why This Exists

Current usage pattern is clear:

- Frequent: `/accounts`
- Frequent: `/dashboard` (calendar workflow)
- Rare: `/payoff-calculator`
- Rare: `/debt-plan`
- Low value (today): deeper Plaid-dependent surfaces for non-paid Plaid usage

Goal: reduce navigation clutter and decision fatigue while preserving useful setup groundwork.

## Product Principle

Keep the app optimized for a single weekly loop:

1. Update account/payment facts in Accounts.
2. Review due dates and required payments in Dashboard Calendar.
3. Ignore advanced strategy tools unless explicitly needed.

If a screen does not support that loop, it should be secondary, hidden, or merged.

## Decisions Framework

Each page/feature should be one of:

- Keep Primary: visible in top-level nav.
- Keep Secondary: accessible but out of top-level nav.
- Merge: fold into an existing primary surface.
- Retire: remove route/UI and keep code in history.

Decision criteria:

- Weekly usage frequency
- Contribution to required payment execution
- Data reliability without paid Plaid
- Cognitive cost in navigation and onboarding

## Recommended IA (Information Architecture)

Primary nav:

- Dashboard
- Accounts

Secondary tools (hidden from main nav, optional access):

- Transactions
- Payoff Calculator
- Debt Plan

Optional access pattern:

- Add a "More Tools" section within Dashboard Overview, not the left nav.

## Scope Plan

### Phase 1: Navigation Declutter (low risk)

- Remove `Payoff Calculator` and `Debt Plan` from sidebar nav.
- Keep routes functional for direct links/bookmarks.
- Add a small "Advanced Tools" card in Dashboard Overview with links.

Success criteria:

- Fewer top-level choices in sidebar.
- No breakage for existing route URLs.

### Phase 2: Workflow Consolidation (medium risk)

- Move any must-keep insights from payoff/debt-plan into Dashboard support panels.
- Add one quick action from Accounts to open Dashboard Calendar context.

Success criteria:

- Users can complete weekly loop without visiting secondary routes.

### Phase 3: Route Retirement Candidate Review (optional)

- If secondary routes remain unused for 2-4 weeks, retire route links and components.
- Keep backend strategy endpoints if still useful for internal calculations.

Success criteria:

- Smaller frontend surface area with no loss in core loop utility.

## Non-Goals

- Removing Plaid integration setup.
- Re-architecting backend modules.
- Rewriting debt logic.

## Risks And Mitigations

Risk: Hiding tools may block occasional advanced usage.
Mitigation: Keep route access and place links in Dashboard "Advanced Tools" section.

Risk: Confusion during transition.
Mitigation: Add one release note in README and APP_ARCHITECTURE.

Risk: Premature deletion.
Mitigation: Hide first, retire later after observation period.

## Execution Checklist

- [x] Phase 1 PR: nav declutter + advanced tools entry point
- [x] Phase 1 QA: verify routes still reachable directly
- [ ] Phase 2 PR: merge required insights into Dashboard
- [ ] Phase 3 decision: retire or keep secondary routes

## Phase 1 Implementation Status

Implemented in the `initiative/simplify-surface-area` branch:

- Sidebar now keeps only primary workflow surfaces: Dashboard and Accounts.
- `transactions`, `payoff-calculator`, and `debt-plan` routes are still reachable directly.
- Dashboard Overview now includes an "Advanced Tools" section linking to secondary pages.

## Recurring Data Principle

Transaction-page visibility is a UX decision, not a data-model decision.

- Recurring monthly obligations should remain backend-first inputs (`RecurringExpense` / cashflow endpoints).
- Strategy and calendar planning should continue to rely on recurring obligations even if transaction history is rarely visited.

## Owner Notes

Keep implementation bias toward subtraction, not new controls.
Prefer changing labels and placement over building new components.

## Dashboard readability pass

Dashboard now opens with a monthly overview: four planning totals, compact payment checks, and a list/calendar switch. List is the default; the calendar remains available. Plan details contains expandable record categories and draft edits. History & tools contains prior versions, original-record comparisons, and advanced routes. Mortgage statement details and household allocations open on demand. The navigation becomes a horizontal bar on narrow screens. Accounts adds name/bank search and expandable credit/payment details.

The layout draws on Monarch's recurring list/calendar views, YNAB's priority-focused Spotlight, and Copilot's clear summaries. Financial calculations, nullable unknowns, source evidence, draft review and explicit confirmation are preserved. This is a presentation change; it does not activate a handoff or the financial-records rollout.

October 22 follow-up: the payment list now groups items by day, gives amounts a consistent right edge, and separates payment method from occurrence status. Cash flow & debt leads with protected cash capacity, a short next-step checklist when blocked, and the calculated avalanche allocation when inputs permit it. Forecast settings and secondary tools are collapsed. Simulations and zero capacity have explicit labels. The updated shell uses consistent vector icons and clearer typography. All review actions retain the existing financial approval boundaries.

### Contextual editors and freshness

Editors show the essentials for the record type first. Advanced options, source verification, effective dates, and mortgage or loan-group history remain collapsible. Household **Save draft** refreshes the selected month and its attention items; the separate review and explicit confirmation still create the saved immutable version. Cancel leaves the previous facts intact.

Needs attention uses stable record IDs and field names. Unlinked records open the household editor with the missing field focused; explicitly linked accounts open Accounts. Accounts has a four-field debt editor, including loans, and submits only changed facts. Account editing and loan-group history retain the financial-record rollout gate; these UI changes do not enable the rollout or apply migrations.

A source balance date, bank sync timestamp, and manual edit timestamp are distinct. Older versions without new optional evidence dates remain valid. Editing a balance clears its previous source date unless the user explicitly supplies a new balance date; editing another field preserves the balance evidence. Legacy and provider-retrieved balances without a verified source date display **Balance date unknown**, even after a recent sync. Unlinked household snapshots remain independent of Accounts.
