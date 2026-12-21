import { compareDebt } from '../debt/debt-ranking';
import { Prisma } from '@prisma/client';
import type { FinancialAccount } from '../financial-records/financial-records.rules';
import type { DebtRatePeriod, MortgageDetails } from '@prisma/client';
export type PlanningAccount = FinancialAccount & {
  ratePeriods: DebtRatePeriod[];
  mortgageTerms?: MortgageDetails | null;
};
import type {
  HouseholdPlan,
  HouseholdRecord,
  Evidence,
} from './household.types';
import type {
  PaymentState,
  PaymentFacts,
  PaymentEvidence,
  PlannerOptions,
  PlannerResult,
  PlannerAccount,
  PlannerEvent,
} from './household.planner.types';
import { fundingDate } from './household.funding';
import { isPayrollDeposit, BufferTransaction } from './household.buffer';
import {
  addDays,
  monthsInRange,
  occurrenceDates,
  incomeOccurrences,
  prepaidOn,
  clampedDay,
} from './household.schedule';
const D = (v: string | number) => new Prisma.Decimal(v);
const sum = (values: (string | number)[]) =>
  values.reduce<Prisma.Decimal>((s, v) => s.plus(v), D(0));
const fixed = (v: Prisma.Decimal) => v.toFixed(2);
const unique = (values: string[]) => [...new Set(values)];
const evidenceDay = (e: PaymentEvidence | undefined) =>
  e ? fundingDate(new Date(e.observedAt)) : null;
const amountOf = (
  a: FinancialAccount,
  field: 'currentBalance' | 'availableBalance' | 'minimumPayment' | 'apr',
) => (a[field] == null ? null : (a.exact[field] ?? String(a[field])));

function applicableRateApr(
  periods: DebtRatePeriod[],
  on: string,
): string | null {
  const day = (value: Date) => value.toISOString().slice(0, 10);
  const active = periods.filter(
    (p) =>
      (!p.startsAt || day(p.startsAt) <= on) &&
      (!p.endsAt || day(p.endsAt) >= on),
  );
  let period: DebtRatePeriod | undefined;
  let expired = false;
  if (active.length === 1) period = active[0];
  else if (!active.length) {
    const completed = periods
      .filter((p) => p.endsAt && day(p.endsAt) < on)
      .sort((a, b) => b.endsAt!.getTime() - a.endsAt!.getTime());
    period = completed[0];
    expired = true;
    // Conflicting historical periods cannot establish which subsequent rate applies.
    if (
      period &&
      completed
        .slice(1)
        .some(
          (p) => !period!.startsAt || day(p.endsAt!) >= day(period!.startsAt),
        )
    )
      return null;
  }
  if (
    !period ||
    period.scope !== 'whole_balance' ||
    period.deferredInterest !== false ||
    !period.startsAt ||
    period.apr === null
  )
    return null;
  return (expired ? period.subsequentApr : period.apr)?.toString() ?? null;
}

