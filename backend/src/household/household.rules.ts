import {
  HouseholdPlan,
  HouseholdSummary,
  HouseholdRecord,
  PlanDiff,
} from './household.types';
import {
  occurrenceDates,
  incomeOccurrences,
  clampedDay,
  prepaidOn,
} from './household.schedule';

const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const active = (r: HouseholdRecord, month: string) =>
  (!r.startsOn || r.startsOn.slice(0, 7) <= month) &&
  (!r.endsOn || r.endsOn.slice(0, 7) >= month);
const dayDate = (month: string, day: number) => {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
};

// Monthly cash-flow obligations and outstanding balances are deliberately separate.
// Escrow is descriptive; only the mortgage's total payment enters cash flow.
export function summarize(
  plan: HouseholdPlan,
  month: string,
): HouseholdSummary {
  const result: HouseholdSummary = {
    month,
    income: 0,
    obligations: 0,
    cardCharges: 0,
    reserves: 0,
    beforeVariableSpending: 0,
    knownCash: 0,
    knownCardDebt: 0,
    missing: [],
    attention: [],
    events: [],
    undated: [],
    commitments: [],
    allocations: [],
    amortization: [],
    mortgage: null,
  };
  const missing = (r: HouseholdRecord, field: string, label: string) => {
    result.missing.push(label);
    result.attention!.push({
      recordId: r.id,
      accountId: r.accountId,
      field,
      label,
    });
  };
  for (const r of plan.records) {
    if (r.kind === 'cash') {
      if (r.balance != null && r.category !== 'payment-mechanism')
        result.knownCash += r.balance;
      else if (r.category !== 'payment-mechanism')
        missing(r, 'balance', `${r.name}: balance unknown`);
    }
    if (r.kind === 'debt' && r.category === 'credit-card') {
      if (r.balance != null) result.knownCardDebt += r.balance;
      else missing(r, 'balance', `${r.name}: balance unknown`);
      if (r.apr == null)
        missing(r, 'apr', `${r.name}: APR unknown; payoff ordering incomplete`);
    }
    if (!active(r, month)) continue;
    if (r.kind === 'debt' && r.category !== 'credit-card') {
      if (r.balance == null)
        missing(r, 'balance', `${r.name}: balance unknown`);
      if (r.apr == null) missing(r, 'apr', `${r.name}: APR unknown`);
    }
    let allocation = result.allocations.find((a) => a.owner === r.owner);
    if (!allocation) {
      allocation = { owner: r.owner, income: 0, obligations: 0, reserves: 0 };
      result.allocations.push(allocation);
    }
    if (r.kind === 'budget' || r.kind === 'project') {
      if (r.amount != null && r.includeInForecast) {
        result.reserves += r.amount;
        allocation.reserves += r.amount;
      }
      if (r.amount == null && r.includeInForecast)
        missing(r, 'amount', `${r.name}: monthly budget/reserve unknown`);
      continue;
    }
    if (!['income', 'bill', 'debt'].includes(r.kind)) continue;
    if (r.amount == null && r.kind !== 'income')
      missing(r, 'amount', `${r.name}: payment amount unknown`);
    if (!r.includeInForecast) {
      if (r.kind === 'debt' && r.amount !== 0 && !r.dueOn) {
        if (r.frequency === 'monthly' && r.day == null)
          missing(r, 'day', `${r.name}: due/pay dates unknown`);
        else if (r.frequency === 'semimonthly' && r.payDays.length !== 2)
          missing(r, 'payDays', `${r.name}: due/pay dates unknown`);
        else if (['annual', 'once'].includes(r.frequency) && !r.occurrenceOn)
          missing(r, 'occurrenceOn', `${r.name}: occurrence date unknown`);
        else if (r.frequency === 'unknown')
          missing(
            r,
            'dueOn',
            `${r.name}: due date unknown; enter an exact date or frequency`,
          );
      }
      if (r.kind !== 'income' || r.evidence.status === 'unknown')
        result.missing.push(`${r.name}: excluded until verified`);
      continue;
    }
    // A confirmed zero obligation requires no invented payment date.
    if (r.amount === 0 && r.kind !== 'income') continue;
    let dates: string[] = [];
    let count = 0;
    if (r.dueOn) {
      if (r.dueOn.slice(0, 7) === month) {
        count = 1;
        dates = [r.dueOn];
      }
    } else if (r.frequency === 'monthly') {
      count = 1;
      if (r.day != null) dates = [dayDate(month, r.day)];
    } else if (r.frequency === 'semimonthly') {
      count = 2;
      if (r.payDays.length === 2)
        dates = r.payDays.map((day) => dayDate(month, day));
    } else if (r.frequency === 'once' || r.frequency === 'annual') {
      if (!r.occurrenceOn) {
        if (r.frequency === 'once' && r.kind !== 'income')
          result.commitments.push({ name: r.name, amount: r.amount });
        missing(r, 'occurrenceOn', `${r.name}: occurrence date unknown`);
        continue;
      }
      if (r.frequency === 'once' && r.occurrenceOn.slice(0, 7) === month) {
        count = 1;
        dates = [r.occurrenceOn];
      }
      if (
        r.frequency === 'annual' &&
        r.occurrenceOn.slice(5, 7) === month.slice(5, 7) &&
        month >= r.occurrenceOn.slice(0, 7)
      ) {
        count = 1;
        dates = [dayDate(month, Number(r.occurrenceOn.slice(8)))];
      }
    } else if (
      ['weekly', 'biweekly', 'semiannual', 'irregular'].includes(r.frequency)
    ) {
      dates = occurrenceDates(r, `${month}-01`, clampedDay(month, 31));
      count = dates.length;
      if (
        !dates.length &&
        ((!r.anchorOn && ['weekly', 'biweekly'].includes(r.frequency)) ||
          (r.frequency === 'irregular' && !r.expectedDeposits?.length) ||
          (r.frequency === 'semiannual' && !r.occurrenceOn))
      )
        missing(r, 'anchorOn', `${r.name}: dated schedule needed`);
    } else {
      missing(r, 'frequency', `${r.name}: frequency unknown`);
      continue;
    }
    const incomeRows =
      r.kind === 'income'
        ? incomeOccurrences(r, `${month}-01`, clampedDay(month, 31))
        : [];
    if (r.kind === 'income')
      dates = [...new Set(incomeRows.map((row) => row.date))];
    const hadDatedOccurrence = dates.length > 0;
    dates = dates.filter(
      (date) =>
        (!r.startsOn || date >= r.startsOn) &&
        (!r.endsOn || date <= r.endsOn) &&
        !prepaidOn(r, date, plan.asOf),
    );
    if (hadDatedOccurrence) count = dates.length;
    const incomeAmount = (date: string): number | null => {
      const rows = incomeRows.filter((row) => row.date === date);
      const amounts = rows.map(({ deposit }) => {
        const evidence =
          deposit?.evidence ?? r.fieldEvidence.amount ?? r.evidence;
        return ['unknown', 'outdated'].includes(evidence.status)
          ? null
          : deposit
            ? deposit.amount
            : r.amount;
      });
      return amounts.some((amount) => amount === null)
        ? null
        : amounts.reduce<number>((sum, amount) => sum + amount!, 0);
    };
    if (
      r.kind === 'income' &&
      dates.some((date) => incomeAmount(date) === null)
    )
      missing(r, 'amount', `${r.name}: expected deposit amount unknown`);
    const total =
      r.kind === 'income'
        ? dates.reduce((sum, date) => sum + (incomeAmount(date) ?? 0), 0)
        : r.amount == null
          ? 0
          : r.amount * count;
    const cardCharge = r.kind === 'bill' && r.paymentMethod === 'card';
    if (r.kind === 'income') {
      result.income += total;
      allocation.income += total;
    } else if (cardCharge) result.cardCharges += total;
    else {
      result.obligations += total;
      allocation.obligations += total;
    }
    if (r.kind === 'bill' && r.paymentMethod === 'unknown' && total > 0)
      result.missing.push(
        `${r.name}: payment method unknown; provisionally reserved as cash`,
      );
    if (!dates.length && count > 0) {
      result.undated.push({
        recordId: r.id,
        name: r.name,
        amount: r.amount === null ? null : total,
        autopay: r.mortgage ? r.mortgage.autopay : r.autopay,
      });
      missing(
        r,
        r.frequency === 'semimonthly' ? 'payDays' : 'day',
        `${r.name}: due/pay dates unknown`,
      );
    }
    for (const date of dates)
      result.events.push({
        date,
        recordId: r.id,
        autopay: r.mortgage ? r.mortgage.autopay : r.autopay,
        fundingAccount: r.fundingAccount,
        paymentStatus:
          r.mortgage?.reconciliationMonth === month &&
          r.mortgage.bankDebit != null &&
          r.mortgage.servicerPayment != null &&
          r.amount != null &&
          Math.abs(r.mortgage.bankDebit - r.amount) < 0.01 &&
          Math.abs(r.mortgage.servicerPayment - r.amount) < 0.01
            ? 'reconciled'
            : r.mortgage?.reconciliationMonth === month &&
                r.mortgage.reportedPaid === true
              ? 'reported-paid'
              : 'not-confirmed',
        name: r.name,
        amount: r.kind === 'income' ? incomeAmount(date) : r.amount,
        kind: cardCharge ? 'card-charge' : r.kind,
        projected:
          r.kind === 'income' ||
          r.fieldEvidence[r.dueOn ? 'dueOn' : 'day']?.status === 'estimate' ||
          r.fieldEvidence['payDays']?.status === 'estimate' ||
          r.evidence.status !== 'confirmed',
      });
    if (r.mortgage && r.amount != null) {
      const m = r.mortgage;
      const values = [
        m.principalInterest,
        m.taxEscrow,
        m.insuranceEscrow,
        m.pmi,
      ];
      const components = values.every((v) => v != null)
        ? round(values.reduce<number>((s, v) => s + v!, 0))
        : null;
      const nextInterest =
        r.balance != null && r.apr != null
          ? round((r.balance * r.apr) / 1200)
          : null;
      result.mortgage = {
        components,
        matches:
          components == null ? null : Math.abs(components - r.amount) < 0.01,
        reconciled:
          m.reconciliationMonth === month &&
          m.bankDebit != null &&
          m.servicerPayment != null &&
          Math.abs(m.bankDebit - r.amount) < 0.01 &&
          Math.abs(m.servicerPayment - r.amount) < 0.01,
        nextInterest,
        nextPrincipal:
          nextInterest != null && m.principalInterest != null
            ? round(m.principalInterest - nextInterest)
            : null,
      };
      if (r.balance != null && r.apr != null && m.principalInterest != null) {
        let remaining = r.balance;
        for (let payment = 1; payment <= 12 && remaining > 0; payment++) {
          const interest = round((remaining * r.apr) / 1200);
          const principal = round(
            Math.min(remaining, m.principalInterest - interest),
          );
          if (principal <= 0) {
            result.missing.push(
              'Mortgage payment does not cover interest; verify principal, rate and payment.',
            );
            break;
          }
          remaining = round(remaining - principal);
          result.amortization.push({ payment, interest, principal, remaining });
        }
      }

      if (!m.servicer || !r.fundingAccount || m.autopay == null)
        result.missing.push(
          `${r.name}: servicer, funding account or autopay unverified`,
        );
    }
  }
  for (const key of [
    'income',
    'obligations',
    'cardCharges',
    'reserves',
    'knownCash',
    'knownCardDebt',
  ] as const)
    result[key] = round(result[key]);
  result.allocations = result.allocations.map((a) => ({
    owner: a.owner,
    income: round(a.income),
    obligations: round(a.obligations),
    reserves: round(a.reserves),
  }));
  result.beforeVariableSpending = round(
    result.income - result.obligations - result.reserves,
  );
  result.events.sort(
    (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name),
  );
  return result;
}

