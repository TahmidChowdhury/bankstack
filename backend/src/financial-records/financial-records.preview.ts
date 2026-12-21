import {
  studentLoanPreview,
  normalizeStudentLoanSnapshot,
  sourceDate,
} from './student-loan-preview';
import { Prisma } from '@prisma/client';
import { BadRequestException } from '@nestjs/common';
import {
  contentHash,
  decimal,
  debtKind,
  FinancialAccount,
  totals,
} from './financial-records.rules';

export function importPreview(
  input: unknown,
  accounts: FinancialAccount[],
  mappings: Record<string, string> = {},
) {
  const body = normalizeStudentLoanSnapshot(input) as {
    as_of?: string;
    source?: string;
    mortgage_excluded?: boolean;
    debts?: Record<string, unknown>[];
    totals?: Record<string, unknown>;
  };
  if (
    !body ||
    !/^\d{4}-\d{2}-\d{2}$/.test(body.as_of ?? '') ||
    !body.source ||
    !Array.isArray(body.debts) ||
    body.debts.length > 100
  )
    throw new BadRequestException('Invalid debt snapshot.');
  const date = new Date(`${body.as_of}T00:00:00Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== body.as_of
  )
    throw new BadRequestException('Invalid effective date.');
  if (
    !mappings ||
    typeof mappings !== 'object' ||
    Array.isArray(mappings) ||
    Object.values(mappings).some((v) => typeof v !== 'string')
  )
    throw new BadRequestException('Mappings must contain stable account IDs.');
  const seen = new Set<string>();
  const matched = new Set<string>();
  const rows = body.debts.map((d, index) => {
    if (typeof d.name !== 'string' || !d.name.trim() || seen.has(d.name))
      throw new BadRequestException(
        'Debt names must be nonempty and unique within the source.',
      );
    seen.add(d.name);
    // Input names label rows only. A mapping is an explicit user selection of a stable local ID.
    const accountId =
      mappings[String(index)] ??
      (typeof d.account_id === 'string' ? d.account_id : undefined);
    const account = accountId
      ? accounts.find((a) => a.id === accountId)
      : typeof d.provider_account_id === 'string'
        ? accounts.find(
            (a) =>
              a.plaidAccountId === d.provider_account_id &&
              a.institution === d.institution,
          )
        : undefined;
    if (accountId && !account)
      throw new BadRequestException('Mapped account does not exist.');
    if (
      account &&
      (matched.has(account.id) ||
        (body.mortgage_excluded && debtKind(account) === 'mortgage') ||
        !debtKind(account))
    )
      throw new BadRequestException('Duplicate or incompatible debt mapping.');
    if (account) matched.add(account.id);
    const proposed: Record<string, string | number | null> = {};
    for (const [source, target] of [
      ['balance', 'currentBalance'],
      ['apr', 'apr'],
      ['minimum', 'minimumPayment'],
    ] as const) {
      if (!Object.hasOwn(d, source)) continue;
      const value = decimal(d[source], source === 'apr' ? 6 : 2);
      if (
        value !== null &&
        (Number(value) < 0 || (source === 'apr' && Number(value) > 100))
      )
        throw new BadRequestException(
          'Debt fields must be nonnegative; APR must be at most 100.',
        );
      proposed[target] = value;
    }
    if (Object.hasOwn(d, 'due_day')) {
      if (
        d.due_day !== null &&
        (!Number.isInteger(d.due_day) ||
          Number(d.due_day) < 1 ||
          Number(d.due_day) > 31)
      )
        throw new BadRequestException('Invalid due day.');
      proposed.dueDayOfMonth = d.due_day as number | null;
    }
    if (Object.hasOwn(d, 'due_date')) proposed.dueDate = sourceDate(d.due_date);
    const studentLoanDetails = Object.hasOwn(d, 'student_loan_details')
      ? studentLoanPreview(d.student_loan_details as Record<string, unknown>)
      : undefined;
    if (studentLoanDetails && account && debtKind(account) !== 'student_loan')
      throw new BadRequestException(
        'Student loan groups require a student-loan parent account.',
      );
    if (
      studentLoanDetails &&
      proposed.currentBalance !== studentLoanDetails.totalBalance
    )
      throw new BadRequestException(
        'Parent balance conflicts with loan details.',
      );
    const changes = Object.entries(proposed).map(([field, value]) => {
      const before = account
        ? (account.exact[field] ??
          (account as unknown as Record<string, unknown>)[field])
        : undefined;
      const source = account?.fieldSources[field];
      const blocked =
        !!source &&
        (source.effectiveAt > date ||
          (source.verification === 'bank_verified' &&
            source.effectiveAt.getTime() === date.getTime()));
      return {
        field,
        before: before ?? null,
        after: value,
        previousValueKnown: before != null,
        blocked,
        reason: blocked
          ? 'Existing observation is newer, or bank-verified on the same date.'
          : value === null && before != null
            ? 'Explicit unknown replaces a known value only after review.'
            : null,
      };
    });
    return {
      studentLoanDetails,
      row: index,
      name: d.name,
      accountId: account?.id ?? null,
      status: account ? 'explicit_mapping' : 'unmatched',
      debtKind: account ? debtKind(account) : null,
      verification: 'user_reported',
      effectiveAt: body.as_of,
      changes,
      promotionalTerms: Object.hasOwn(d, 'promotional_terms')
        ? d.promotional_terms
        : undefined,
      requiresApproval: true,
      priorPromotionalTerms:
        (account as unknown as { ratePeriods?: unknown[] })?.ratePeriods ?? [],
    };
  });
  const total = (key: string) =>
    body
      .debts!.reduce(
        (sum, d) =>
          sum.plus(
            Object.hasOwn(d, key) && d[key] !== null ? decimal(d[key])! : 0,
          ),
        new Prisma.Decimal(0),
      )
      .toFixed(2);
  const proposedTotals = {
    knownNonMortgageDebt: total('balance'),
    knownMonthlyMinimums: total('minimum'),
    missingBalanceRows: body.debts
      .filter((d) => !Object.hasOwn(d, 'balance') || d.balance === null)
      .map((d) => d.name),
    missingMinimumRows: body.debts
      .filter((d) => !Object.hasOwn(d, 'minimum') || d.minimum === null)
      .map((d) => d.name),
  };
  if (
    body.totals &&
    body.mortgage_excluded &&
    !proposedTotals.missingBalanceRows.length &&
    Object.hasOwn(body.totals, 'non_mortgage_debt') &&
    decimal(body.totals.non_mortgage_debt) !==
      proposedTotals.knownNonMortgageDebt
  )
    throw new BadRequestException(
      'Reported debt total does not match the source rows.',
    );
  if (
    body.totals &&
    Object.hasOwn(body.totals, 'known_monthly_minimums') &&
    decimal(body.totals.known_monthly_minimums) !==
      proposedTotals.knownMonthlyMinimums
  )
    throw new BadRequestException(
      'Reported minimum total does not match the source rows.',
    );
  return {
    proposedTotals,
    reportedTotals: body.totals ?? null,
    contentHash: contentHash({ snapshot: body, mappings }),
    source: body.source,
    verification: 'user_reported',
    effectiveAt: body.as_of,
    mortgageExcluded: body.mortgage_excluded === true,
    activationAvailable: false,
    rows,
    existingTotals: totals(accounts),
    candidates: accounts
      .filter((a) => debtKind(a))
      .map((a) => ({
        id: a.id,
        name: a.name,
        institution: a.institution,
        providerAccountId: a.plaidAccountId,
        debtKind: debtKind(a),
      })),
  };
}
