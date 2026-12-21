import { BadRequestException } from '@nestjs/common';
import { HouseholdPlan } from './household.types';

const fail = (message: string): never => {
  throw new BadRequestException(message);
};
const date = (value: unknown, monthOnly = false): boolean => {
  if (
    typeof value !== 'string' ||
    !(monthOnly ? /^\d{4}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/).test(value)
  )
    return false;
  const full = monthOnly ? `${value}-01` : value;
  const parsed = new Date(`${full}T00:00:00Z`);
  return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === full;
};
export function validateMonth(value: string): string {
  if (!date(value, true)) fail('Month must be YYYY-MM.');
  return value;
}
export function validateDate(value: string): string {
  if (!date(value)) fail('Date must be YYYY-MM-DD.');
  return value;
}
export function validatePlan(value: unknown): HouseholdPlan {
  if (!value || typeof value !== 'object')
    fail('A household plan is required.');
  const plan = value as HouseholdPlan;
  if (
    !date(plan.asOf) ||
    !Array.isArray(plan.records) ||
    plan.records.length > 200
  )
    fail('Invalid plan date or records.');
  const ids = new Set<string>();
  if (
    plan.cashflowCoverage &&
    (!date(plan.cashflowCoverage.startsOn) ||
      !date(plan.cashflowCoverage.endsOn) ||
      plan.cashflowCoverage.endsOn < plan.cashflowCoverage.startsOn ||
      typeof plan.cashflowCoverage.reviewed !== 'boolean')
  )
    fail('Invalid cash-flow coverage review.');
  const accounts = new Set<string>();
  const buffers = new Set<string>();
  let preferred = 0;
  for (const r of plan.records) {
    if (!r || typeof r !== 'object') fail('Invalid record.');
    if (
      r.preferredFundingAccount !== undefined &&
      (typeof r.preferredFundingAccount !== 'boolean' ||
        r.kind !== 'cash' ||
        (r.preferredFundingAccount && (!r.fundingAccountId || ++preferred > 1)))
    )
      fail(
        'Choose at most one explicitly linked preferred cash funding account.',
      );
    if (
      r.paymentIntermediary != null &&
      (!['bill', 'debt'].includes(r.kind) ||
        typeof r.paymentIntermediary !== 'string' ||
        !r.paymentIntermediary.trim() ||
        r.paymentIntermediary.length > 300)
    )
      fail(
        'Payment intermediary belongs on an obligation and must be a label.',
      );
    if (r.fundingAccountId != null) {
      if (
        typeof r.fundingAccountId !== 'string' ||
        !r.fundingAccountId.trim() ||
        r.fundingAccountId.length > 300
      )
        fail('Funding links require a stable account ID.');
      if (r.kind === 'cash') {
        if (buffers.has(r.fundingAccountId))
          fail('Only one cash funding setting is allowed per account.');
        buffers.add(r.fundingAccountId);
      }
    }
    if (
      r.minimumBuffer != null &&
      (r.kind !== 'cash' ||
        typeof r.minimumBuffer !== 'number' ||
        !Number.isFinite(r.minimumBuffer) ||
        r.minimumBuffer < 0)
    )
      fail(
        'Checking buffer must be a nonnegative amount or unset on a cash record.',
      );
    if (
      r.protectedCashBuffer != null &&
      (r.kind !== 'cash' ||
        typeof r.protectedCashBuffer !== 'number' ||
        !Number.isFinite(r.protectedCashBuffer) ||
        r.protectedCashBuffer < 0)
    )
      fail(
        'Protected cash buffer must be nonnegative or unknown on a cash record.',
      );
    if (
      r.withdrawalOn != null &&
      (!['bill', 'debt', 'transfer'].includes(r.kind) || !date(r.withdrawalOn))
    )
      fail('Invalid withdrawalOn.');
    if (
      r.withdrawalDay != null &&
      (!['bill', 'debt'].includes(r.kind) ||
        !Number.isInteger(r.withdrawalDay) ||
        r.withdrawalDay < 1 ||
        r.withdrawalDay > 31 ||
        r.frequency !== 'monthly')
    )
      fail('Monthly withdrawal day must be 1–31 on a monthly obligation.');
    if (r.accountId !== undefined && r.accountId !== null) {
      if (
        typeof r.accountId !== 'string' ||
        !r.accountId.trim() ||
        !['cash', 'debt'].includes(r.kind) ||
        accounts.has(r.accountId)
      )
        fail('Account links require a unique stable cash/debt account ID.');
      accounts.add(r.accountId);
    }
    for (const key of ['id', 'name', 'category', 'owner'] as const) {
      if (typeof r[key] !== 'string' || !r[key].trim() || r[key].length > 300)
        fail(`Invalid ${key}.`);
    }
    if (ids.has(r.id)) fail('Record IDs must be unique.');
    ids.add(r.id);
    if (
      ![
        'income',
        'transfer',
        'bill',
        'cash',
        'debt',
        'project',
        'receivable',
        'budget',
      ].includes(r.kind)
    )
      fail('Invalid record kind.');
    if (
      ![
        'monthly',
        'semimonthly',
        'annual',
        'once',
        'unknown',
        'weekly',
        'biweekly',
        'semiannual',
        'irregular',
      ].includes(r.frequency)
    )
      fail('Invalid frequency.');
    for (const key of ['amount', 'balance', 'target', 'apr'] as const) {
      if (
        r[key] !== null &&
        (typeof r[key] !== 'number' || !Number.isFinite(r[key]) || r[key] < 0)
      )
        fail(`${r.name}: ${key} must be a nonnegative number or null.`);
    }
    if (r.apr != null && r.apr > 100)
      fail('APR must be a percentage from 0 to 100.');
    const day = (n: unknown) =>
      typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 31;
    if (r.day !== null && !day(r.day)) fail('Due day must be 1–31 or null.');
    if (
      !Array.isArray(r.payDays) ||
      !r.payDays.every(day) ||
      new Set(r.payDays).size !== r.payDays.length ||
      r.payDays.length > 2
    )
      fail('Invalid pay days.');
    if (r.frequency === 'semimonthly' && ![0, 2].includes(r.payDays.length))
      fail('Semimonthly pay needs two dates or unknown dates.');
    for (const key of [
      'startsOn',
      'endsOn',
      'occurrenceOn',
      'promoEndsOn',
    ] as const)
      if (r[key] !== null && !date(r[key])) fail(`Invalid ${key}.`);
    if (r.dueOn !== undefined && r.dueOn !== null && !date(r.dueOn))
      fail('Invalid dueOn.');
    if (r.startsOn && r.endsOn && r.startsOn > r.endsOn)
      fail('End date must follow start date.');
    if (!['bank', 'card', 'unknown'].includes(r.paymentMethod))
      fail('Invalid payment method.');
    if (typeof r.includeInForecast !== 'boolean')
      fail('Forecast inclusion must be boolean.');
    for (const key of ['fundingAccount'] as const)
      if (r[key] !== null && typeof r[key] !== 'string')
        fail(`Invalid ${key}.`);
    if (![true, false, null].includes(r.autopay))
      fail('Autopay must be true, false or unknown.');
    const evidence = (e: typeof r.evidence) => {
      if (
        !e ||
        !['confirmed', 'outdated', 'unknown', 'estimate'].includes(e.status) ||
        typeof e.source !== 'string' ||
        !e.source.trim() ||
        typeof e.notes !== 'string' ||
        (e.observedOn !== null && !date(e.observedOn)) ||
        [e.updatedOn, e.retrievedOn].some(
          (value) => value != null && !date(value),
        )
      )
        fail('Every record needs valid source and verification metadata.');
    };
    evidence(r.evidence);
    if (r.prepaidCoverage !== undefined) {
      if (
        !['bill', 'debt'].includes(r.kind) ||
        !Array.isArray(r.prepaidCoverage) ||
        r.prepaidCoverage.length > 24
      )
        fail('Prepaid coverage belongs on an obligation.');
      for (const coverage of r.prepaidCoverage) {
        if (
          !coverage ||
          !date(coverage.startsOn) ||
          !date(coverage.endsOn) ||
          coverage.endsOn < coverage.startsOn
        )
          fail('Prepaid coverage needs valid start and end dates.');
        evidence(coverage.evidence);
        const source = plan.records.find(
          (p) => p.id === coverage.sourceRecordId,
        );
        if (
          !source ||
          source.id === r.id ||
          !['bill', 'debt'].includes(source.kind) ||
          source.frequency !== 'once' ||
          source.includeInForecast ||
          source.amount == null ||
          source.amount <= 0
        )
          fail(
            'Select a separate historical one-time payment as the prepayment source.',
          );
        if (
          coverage.evidence.status !== 'confirmed' ||
          !coverage.evidence.observedOn ||
          coverage.evidence.observedOn > plan.asOf
        )
          fail(
            'Prepaid coverage needs dated confirmation, no later than the plan date.',
          );
      }
    }
    for (const field of ['anchorOn', 'arrivalOn'] as const)
      if (r[field] != null && !date(r[field])) fail(`Invalid ${field}.`);
    if (
      r.payrollDelayDays != null &&
      (r.kind !== 'income' ||
        !Number.isInteger(r.payrollDelayDays) ||
        r.payrollDelayDays < 0 ||
        r.payrollDelayDays > 30)
    )
      fail('Payroll delay must be 0–30 days on income.');
    if (
      r.destinationAccountId != null &&
      (r.kind !== 'transfer' ||
        typeof r.destinationAccountId !== 'string' ||
        !r.destinationAccountId.trim() ||
        r.destinationAccountId === r.fundingAccountId)
    )
      fail('Transfers require a distinct destination account.');
    if (r.expectedDeposits !== undefined) {
      if (
        r.kind !== 'income' ||
        !Array.isArray(r.expectedDeposits) ||
        r.expectedDeposits.length > 100
      )
        fail('Expected deposits belong to income.');
      const depositIds = new Set<string>();
      for (const deposit of r.expectedDeposits) {
        if (
          !deposit ||
          typeof deposit.id !== 'string' ||
          !deposit.id.trim() ||
          depositIds.has(deposit.id) ||
          !date(deposit.date) ||
          (deposit.amount !== null &&
            (typeof deposit.amount !== 'number' ||
              !Number.isFinite(deposit.amount) ||
              deposit.amount < 0)) ||
          (deposit.fundingAccountId !== null &&
            (typeof deposit.fundingAccountId !== 'string' ||
              !deposit.fundingAccountId.trim()))
        )
          fail('Invalid expected deposit.');
        depositIds.add(deposit.id);
        evidence(deposit.evidence);
      }
    }
    for (const key of [
      'spendingHistoryStartsOn',
      'spendingHistoryEndsOn',
    ] as const)
      if (r[key] != null && (r.kind !== 'cash' || !date(r[key])))
        fail(
          'Reviewed spending history dates belong on cash records and must be valid.',
        );
    if (
      r.spendingHistoryReviewed !== undefined &&
      (r.kind !== 'cash' || typeof r.spendingHistoryReviewed !== 'boolean')
    )
      fail(
        'Spending history review belongs on cash records and must be boolean.',
      );
    if (
      r.spendingHistoryStartsOn &&
      r.spendingHistoryEndsOn &&
      r.spendingHistoryStartsOn > r.spendingHistoryEndsOn
    )
      fail('Spending history end must follow its start.');
    if (
      !r.fieldEvidence ||
      typeof r.fieldEvidence !== 'object' ||
      Array.isArray(r.fieldEvidence)
    )
      fail('Field evidence is required.');
    Object.values(r.fieldEvidence).forEach(evidence);
    if (r.mortgage !== null) {
      if (!r.mortgage || r.kind !== 'debt' || r.category !== 'mortgage')
        fail('Mortgage details belong on a mortgage debt.');
      const m = r.mortgage;
      for (const key of [
        'originalPrincipal',
        'originalTermMonths',
        'principalInterest',
        'taxEscrow',
        'insuranceEscrow',
        'pmi',
        'bankDebit',
        'servicerPayment',
      ] as const) {
        if (
          m[key] !== null &&
          (typeof m[key] !== 'number' || !Number.isFinite(m[key]) || m[key] < 0)
        )
          fail(`Invalid mortgage ${key}.`);
      }
      if (m.servicer !== null && typeof m.servicer !== 'string')
        fail('Invalid mortgage servicer.');
      if (m.reconciliationMonth !== null && !date(m.reconciliationMonth, true))
        fail('Invalid reconciliation month.');
      if (
        ![true, false, null].includes(m.autopay) ||
        ![true, false, null].includes(m.reportedPaid)
      )
        fail('Invalid mortgage payment status.');
      const parts = [
        m.principalInterest,
        m.taxEscrow,
        m.insuranceEscrow,
        m.pmi,
      ];
      if (
        parts.every((n) => n != null) &&
        r.amount != null &&
        Math.abs(parts.reduce<number>((s, n) => s + n!, 0) - r.amount) >= 0.01
      )
        fail('Mortgage components must equal the total payment.');
    }
  }
  return plan;
}
