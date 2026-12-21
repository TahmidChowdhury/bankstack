import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  decimal,
  contentHash,
} from '../financial-records/financial-records.rules';
import { paymentStates } from './household.payments';
import {
  paymentFields,
  paymentStatuses,
  PaymentField,
} from './household.planner.types';
import { validateDate, validatePlan } from './household.validation';
import { fundingDate } from './household.funding';
export const paymentsEnabled = () =>
  process.env.PAYMENT_RECORDS_ENABLED === 'true';

export function normalizePaymentObservation(body: Record<string, unknown>) {
  const text = (
    value: unknown,
    label: string,
    nullable = false,
  ): string | null => {
    if (nullable && value === null) return null;
    if (typeof value !== 'string' || !value.trim() || value.length > 300)
      throw new BadRequestException(`Invalid ${label}.`);
    return value.trim();
  };
  const recordId = text(
    body.householdRecordId ?? null,
    'household record',
    true,
  );
  const accountId = text(
    body.creditorAccountId ?? null,
    'creditor account',
    true,
  );
  if (!recordId && !accountId)
    throw new BadRequestException(
      'Select an explicit account or household record identity.',
    );
  if (recordId) {
    const record = validatePlan(body.plan).records.find(
      (r) => r.id === recordId,
    );
    if (
      !record ||
      !['bill', 'debt'].includes(record.kind) ||
      (record.accountId && record.accountId !== accountId)
    )
      throw new BadRequestException(
        'Payment identity must match an explicitly reviewed household obligation.',
      );
  }
  const name = text(body.name, 'name')!;
  const cycleKey = text(body.cycleKey, 'billing cycle')!;
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(cycleKey))
    throw new BadRequestException(
      'Billing cycle must be YYYY-MM or an exact occurrence date.',
    );
  validateDate(cycleKey.length === 7 ? `${cycleKey}-01` : cycleKey);
  const attemptKey = text(body.attemptKey ?? null, 'attempt identity', true);
  const source = text(body.source, 'source')!;
  const observed = body.observedAt;
  if (
    typeof observed !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(observed)
  )
    throw new BadRequestException('Source timestamp requires a timezone.');
  validateDate(observed.slice(0, 10));
  const observedAt = new Date(observed);
  if (!Number.isFinite(observedAt.getTime()) || observedAt > new Date())
    throw new BadRequestException(
      'Source timestamp cannot be invalid or in the future.',
    );
  if (body.verification !== undefined && body.verification !== 'user_reported')
    throw new BadRequestException(
      'Manual observations must remain user_reported.',
    );
  if (
    body.expectedRevision !== null &&
    typeof body.expectedRevision !== 'string'
  )
    throw new BadRequestException('Expected revision is required.');
  const idempotencyKey = text(body.idempotencyKey, 'idempotency key')!;
  if (
    !body.facts ||
    typeof body.facts !== 'object' ||
    Array.isArray(body.facts)
  )
    throw new BadRequestException('Payment facts are required.');
  const facts = body.facts as Record<string, unknown>;
  const fields = Object.keys(facts);
  if (
    !fields.length ||
    fields.some((f) => !(paymentFields as readonly string[]).includes(f))
  )
    throw new BadRequestException('Unsupported or empty payment facts.');
  const requirementFields = [
    'statementBalance',
    'minimumDue',
    'dueOn',
    'autopay',
    'autopayRule',
  ];
  if (
    fields.some((f) => requirementFields.includes(f) === (attemptKey !== null))
  )
    throw new BadRequestException(
      'Statement requirements and payment attempts must be recorded separately.',
    );
  const normalized: Record<string, unknown> = {};
  for (const field of fields as PaymentField[]) {
    const value = facts[field];
    if (value === null) {
      normalized[field] = null;
      continue;
    }
    if (
      [
        'statementBalance',
        'minimumDue',
        'scheduledAmount',
        'bankDebitAmount',
        'creditorPostedAmount',
      ].includes(field)
    ) {
      const amount = decimal(value);
      if (Number(amount) < 0)
        throw new BadRequestException('Payment amounts cannot be negative.');
      normalized[field] = amount;
    } else if (
      ['dueOn', 'withdrawalOn', 'bankDebitOn', 'creditorPostedOn'].includes(
        field,
      )
    )
      normalized[field] = new Date(
        `${validateDate(value as string)}T00:00:00Z`,
      );
    else if (field === 'autopay') {
      if (typeof value !== 'boolean')
        throw new BadRequestException('Autopay must be boolean or unknown.');
      normalized[field] = value;
    } else if (field === 'autopayRule') {
      if (
        !['minimum', 'statement', 'fixed', 'unknown'].includes(value as string)
      )
        throw new BadRequestException('Invalid autopay rule.');
      normalized[field] = value;
    } else if (field === 'status') {
      if (!(paymentStatuses as readonly unknown[]).includes(value))
        throw new BadRequestException('Invalid payment status.');
      normalized[field] = value;
    } else if (field === 'pendingIncluded') {
      if (!['yes', 'no', 'unknown'].includes(value as string))
        throw new BadRequestException('Invalid pending-balance inclusion.');
      normalized[field] = value;
    } else normalized[field] = text(value, field);
  }
  const identityKey = createHash('sha256')
    .update(JSON.stringify([recordId, accountId, cycleKey]))
    .digest('hex');
  for (const field of ['bankDebitOn', 'creditorPostedOn']) {
    const date = normalized[field] as Date | null | undefined;
    if (date && date.toISOString().slice(0, 10) > fundingDate(observedAt))
      throw new BadRequestException(
        'Actual debit/posting dates cannot follow the source observation day.',
      );
  }
  const data = {
    attemptKey,
    fields: fields.sort(),
    ...normalized,
    source,
    verification: 'user_reported',
    observedAt,
    idempotencyKey,
  };
  return {
    recordId,
    accountId,
    name,
    cycleKey,
    attemptKey,
    source,
    observedAt,
    idempotencyKey,
    fields,
    normalized,
    identityKey,
    data,
  };
}

