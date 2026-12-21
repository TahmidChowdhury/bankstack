import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { decimal } from './financial-records.rules';
import { requireRecordsEnabled } from './financial-records.availability';
import { financialAccounts } from './financial-records.repository';

function date(value: unknown): Date | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadRequestException('Use YYYY-MM-DD or null.');
  const result = new Date(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(result.getTime()) ||
    result.toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException('Invalid date.');
  return result;
}
@Injectable()
export class FinancialRecordsService {
  constructor(private readonly prisma: PrismaService) {}
  async history(id: string) {
    requireRecordsEnabled();
    if (
      !(await this.prisma.account.findUnique({
        where: { id },
        select: { id: true },
      }))
    )
      throw new NotFoundException('Account not found.');
    const [observations, ratePeriods, mortgageDetails, loanGroups] =
      await Promise.all([
        this.prisma.accountObservation.findMany({
          where: { accountId: id },
          orderBy: [
            { effectiveAt: 'desc' },
            { recordedAt: 'desc' },
            { id: 'desc' },
          ],
        }),
        this.prisma.debtRatePeriod.findMany({
          where: { accountId: id },
          orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        }),
        this.prisma.mortgageDetails.findMany({
          where: { accountId: id },
          orderBy: [
            { effectiveAt: 'desc' },
            { recordedAt: 'desc' },
            { id: 'desc' },
          ],
        }),
        this.prisma.studentLoanGroup.findMany({
          where: { accountId: id },
          include: {
            observations: {
              orderBy: [
                { effectiveAt: 'desc' },
                { recordedAt: 'desc' },
                { id: 'desc' },
              ],
            },
          },
          orderBy: { servicerGroupId: 'asc' },
        }),
      ]);
    return {
      loanGroups,
      account: (await financialAccounts(this.prisma)).find((a) => a.id === id),
      observations,
      ratePeriods,
      mortgageDetails,
    };
  }
  async createManual(body: {
    name?: unknown;
    institution?: unknown;
    debtKind?: unknown;
    owner?: unknown;
  }) {
    requireRecordsEnabled();
    if (
      !body ||
      Object.keys(body).some(
        (k) => !['name', 'institution', 'debtKind', 'owner'].includes(k),
      )
    )
      throw new BadRequestException('Unsupported identity fields.');
    for (const value of [body.name, body.institution])
      if (typeof value !== 'string' || !value.trim() || value.length > 300)
        throw new BadRequestException('Name and institution are required.');
    if (
      !['credit_card', 'student_loan', 'mortgage', 'other_loan'].includes(
        body.debtKind as string,
      )
    )
      throw new BadRequestException('Invalid debt kind.');
    if (
      body.owner !== undefined &&
      body.owner !== null &&
      (typeof body.owner !== 'string' || body.owner.length > 300)
    )
      throw new BadRequestException('Invalid owner.');
    return this.prisma.account.create({
      data: {
        name: body.name as string,
        institution: body.institution as string,
        debtKind: body.debtKind as string,
        type: body.debtKind === 'credit_card' ? 'credit' : 'loan',
        subtype:
          body.debtKind === 'mortgage'
            ? 'mortgage'
            : body.debtKind === 'student_loan'
              ? 'student'
              : null,
        owner: body.owner as string | null | undefined,
        currentBalance: null,
      },
    });
  }
  async ratePeriod(id: string, body: Record<string, unknown>) {
    requireRecordsEnabled();
    const account = await this.prisma.account.findUnique({ where: { id } });
    if (!account) throw new NotFoundException('Account not found.');
    const startsAt = date(body.startsOn ?? null),
      endsAt = date(body.endsOn ?? null);
    if (startsAt && endsAt && startsAt > endsAt)
      throw new BadRequestException('Rate period ends before it starts.');
    if (
      ![
        'whole_balance',
        'purchases',
        'balance_transfer',
        'cash_advance',
      ].includes(body.scope as string)
    )
      throw new BadRequestException('Invalid rate scope.');
    if (
      body.deferredInterest !== undefined &&
      ![true, false, null].includes(body.deferredInterest as boolean | null)
    )
      throw new BadRequestException('Invalid deferred interest flag.');
    const apr = decimal(body.apr ?? null, 6),
      subsequentApr = decimal(body.subsequentApr ?? null, 6),
      applicableBalance = decimal(body.applicableBalance ?? null);
    for (const rate of [apr, subsequentApr])
      if (rate !== null && (Number(rate) < 0 || Number(rate) > 100))
        throw new BadRequestException('Invalid APR.');
    if (applicableBalance !== null && Number(applicableBalance) < 0)
      throw new BadRequestException('Invalid promotional balance.');
    return this.prisma.debtRatePeriod.create({
      data: {
        accountId: id,
        startsAt,
        endsAt,
        apr,
        subsequentApr,
        applicableBalance,
        scope: body.scope as string,
        deferredInterest: body.deferredInterest as boolean | null | undefined,
        source: 'manual user-reported rate terms',
      },
    });
  }
  async mortgage(id: string, body: Record<string, unknown>) {
    requireRecordsEnabled();
    const account = (await financialAccounts(this.prisma)).find(
      (a) => a.id === id,
    );
    if (!account || account.debtKind !== 'mortgage')
      throw new BadRequestException('Mortgage account required.');
    const effectiveAt = date(body.effectiveOn);
    if (!effectiveAt) throw new BadRequestException('Effective date required.');
    // Whole terms versions preserve fields omitted from a later edit.
    const prior = await this.prisma.mortgageDetails.findFirst({
      where: { accountId: id, effectiveAt: { lte: effectiveAt } },
      orderBy: [
        { effectiveAt: 'desc' },
        { recordedAt: 'desc' },
        { id: 'desc' },
      ],
    });
    const amounts: Record<string, string | null> = {};
    for (const key of [
      'originalPrincipal',
      'totalPayment',
      'principalInterest',
      'taxEscrow',
      'insuranceEscrow',
      'pmi',
    ]) {
      amounts[key] = Object.hasOwn(body, key)
        ? decimal(body[key])
        : decimal(
            (prior as unknown as Record<string, unknown>)?.[key]?.toString() ??
              null,
          );
      if (amounts[key] !== null && Number(amounts[key]) < 0)
        throw new BadRequestException('Mortgage amounts must be nonnegative.');
    }
    const servicer = Object.hasOwn(body, 'servicer')
      ? body.servicer
      : (prior?.servicer ?? null);
    const autopay = Object.hasOwn(body, 'autopay')
      ? body.autopay
      : (prior?.autopay ?? null);
    const originalTermMonths = Object.hasOwn(body, 'originalTermMonths')
      ? body.originalTermMonths
      : (prior?.originalTermMonths ?? null);
    if (servicer !== null && typeof servicer !== 'string')
      throw new BadRequestException('Invalid servicer.');
    if (![true, false, null].includes(autopay as boolean | null))
      throw new BadRequestException('Invalid autopay.');
    if (
      originalTermMonths !== null &&
      (!Number.isInteger(originalTermMonths) || Number(originalTermMonths) <= 0)
    )
      throw new BadRequestException('Invalid original term.');
    const parts = [
      'principalInterest',
      'taxEscrow',
      'insuranceEscrow',
      'pmi',
    ].map((k) => amounts[k]);
    if (amounts.totalPayment !== null && parts.every((v) => v !== null)) {
      if (
        !parts
          .reduce((sum, value) => sum.plus(value!), new Prisma.Decimal(0))
          .equals(amounts.totalPayment)
      )
        throw new BadRequestException(
          'Mortgage components must equal the total payment.',
        );
    }
    return this.prisma.mortgageDetails.create({
      data: {
        accountId: id,
        effectiveAt,
        source: 'manual user-reported mortgage terms',
        ...amounts,
        servicer: servicer as string | null,
        autopay: autopay as boolean | null,
        originalTermMonths: originalTermMonths as number | null,
      },
    });
  }
  async classify(
    id: string,
    body: {
      kind?: unknown;
      eventKey?: unknown;
      projectId?: unknown;
      confirm?: unknown;
      expectedRevision?: unknown;
    },
  ) {
    requireRecordsEnabled();
    if (
      body?.confirm !== true ||
      (body.expectedRevision !== null &&
        typeof body.expectedRevision !== 'string')
    )
      throw new BadRequestException(
        'Classification requires confirmation and expected revision.',
      );
    if (
      ![
        'spending',
        'transfer',
        'debt_payment',
        'mortgage_payment',
        'escrow_component',
        'renovation_funding',
      ].includes(body.kind as string)
    )
      throw new BadRequestException('Invalid classification.');
    for (const value of [body.eventKey, body.projectId])
      if (
        value !== undefined &&
        value !== null &&
        (typeof value !== 'string' || !value.trim() || value.length > 300)
      )
        throw new BadRequestException('Invalid event/project identity.');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(74109262)`;
      if (
        !(await tx.transaction.findUnique({
          where: { id },
          select: { id: true },
        }))
      )
        throw new NotFoundException('Transaction not found.');
      const previous = await tx.transactionClassification.findFirst({
        where: { transactionId: id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if ((previous?.id ?? null) !== body.expectedRevision)
        throw new ConflictException('Classification changed; review again.');
      return tx.transactionClassification.create({
        data: {
          transactionId: id,
          kind: body.kind as string,
          eventKey: body.eventKey as string | null | undefined,
          projectId: body.projectId as string | null | undefined,
          source: 'user-reviewed classification',
        },
      });
    });
  }
}