// All money arithmetic in this engine is decimal; dates are calendar dates in New York.
export function householdPlanner(
  plan: HouseholdPlan,
  accounts: PlanningAccount[],
  payments: PaymentState[],
  options: PlannerOptions,
  storageEnabled: boolean,
  transactions: BufferTransaction[] = [],
): PlannerResult {
  const start = options.asOf,
    end = addDays(start, options.horizonDays - 1);
  const reviewed = (e: Evidence | undefined) =>
    !!e && e.status === 'confirmed' && !!e.observedOn && e.observedOn <= start;
  const validEvidence = (e: PaymentEvidence | undefined) =>
    !!e &&
    ['user_reported', 'bank_verified'].includes(e.verification) &&
    evidenceDay(e)! <= start &&
    evidenceDay(e)! >= addDays(start, -45);
  const futureSimulation =
    options.mode === 'hypothetical' && options.proposedOn > start;
  plan = structuredClone(plan);
  // Account-only observations explicitly identify a creditor; project its recurrence
  // without activating or matching an unlinked household snapshot by name.
  for (const account of accounts.filter(
    (a) =>
      a.debtKind &&
      !a.archivedAt &&
      payments.some((p) => p.creditorAccountId === a.id),
  )) {
    if (
      plan.records.some(
        (r) =>
          r.kind === 'debt' &&
          (r.accountId === account.id ||
            payments.some(
              (p) =>
                p.creditorAccountId === account.id &&
                p.householdRecordId === r.id,
            )),
      )
    )
      continue;
    plan.records.push({
      id: `account:${account.id}`,
      name: account.name,
      kind: 'debt',
      category: account.debtKind ?? 'debt',
      owner: account.owner ?? 'Household',
      accountId: account.id,
      fundingAccountId: null,
      amount: account.minimumPayment,
      balance: account.currentBalance,
      apr: account.apr,
      target: null,
      promoEndsOn: null,
      day: account.dueDayOfMonth,
      payDays: [],
      frequency: account.dueDayOfMonth != null ? 'monthly' : 'unknown',
      startsOn: null,
      endsOn: null,
      occurrenceOn: null,
      fundingAccount: null,
      paymentMethod: 'bank',
      autopay: null,
      includeInForecast: true,
      mortgage: null,
      evidence: {
        status: 'unknown',
        observedOn: null,
        source: 'Explicit account payment observations',
        notes: '',
      },
      fieldEvidence: {},
    });
  }
  for (const record of plan.records.filter(
    (r) => r.kind === 'debt' && r.accountId,
  )) {
    const account = accounts.find((a) => a.id === record.accountId);
    if (!account) continue;
    record.amount =
      account.debtKind === 'mortgage'
        ? account.mortgageTerms?.totalPayment == null
          ? null
          : Number(account.mortgageTerms.totalPayment)
        : account.minimumPayment;
    record.day = account.dueDayOfMonth;
    record.dueOn = account.dueDate?.toISOString().slice(0, 10) ?? null;
    for (const [key, source] of Object.entries(account.fieldSources)) {
      const field =
        key === 'minimumPayment'
          ? 'amount'
          : key === 'dueDate'
            ? 'dueOn'
            : key === 'dueDayOfMonth'
              ? 'day'
              : key;
      record.fieldEvidence[field] = {
        status:
          source.verification === 'bank_verified' ? 'confirmed' : 'estimate',
        observedOn: source.effectiveAt.toISOString().slice(0, 10),
        source: source.source,
        notes: source.verification,
      };
    }
  }
  const global: string[] = [];
  if (
    !plan.cashflowCoverage?.reviewed ||
    plan.cashflowCoverage.startsOn > start ||
    plan.cashflowCoverage.endsOn < end
  )
    global.push(
      'Review complete household coverage through the horizon: bills, debt minimums, groceries, transportation, maintenance and reserves.',
    );
  const payrollEvidence: PlannerResult['payrollEvidence'] = plan.records
    .filter((r) => r.kind === 'income')
    .map((r) => {
      const deposits = transactions
        .filter(
          (t) =>
            t.accountId === r.fundingAccountId && isPayrollDeposit(t, r.name),
        )
        .sort((a, b) => a.date.getTime() - b.date.getTime());
      const schedule = occurrenceDates(
        r,
        addDays(start, -120),
        // Include the next monthly payday only for matching early deposits;
        // this calendar never credits projected income to opening cash.
        addDays(start, 32),
      );
      const delays = deposits.map((t) => {
        const date = t.date.toISOString().slice(0, 10);
        const depositDay = Date.parse(date + 'T00:00:00Z');
        const nearest = [...schedule].sort(
          (a, b) =>
            Math.abs(Date.parse(a + 'T00:00:00Z') - depositDay) -
            Math.abs(Date.parse(b + 'T00:00:00Z') - depositDay),
        )[0];
        return nearest
          ? Math.min(
              30,
              Math.max(
                0,
                Math.round(
                  (depositDay - Date.parse(nearest + 'T00:00:00Z')) / 86400000,
                ),
              ),
            )
          : 0;
      });
      const last = deposits.at(-1);
      return {
        recordId: r.id,
        accountId: r.fundingAccountId ?? null,
        deposits: deposits.length,
        lastDate: last?.date.toISOString().slice(0, 10) ?? null,
        lastAmount: last ? fixed(D(last.amount).abs()) : null,
        observedDelayDays: deposits.length >= 4 ? Math.max(0, ...delays) : 0,
        notes:
          'Local posted employer/category evidence requires classification review; historic amounts are suggestions, never received future income.',
      };
    });
  const unverified: PlannerResult['unverified'] = [];
  const banks = accounts.filter(
    (a) => a.type === 'depository' && !a.archivedAt,
  );
  const rows: PlannerAccount[] = banks.map((a) => {
    const source = a.fieldSources.availableBalance;
    const sourceDate =
      source && !['legacy', 'provider_undated'].includes(source.verification)
        ? source.source === 'manual account edit' ||
          source.source.startsWith('Plaid retrieval')
          ? fundingDate(source.effectiveAt)
          : source.effectiveAt.toISOString().slice(0, 10)
        : null;
    const fresh =
      sourceDate === start &&
      !!source &&
      ['user_reported', 'provider_reported', 'bank_verified'].includes(
        source.verification,
      );
    const setting = plan.records.find(
      (r) => r.kind === 'cash' && r.fundingAccountId === a.id,
    );
    const enteredBuffer =
      setting?.protectedCashBuffer ?? setting?.minimumBuffer;
    let buffer = enteredBuffer == null ? null : String(enteredBuffer);
    if (
      options.mode === 'hypothetical' &&
      options.fundingAccountId === a.id &&
      options.bufferOverride !== null
    )
      buffer = options.bufferOverride;
    const blockers: string[] = [];
    if (a.currency !== 'USD')
      blockers.push('Currency conversion is unavailable.');
    if (!fresh || a.availableBalance === null)
      blockers.push('Same-day source-dated available funds are required.');
    if (!['checking', 'savings'].includes(a.subtype ?? ''))
      blockers.push('Confirm bank account subtype.');
    if (buffer === null)
      blockers.push(
        'Choose a protected cash buffer; unset is different from zero.',
      );
    return {
      accountId: a.id,
      name: a.name,
      openingAvailable:
        fresh && a.currency === 'USD' ? amountOf(a, 'availableBalance') : null,
      evidence: {
        observedOn: sourceDate,
        source: source?.source ?? null,
        verification: source?.verification ?? null,
      },
      buffer,
      reserves: '0.00',
      requiredPayments: null,
      knownRequired: '0.00',
      projectedIncome: '0.00',
      lowestBalance: null,
      lowestConfirmedBalance: null,
      earliestShortfall: null,
      blockers,
      timeline: [],
      daily: [],
      safeExtra: null,
    };
  });
  if (!rows.length) global.push('No bank funding accounts are available.');
  if (!storageEnabled)
    global.push(
      'Payment observation storage is not enabled; apply and review the additive migration before verification.',
    );
  const rowFor = (id: string | null | undefined) =>
    rows.find((a) => a.accountId === id);
  const issue = (
    r: HouseholdRecord | null,
    p: PaymentState | null,
    reason: string,
    fundingId?: string | null,
  ) => {
    const name = r?.name ?? p?.name ?? 'Obligation';
    const target = rowFor(fundingId);
    (target?.blockers ?? global).push(`${name}: ${reason}`);
    unverified.push({
      recordId: r?.id ?? null,
      occurrenceId: p?.id ?? null,
      name,
      dueOn: p?.requirement.dueOn ?? r?.dueOn ?? null,
      reason,
    });
  };
  const append = (
    id: string | null | undefined,
    event: Omit<PlannerEvent, 'balanceAfter' | 'confirmedAfter'>,
  ) => {
    const row = rowFor(id);
    if (!row) {
      global.push(`${event.name}: funding or destination account unresolved.`);
      return;
    }
    if (row.timeline.some((existing) => existing.id === event.id)) return;
    row.timeline.push({ ...event, balanceAfter: null, confirmedAfter: null });
  };
  const zeroDebtVerified = (a: PlanningAccount) =>
    a.currentBalance === 0 &&
    !!a.fieldSources.currentBalance &&
    ['user_reported', 'bank_verified', 'provider_reported'].includes(
      a.fieldSources.currentBalance.verification,
    );
  const covered = new Set<string>();
  let nextMortgage: PlannerResult['household']['nextMortgage'] = null;
  let nextPaycheck: string | null = null;
  let minimumTotal = D(0),
    minimumComplete = true,
    incomeComplete = true;
  const protectedNames: string[] = [];
  // Budgets/reserves are protected in full for each covered month, not exposed as available surplus.
  for (const r of plan.records.filter(
    (r) => ['project', 'budget'].includes(r.kind) && r.includeInForecast,
  )) {
    const months = monthsInRange(start, end).filter(
      (m) =>
        (!r.startsOn || r.startsOn <= clampedDay(m, 31)) &&
        (!r.endsOn || r.endsOn >= `${m}-01`),
    );
    if (!months.length) continue;
    const row = rowFor(r.fundingAccountId);
    if (!row) issue(r, null, 'Reserve funding account is unresolved.');
    if (r.amount === null || !reviewed(r.fieldEvidence.amount ?? r.evidence))
      issue(r, null, 'Reserve amount needs dated review.', r.fundingAccountId);
    if (row && r.amount !== null)
      row.reserves = fixed(
        D(row.reserves).plus(D(r.amount).times(months.length)),
      );
    protectedNames.push(`${r.name} (${months.length} monthly reserves)`);
  }
  // Expected payroll always remains projected, including a payroll supported by historic deposits.
  for (const r of plan.records.filter(
    (r) => r.kind === 'income' && r.includeInForecast,
  )) {
    const dates = occurrenceDates(r, start, addDays(end, 0));
    if (
      !dates.length &&
      (r.frequency === 'unknown' || !r.endsOn || r.endsOn >= start)
    ) {
      incomeComplete = false;
      global.push(
        `${r.name}: pay schedule has no dated occurrences in this horizon.`,
      );
    }
    const recurring = ['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(
      r.frequency,
    );
    const scheduleField = ['weekly', 'biweekly'].includes(r.frequency)
      ? 'anchorOn'
      : r.frequency === 'semimonthly'
        ? 'payDays'
        : r.frequency === 'monthly'
          ? 'day'
          : 'occurrenceOn';
    for (const { date, deposit } of incomeOccurrences(r, start, end)) {
      if (
        !deposit &&
        (!reviewed(r.evidence) ||
          (recurring &&
            !reviewed(r.fieldEvidence[scheduleField] ?? r.evidence)))
      ) {
        incomeComplete = false;
        global.push(
          `${r.name}: recurring income and payroll cadence need dated confirmation.`,
        );
        continue;
      }
      const amount = deposit ? deposit.amount : r.amount;
      const id = deposit ? deposit.fundingAccountId : r.fundingAccountId;
      if (!deposit && !reviewed(r.fieldEvidence.amount ?? r.evidence)) {
        incomeComplete = false;
        global.push(`${r.name}: expected payroll amount lacks dated review.`);
        continue;
      }
      if (deposit && !reviewed(deposit.evidence)) {
        incomeComplete = false;
        global.push(`${r.name}: expected deposit needs review.`);
        continue;
      }
      const delayed = addDays(
        date,
        Math.max(
          r.payrollDelayDays ?? 0,
          payrollEvidence.find((p) => p.recordId === r.id)?.observedDelayDays ??
            0,
        ) + options.payrollDelayDays,
      );
      if (delayed > end) continue;
      if (amount === null) {
        incomeComplete = false;
        global.push(`${r.name}: payroll amount is unknown.`);
      }
      if (!rowFor(id)) {
        incomeComplete = false;
        global.push(`${r.name}: deposit account unresolved.`);
      }
      if (!nextPaycheck || delayed < nextPaycheck) nextPaycheck = delayed;
      append(id, {
        id: `income:${r.id}:${date}:${deposit?.id ?? ''}`,
        recordId: r.id,
        occurrenceId: null,
        date: delayed,
        name: r.name,
        kind: 'income',
        amount: amount === null ? null : fixed(D(amount)),
        basis: 'projected',
        status: 'expected',
        dueOn: null,
      });
    }
  }
  const matchedPayments = new Set<string>();
  const process = (
    r: HouseholdRecord | null,
    p: PaymentState | null,
    due: string | null,
  ) => {
    if (p) matchedPayments.add(p.id);
    const name = r?.name ?? p!.name;
    const creditor = accounts.find(
      (a) => a.id === (r?.accountId ?? p?.creditorAccountId),
    );
    if (creditor) covered.add(creditor.id);
    const recordId = r?.id ?? null;
    const facts = p?.requirement ?? {};
    let required: string | null = Object.hasOwn(facts, 'minimumDue')
      ? (facts.minimumDue ?? null)
      : creditor
        ? creditor.debtKind === 'mortgage'
          ? (creditor.mortgageTerms?.totalPayment?.toString() ?? null)
          : amountOf(creditor, 'minimumPayment')
        : r?.amount == null
          ? null
          : String(r.amount);
    const requirementEvidence = p?.evidence.minimumDue;
    if (
      creditor &&
      required !== null &&
      creditor.minimumPayment !== null &&
      creditor.fieldSources.minimumPayment &&
      requirementEvidence &&
      creditor.fieldSources.minimumPayment.effectiveAt.toISOString() >=
        requirementEvidence.observedAt &&
      !D(required).eq(amountOf(creditor, 'minimumPayment')!)
    )
      issue(
        r,
        p,
        'Account minimum and statement requirement conflict; review their source dates before allocating cash.',
        r?.fundingAccountId,
      );
    if (
      p?.requirement.dueOn &&
      creditor?.dueDate &&
      creditor.fieldSources.dueDate &&
      p.evidence.dueOn &&
      creditor.fieldSources.dueDate.effectiveAt.toISOString() >=
        p.evidence.dueOn.observedAt &&
      creditor.dueDate.toISOString().slice(0, 10) !== p.requirement.dueOn
    )
      issue(
        r,
        p,
        'Account due date and statement occurrence conflict.',
        r?.fundingAccountId,
      );
    const requiredReviewed = Object.hasOwn(facts, 'minimumDue')
      ? validEvidence(requirementEvidence)
      : r
        ? reviewed(r.fieldEvidence.amount ?? r.evidence) &&
          (!creditor ||
            creditor.fieldSources.minimumPayment?.verification ===
              'bank_verified')
        : false;
    const change =
      options.mode === 'hypothetical'
        ? options.obligationChanges.find((c) => c.recordId === recordId)
        : null;
    if (change) required = change.amount;
    const dueOn = Object.hasOwn(facts, 'dueOn') ? (facts.dueOn ?? null) : due;
    const dueReviewed = Object.hasOwn(facts, 'dueOn')
      ? validEvidence(p?.evidence.dueOn)
      : r
        ? reviewed(
            r.fieldEvidence[
              r.dueOn
                ? 'dueOn'
                : r.occurrenceOn
                  ? 'occurrenceOn'
                  : ['weekly', 'biweekly'].includes(r.frequency)
                    ? 'anchorOn'
                    : 'day'
            ] ?? r.evidence,
          )
        : false;
    const fundingId =
      r?.fundingAccountId ??
      p?.attempts.find((a) => a.facts.fundingAccountId)?.facts.fundingAccountId;
    const isDebt = r?.kind === 'debt' || !!creditor;
    if (required === null || !requiredReviewed) {
      issue(
        r,
        p,
        'Required amount is unknown or lacks reviewed source evidence.',
        fundingId,
      );
      minimumComplete = false;
    }
    if (dueOn === null || !dueReviewed) {
      issue(r, p, 'Due date is unknown or unreviewed.', fundingId);
      if (isDebt) minimumComplete = false;
    }
    if (required !== null && isDebt && dueOn && dueOn >= start && dueOn <= end)
      minimumTotal = minimumTotal.plus(required);
    if (
      (r?.category === 'mortgage' || creditor?.debtKind === 'mortgage') &&
      (!dueOn || dueOn >= start)
    ) {
      const mortgageDate =
        p?.attempts
          .map((a) => a.facts.withdrawalOn)
          .filter((date): date is string => !!date && date >= start)
          .sort()[0] ??
        r?.withdrawalOn ??
        dueOn;
      if (
        !nextMortgage ||
        (mortgageDate &&
          (!nextMortgage.date || mortgageDate < nextMortgage.date))
      )
        nextMortgage = { name, date: mortgageDate, amount: required };
    }
    if (required !== null && D(required).isZero() && requiredReviewed) return;
    protectedNames.push(name);
    let credited = D(0),
      scheduledCoverage = D(0);
    const attempts = p?.attempts ?? [];
    for (const attempt of attempts) {
      const a = attempt.facts;
      const status = a.status ?? 'unknown';
      if (['failed', 'canceled', 'not_scheduled'].includes(status)) continue;
      const target = a.fundingAccountId;
      const date = a.withdrawalOn ?? null;
      const originalAmount = a.scheduledAmount ?? null;
      const attemptTotal = sum(
        attempts
          .filter((t) =>
            ['scheduled', 'pending'].includes(t.facts.status ?? ''),
          )
          .map((t) => t.facts.scheduledAmount ?? '0'),
      );
      const amount =
        change &&
        change.amount !== null &&
        originalAmount !== null &&
        attemptTotal.gt(0)
          ? fixed(
              D(change.amount)
                .times(originalAmount)
                .div(attemptTotal)
                .toDecimalPlaces(2),
            )
          : originalAmount;
      const posting = a.creditorPostedAmount ?? null;
      const reflected = a.pendingIncluded === 'yes';
      const bankDate = a.bankDebitOn ?? null;
      const bankAmount = a.bankDebitAmount ?? null;
      const evidencedDebit =
        bankDate !== null &&
        bankDate <= start &&
        bankAmount !== null &&
        validEvidence(attempt.evidence.bankDebitAmount) &&
        validEvidence(attempt.evidence.bankDebitOn);
      const postingProven =
        posting !== null &&
        a.creditorPostedOn != null &&
        a.creditorPostedOn <= start &&
        validEvidence(attempt.evidence.creditorPostedAmount) &&
        validEvidence(attempt.evidence.creditorPostedOn);
      if (status === 'posted') {
        if (
          postingProven &&
          evidencedDebit &&
          target &&
          rowFor(target)?.openingAvailable !== null &&
          (reflected || bankDate! < start)
        ) {
          credited = credited.plus(posting!);
          continue;
        }
        issue(
          r,
          p,
          'Posted status needs creditor amount/date and bank-debit inclusion evidence.',
          target,
        );
      }
      if (status === 'unknown' || !validEvidence(attempt.evidence.status))
        issue(r, p, 'Actual payment scheduling is unverified.', target);
      if (
        status === 'pending' &&
        !['yes', 'no'].includes(a.pendingIncluded ?? 'unknown')
      )
        issue(
          r,
          p,
          'Pending debit inclusion in available funds is unknown.',
          target,
        );
      if (
        amount === null ||
        date === null ||
        !target ||
        !validEvidence(attempt.evidence.scheduledAmount) ||
        !validEvidence(attempt.evidence.withdrawalOn) ||
        !validEvidence(attempt.evidence.fundingAccountId)
      )
        issue(
          r,
          p,
          'Attempt amount, withdrawal date and funding account require review.',
          target,
        );
      if (date && dueOn && date > dueOn)
        issue(
          r,
          p,
          'Scheduled withdrawal is after the due date; timely payment is unresolved.',
          target,
        );
      if (date && date < start && status !== 'pending')
        issue(
          r,
          p,
          'Earlier withdrawal has unresolved bank settlement.',
          target,
        );
      if (
        amount !== null &&
        (['scheduled', 'pending', 'posted'].includes(status) ||
          (status === 'unknown' &&
            !!date &&
            date >= start &&
            date <= end &&
            !!rowFor(target)))
      )
        // An uncertain attempt already reserved below must not reserve its minimum twice.
        // The scheduling blocker above remains, so enrollment cannot enable allocation.
        scheduledCoverage = scheduledCoverage.plus(amount);
      if (reflected && (status === 'pending' || status === 'posted')) {
        if (
          !target ||
          rowFor(target)?.openingAvailable === null ||
          !validEvidence(attempt.evidence.pendingIncluded) ||
          evidenceDay(attempt.evidence.pendingIncluded) !== start
        )
          issue(
            r,
            p,
            'Pending balance inclusion needs same-day review against the opening available balance.',
            target,
          );
        continue;
      }
      if (date && date >= start && date <= end)
        append(target, {
          id: `attempt:${p!.id}:${attempt.key}`,
          recordId,
          occurrenceId: p!.id,
          date,
          name: `${name} · ${attempt.key}`,
          kind: 'withdrawal',
          amount: amount === null ? null : fixed(D(amount).neg()),
          basis: change
            ? 'hypothetical'
            : attempt.evidence.scheduledAmount?.verification === 'bank_verified'
              ? 'bank_verified'
              : 'user_reported',
          status,
          dueOn,
        });
      else if (status === 'pending' && !reflected)
        issue(
          r,
          p,
          'Pending debit withdrawal date needs settlement review.',
          target,
        );
    }
    const remainder =
      required === null
        ? null
        : Prisma.Decimal.max(
            D(required).minus(credited).minus(scheduledCoverage),
            0,
          );
    if (!attempts.length || remainder === null || remainder.gt(0)) {
      const withdrawal =
        r?.withdrawalOn ??
        (r?.withdrawalDay != null &&
        r.frequency === 'monthly' &&
        !r.dueOn &&
        dueOn
          ? clampedDay(dueOn.slice(0, 7), r.withdrawalDay)
          : null);
      issue(
        r,
        p,
        !attempts.length
          ? 'Actual payment arrangement is unverified; enrollment alone is insufficient.'
          : 'Required payment is not fully covered by reviewed attempts.',
        fundingId,
      );
      if (withdrawal && withdrawal >= start && withdrawal <= end)
        append(fundingId, {
          id: r?.withdrawalOn
            ? `required:${recordId}:withdrawal:${r.withdrawalOn}`
            : `required:${recordId ?? p?.id}:${dueOn}`,
          recordId,
          occurrenceId: p?.id ?? null,
          date: withdrawal,
          name,
          kind: 'withdrawal',
          amount: remainder === null ? null : fixed(remainder.neg()),
          basis: 'user_reported',
          status: 'unverified',
          dueOn,
        });
      else if (remainder === null || remainder.gt(0))
        issue(
          r,
          p,
          'Uncovered requirement has no resolved withdrawal within the planning period.',
          fundingId,
        );
    }
  };
  for (const r of plan.records.filter((r) =>
    ['bill', 'debt', 'transfer'].includes(r.kind),
  )) {
    if ((r.endsOn && r.endsOn < start) || (r.startsOn && r.startsOn > end))
      continue;
    if (!r.includeInForecast) {
      if (r.kind === 'transfer') continue;
      if (
        r.frequency === 'once' &&
        plan.records.some((target) =>
          target.prepaidCoverage?.some(
            (c) => c.sourceRecordId === r.id && reviewed(c.evidence),
          ),
        )
      )
        continue;
      issue(
        r,
        null,
        'Excluded obligation needs coverage review.',
        r.fundingAccountId,
      );
      continue;
    }
    if (r.kind === 'bill' && r.paymentMethod === 'card') {
      const card = accounts.find(
        (a) =>
          a.id === r.fundingAccountId && a.type === 'credit' && !a.archivedAt,
      );
      if (!card)
        issue(r, null, 'Card-funded purchase needs a stable card identity.');
      continue;
    }
    let dates = occurrenceDates(r, start.slice(0, 7) + '-01', end);
    const creditor = accounts.find((a) => a.id === r.accountId);
    if (r.kind === 'debt' && creditor && creditor.currentBalance !== 0) {
      if (r.endsOn && r.endsOn < end)
        issue(
          r,
          null,
          'Ongoing repayment coverage after the plan end date is unresolved.',
          r.fundingAccountId,
        );
      if (r.day != null) {
        const recurring = occurrenceDates(
          { ...r, frequency: 'monthly', dueOn: null },
          start.slice(0, 7) + '-01',
          end,
        );
        dates = [
          ...new Set([
            ...dates,
            ...recurring.filter(
              (d) => !r.dueOn || d.slice(0, 7) > r.dueOn.slice(0, 7),
            ),
          ]),
        ].sort();
      } else if (r.dueOn && r.dueOn < end && r.frequency !== 'monthly')
        issue(
          r,
          null,
          'An exact statement date does not establish subsequent repayment coverage.',
          r.fundingAccountId,
        );
    }
    const multiplePerMonth = ['weekly', 'biweekly', 'semimonthly'].includes(
      r.frequency,
    );
    const linkedOccurrences = payments.filter(
      (p) =>
        (p.householdRecordId === r.id ||
          (!!r.accountId && p.creditorAccountId === r.accountId)) &&
        p.requirement.dueOn &&
        p.requirement.dueOn >= start.slice(0, 7) + '-01' &&
        p.requirement.dueOn <= end,
    );
    dates = [
      ...new Set([
        ...dates.filter(
          (d) =>
            !linkedOccurrences.some(
              (p) =>
                p.cycleKey === d ||
                p.requirement.dueOn === d ||
                (!multiplePerMonth &&
                  p.requirement.dueOn?.slice(0, 7) === d.slice(0, 7)),
            ),
        ),
        ...linkedOccurrences.map((p) => p.requirement.dueOn!),
      ]),
    ].sort();
    if (r.kind === 'transfer') {
      const withdrawal = r.withdrawalOn ?? r.occurrenceOn;
      const arrival = r.arrivalOn;
      if (
        !withdrawal ||
        !arrival ||
        r.amount === null ||
        !reviewed(r.evidence) ||
        !r.destinationAccountId
      ) {
        issue(
          r,
          null,
          'Explicit transfer amount, outgoing/incoming dates and accounts need review.',
          r.fundingAccountId,
        );
        continue;
      }
      if (arrival < withdrawal) {
        issue(
          r,
          null,
          'Transfer cannot arrive before its withdrawal.',
          r.fundingAccountId,
        );
        continue;
      }
      if (withdrawal < start || arrival < start)
        issue(
          r,
          null,
          'Earlier transfer settlement is unresolved; review it before excluding the bank outflow.',
          r.fundingAccountId,
        );
      if (withdrawal >= start && withdrawal <= end)
        append(r.fundingAccountId, {
          id: `transfer-out:${r.id}`,
          recordId: r.id,
          occurrenceId: null,
          date: withdrawal,
          name: r.name,
          kind: 'transfer_out',
          amount: fixed(D(r.amount).neg()),
          basis: 'user_reported',
          status: 'expected',
          dueOn: null,
        });
      if (arrival >= start && arrival <= end)
        append(r.destinationAccountId, {
          id: `transfer-in:${r.id}`,
          recordId: r.id,
          occurrenceId: null,
          date: arrival,
          name: r.name,
          kind: 'transfer_in',
          amount: fixed(D(r.amount)),
          basis: 'projected',
          status: 'expected',
          dueOn: null,
        });
      continue;
    }
    if (!dates.length) {
      if (r.paymentMethod !== 'bank')
        issue(r, null, 'Cash payment method is unknown.', r.fundingAccountId);
      if (r.amount === 0 && reviewed(r.fieldEvidence.amount ?? r.evidence))
        continue;
      if (!r.dueOn || r.dueOn < start)
        issue(
          r,
          null,
          'Due schedule is unresolved or an earlier exact occurrence needs settlement review.',
          r.fundingAccountId,
        );
      continue;
    }
    for (const due of dates) {
      const matching = payments.filter(
        (p) =>
          (p.householdRecordId === r.id ||
            (!!r.accountId && p.creditorAccountId === r.accountId)) &&
          (p.requirement.dueOn === due ||
            (!p.requirement.dueOn &&
              (p.cycleKey === due ||
                (!multiplePerMonth && p.cycleKey === due.slice(0, 7))))),
      );
      if (matching.length > 1) {
        issue(
          r,
          null,
          'Conflicting billing identities require review.',
          r.fundingAccountId,
        );
        continue;
      }
      if (prepaidOn(r, due, start) && !matching.length) continue;
      if (r.paymentMethod !== 'bank')
        issue(r, null, 'Cash payment method is unknown.', r.fundingAccountId);
      if (prepaidOn(r, due, start) && matching.length)
        issue(
          r,
          matching[0],
          'Prepaid coverage conflicts with a recorded billing occurrence; reconcile the records.',
          r.fundingAccountId,
        );
      if (
        due < start &&
        !matching.length &&
        !r.dueOn &&
        linkedOccurrences.some((p) => p.requirement.dueOn! >= start)
      ) {
        issue(
          r,
          null,
          `Earlier inferred billing cycle (${due}) needs settlement reconciliation; the newer dated requirement is already recorded.`,
          r.fundingAccountId,
        );
        continue;
      }
      // Past occurrences require explicit resolution; a date alone does not prove payment.
      process(r, matching[0] ?? null, due);
    }
  }
  for (const p of payments.filter((p) => !matchedPayments.has(p.id))) {
    const due = p.requirement.dueOn;
    if (due && due > end) continue;
    if (!due || due >= start.slice(0, 7) + '-01') process(null, p, due ?? null);
  }
  for (const a of accounts.filter(
    (a) => a.debtKind && !a.archivedAt && !zeroDebtVerified(a),
  ))
    if (!covered.has(a.id))
      global.push(
        `${a.name}: required-payment coverage is not explicitly linked.`,
      );
  for (const row of rows) {
    row.blockers = unique(row.blockers);
    const protection = D(row.reserves).plus(row.buffer ?? 0);
    row.knownRequired = fixed(
      sum(
        row.timeline
          .filter((e) => e.amount !== null && D(e.amount).lt(0))
          .map((e) => D(e.amount!).abs().toString()),
      ),
    );
    row.projectedIncome = fixed(
      sum(
        row.timeline
          .filter((e) => e.kind === 'income' && e.amount !== null)
          .map((e) => e.amount!),
      ),
    );
    row.timeline.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        Number(D(a.amount ?? 0).gte(0)) - Number(D(b.amount ?? 0).gte(0)) ||
        a.id.localeCompare(b.id),
    );
    let expected =
        row.openingAvailable === null ? null : D(row.openingAvailable),
      confirmed = expected;
    let low = expected,
      lowConfirmed = confirmed;
    let candidate: Prisma.Decimal | null = futureSimulation ? null : expected;
    if (expected !== null && expected.lt(protection))
      row.earliestShortfall = {
        date: start,
        name: 'Protected reserves / cash buffer',
        amount: fixed(protection.minus(expected)),
      };
    for (let date = start; date <= end; date = addDays(date, 1)) {
      if (futureSimulation && date >= options.proposedOn && expected !== null)
        candidate =
          candidate === null
            ? expected
            : Prisma.Decimal.min(candidate, expected);
      for (const event of row.timeline.filter((e) => e.date === date)) {
        if (event.amount === null) {
          expected = null;
          confirmed = null;
        } else {
          if (
            expected !== null &&
            (options.mode !== 'confirmed' || D(event.amount).lt(0))
          )
            expected = expected.plus(event.amount);
          if (confirmed !== null && D(event.amount).lt(0))
            confirmed = confirmed.plus(event.amount);
        }
        event.balanceAfter = expected === null ? null : fixed(expected);
        event.confirmedAfter = confirmed === null ? null : fixed(confirmed);
        if (expected !== null)
          low = low === null ? expected : Prisma.Decimal.min(low, expected);
        if (confirmed !== null)
          lowConfirmed =
            lowConfirmed === null
              ? confirmed
              : Prisma.Decimal.min(lowConfirmed, confirmed);
        if (
          !row.earliestShortfall &&
          expected !== null &&
          expected.lt(protection)
        )
          row.earliestShortfall = {
            date,
            name: event.name,
            amount: fixed(protection.minus(expected)),
          };
        const capacityBalance = futureSimulation ? expected : confirmed;
        if (date >= options.proposedOn && capacityBalance !== null)
          candidate =
            candidate === null
              ? capacityBalance
              : Prisma.Decimal.min(candidate, capacityBalance);
      }
      row.daily.push({
        date,
        closingBalance: expected === null ? null : fixed(expected),
        confirmedBalance: confirmed === null ? null : fixed(confirmed),
      });
    }
    row.lowestBalance =
      row.timeline.some((e) => e.amount === null) || low === null
        ? null
        : fixed(low);
    row.lowestConfirmedBalance =
      row.timeline.some((e) => e.amount === null) || lowConfirmed === null
        ? null
        : fixed(lowConfirmed);
    row.requiredPayments =
      row.blockers.length || global.length ? null : row.knownRequired;
    row.safeExtra =
      row.blockers.length ||
      global.length ||
      candidate === null ||
      row.lowestConfirmedBalance === null
        ? null
        : fixed(Prisma.Decimal.max(candidate.minus(protection), 0));
  }
  if (options.mode === 'hypothetical' && options.unexpectedExpense !== null) {
    const row = rowFor(options.fundingAccountId);
    if (row?.safeExtra !== null && row?.safeExtra !== undefined)
      row.safeExtra = fixed(
        Prisma.Decimal.max(
          D(row.safeExtra).minus(options.unexpectedExpense),
          0,
        ),
      );
  }
  const candidates = rows
    .filter((r) => r.safeExtra !== null)
    .sort(
      (a, b) =>
        D(b.safeExtra!).cmp(a.safeExtra!) ||
        a.accountId.localeCompare(b.accountId),
    );
  const selected = options.fundingAccountId
    ? rowFor(options.fundingAccountId)
    : candidates[0];
  const debtBlockers: string[] = [];
  const targets = accounts
    .filter(
      (a) =>
        a.debtKind &&
        a.debtKind !== 'mortgage' &&
        !a.archivedAt &&
        !zeroDebtVerified(a),
    )
    .map((a) => {
      if (a.currency !== 'USD')
        debtBlockers.push(
          `${a.name}: currency conversion is required before allocating USD cash.`,
        );
      const balance = amountOf(a, 'currentBalance');
      let apr = amountOf(a, 'apr');
      if (balance === null)
        debtBlockers.push(`${a.name}: debt balance unknown.`);
      if (
        !a.fieldSources.currentBalance ||
        ['legacy', 'provider_undated'].includes(
          a.fieldSources.currentBalance.verification,
        ) ||
        a.fieldSources.currentBalance.effectiveAt.toISOString().slice(0, 10) <
          addDays(start, -31)
      )
        debtBlockers.push(`${a.name}: dated debt balance evidence required.`);
      if (a.ratePeriods.length) {
        const applicableApr = applicableRateApr(
          a.ratePeriods,
          options.proposedOn,
        );
        if (applicableApr === null)
          debtBlockers.push(
            `${a.name}: promotional/deferred-interest scope or terms unresolved.`,
          );
        else apr = applicableApr;
        if (
          a.ratePeriods.some(
            (p) =>
              p.endsAt &&
              p.endsAt.toISOString().slice(0, 10) < end &&
              p.subsequentApr === null,
          )
        )
          debtBlockers.push(`${a.name}: post-promotion APR is unknown.`);
      } else if (
        !a.fieldSources.apr ||
        ['legacy', 'provider_undated'].includes(a.fieldSources.apr.verification)
      )
        debtBlockers.push(`${a.name}: dated APR evidence required.`);
      if (apr === null)
        debtBlockers.push(`${a.name}: APR unknown; ranking unavailable.`);
      return { account: a, balance, apr };
    });
  targets.sort(
    (a, b) =>
      compareDebt(
        { apr: a.apr ?? 0, balance: a.balance ?? 0 },
        { apr: b.apr ?? 0, balance: b.balance ?? 0 },
        options.strategy,
      ) || a.account.id.localeCompare(b.account.id),
  );
  const otherAccountBlockers = rows
    .filter(
      (row) =>
        row.accountId !== selected?.accountId &&
        plan.records.some(
          (r) =>
            r.includeInForecast &&
            ['bill', 'debt', 'project', 'budget', 'transfer'].includes(
              r.kind,
            ) &&
            r.fundingAccountId === row.accountId &&
            (!r.startsOn || r.startsOn <= end) &&
            (!r.endsOn || r.endsOn >= start),
        ),
    )
    .flatMap((row) => [
      ...row.blockers.map((b) => `${row.name}: ${b}`),
      ...(row.earliestShortfall
        ? [
            `${row.name}: required obligations breach protected cash; resolve the funding shortfall before extra debt payments.`,
          ]
        : []),
    ]);
  const recommendationBlockers = unique([
    ...global,
    ...(selected?.blockers ?? []),
    ...otherAccountBlockers,
    ...debtBlockers,
  ]);
  if (!selected)
    recommendationBlockers.push('Choose an eligible bank funding account.');
  if (
    futureSimulation &&
    selected?.earliestShortfall &&
    selected.earliestShortfall.date < options.proposedOn
  )
    recommendationBlockers.push(
      'Required funding has a shortfall before the proposed future payment.',
    );
  if (!targets.length)
    recommendationBlockers.push('No eligible nonmortgage debt targets.');
  if (options.proposedOn !== start && options.mode !== 'hypothetical')
    recommendationBlockers.push(
      'Future-date allocations are hypothetical until fresh available funds establish deposit arrival.',
    );
  if (options.mode === 'hypothetical' && !selected?.openingAvailable)
    recommendationBlockers.push(
      'A hypothetical simulation still needs a dated opening available balance.',
    );
  let amount = selected?.safeExtra ?? null;
  if (recommendationBlockers.length) amount = null;
  const allocations: PlannerResult['recommendation']['allocations'] = [];
  let allocationBudget = amount === null ? D(0) : D(amount);
  if (options.mode === 'hypothetical' && options.extraPayment !== null)
    allocationBudget = D(options.extraPayment);
  // Requested amounts above safe capacity remain visible as unsafe scenarios, never recommendations.
  if (
    options.extraPayment !== null &&
    selected?.safeExtra !== null &&
    selected?.safeExtra !== undefined &&
    D(options.extraPayment).gt(selected.safeExtra)
  )
    recommendationBlockers.push(
      'Requested extra payment exceeds verified conservative capacity.',
    );
  if (
    !debtBlockers.length &&
    !global.length &&
    selected &&
    !selected.blockers.length
  )
    for (const target of targets) {
      if (allocationBudget.lte(0)) break;
      const scheduled = sum(
        payments
          .filter(
            (p) =>
              p.creditorAccountId === target.account.id ||
              plan.records.some(
                (r) =>
                  r.accountId === target.account.id &&
                  r.id === p.householdRecordId,
              ),
          )
          .flatMap((p) =>
            p.attempts
              .filter(
                (a) =>
                  ['scheduled', 'pending'].includes(a.facts.status ?? '') &&
                  a.facts.scheduledAmount != null,
              )
              .map((a) => a.facts.scheduledAmount!),
          ),
      );
      const remaining = Prisma.Decimal.max(
        D(target.balance!).minus(scheduled),
        0,
      );
      const pay = Prisma.Decimal.min(allocationBudget, remaining);
      if (pay.lte(0)) continue;
      allocations.push({
        accountId: target.account.id,
        name: target.account.name,
        apr: target.apr!,
        amount: fixed(pay),
        reason:
          options.strategy === 'avalanche'
            ? `Highest applicable APR (${target.apr}%) after required payments and reserves.`
            : 'Smallest remaining balance in the hypothetical snowball comparison.',
      });
      allocationBudget = allocationBudget.minus(pay);
    }
  const allocated = fixed(sum(allocations.map((a) => a.amount)));
  if (
    options.extraPayment !== null &&
    !debtBlockers.length &&
    !global.length &&
    selected &&
    !selected.blockers.length &&
    D(options.extraPayment).gt(allocated)
  )
    recommendationBlockers.push(
      'Requested extra payment exceeds remaining eligible debt balances.',
    );
  if (amount !== null) amount = allocated;
  const scenarioAmount =
    options.mode === 'hypothetical' ? options.extraPayment : null;
  // Simulation events only modify this response; no persistence or financial execution.
  if (selected && options.mode === 'hypothetical') {
    const extras: {
      date: string;
      amount: string;
      name: string;
      kind: 'extra' | 'unexpected';
    }[] = [];
    if (scenarioAmount !== null && D(scenarioAmount).gt(0))
      extras.push({
        date: options.proposedOn,
        amount: scenarioAmount,
        name: 'Hypothetical extra debt payment',
        kind: 'extra',
      });
    if (
      options.unexpectedExpense !== null &&
      D(options.unexpectedExpense).gt(0)
    )
      extras.push({
        date: options.proposedOn,
        amount: options.unexpectedExpense,
        name: 'Unexpected expense scenario',
        kind: 'unexpected',
      });
    for (const extra of extras)
      selected.timeline.push({
        id: `scenario:${extra.kind}`,
        recordId: null,
        occurrenceId: null,
        date: extra.date,
        name: extra.name,
        kind: extra.kind,
        amount: fixed(D(extra.amount).neg()),
        basis: 'hypothetical',
        status: 'simulation',
        dueOn: null,
        balanceAfter: null,
        confirmedAfter: null,
      });
    selected.timeline.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        Number(D(a.amount ?? 0).gte(0)) - Number(D(b.amount ?? 0).gte(0)) ||
        a.id.localeCompare(b.id),
    );
    let balance =
        selected.openingAvailable === null
          ? null
          : D(selected.openingAvailable),
      conservative = balance,
      lowest = balance,
      lowestConfirmed = balance;
    selected.earliestShortfall = null;
    const floor = D(selected.reserves).plus(selected.buffer ?? 0);
    if (balance !== null && balance.lt(floor))
      selected.earliestShortfall = {
        date: start,
        name: 'Protected reserves / cash buffer',
        amount: fixed(floor.minus(balance)),
      };
    for (const day of selected.daily) {
      for (const event of selected.timeline.filter(
        (e) => e.date === day.date,
      )) {
        if (event.amount === null) {
          balance = null;
          conservative = null;
        } else {
          if (balance !== null) balance = balance.plus(event.amount);
          if (conservative !== null && D(event.amount).lt(0))
            conservative = conservative.plus(event.amount);
        }
        event.balanceAfter = balance === null ? null : fixed(balance);
        event.confirmedAfter =
          conservative === null ? null : fixed(conservative);
        if (balance !== null)
          lowest =
            lowest === null ? balance : Prisma.Decimal.min(lowest, balance);
        if (conservative !== null)
          lowestConfirmed =
            lowestConfirmed === null
              ? conservative
              : Prisma.Decimal.min(lowestConfirmed, conservative);
        if (
          !selected.earliestShortfall &&
          balance !== null &&
          balance.lt(floor)
        )
          selected.earliestShortfall = {
            date: day.date,
            name: event.name,
            amount: fixed(floor.minus(balance)),
          };
      }
      day.closingBalance = balance === null ? null : fixed(balance);
      day.confirmedBalance = conservative === null ? null : fixed(conservative);
    }
    selected.lowestBalance =
      balance === null || lowest === null ? null : fixed(lowest);
    selected.lowestConfirmedBalance =
      conservative === null || lowestConfirmed === null
        ? null
        : fixed(lowestConfirmed);
  }
  if (
    selected &&
    options.mode === 'hypothetical' &&
    (futureSimulation
      ? selected.lowestBalance
      : selected.lowestConfirmedBalance) !== null &&
    D(
      (futureSimulation
        ? selected.lowestBalance
        : selected.lowestConfirmedBalance)!,
    ).lt(D(selected.reserves).plus(selected.buffer ?? 0))
  )
    recommendationBlockers.push(
      'This scenario breaches protected cash in the conservative timeline.',
    );
  const mortgageResult =
    nextMortgage as PlannerResult['household']['nextMortgage'];
  const payoff = payoffEstimate(
    targets,
    allocations,
    options.strategy,
    options.proposedOn,
  );
  const knownCash = fixed(
    sum(
      rows
        .filter((r) => r.openingAvailable !== null)
        .map((r) => r.openingAvailable!),
    ),
  );
  const knownRequiredBeforePaycheck = nextPaycheck
    ? fixed(
        sum(
          rows.flatMap((r) =>
            r.timeline
              .filter(
                (e) =>
                  e.date <= nextPaycheck! &&
                  e.kind !== 'extra' &&
                  e.amount !== null &&
                  D(e.amount).lt(0),
              )
              .map((e) => D(e.amount!).abs().toString()),
          ),
        ),
      )
    : null;
  const nextPaycheckEvents = rows.flatMap((r) =>
    r.timeline.filter((e) => e.date === nextPaycheck && e.kind === 'income'),
  );
  const nextPaycheckAmount =
    nextPaycheckEvents.length &&
    nextPaycheckEvents.every((e) => e.amount !== null)
      ? fixed(sum(nextPaycheckEvents.map((e) => e.amount!)))
      : null;
  return {
    asOf: start,
    endsOn: end,
    options,
    paymentsEnabled: storageEnabled,
    payrollEvidence,
    accounts: rows,
    blockers: unique(global),
    unverified,
    household: {
      availableCash:
        rows.every((r) => r.openingAvailable !== null) && rows.length
          ? knownCash
          : null,
      knownAvailableCash: knownCash,
      projectedIncome: incomeComplete
        ? fixed(sum(rows.map((r) => r.projectedIncome)))
        : null,
      projectedIncomeBeforeMortgage:
        incomeComplete && mortgageResult?.date
          ? fixed(
              sum(
                rows.flatMap((r) =>
                  r.timeline
                    .filter(
                      (e) =>
                        e.kind === 'income' &&
                        e.amount != null &&
                        e.date < mortgageResult!.date!,
                    )
                    .map((e) => e.amount!),
                ),
              ),
            )
          : null,
      confirmedUpcomingIncome: '0.00',
      nextPaycheck,
      nextPaycheckAmount,
      knownRequiredBeforePaycheck,
      requiredBeforePaycheck:
        global.length || rows.some((r) => r.blockers.length) || !nextPaycheck
          ? null
          : knownRequiredBeforePaycheck,
      nextMortgage,
      minimumPayments: minimumComplete ? fixed(minimumTotal) : null,
    },
    recommendation: {
      amount: recommendationBlockers.length ? null : amount,
      fundingAccountId: selected?.accountId ?? options.fundingAccountId ?? null,
      proposedOn: options.proposedOn,
      actionable:
        options.mode !== 'hypothetical' &&
        options.proposedOn === start &&
        recommendationBlockers.length === 0,
      confidence: recommendationBlockers.length
        ? 'unavailable'
        : options.mode === 'hypothetical'
          ? 'hypothetical'
          : selected?.evidence.verification === 'bank_verified' &&
              payments
                .filter((p) => matchedPayments.has(p.id))
                .every(
                  (p) =>
                    p.evidence.minimumDue?.verification === 'bank_verified' &&
                    p.evidence.dueOn?.verification === 'bank_verified' &&
                    p.attempts
                      .filter(
                        (a) =>
                          !['failed', 'canceled'].includes(
                            a.facts.status ?? '',
                          ),
                      )
                      .every((a) =>
                        [
                          'status',
                          'scheduledAmount',
                          'withdrawalOn',
                          'fundingAccountId',
                        ].every(
                          (field) =>
                            a.evidence[field as keyof typeof a.evidence]
                              ?.verification === 'bank_verified',
                        ),
                      ),
                )
            ? 'bank_evidence'
            : 'reviewed_manual',
      blockers: unique(recommendationBlockers),
      protectedObligations: unique(protectedNames),
      lowestRemaining:
        recommendationBlockers.length ||
        selected?.lowestConfirmedBalance == null ||
        amount === null
          ? null
          : futureSimulation
            ? fixed(
                D(selected.safeExtra!)
                  .plus(selected.reserves)
                  .plus(selected.buffer ?? 0)
                  .minus(amount),
              )
            : fixed(
                D(selected.lowestConfirmedBalance).minus(
                  options.mode === 'hypothetical' &&
                    options.extraPayment !== null
                    ? 0
                    : amount,
                ),
              ),
      allocations: recommendationBlockers.length ? [] : allocations,
    },
    payoff,
  };
}