@Injectable()
export class HouseholdPaymentsService {
  constructor(private readonly prisma: PrismaService) {}
  async list(asOf = new Date()) {
    if (!paymentsEnabled()) return [];
    return paymentStates(
      await this.prisma.paymentOccurrence.findMany({
        include: { observations: true },
        orderBy: { createdAt: 'asc' },
      }),
      asOf,
    );
  }
  async save(body: Record<string, unknown>) {
    if (!paymentsEnabled())
      throw new ServiceUnavailableException(
        'Payment observation storage requires the additive migration and PAYMENT_RECORDS_ENABLED=true.',
      );
    if (!body || body.confirm !== true)
      throw new BadRequestException(
        'Review and explicitly confirm the observation.',
      );
    const {
      recordId,
      accountId,
      name,
      cycleKey,
      attemptKey,
      source,
      observedAt,
      idempotencyKey,
      fields,
      normalized,
      identityKey,
      data,
    } = normalizePaymentObservation(body);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(74109263)`;
      if (accountId) {
        const account = await tx.account.findUnique({
          where: { id: accountId },
        });
        if (
          !account ||
          account.archivedAt ||
          !['credit', 'loan'].includes(account.type)
        )
          throw new BadRequestException('Choose an existing debt account.');
      }
      if (normalized.fundingAccountId) {
        const account = await tx.account.findUnique({
          where: { id: normalized.fundingAccountId as string },
        });
        if (
          !account ||
          account.archivedAt ||
          account.type !== 'depository' ||
          account.currency !== 'USD'
        )
          throw new BadRequestException(
            'Choose an existing USD bank funding account.',
          );
      }
      if (normalized.bankTransactionId) {
        const transaction = await tx.transaction.findUnique({
          where: { id: normalized.bankTransactionId as string },
        });
        if (
          !transaction ||
          transaction.pending ||
          transaction.providerRemovedAt ||
          !normalized.fundingAccountId ||
          transaction.accountId !== normalized.fundingAccountId ||
          normalized.bankDebitAmount == null ||
          !new Prisma.Decimal(transaction.amount).eq(
            normalized.bankDebitAmount as string,
          ) ||
          !normalized.bankDebitOn ||
          transaction.date.toISOString().slice(0, 10) !==
            (normalized.bankDebitOn as Date).toISOString().slice(0, 10)
        )
          throw new BadRequestException(
            'Bank evidence must match the posted debit account, amount and date.',
          );
      }
      let occurrence = await tx.paymentOccurrence.findUnique({
        where: { identityKey },
      });
      const retry = await tx.paymentObservation.findUnique({
        where: { idempotencyKey },
      });
      if (retry) {
        if (
          !occurrence ||
          retry.occurrenceId !== occurrence.id ||
          contentHash({
            attemptKey: retry.attemptKey,
            fields: retry.fields,
            facts: Object.fromEntries(
              fields.map((f) => {
                const v = (retry as unknown as Record<string, unknown>)[f];
                return [
                  f,
                  v instanceof Date
                    ? v.toISOString()
                    : v === null
                      ? null
                      : typeof v === 'boolean'
                        ? v
                        : [
                              'statementBalance',
                              'minimumDue',
                              'scheduledAmount',
                              'bankDebitAmount',
                              'creditorPostedAmount',
                            ].includes(f)
                          ? new Prisma.Decimal(String(v)).toFixed(2)
                          : String(v),
                ];
              }),
            ),
            source: retry.source,
            observedAt: retry.observedAt.toISOString(),
          }) !==
            contentHash({
              attemptKey,
              fields: data.fields,
              facts: Object.fromEntries(
                Object.entries(normalized).map(([k, v]) => [
                  k,
                  v instanceof Date ? v.toISOString() : v,
                ]),
              ),
              source,
              observedAt: observedAt.toISOString(),
            })
        )
          throw new ConflictException(
            'Idempotency key was used for different evidence.',
          );
        return;
      }
      const previous = occurrence
        ? await tx.paymentObservation.findFirst({
            where: { occurrenceId: occurrence.id },
            orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
          })
        : null;
      if (normalized.bankTransactionId) {
        const other = await tx.paymentObservation.findFirst({
          where: {
            bankTransactionId: normalized.bankTransactionId as string,
            OR: [
              { occurrenceId: { not: occurrence?.id ?? '' } },
              { attemptKey: { not: attemptKey } },
            ],
          },
        });
        if (other)
          throw new ConflictException(
            'This bank debit is already assigned to another payment attempt.',
          );
      }
      if ((previous?.id ?? null) !== body.expectedRevision)
        throw new ConflictException(
          'Payment evidence changed. Reload and review before saving.',
        );
      if (!occurrence)
        occurrence = await tx.paymentOccurrence.create({
          data: {
            identityKey,
            householdRecordId: recordId,
            creditorAccountId: accountId,
            name,
            cycleKey,
          },
        });
      const recordedAt = new Date(
        Math.max(Date.now(), (previous?.recordedAt.getTime() ?? 0) + 1),
      );
      await tx.paymentObservation.create({
        data: {
          ...data,
          recordedAt,
          occurrenceId: occurrence.id,
        } as Prisma.PaymentObservationUncheckedCreateInput,
      });
    });
    return (await this.list()).find(
      (p) =>
        p.householdRecordId === recordId &&
        p.creditorAccountId === accountId &&
        p.cycleKey === cycleKey,
    );
  }
}
