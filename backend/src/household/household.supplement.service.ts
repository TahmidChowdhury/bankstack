import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { contentHash } from '../financial-records/financial-records.rules';
import {
  HouseholdPaymentsService,
  normalizePaymentObservation,
  paymentsEnabled,
} from './household.payments.service';
import { validatePlan } from './household.validation';
import { PaymentField } from './household.planner.types';
import {
  PaymentSupplement,
  SupplementPreview,
} from './household.supplement.types';

const canonicalValue = (value: unknown) =>
  value instanceof Date ? value.toISOString().slice(0, 10) : value;
const sameValue = (field: string, a: unknown, b: unknown) => {
  if (a === undefined || a === null || b === null) return a === b;
  if (
    [
      'statementBalance',
      'minimumDue',
      'scheduledAmount',
      'bankDebitAmount',
      'creditorPostedAmount',
    ].includes(field)
  )
    return new Prisma.Decimal(String(a)).eq(String(b));
  return a === b;
};

@Injectable()
export class HouseholdSupplementService {
  constructor(private readonly prisma: PrismaService) {}

  private async prepare(value: unknown, db = this.prisma) {
    if (!paymentsEnabled())
      throw new ServiceUnavailableException(
        'Payment observation storage is not enabled.',
      );
    const input = value as PaymentSupplement;
    if (
      !input ||
      input.schemaVersion !== 1 ||
      Object.keys(input).some(
        (k) => !['schemaVersion', 'observations'].includes(k),
      ) ||
      !Array.isArray(input.observations) ||
      !input.observations.length ||
      input.observations.length > 100
    )
      throw new BadRequestException(
        'Use a complete schemaVersion 1 payment supplement with 1–100 observations. Account/loan exports require their own identity review.',
      );
    const [latest, payments, accounts] = await Promise.all([
      db.householdPlanVersion.findFirst({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      new HouseholdPaymentsService(db).list(),
      db.account.findMany({
        select: {
          id: true,
          name: true,
          type: true,
          currency: true,
          archivedAt: true,
        },
        orderBy: { id: 'asc' },
      }),
    ]);
    // Importing observations never activates a staged household draft.
    const plan = latest
      ? validatePlan(latest.plan)
      : { asOf: new Date().toISOString().slice(0, 10), records: [] };
    const identities = new Set<string>();
    const prepared = input.observations.map((observation) => {
      if (
        !observation ||
        typeof observation !== 'object' ||
        Object.keys(observation).some(
          (k) =>
            ![
              'householdRecordId',
              'creditorAccountId',
              'cycleKey',
              'attemptKey',
              'source',
              'observedAt',
              'facts',
            ].includes(k),
        )
      )
        throw new BadRequestException(
          'Unsupported observation fields. Provenance stays user-reported.',
        );
      const record = plan.records.find(
        (r) => r.id === observation.householdRecordId,
      );
      const account = accounts.find(
        (a) => a.id === observation.creditorAccountId && !a.archivedAt,
      );
      if (
        observation.creditorAccountId &&
        (!account || !['credit', 'loan'].includes(account.type))
      )
        throw new BadRequestException(
          'Choose an existing creditor account ID.',
        );
      if (
        observation.householdRecordId &&
        (!record ||
          (record.accountId ?? null) !==
            (observation.creditorAccountId ?? null))
      )
        throw new BadRequestException(
          'Household and creditor identities must match the saved plan exactly.',
        );
      const funding = observation.facts?.fundingAccountId;
      if (
        funding &&
        !accounts.some(
          (a) =>
            a.id === funding &&
            !a.archivedAt &&
            a.type === 'depository' &&
            a.currency === 'USD',
        )
      )
        throw new BadRequestException(
          'Choose an existing USD bank funding account ID.',
        );
      // Transaction matching uses a separate evidence workflow; importing a claim must not imply bank verification.
      if (observation.facts?.bankTransactionId)
        throw new BadRequestException(
          'Review bank-transaction matching in the payment editor.',
        );
      const normalized = normalizePaymentObservation({
        ...observation,
        plan,
        name: record?.name ?? account?.name,
        idempotencyKey: 'preview',
        expectedRevision: null,
      });
      const scope = `${normalized.identityKey}:${normalized.attemptKey ?? ''}`;
      if (identities.has(scope))
        throw new BadRequestException(
          'Combine fields for each statement or attempt into one observation.',
        );
      identities.add(scope);
      const payment = payments.find(
        (p) =>
          p.householdRecordId === normalized.recordId &&
          p.creditorAccountId === normalized.accountId &&
          p.cycleKey === normalized.cycleKey,
      );
      // Do not create a second identity for an existing billing cycle, even if a supplement omits one link.
      if (
        !payment &&
        payments.some(
          (p) =>
            (normalized.accountId
              ? p.creditorAccountId === normalized.accountId
              : p.householdRecordId === normalized.recordId) &&
            p.cycleKey.slice(0, 7) === normalized.cycleKey.slice(0, 7),
        )
      )
        throw new ConflictException(
          'This cycle already has a different saved identity. Use the existing identity and review any duplicate billing cycles first.',
        );
      if (
        normalized.attemptKey &&
        payment &&
        !payment.attempts.some((a) => a.key === normalized.attemptKey) &&
        payment.attempts.length
      )
        throw new ConflictException(
          'Use an existing attempt identity for corrections. Create genuinely new attempts in the payment editor.',
        );
      const prior = normalized.attemptKey
        ? payment?.attempts.find((a) => a.key === normalized.attemptKey)
        : payment && { facts: payment.requirement, evidence: payment.evidence };
      const fields: SupplementPreview['changes'][number]['fields'] =
        normalized.fields.map((key) => {
          const field = key as PaymentField;
          const after = canonicalValue(normalized.normalized[field]);
          const before = prior?.facts[field];
          const evidence = prior?.evidence[field];
          const action = sameValue(field, before, after)
            ? 'unchanged'
            : evidence && new Date(evidence.observedAt) > normalized.observedAt
              ? 'older_evidence'
              : evidence?.verification === 'bank_verified'
                ? 'bank_conflict'
                : 'append';
          return { field, before: before ?? null, after, action };
        });
      return { normalized, payment, fields };
    });
    const hash = contentHash({
      adapter: 'payment-supplement-v1',
      observations: prepared.map(({ normalized: n }) => ({
        identityKey: n.identityKey,
        attemptKey: n.attemptKey,
        source: n.source,
        observedAt: n.observedAt.toISOString(),
        facts: Object.fromEntries(
          Object.entries(n.normalized).map(([k, v]) => [k, canonicalValue(v)]),
        ),
      })),
    });
    const receipt = await db.financialImportBatch.findUnique({
      where: { contentHash: hash },
    });
    const preview: SupplementPreview = {
      contentHash: hash,
      expectedPreviewHash: contentHash({
        hash,
        planRevision: latest?.id ?? null,
        revisions: payments
          .map((p) => [p.id, p.revision])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
        accounts,
      }),
      alreadyImported: receipt?.status === 'APPROVED',
      changes: prepared.map(({ normalized: n, fields }, index) => ({
        index,
        name: n.name,
        householdRecordId: n.recordId,
        creditorAccountId: n.accountId,
        cycleKey: n.cycleKey,
        attemptKey: n.attemptKey,
        source: n.source,
        observedAt: n.observedAt.toISOString(),
        fields,
      })),
      appendCount: prepared.reduce(
        (sum, p) => sum + p.fields.filter((f) => f.action === 'append').length,
        0,
      ),
      blocked: prepared.some((p) =>
        p.fields.some((f) => f.action === 'bank_conflict'),
      ),
    };
    if (preview.alreadyImported) preview.appendCount = 0;
    return { preview, prepared, plan };
  }
  async preview(value: unknown) {
    return (await this.prepare(value)).preview;
  }

  async approve(body: {
    supplement?: unknown;
    confirm?: unknown;
    expectedPreviewHash?: unknown;
  }) {
    if (body?.confirm !== true || typeof body.expectedPreviewHash !== 'string')
      throw new BadRequestException(
        'Review the exact changes and explicitly confirm the preview hash.',
      );
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(74109261)`;
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(74109262)`;
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(74109263)`;
        const db = new Proxy(tx, {
          get(target, key) {
            return key === '$transaction'
              ? async (work: (client: typeof tx) => unknown) => work(tx)
              : Reflect.get(target, key);
          },
        }) as unknown as PrismaService;
        const { preview, prepared, plan } = await this.prepare(
          body.supplement,
          db,
        );
        if (preview.alreadyImported) return preview;
        if (preview.expectedPreviewHash !== body.expectedPreviewHash)
          throw new ConflictException(
            'Saved evidence changed. Preview and review again.',
          );
        if (preview.blocked)
          throw new ConflictException(
            'Conflicting bank evidence requires reconciliation.',
          );
        if (!preview.appendCount) return preview;
        const service = new HouseholdPaymentsService(db);
        for (const [index, item] of prepared.entries()) {
          const facts = Object.fromEntries(
            item.fields
              .filter((f) => f.action === 'append')
              .map((f) => [f.field, f.after]),
          );
          if (!Object.keys(facts).length) continue;
          const n = item.normalized;
          const current = (await service.list()).find(
            (p) =>
              p.householdRecordId === n.recordId &&
              p.creditorAccountId === n.accountId &&
              p.cycleKey === n.cycleKey,
          );
          await service.save({
            plan,
            householdRecordId: n.recordId,
            creditorAccountId: n.accountId,
            name: n.name,
            cycleKey: n.cycleKey,
            attemptKey: n.attemptKey,
            source: n.source,
            observedAt: n.observedAt.toISOString(),
            facts,
            confirm: true,
            expectedRevision: current?.revision ?? null,
            idempotencyKey: `supplement:${preview.contentHash}:${index}`,
          });
        }
        await tx.financialImportBatch.create({
          data: {
            contentHash: preview.contentHash,
            source: 'Reviewed payment supplement',
            effectiveAt: new Date(
              Math.max(
                ...prepared.map((p) => p.normalized.observedAt.getTime()),
              ),
            ),
            status: 'APPROVED',
            approvedAt: new Date(),
            preview: preview as unknown as Prisma.InputJsonValue,
          },
        });
        return { ...preview, alreadyImported: true, appendCount: 0 };
      },
      { timeout: 30000 },
    );
  }
}
