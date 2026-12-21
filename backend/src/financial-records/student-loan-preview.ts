import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { decimal } from './financial-records.rules';

export function sourceDate(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadRequestException('Invalid source date.');
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException('Invalid source date.');
  return value;
}
export function studentLoanPreview(input: Record<string, unknown>) {
  if (
    !Array.isArray(input.loan_groups) ||
    !input.loan_groups.length ||
    input.loan_groups.length > 100
  )
    throw new BadRequestException('Student loan groups required.');
  const effectiveAt = sourceDate(input.as_of);
  if (
    !effectiveAt ||
    typeof input.source !== 'string' ||
    !input.source.trim() ||
    typeof input.servicer !== 'string' ||
    !input.servicer.trim()
  )
    throw new BadRequestException(
      'Student loan source, servicer and observation date required.',
    );
  const seen = new Set<string>();
  const loanGroups = input.loan_groups.map((value: unknown) => {
    if (!value || typeof value !== 'object')
      throw new BadRequestException('Invalid loan group.');
    const row = value as Record<string, unknown>;
    if (
      typeof row.group !== 'string' ||
      !row.group.trim() ||
      seen.has(row.group)
    )
      throw new BadRequestException(
        'Duplicate or missing servicer group identity.',
      );
    if (!['subsidized', 'unsubsidized'].includes(row.type as string))
      throw new BadRequestException('Invalid loan group type.');
    seen.add(row.group);
    const balance = Object.hasOwn(row, 'balance')
      ? decimal(row.balance)
      : undefined;
    const apr = Object.hasOwn(row, 'apr_percent')
      ? decimal(row.apr_percent, 6)
      : undefined;
    if (
      (balance != null && Number(balance) < 0) ||
      (apr != null && (Number(apr) < 0 || Number(apr) > 100))
    )
      throw new BadRequestException('Invalid loan group balance or APR.');
    const dueDate = Object.hasOwn(row, 'due_date')
      ? sourceDate(row.due_date)
      : undefined;
    return {
      servicerGroupId: row.group,
      loanType: row.type,
      balance,
      apr,
      dueDate,
      minimumPayment: null,
      minimumPaymentEvidence: 'No group payment allocation supplied.',
      effectiveAt,
      source: input.source,
      verification: 'user_reported',
      preserveInHistory: true,
    };
  });
  const groupTotal = loanGroups
    .reduce((sum, g) => sum.plus(g.balance ?? 0), new Prisma.Decimal(0))
    .toFixed(2);
  const totalBalance = decimal(input.total_balance);
  const complete = loanGroups.every((g) => g.balance != null);
  if (complete && totalBalance !== null && groupTotal !== totalBalance)
    throw new BadRequestException(
      'Loan groups do not reconcile to the parent balance.',
    );
  const currentRequired = Object.hasOwn(
    input,
    'monthly_payment_current_required',
  )
    ? decimal(input.monthly_payment_current_required)
    : undefined;
  const lastObserved = Object.hasOwn(input, 'monthly_payment_last_observed')
    ? decimal(input.monthly_payment_last_observed)
    : undefined;
  for (const amount of [totalBalance, currentRequired, lastObserved])
    if (amount != null && Number(amount) < 0)
      throw new BadRequestException('Invalid aggregate student loan amount.');
  return {
    servicer: input.servicer,
    effectiveAt,
    source: input.source,
    verification: 'user_reported',
    totalBalance,
    nextDueDate: Object.hasOwn(input, 'next_due_date')
      ? sourceDate(input.next_due_date)
      : undefined,
    currentRequiredPayment: currentRequired,
    lastObservedPayment: lastObserved,
    lastObservedPaymentDate: null,
    loanGroups,
    groupTotal,
    balancesReconciled:
      complete && totalBalance !== null && groupTotal === totalBalance,
    countingRule:
      'Only the parent balance enters household debt totals; groups provide the breakdown.',
    activationAvailable: false,
  };
}
export function normalizeStudentLoanSnapshot(input: unknown): unknown {
  if (!input || typeof input !== 'object') return input;
  const source = input as Record<string, unknown>;
  if (Object.hasOwn(source, 'debts') || !Object.hasOwn(source, 'loan_groups'))
    return input;
  const loan = studentLoanPreview(source);
  const debt: Record<string, unknown> = {
    name: `${loan.servicer} Student Loans`,
    balance: source.total_balance,
    apr: null,
    student_loan_details: source,
  };
  if (Object.hasOwn(source, 'monthly_payment_current_required'))
    debt.minimum = source.monthly_payment_current_required;
  if (Object.hasOwn(source, 'next_due_date'))
    debt.due_date = source.next_due_date;
  return {
    as_of: source.as_of,
    source: source.source,
    mortgage_excluded: true,
    debts: [debt],
  };
}
