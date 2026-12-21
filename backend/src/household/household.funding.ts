import type { FundingForecast, HouseholdPlan } from './household.types';
import type { FinancialAccount } from '../financial-records/financial-records.rules';
import { summarize } from './household.rules';
import { occurrenceDates, prepaidOn } from './household.schedule';

export type FundingAccount = Pick<
  FinancialAccount,
  | 'id'
  | 'name'
  | 'type'
  | 'subtype'
  | 'currency'
  | 'archivedAt'
  | 'availableBalance'
  | 'currentBalance'
  | 'fieldSources'
>;
export function fundingDate(date: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const datedDay = (month: string, day: number) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(Math.min(day, new Date(Date.UTC(y, m, 0)).getUTCDate())).padStart(2, '0')}`;
};
const followingMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
};

// Read-only required-payment forecast. No pooled cash, projected deposits, or discretionary amount.
export function fundingForecast(
  plan: HouseholdPlan,
  accounts: FundingAccount[],
  asOf: string,
): FundingForecast {
  const months = [asOf.slice(0, 7), followingMonth(asOf.slice(0, 7))];
  const events = months.flatMap((month) => summarize(plan, month).events);
  const result: FundingForecast = {
    asOf,
    nextPaycheck: null,
    complete: false,
    missing: [],
    payroll: [],
    accounts: [],
  };
  const payrollRecords = plan.records.filter(
    (r) =>
      r.kind === 'income' &&
      r.includeInForecast &&
      r.evidence.status === 'confirmed' &&
      r.frequency === 'semimonthly' &&
      [...r.payDays].sort((a, b) => a - b).join(',') === '15,31' &&
      (!r.fieldEvidence.payDays ||
        r.fieldEvidence.payDays.status === 'confirmed'),
  );
  const payrollEvents = events.filter(
    (e) => payrollRecords.some((r) => r.id === e.recordId) && e.date >= asOf,
  );
  result.nextPaycheck = payrollEvents.map((e) => e.date).sort()[0] ?? null;
  if (!result.nextPaycheck)
    result.missing.push(
      'Confirmed payroll on the 15th and last day is missing; the funding period is unknown.',
    );
  for (const e of payrollEvents.filter((e) => e.date === result.nextPaycheck)) {
    const r = payrollRecords.find((r) => r.id === e.recordId)!;
    const overrides = (r.expectedDeposits ?? []).filter(
      (d) => d.date === e.date,
    );
    const deposits = overrides.length
      ? overrides
      : [{ amount: e.amount, fundingAccountId: r.fundingAccountId ?? null }];
    for (const deposit of deposits) {
      result.payroll.push({
        recordId: r.id,
        name: r.name,
        date: e.date,
        accountId: deposit.fundingAccountId,
        amount: deposit.amount,
      });
      if (
        !accounts.some(
          (a) =>
            a.id === deposit.fundingAccountId &&
            a.type === 'depository' &&
            !a.archivedAt,
        )
      )
        result.missing.push(
          `${r.name}: payroll deposit account needs a stable bank-account link.`,
        );
      if (deposit.amount == null)
        result.missing.push(`${r.name}: paycheck amount unknown.`);
      if (
        'evidence' in deposit &&
        (!deposit.evidence ||
          deposit.evidence.status !== 'confirmed' ||
          !deposit.evidence.observedOn ||
          deposit.evidence.observedOn > asOf)
      )
        result.missing.push(`${r.name}: expected deposit needs dated review.`);
    }
  }
  // With no payroll cutoff, show known schedules but never claim a complete period.
  for (const account of accounts.filter(
    (a) =>
      ['credit', 'loan'].includes(a.type) &&
      !a.archivedAt &&
      a.currentBalance !== 0,
  )) {
    if (
      !plan.records.some(
        (r) =>
          r.kind === 'debt' &&
          r.accountId === account.id &&
          r.includeInForecast,
      )
    )
      result.missing.push(
        `${account.name}: repayment coverage is not explicitly linked to this household plan.`,
      );
  }
  const end = result.nextPaycheck ?? datedDay(months[1], 1);
  result.accounts = accounts
    .filter((a) => a.type === 'depository' && !a.archivedAt)
    .map((a) => {
      const setting = plan.records.find(
        (r) => r.kind === 'cash' && r.fundingAccountId === a.id,
      );
      const evidence = a.fieldSources.availableBalance;
      const usableEvidence =
        evidence &&
        ['bank_verified', 'user_reported', 'provider_reported'].includes(
          evidence.verification,
        );
      const availableOn = usableEvidence
        ? evidence.source === 'manual account edit' ||
          evidence.source.startsWith('Plaid retrieval')
          ? fundingDate(evidence.effectiveAt)
          : evidence.effectiveAt.toISOString().slice(0, 10)
        : null;
      const missing: string[] = [];
      if (a.currency !== 'USD')
        missing.push('Only USD funding checks are supported.');
      if (a.availableBalance == null)
        missing.push(
          'Available balance unknown; ledger/current balance is insufficient evidence of available funds.',
        );
      else if (!availableOn)
        missing.push('Available balance has no source observation date.');
      else if (availableOn !== asOf)
        missing.push(
          `Available balance is dated ${availableOn}; update available funds for ${asOf}.`,
        );
      const minimumBuffer =
        a.subtype === 'checking' ? (setting?.minimumBuffer ?? null) : 0;
      if (a.subtype === 'checking' && minimumBuffer == null)
        missing.push(
          'Minimum checking buffer is unset; choose an amount, including an explicit zero if intended.',
        );
      if (!['checking', 'savings'].includes(a.subtype ?? ''))
        missing.push('Bank account subtype must be checking or savings.');
      return {
        accountId: a.id,
        name: a.name,
        subtype: a.subtype,
        preferred: setting?.preferredFundingAccount === true,
        availableBalance: a.availableBalance,
        availableOn,
        balanceSource: evidence?.source ?? null,
        balanceVerification: evidence?.verification ?? null,
        currentBalance: a.currentBalance,
        minimumBuffer,
        protectedReserves: 0,
        knownPayments: 0,
        required: null,
        complete: false,
        missing,
        shortfall: null,
        undatedWithdrawals: [],
        withdrawals: [],
      };
    });
  for (const r of plan.records) {
    const confirmed = (field: string) =>
      (r.fieldEvidence[field] ?? r.evidence).status === 'confirmed';
    if (
      !['bill', 'debt', 'project', 'budget'].includes(r.kind) ||
      (r.endsOn && r.endsOn < months[0] + '-01') ||
      (r.startsOn && r.startsOn > end) ||
      (r.amount === 0 && confirmed('amount'))
    )
      continue;
    const isReserve = ['project', 'budget'].includes(r.kind);
    if (!r.includeInForecast) {
      if (
        r.frequency === 'once' &&
        plan.records.some((target) =>
          target.prepaidCoverage?.some(
            (c) =>
              c.sourceRecordId === r.id &&
              c.evidence.status === 'confirmed' &&
              !!c.evidence.observedOn &&
              c.evidence.observedOn <= asOf,
          ),
        )
      )
        continue;
      if (r.kind === 'debt' || r.kind === 'bill')
        result.missing.push(
          `${r.name}: obligation excluded from this plan; account coverage needs review.`,
        );
      continue;
    }
    const contractualDates = occurrenceDates(r, `${months[0]}-01`, end);
    if (
      contractualDates.length &&
      contractualDates.every((date) => prepaidOn(r, date, asOf))
    )
      continue;
    // Card purchases are not bank withdrawals. Their card repayment must have its own debt record.
    if (!isReserve && r.kind === 'bill' && r.paymentMethod === 'card') {
      if (
        !accounts.some(
          (a) =>
            a.id === r.fundingAccountId && a.type === 'credit' && !a.archivedAt,
        )
      )
        result.missing.push(
          `${r.name}: card charge needs a stable credit-account link; not counted as a bank withdrawal.`,
        );
      continue;
    }
    const row = result.accounts.find((a) => a.accountId === r.fundingAccountId);
    const missing = row?.missing ?? result.missing;
    if (!row)
      missing.push(
        `${r.name}: funding account unknown or unavailable; no nickname matching is performed.`,
      );
    if (!isReserve && r.paymentMethod !== 'bank')
      missing.push(
        `${r.name}: payment method is not confirmed as a bank withdrawal.`,
      );
    if (r.amount == null)
      missing.push(
        `${r.name}: required payment${isReserve ? '/reserve' : ''} unknown.`,
      );
    else if (!confirmed('amount'))
      missing.push(
        `${r.name}: payment/reserve amount is not confirmed; historical or estimated amounts cannot establish required funding.`,
      );
    if (isReserve) {
      // Hold the full entered monthly budget/reserve, not an invented prorated amount or entire savings target.
      if (row && r.amount != null)
        row.protectedReserves = money(row.protectedReserves + r.amount);
      continue;
    }
    const dueEvents = events.filter((e) => e.recordId === r.id);
    if (!dueEvents.length && !r.dueOn && !r.occurrenceOn && r.day == null)
      missing.push(
        `${r.name}: due schedule unknown; obligations may be missing.`,
      );
    let dates: string[] = [];
    if (r.withdrawalOn) {
      dates = [r.withdrawalOn];
      if (!confirmed('withdrawalOn'))
        missing.push(`${r.name}: expected withdrawal date is not confirmed.`);
      if (r.withdrawalOn < asOf)
        missing.push(
          `${r.name}: exact withdrawal date is in the past; settlement and the next occurrence need review.`,
        );
    } else if (
      r.withdrawalDay != null &&
      r.frequency === 'monthly' &&
      !r.dueOn
    ) {
      dates = months.map((month) => datedDay(month, r.withdrawalDay!));
      if (!confirmed('withdrawalDay'))
        missing.push(`${r.name}: expected withdrawal day is not confirmed.`);
    } else
      missing.push(
        `${r.name}: expected withdrawal date unknown; creditor due date is not substituted.`,
      );
    dates = dates.filter(
      (date) =>
        (!r.startsOn || date >= r.startsOn) &&
        (!r.endsOn || date <= r.endsOn) &&
        !(
          contractualDates.some(
            (due) => due.slice(0, 7) === date.slice(0, 7),
          ) &&
          contractualDates
            .filter((due) => due.slice(0, 7) === date.slice(0, 7))
            .every((due) => prepaidOn(r, due, asOf))
        ),
    );
    if (row && !r.withdrawalOn && r.withdrawalDay == null)
      (row.undatedWithdrawals ??= []).push({
        recordId: r.id,
        name: r.name,
        amount: r.amount,
        dueOn: r.dueOn ?? dueEvents.find((e) => e.date >= asOf)?.date ?? null,
        paymentIntermediary: r.paymentIntermediary ?? null,
      });
    // Past dates do not prove settlement. Keep them unresolved rather than subtracting twice or recommending repayment.
    const prior = dates.filter(
      (date) => date < asOf && date >= months[0] + '-01',
    );
    const reconciled = dueEvents.some(
      (e) =>
        e.paymentStatus === 'reconciled' &&
        e.date.slice(0, 7) === asOf.slice(0, 7),
    );
    if (
      !reconciled &&
      (prior.length ||
        dueEvents.some(
          (e) => e.date < asOf && e.paymentStatus !== 'reconciled',
        ))
    )
      missing.push(
        `${r.name}: earlier payment is not reconciled; it may already be processing or debited. Verify before paying again.`,
      );
    for (const date of dates.filter(
      (date) =>
        date >= asOf &&
        date <= end &&
        !(reconciled && date.slice(0, 7) === asOf.slice(0, 7)),
    )) {
      if (!row) continue;
      row.withdrawals.push({
        recordId: r.id,
        name: r.name,
        paymentIntermediary: r.paymentIntermediary ?? null,
        date,
        dueOn:
          r.dueOn ??
          dueEvents.find((e) => e.date.slice(0, 7) === date.slice(0, 7))
            ?.date ??
          dueEvents.find((e) => e.date >= date)?.date ??
          null,
        amount: r.amount,
        projectedBalance: null,
      });
      if (r.amount != null)
        row.knownPayments = money(row.knownPayments + r.amount);
    }
  }
  for (const row of result.accounts) {
    row.withdrawals.sort(
      (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name),
    );
    let balance =
      row.availableOn === asOf && row.availableBalance != null
        ? row.availableBalance
        : null;
    const protectedAmount = money(
      row.protectedReserves + (row.minimumBuffer ?? 0),
    );
    if (balance != null && balance < protectedAmount)
      row.shortfall = {
        date: asOf,
        payment: 'Checking buffer / protected reserves',
        amountNeeded: money(protectedAmount - balance),
      };
    for (const withdrawal of row.withdrawals) {
      if (withdrawal.amount == null) balance = null;
      else if (balance != null) balance = money(balance - withdrawal.amount);
      withdrawal.projectedBalance = balance;
      if (!row.shortfall && balance != null && balance < protectedAmount)
        row.shortfall = {
          date: withdrawal.date,
          payment: withdrawal.name,
          amountNeeded: money(protectedAmount - balance),
        };
    }
    row.complete =
      !row.missing.length &&
      !result.missing.length &&
      result.nextPaycheck != null;
    row.required = row.complete
      ? money(row.knownPayments + protectedAmount)
      : null;
  }
  result.complete =
    !result.missing.length &&
    result.accounts.length > 0 &&
    result.accounts.every((row) => row.complete);
  if (!result.accounts.length)
    result.missing.push('No bank accounts are available for funding checks.');
  return result;
}
