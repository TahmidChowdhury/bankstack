import { Prisma, PaymentOccurrence, PaymentObservation } from '@prisma/client';
import { paymentStates } from './household.payments';
import { HouseholdPaymentsService } from './household.payments.service';
import { PrismaService } from '../prisma/prisma.service';
const make = (patch: Partial<PaymentObservation>): PaymentObservation => ({
  id: 'obs1',
  occurrenceId: 'occ',
  attemptKey: null,
  fields: ['minimumDue'],
  statementBalance: null,
  minimumDue: new Prisma.Decimal(50),
  dueOn: null,
  scheduledAmount: null,
  withdrawalOn: null,
  fundingAccountId: null,
  autopay: null,
  autopayRule: null,
  status: null,
  bankDebitAmount: null,
  bankDebitOn: null,
  bankTransactionId: null,
  creditorPostedAmount: null,
  creditorPostedOn: null,
  creditorReference: null,
  pendingIncluded: null,
  source: 'Synthetic',
  verification: 'user_reported',
  observedAt: new Date('2026-10-10T12:00:00Z'),
  recordedAt: new Date('2026-10-14T12:00:00Z'),
  idempotencyKey: 'key1',
  ...patch,
});
const row: PaymentOccurrence = {
  id: 'occ',
  identityKey: 'identity',
  householdRecordId: null,
  creditorAccountId: 'card',
  name: 'Synthetic',
  cycleKey: '2026-10',
  createdAt: new Date('2026-10-14'),
};
describe('append-only payment evidence', () => {
  it('projects by source date, preserves omitted fields and explicitly unknown facts', () => {
    const observations = [
      make({}),
      make({
        id: 'obs2',
        observedAt: new Date('2026-10-12'),
        fields: ['dueOn'],
        minimumDue: null,
        dueOn: new Date('2026-10-20'),
      }),
      make({
        id: 'obs3',
        observedAt: new Date('2026-10-13'),
        minimumDue: null,
      }),
    ];
    const p = paymentStates(
      [{ ...row, observations }],
      new Date('2026-10-14'),
    )[0];
    expect(p.requirement.minimumDue).toBeNull();
    expect(p.requirement.dueOn).toBe('2026-10-20');
    expect(p.history).toHaveLength(3);
    const older = paymentStates(
      [{ ...row, observations }],
      new Date('2026-10-11'),
    )[0];
    expect(older.requirement.minimumDue).toBe('50');
    expect(older.requirement.dueOn).toBeUndefined();
  });
  it('keeps attempts distinct and never promotes a posted manual claim to bank evidence', () => {
    const p = paymentStates(
      [
        {
          ...row,
          observations: [
            make({ attemptKey: 'a', fields: ['status'], status: 'posted' }),
            make({
              id: 'obs2',
              attemptKey: 'b',
              fields: ['status'],
              status: 'scheduled',
            }),
          ],
        },
      ],
      new Date('2026-10-15'),
    )[0];
    expect(p.attempts).toHaveLength(2);
    expect(p.attempts[0].evidence.status?.verification).toBe('user_reported');
  });
  it('prefers independent bank evidence on the same source timestamp', () => {
    const p = paymentStates(
      [
        {
          ...row,
          observations: [
            make({}),
            make({
              id: 'bank',
              verification: 'bank_verified',
              minimumDue: new Prisma.Decimal(60),
            }),
          ],
        },
      ],
      new Date('2026-10-15'),
    )[0];
    expect(p.requirement.minimumDue).toBe('60');
  });
  it('requires deployment, explicit confirmation, source timestamps, decimal precision and manual provenance', async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new HouseholdPaymentsService(
      prisma as unknown as PrismaService,
    );
    const previous = process.env.PAYMENT_RECORDS_ENABLED;
    process.env.PAYMENT_RECORDS_ENABLED = 'false';
    await expect(service.save({})).rejects.toThrow('migration');
    process.env.PAYMENT_RECORDS_ENABLED = 'true';
    const base = {
      confirm: true,
      creditorAccountId: 'card',
      name: 'Synthetic',
      cycleKey: '2026-10',
      source: 'Synthetic',
      observedAt: '2026-10-10T12:00:00Z',
      expectedRevision: null,
      idempotencyKey: 'key',
      facts: { minimumDue: '50' },
    };
    for (const patch of [
      { confirm: false },
      { observedAt: '2026-10-10' },
      { verification: 'bank_verified' },
      { expectedRevision: undefined },
      { facts: { minimumDue: '1.001' } },
      { attemptKey: 'a', facts: { minimumDue: '50' } },
      { facts: { status: 'scheduled' } },
      { facts: { minimumDue: -1 } },
      { facts: { unexpected: 1 } },
    ])
      await expect(service.save({ ...base, ...patch })).rejects.toThrow();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    if (previous === undefined) delete process.env.PAYMENT_RECORDS_ENABLED;
    else process.env.PAYMENT_RECORDS_ENABLED = previous;
  });
});
