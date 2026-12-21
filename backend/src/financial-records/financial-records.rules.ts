import {
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, Account, AccountObservation } from '@prisma/client';
import { createHash } from 'node:crypto';

export const observationFields = [
  'balance',
  'availableBalance',
  'creditLimit',
  'minimumPayment',
  'apr',
  'dueDayOfMonth',
  'dueDate',
] as const;
export function decimal(value: unknown, scale = 2): string | null {
  if (value === null) return null;
  if (typeof value !== 'number' && typeof value !== 'string')
    throw new BadRequestException('Expected a decimal amount or null.');
  let d: Prisma.Decimal;
  try {
    d = new Prisma.Decimal(value);
  } catch {
    throw new BadRequestException('Invalid decimal.');
  }
  if (
    typeof value === 'number' &&
    !Number.isSafeInteger(value * 1000000) &&
    Math.abs(value) > Number.MAX_SAFE_INTEGER / 1000000
  )
    throw new BadRequestException('Use a decimal string for large amounts.');
  if (
    !d.isFinite() ||
    d.abs().gte('1000000000000000000') ||
    d.decimalPlaces() > scale
  )
    throw new BadRequestException('Invalid decimal precision or range.');
  return d.toFixed(scale);
}
export function debtKind(
  a: Pick<Account, 'type' | 'subtype' | 'debtKind'>,
): string | null {
  return (
    a.debtKind ??
    (a.type === 'credit' || a.subtype === 'credit card'
      ? 'credit_card'
      : a.subtype === 'mortgage'
        ? 'mortgage'
        : a.subtype === 'student' || a.subtype === 'student loan'
          ? 'student_loan'
          : a.type === 'loan'
            ? 'other_loan'
            : null)
  );
}
export function projectAccount(
  account: Account,
  observations: AccountObservation[],
  asOf = new Date(),
) {
  const ordered = observations
    .filter((o) => o.effectiveAt <= asOf)
    .sort(
      (a, b) =>
        b.effectiveAt.getTime() - a.effectiveAt.getTime() ||
        Number(b.verification === 'bank_verified') -
          Number(a.verification === 'bank_verified') ||
        b.recordedAt.getTime() - a.recordedAt.getTime() ||
        b.id.localeCompare(a.id),
    );
  const historical =
    account.updatedAt > asOf
      ? {
          currentBalance: null,
          availableBalance: null,
          creditLimit: null,
          apr: null,
          minimumPayment: null,
          dueDayOfMonth: null,
        }
      : {};
  const result = {
    ...account,
    ...historical,
    debtKind: debtKind(account),
    exact: {} as Record<string, string | null>,
    dueDate: null as Date | null,
    fieldSources: {} as Record<
      string,
      {
        observationId: string;
        effectiveAt: Date;
        recordedAt: Date;
        source: string;
        verification: string;
      }
    >,
  };
  for (const field of observationFields) {
    // Legacy edit timestamps and undated provider caches cannot override dated facts.
    // Keep them as fallback evidence for fields with no dated observation.
    const observation =
      ordered.find(
        (o) =>
          o.fields.includes(field) &&
          !['legacy', 'provider_undated'].includes(o.verification),
      ) ?? ordered.find((o) => o.fields.includes(field));
    if (!observation) continue;
    const value = observation[field];
    const target = field === 'balance' ? 'currentBalance' : field;
    if (field === 'dueDate') result.dueDate = value as Date | null;
    else
      Object.assign(result, {
        [target]: value === null ? null : Number(value),
      });
    result.exact[target] = value === null ? null : value.toString();
    result.fieldSources[target] = {
      observationId: observation.id,
      effectiveAt: observation.effectiveAt,
      recordedAt: observation.recordedAt,
      source: observation.source,
      verification: observation.verification,
    };
  }
  return result;
}
export type FinancialAccount = ReturnType<typeof projectAccount>;
export function totals(accounts: FinancialAccount[]) {
  if (accounts.some((a) => a.currency !== 'USD'))
    throw new UnprocessableEntityException(
      'Currency conversion is required before combining these account balances.',
    );
  const sum = (
    rows: FinancialAccount[],
    key: 'currentBalance' | 'minimumPayment',
  ) =>
    rows
      .reduce(
        (s, a) =>
          s.plus(
            a[key] === null
              ? 0
              : Prisma.Decimal.max(a.exact[key] ?? String(a[key]), 0),
          ),
        new Prisma.Decimal(0),
      )
      .toFixed(2);
  const debt = accounts.filter((a) => debtKind(a));
  const cards = debt.filter((a) => debtKind(a) === 'credit_card');
  const nonMortgage = debt.filter((a) => debtKind(a) !== 'mortgage');
  const cash = accounts.filter((a) => a.type === 'depository');
  const missingBalances = accounts
    .filter(
      (a) =>
        (debtKind(a) || a.type === 'depository') && a.currentBalance === null,
    )
    .map((a) => a.id);
  return {
    creditCards: sum(cards, 'currentBalance'),
    studentLoans: sum(
      debt.filter((a) => debtKind(a) === 'student_loan'),
      'currentBalance',
    ),
    mortgage: sum(
      debt.filter((a) => debtKind(a) === 'mortgage'),
      'currentBalance',
    ),
    nonMortgageDebt: sum(nonMortgage, 'currentBalance'),
    knownDebt: sum(debt, 'currentBalance'),
    knownCash: sum(cash, 'currentBalance'),
    knownMinimums: sum(debt, 'minimumPayment'),
    missingBalances,
    missingMinimums: debt
      .filter((a) => a.currentBalance !== 0 && a.minimumPayment === null)
      .map((a) => a.id),
    complete: missingBalances.length === 0,
  };
}
export function requireKnown(
  accounts: FinancialAccount[],
  fields: ('currentBalance' | 'apr' | 'minimumPayment' | 'dueDayOfMonth')[],
) {
  const missing = accounts.flatMap((a) =>
    fields
      .filter((f) => a[f] === null)
      .map((field) => ({ accountId: a.id, field })),
  );
  if (missing.length)
    throw new UnprocessableEntityException({
      message:
        'Forecast unavailable until required account information is known.',
      missing,
    });
}
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, stable(v)]),
    );
  return value;
}
export function contentHash(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stable(value)))
    .digest('hex');
}
export function isSpending(kind: string | null | undefined): boolean {
  return kind === 'spending';
}
