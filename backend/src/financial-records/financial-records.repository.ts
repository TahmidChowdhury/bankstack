import { recordsEnabled } from './financial-records.availability';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { projectAccount, requireKnown } from './financial-records.rules';

// One projection for Accounts, debt calculations and explicitly linked household records.
export async function financialAccounts(
  prisma: PrismaService,
  asOf = new Date(),
) {
  const enabled = recordsEnabled();
  const rows = await prisma.account.findMany({
    orderBy: { createdAt: 'desc' },
    ...(!enabled
      ? {
          select: {
            id: true,
            plaidAccountId: true,
            plaidItemId: true,
            name: true,
            type: true,
            subtype: true,
            institution: true,
            currentBalance: true,
            availableBalance: true,
            creditLimit: true,
            minimumPayment: true,
            dueDayOfMonth: true,
            apr: true,
            createdAt: true,
            updatedAt: true,
          },
        }
      : {}),
  });
  const accounts = rows.map((a) => ({
    ...a,
    debtKind: a.debtKind ?? null,
    currency: a.currency ?? 'USD',
    owner: a.owner ?? null,
    archivedAt: a.archivedAt ?? null,
  }));
  const observations = enabled
    ? await prisma.accountObservation.findMany({
        where: { effectiveAt: { lte: asOf } },
      })
    : [];
  const mortgageTerms = enabled
    ? await prisma.mortgageDetails.findMany({
        where: { effectiveAt: { lte: asOf } },
        orderBy: [
          { effectiveAt: 'desc' },
          { recordedAt: 'desc' },
          { id: 'desc' },
        ],
      })
    : [];
  const rates = enabled
    ? await prisma.debtRatePeriod.findMany({
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      })
    : [];
  return accounts.map((a) => ({
    ...projectAccount(
      a,
      observations.filter((o) => o.accountId === a.id),
      asOf,
    ),
    mortgageTerms: mortgageTerms.find((m) => m.accountId === a.id) ?? null,
    ratePeriods: rates.filter((r) => r.accountId === a.id),
  }));
}
export async function appendObservation(
  tx: Prisma.TransactionClient,
  data: Prisma.AccountObservationUncheckedCreateInput,
) {
  // A reused key may only identify identical facts, never change history.
  const existing = await tx.accountObservation.findUnique({
    where: { idempotencyKey: data.idempotencyKey },
  });
  if (existing) {
    for (const key of [
      'accountId',
      'source',
      'verification',
      'effectiveAt',
      ...existing.fields,
    ]) {
      const old = (existing as unknown as Record<string, unknown>)[key];
      const incoming = (data as unknown as Record<string, unknown>)[key];
      const normalized = (v: unknown) =>
        v instanceof Date
          ? v.toISOString()
          : v === null || v === undefined
            ? null
            : String(v);
      if (normalized(old) !== normalized(incoming))
        throw new ConflictException(
          'Idempotency key was already used for different facts.',
        );
    }
    if (
      JSON.stringify([...existing.fields].sort()) !==
      JSON.stringify([...(data.fields as string[])].sort())
    )
      throw new ConflictException('Idempotency key fields differ.');
    return existing;
  }
  return tx.accountObservation.create({ data });
}

// Legacy forecasts fail explicitly when inputs are unknown; they never invent terms.
export async function forecastAccounts(
  prisma: PrismaService,
  scope: 'all' | 'debt' | 'cash' = 'all',
  needsTerms = true,
) {
  const accounts = (await financialAccounts(prisma)).filter((a) =>
    scope === 'cash'
      ? a.type === 'depository'
      : scope === 'debt'
        ? !!a.debtKind && a.debtKind !== 'mortgage'
        : true,
  );
  const debt = accounts.filter((a) => a.debtKind && a.currentBalance !== 0);
  requireKnown(accounts, ['currentBalance']);
  if (needsTerms)
    requireKnown(debt, ['apr', 'minimumPayment', 'dueDayOfMonth']);
  const periods = recordsEnabled()
    ? await prisma.debtRatePeriod.count({
        where: { accountId: { in: debt.map((a) => a.id) } },
      })
    : 0;
  if (needsTerms && periods) {
    throw new UnprocessableEntityException(
      'A rate-period-aware payoff forecast is required for these accounts. Current balance totals remain available.',
    );
  }
  // Above checks establish these fields for debt; cash APR/minimums are unused.
  return accounts as ((typeof accounts)[number] & {
    currentBalance: number;
    apr: number;
    minimumPayment: number;
    dueDayOfMonth: number;
  })[];
}