export function diffPlans(
  before: HouseholdPlan | null,
  after: HouseholdPlan,
): PlanDiff[] {
  const diffs: PlanDiff[] = [];
  const ids = new Set([
    ...(before?.records.map((r) => r.id) ?? []),
    ...after.records.map((r) => r.id),
  ]);
  for (const id of ids) {
    const old = before?.records.find((r) => r.id === id);
    const next = after.records.find((r) => r.id === id);
    if (!old || !next) {
      diffs.push({
        name: (next ?? old)!.name,
        field: next ? 'Add record' : 'Remove from current plan',
        before: old ?? null,
        after: next ?? null,
      });
      continue;
    }
    for (const key of Object.keys(next) as (keyof HouseholdRecord)[]) {
      if (JSON.stringify(old[key]) !== JSON.stringify(next[key]))
        diffs.push({
          name: next.name,
          field: key,
          before: old[key],
          after: next[key],
        });
    }
  }
  if (before && before.asOf !== after.asOf)
    diffs.push({
      name: 'Plan',
      field: 'asOf',
      before: before.asOf,
      after: after.asOf,
    });
  if (
    JSON.stringify(before?.cashflowCoverage) !==
    JSON.stringify(after.cashflowCoverage)
  )
    diffs.push({
      name: 'Plan',
      field: 'Cash-flow coverage review',
      before: before?.cashflowCoverage ?? null,
      after: after.cashflowCoverage ?? null,
    });
  return diffs;
}