function payoffEstimate(
  targets: {
    account: PlanningAccount;
    balance: string | null;
    apr: string | null;
  }[],
  allocations: PlannerResult['recommendation']['allocations'],
  strategy: string,
  proposedOn: string,
): PlannerResult['payoff'] {
  const assumptions = [
    'Illustrative monthly compounding; current minimums held constant, no new purchases or fees.',
    'Extra allocation is a one-time payment, not an automatically repeated payment.',
    'Actual lender interest and minimum calculations can differ.',
  ];
  const unavailable = {
    estimatedInterest: null,
    months: null,
    baselineInterest: null,
    interestSaved: null,
    assumptions,
  };
  if (
    !targets.length ||
    targets.some(
      (t) =>
        t.balance === null ||
        t.apr === null ||
        t.account.minimumPayment === null ||
        t.account.ratePeriods.some(
          (p) =>
            p.scope !== 'whole_balance' ||
            p.deferredInterest !== false ||
            !p.startsAt ||
            p.apr === null ||
            (p.endsAt && p.subsequentApr === null),
        ),
    )
  )
    return unavailable;
  const run = (extra: boolean) => {
    const state = targets.map((t) => ({
      t,
      balance: D(t.balance!),
      minimum: D(amountOf(t.account, 'minimumPayment')!),
    }));
    if (extra)
      for (const a of allocations) {
        const target = state.find((s) => s.t.account.id === a.accountId)!;
        target.balance = Prisma.Decimal.max(target.balance.minus(a.amount), 0);
      }
    let interest = D(0);
    for (let month = 0; month < 600; month++) {
      if (state.every((s) => s.balance.lte('0.005')))
        return { months: month, interest };
      const date = new Date(`${proposedOn}T00:00:00Z`);
      date.setUTCMonth(date.getUTCMonth() + month);
      for (const s of state) {
        if (s.balance.lte(0)) continue;
        const resolvedApr = s.t.account.ratePeriods.length
          ? applicableRateApr(
              s.t.account.ratePeriods,
              date.toISOString().slice(0, 10),
            )
          : s.t.apr;
        if (resolvedApr === null) return null;
        const apr = D(resolvedApr);
        const cost = s.balance.times(apr).div(1200).toDecimalPlaces(2);
        if (s.minimum.lte(cost) && s.balance.gt(s.minimum)) return null;
        interest = interest.plus(cost);
        s.balance = Prisma.Decimal.max(
          s.balance.plus(cost).minus(s.minimum),
          0,
        );
      }
    }
    return null;
  };
  const baseline = run(false),
    extra = run(true);
  void strategy;
  return baseline && extra
    ? {
        estimatedInterest: fixed(extra.interest),
        months: extra.months,
        baselineInterest: fixed(baseline.interest),
        interestSaved: fixed(
          Prisma.Decimal.max(baseline.interest.minus(extra.interest), 0),
        ),
        assumptions,
      }
    : unavailable;
}
