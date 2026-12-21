import {
  hasSourceTransfer,
  observedSpending,
} from '../financial-records/financial-records.spending';
import { financialAccounts } from '../financial-records/financial-records.repository';
import { totals } from '../financial-records/financial-records.rules';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaService } from '../prisma/prisma.service';
import { spendingBaseline } from './household.spending';
import { diffPlans, summarize } from './household.rules';
import { fundingDate, fundingForecast } from './household.funding';
import { bufferRecommendations } from './household.buffer';
import { recordsEnabled } from '../financial-records/financial-records.availability';
import { paymentsEnabled } from './household.payments.service';
import { paymentStates } from './household.payments';
import { HouseholdPlan } from './household.types';
import {
  validateDate,
  validateMonth,
  validatePlan,
} from './household.validation';

@Injectable()
export class HouseholdService {
  constructor(private readonly prisma: PrismaService) {}

  private async staged(): Promise<HouseholdPlan> {
    try {
      return validatePlan(
        JSON.parse(
          await readFile(
            path.resolve(
              process.cwd(),
              path.basename(process.cwd()) === 'backend'
                ? 'prisma/household-handoff.json'
                : 'backend/prisma/household-handoff.json',
            ),
            'utf8',
          ),
        ),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { asOf: new Date().toISOString().slice(0, 10), records: [] };
      throw error;
    }
  }

  async preview(draft?: unknown) {
    const [latest, accounts, income, bills, history] = await Promise.all([
      this.prisma.householdPlanVersion.findFirst({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      financialAccounts(this.prisma),
      this.prisma.incomeSource.findMany({
        select: {
          source: true,
          monthlyIncome: true,
          perPaycheckAmount: true,
          payDays: true,
        },
      }),
      this.prisma.recurringExpense.findMany({
        select: { name: true, amount: true, dayOfMonth: true },
      }),
      this.prisma.householdPlanVersion.findMany({
        select: { id: true, createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
      }),
    ]);
    const current = latest ? validatePlan(latest.plan) : null;
    const plan =
      draft !== undefined
        ? validatePlan(draft)
        : (current ?? (await this.staged()));
    for (const record of plan.records) {
      for (const id of [
        record.destinationAccountId,
        ...(record.expectedDeposits ?? []).map((d) => d.fundingAccountId),
      ]) {
        if (
          id &&
          !accounts.some(
            (a) => a.id === id && a.type === 'depository' && !a.archivedAt,
          )
        )
          throw new BadRequestException(
            'Choose a valid destination/deposit account.',
          );
      }
      if (!record.fundingAccountId) continue;
      const account = accounts.find(
        (a) => a.id === record.fundingAccountId && !a.archivedAt,
      );
      const cardCharge =
        record.kind === 'bill' && record.paymentMethod === 'card';
      if (!account || account.type !== (cardCharge ? 'credit' : 'depository'))
        throw new BadRequestException(
          `${record.name}: choose a valid ${cardCharge ? 'credit' : 'bank'} funding account.`,
        );
      if (record.minimumBuffer != null && account.subtype !== 'checking')
        throw new BadRequestException(
          'Minimum buffers belong to checking accounts.',
        );
      if (record.preferredFundingAccount && account.subtype !== 'checking')
        throw new BadRequestException(
          'Preferred funding account must be checking.',
        );
    }
    return {
      revision: latest?.id ?? null,
      staged: latest === null,
      plan,
      diff: diffPlans(current, plan),
      legacy: { accounts, income, bills },
      history,
    };
  }

  async summary(month: string, draft?: unknown) {
    validateMonth(month);
    const preview = await this.preview(draft);
    const date = new Date(`${month}-01T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + 1);
    date.setUTCMilliseconds(-1);
    const asOf = date < new Date() ? date : new Date();
    const accounts = await financialAccounts(this.prisma, asOf);
    const plan = this.projectPlan(preview.plan, accounts);
    const payments = paymentsEnabled()
      ? paymentStates(
          await this.prisma.paymentOccurrence.findMany({
            include: { observations: true },
          }),
          asOf,
        )
      : [];
    for (const record of plan.records) {
      const matching = payments.filter(
        (p) =>
          (p.householdRecordId === record.id ||
            (!!record.accountId && p.creditorAccountId === record.accountId)) &&
          (p.requirement.dueOn?.slice(0, 7) === month ||
            (!p.requirement.dueOn && p.cycleKey.slice(0, 7) === month)),
      );
      if (matching.length !== 1) continue;
      const payment = matching[0];
      if (Object.hasOwn(payment.requirement, 'minimumDue'))
        record.amount =
          payment.requirement.minimumDue == null
            ? null
            : Number(payment.requirement.minimumDue);
      if (Object.hasOwn(payment.requirement, 'dueOn')) {
        record.dueOn = payment.requirement.dueOn ?? null;
        if (record.dueOn === null) record.day = null;
      }
      for (const [field, source] of [
        ['amount', payment.evidence.minimumDue],
        ['dueOn', payment.evidence.dueOn],
      ] as const)
        if (source)
          record.fieldEvidence[field] = {
            status: 'confirmed',
            observedOn: source.observedAt.slice(0, 10),
            source: source.source,
            notes: source.verification,
          };
    }
    const summary = summarize(plan, month);
    for (const event of summary.events) {
      const record = plan.records.find((r) => r.id === event.recordId);
      const matching = payments.filter(
        (p) =>
          (p.householdRecordId === event.recordId ||
            (!!record?.accountId &&
              p.creditorAccountId === record.accountId)) &&
          (p.requirement.dueOn === event.date ||
            p.cycleKey === event.date ||
            p.cycleKey === event.date.slice(0, 7)),
      );
      if (
        !matching.length &&
        record?.kind === 'debt' &&
        !record.dueOn &&
        event.date < fundingDate(asOf)
      ) {
        const newer = payments.find(
          (p) =>
            (p.householdRecordId === record.id ||
              (!!record.accountId &&
                p.creditorAccountId === record.accountId)) &&
            p.requirement.dueOn &&
            p.requirement.dueOn >= fundingDate(asOf),
        );
        if (newer) {
          event.reconciliationNote = `Earlier inferred cycle needs reconciliation. The ${newer.requirement.dueOn} requirement is already recorded.`;
          const amountWarning = `${record.name}: payment amount unknown`;
          summary.missing = summary.missing.filter((m) => m !== amountWarning);
          summary.attention = summary.attention?.filter(
            (a) => a.label !== amountWarning,
          );
        }
      }
      if (matching.length !== 1) continue;
      if (Object.hasOwn(matching[0].requirement, 'autopay'))
        event.autopay = matching[0].requirement.autopay ?? null;
      if (Object.hasOwn(matching[0].requirement, 'autopayRule'))
        event.autopayRule = matching[0].requirement.autopayRule ?? null;
      const active = matching[0].attempts.filter(
        (a) => !['failed', 'canceled'].includes(a.facts.status ?? 'unknown'),
      );
      const states = active.map((a) => a.facts.status ?? 'unknown');
      event.observedPaymentStatus = !states.length
        ? (matching[0].attempts.at(-1)?.facts.status ?? 'unknown')
        : states.includes('unknown')
          ? 'unknown'
          : states.includes('pending')
            ? 'pending'
            : states.includes('scheduled')
              ? 'scheduled'
              : states.every((s) => s === 'posted')
                ? 'posted'
                : states.every((s) => s === 'not_scheduled')
                  ? 'not_scheduled'
                  : 'unknown';
      event.paymentVerification =
        active.length &&
        active.every((a) => a.evidence.status?.verification === 'bank_verified')
          ? 'bank_verified'
          : 'user_reported';
    }
    return { ...summary, accountTotals: totals(accounts) };
  }

  private projectPlan(
    input: HouseholdPlan,
    accounts: Awaited<ReturnType<typeof financialAccounts>>,
  ) {
    const plan = structuredClone(input);
    for (const record of plan.records) {
      if (!record.accountId) continue;
      const account = accounts.find((a) => a.id === record.accountId);
      if (!account)
        throw new BadRequestException('Linked account no longer exists.');
      if (record.kind === 'debt' && !account.debtKind)
        throw new BadRequestException(
          'A debt record must link to a debt account.',
        );
      record.balance = account.currentBalance;
      if (record.kind === 'debt') {
        record.apr = account.apr;
        record.amount =
          account.debtKind === 'mortgage'
            ? account.mortgageTerms?.totalPayment === null ||
              !account.mortgageTerms
              ? null
              : Number(account.mortgageTerms.totalPayment)
            : account.minimumPayment;
        record.day = account.dueDayOfMonth;
        record.dueOn = account.dueDate?.toISOString().slice(0, 10) ?? null;
        if (
          account.debtKind === 'mortgage' &&
          record.mortgage &&
          account.mortgageTerms
        ) {
          for (const field of [
            'originalPrincipal',
            'principalInterest',
            'taxEscrow',
            'insuranceEscrow',
            'pmi',
          ] as const)
            record.mortgage[field] =
              account.mortgageTerms[field] === null
                ? null
                : Number(account.mortgageTerms[field]);
          record.mortgage.servicer = account.mortgageTerms.servicer;
          record.mortgage.autopay = account.mortgageTerms.autopay;
        }
      }
      for (const [key, source] of Object.entries(account.fieldSources)) {
        const field =
          key === 'currentBalance'
            ? 'balance'
            : key === 'minimumPayment'
              ? 'amount'
              : key === 'dueDayOfMonth'
                ? 'day'
                : key;
        record.fieldEvidence[field] = {
          status:
            source.verification === 'bank_verified' ? 'confirmed' : 'estimate',
          observedOn:
            source.verification === 'bank_verified'
              ? source.effectiveAt.toISOString().slice(0, 10)
              : null,
          updatedOn:
            source.source === 'manual account edit'
              ? source.recordedAt.toISOString().slice(0, 10)
              : null,
          retrievedOn: source.source.startsWith('Plaid retrieval')
            ? source.recordedAt.toISOString().slice(0, 10)
            : null,
          source: source.source,
          notes: `${source.verification}; account ${account.id}`,
        };
      }
    }
    return plan;
  }

  async funding(asOf: string, draft?: unknown) {
    validateDate(asOf);
    if (asOf !== fundingDate(new Date()))
      throw new BadRequestException(
        'Funding checks require today’s date in America/New_York; historical available funds cannot establish current funding safety.',
      );
    const preview = await this.preview(draft);
    const accounts = await financialAccounts(this.prisma);
    const plan = this.projectPlan(preview.plan, accounts);
    const start = new Date(`${asOf}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 90);
    const transactions = await this.prisma.transaction.findMany({
      where: {
        accountId: {
          in: accounts
            .filter(
              (a) =>
                a.type === 'depository' &&
                a.subtype === 'checking' &&
                !a.archivedAt,
            )
            .map((a) => a.id),
        },
        date: { gte: start, lt: new Date(`${asOf}T00:00:00Z`) },
      },
      select: {
        accountId: true,
        amount: true,
        date: true,
        pending: true,
        category: true,
        merchantName: true,
        description: true,
        ...(recordsEnabled()
          ? {
              importedSource: {
                select: {
                  transferAccountId: true,
                  transferTransactionId: true,
                },
              },
              providerRemovedAt: true,
              classifications: {
                orderBy: [
                  { createdAt: 'desc' as const },
                  { id: 'desc' as const },
                ],
                take: 1,
                select: { kind: true, projectId: true },
              },
            }
          : {}),
      },
    });
    return bufferRecommendations(
      plan,
      fundingForecast(plan, accounts, asOf),
      transactions.map((row) => ({
        ...row,
        sourceTransfer: hasSourceTransfer(row),
      })),
    );
  }

  async spending(asOf: string) {
    const plan = validatePlan({ asOf, records: [] });
    const end = new Date(`${plan.asOf}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 90);
    const rows = await observedSpending(
      this.prisma,
      start,
      new Date(end.getTime() - 1),
    );

    return {
      startsOn: start.toISOString().slice(0, 10),
      endsOn: asOf,
      ...spendingBaseline(rows),
    };
  }

  async version(id: string) {
    const version = await this.prisma.householdPlanVersion.findUnique({
      where: { id },
    });
    if (!version) throw new NotFoundException('Household version not found.');
    return validatePlan(version.plan);
  }

  async approve(body: {
    plan?: unknown;
    expectedRevision?: unknown;
    confirm?: unknown;
  }) {
    if (!body || body.confirm !== true)
      throw new BadRequestException(
        'Explicit confirmation is required to activate this household plan.',
      );
    if (
      body.expectedRevision !== null &&
      typeof body.expectedRevision !== 'string'
    )
      throw new BadRequestException('Expected revision is required.');
    const plan = validatePlan(body.plan);
    if (!plan.records.length)
      throw new BadRequestException(
        'An empty household plan cannot be activated.',
      );
    if (plan.records.some((r) => r.fundingAccountId)) await this.preview(plan);
    await this.prisma.$transaction(async (tx) => {
      // Serialize approvals so two browser sessions cannot silently replace each other.
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(74109261)`;
      const latest = await tx.householdPlanVersion.findFirst({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if ((latest?.id ?? null) !== body.expectedRevision)
        throw new ConflictException(
          'The plan changed in another session. Reload and review before confirming.',
        );
      await tx.householdPlanVersion.create({
        data: { plan: plan as unknown as Prisma.InputJsonValue },
      });
    });
    return this.preview();
  }
}
