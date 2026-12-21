# BankStack agent context

Last updated 2026-12-20 (local time).

## Mac handoff

The working tree on main contained the household Dashboard, Accounts changes, financial record history, payment and transaction review, funding and allocation tools, UI updates, tests and six migrations. These changes are grouped on `codex/household-financial-records`. See [product context](agent-context/BANKSTACK_CONTEXT.md), [household planning](HOMEOWNER_PLAN.md), [financial records](FINANCIAL_RECORDS_MIGRATION.md) and [cash allocation](CASH_ALLOCATION_PLANNER.md).

Both builds passed locally, with stylesheet budget warnings for Dashboard and Household. All 200 backend and 58 frontend unit tests passed. Database integration and browser checks were not repeated for this handoff.

This was a source-only handoff. No data changes, imports, approvals or deployments were performed. Unlinked household snapshots remain independent of original Accounts. Earlier approvals are limited to their recorded scopes. Outstanding payment evidence remains staged. Verify funding identities, source dates, available funds, coverage and settlement before relying on projections.

On the new Mac, check local configuration, database identity, migration status and feature flags before starting the app. Git excludes private exports, local database contents, credentials and review packages. Prior detailed checkpoints and two historical stash patches are preserved locally under `notes/mac-handoff-2026-12-20/`. Review private receipts separately if available. Treat missing evidence as unknown.

## How to use this file

1. Read this file and `AGENTS.md` at task start and after context compaction.
2. Read the latest user request; it determines the active task and authorization. A proposed next step here is not an instruction to implement it.
3. Inspect `git status --short` and the relevant implementation. Re-check database targets, migration status, feature flags, and listeners when the task depends on them. Never print credentials.
4. Verify claims against the linked code or private evidence before relying on them. If evidence is absent, say “not verified” rather than inventing a fact.
5. Update this checkpoint after meaningful work. Keep it short, replace superseded state, and preserve unresolved issues until verified fixed. Do not store a conversation transcript.

Code establishes implementation behavior; dated checks establish what was observed in a particular environment. Neither establishes that a financial fact is current or bank-verified. If documentation conflicts with code, investigate and record the discrepancy.

## Checkpoint maintenance template

When updating, replace the affected sections using:

- **Outcome:** what actually changed; implemented versus proposed.
- **Evidence:** date, environment, relevant files/endpoints, and checks actually run.
- **Data state:** staged versus approved, linked versus independent; any writes performed.
- **Open issues:** unresolved failures or limitations, with source locations.
- **Next step:** smallest remaining task and any required user decision.

Keep volatile facts dated, private facts out, and historical authorization scoped. This file reduces context loss; it cannot substitute for verification.
