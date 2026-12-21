import { BadRequestException, Injectable } from '@nestjs/common';
import { financialAccounts } from '../financial-records/financial-records.repository';
import { decimal } from '../financial-records/financial-records.rules';
import { HouseholdService } from './household.service';
import {
  HouseholdPaymentsService,
  paymentsEnabled,
} from './household.payments.service';
import { householdPlanner } from './household.planner';
import { fundingDate } from './household.funding';
import { validateDate } from './household.validation';
import { PlannerOptions } from './household.planner.types';
import { PrismaService } from '../prisma/prisma.service';
import { recordsEnabled } from '../financial-records/financial-records.availability';
import { addDays } from './household.schedule';
import { hasSourceTransfer } from '../financial-records/financial-records.spending';

export function plannerOptions(input: unknown, today: string): PlannerOptions {
  if (input != null && (typeof input !== 'object' || Array.isArray(input)))
    throw new BadRequestException('Invalid planner options.');
  const raw = (input ?? {}) as Record<string, unknown>;
  const asOf = validateDate((raw.asOf ?? today) as string);
  if (asOf !== today)
    throw new BadRequestException(
      'Planning requires today’s New York date and current available-funds evidence.',
    );
  const horizonDays = (raw.horizonDays ?? 30) as PlannerOptions['horizonDays'];
  if (![30, 60, 90].includes(horizonDays))
    throw new BadRequestException('Choose a 30, 60 or 90 day horizon.');
  const proposedOn = validateDate((raw.proposedOn ?? today) as string);
  const last = new Date(`${asOf}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() + horizonDays - 1);
  if (proposedOn < asOf || proposedOn > last.toISOString().slice(0, 10))
    throw new BadRequestException('Payment date must be within the horizon.');
  const mode = (raw.mode ?? 'expected') as PlannerOptions['mode'];
  const strategy = (raw.strategy ?? 'avalanche') as PlannerOptions['strategy'];
  if (
    !['confirmed', 'expected', 'hypothetical'].includes(mode) ||
    !['avalanche', 'snowball'].includes(strategy)
  )
    throw new BadRequestException('Invalid mode or strategy.');
  if (strategy === 'snowball' && mode !== 'hypothetical')
    throw new BadRequestException(
      'Snowball is an alternative hypothetical simulation.',
    );
  const payrollDelayDays = (raw.payrollDelayDays ?? 0) as number;
  if (
    !Number.isInteger(payrollDelayDays) ||
    payrollDelayDays < 0 ||
    payrollDelayDays > 30
  )
    throw new BadRequestException('Payroll delay must be 0–30 calendar days.');
  const money = (key: string) => {
    if (raw[key] == null) return null;
    const value = decimal(raw[key]);
    if (Number(value) < 0)
      throw new BadRequestException(`${key} cannot be negative.`);
    return value;
  };
  const fundingAccountId =
    raw.fundingAccountId == null ? null : raw.fundingAccountId;
  if (
    fundingAccountId !== null &&
    (typeof fundingAccountId !== 'string' || !fundingAccountId.trim())
  )
    throw new BadRequestException('Choose a stable funding account ID.');
  const obligationChanges = raw.obligationChanges ?? [];
  if (!Array.isArray(obligationChanges) || obligationChanges.length > 100)
    throw new BadRequestException('Invalid expense overrides.');
  const changes = obligationChanges.map((c: unknown) => {
    if (
      !c ||
      typeof c !== 'object' ||
      typeof (c as Record<string, unknown>).recordId !== 'string'
    )
      throw new BadRequestException(
        'Expense override requires a record identity.',
      );
    const value = c as Record<string, unknown>;
    const amount = value.amount === null ? null : decimal(value.amount);
    if (amount !== null && Number(amount) < 0)
      throw new BadRequestException('Expense cannot be negative.');
    return { recordId: value.recordId as string, amount };
  });
  const extraPayment = money('extraPayment'),
    unexpectedExpense = money('unexpectedExpense'),
    bufferOverride = money('bufferOverride');
  if (
    mode !== 'hypothetical' &&
    (extraPayment !== null ||
      unexpectedExpense !== null ||
      bufferOverride !== null ||
      changes.length)
  )
    throw new BadRequestException(
      'Scenario changes require hypothetical mode.',
    );
  if (
    mode === 'hypothetical' &&
    (extraPayment !== null ||
      unexpectedExpense !== null ||
      bufferOverride !== null) &&
    !fundingAccountId
  )
    throw new BadRequestException(
      'Choose a funding account for scenario changes.',
    );
  return {
    asOf,
    horizonDays,
    proposedOn,
    mode,
    strategy,
    payrollDelayDays,
    fundingAccountId: fundingAccountId as string | null,
    extraPayment,
    unexpectedExpense,
    bufferOverride,
    obligationChanges: changes,
  };
}
@Injectable()
export class HouseholdPlannerService {
  constructor(
    private readonly household: HouseholdService,
    private readonly payments: HouseholdPaymentsService,
    private readonly prisma: PrismaService,
  ) {}
  async calculate(body: { plan?: unknown; options?: unknown } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new BadRequestException('Planner request must be an object.');
    const options = plannerOptions(body.options, fundingDate(new Date()));
    const [preview, accounts, payments] = await Promise.all([
      this.household.preview(body.plan),
      financialAccounts(this.prisma),
      this.payments.list(),
    ]);
    const transactions = await this.prisma.transaction.findMany({
      where: {
        accountId: {
          in: accounts.filter((a) => a.type === 'depository').map((a) => a.id),
        },
        date: {
          gte: new Date(addDays(options.asOf, -120) + 'T00:00:00Z'),
          lt: new Date(options.asOf + 'T00:00:00Z'),
        },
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
    return householdPlanner(
      preview.plan,
      accounts,
      payments,
      options,
      paymentsEnabled(),
      transactions.map((row) => ({
        ...row,
        sourceTransfer: hasSourceTransfer(row),
      })),
    );
  }
}
