import { HouseholdService } from './household.service';
import { PrismaService } from '../prisma/prisma.service';

describe('household confirmation', () => {
  const minimalPlan = {
    asOf: '2026-10-10',
    records: [
      {
        id: 'cash',
        name: 'Fixture cash',
        kind: 'cash',
        category: 'checking',
        owner: 'Household',
        amount: null,
        balance: 25,
        target: null,
        apr: null,
        promoEndsOn: null,
        day: null,
        payDays: [],
        frequency: 'monthly',
        startsOn: null,
        endsOn: null,
        occurrenceOn: null,
        fundingAccount: null,
        paymentMethod: 'unknown',
        autopay: null,
        includeInForecast: false,
        mortgage: null,
        evidence: {
          status: 'confirmed',
          observedOn: null,
          source: 'Fixture',
          notes: '',
        },
        fieldEvidence: {},
      },
    ],
  };
  it('requires explicit confirmation and an expected version before writes', async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new HouseholdService(prisma as unknown as PrismaService);
    await expect(
      service.approve({ plan: minimalPlan, expectedRevision: null }),
    ).rejects.toThrow('Explicit confirmation');
    await expect(
      service.approve({ plan: minimalPlan, confirm: true }),
    ).rejects.toThrow('Expected revision');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('rejects a stale version without touching old records or creating a version', async () => {
    const create = jest.fn();
    const tx = {
      $queryRaw: jest.fn(),
      householdPlanVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: 'newer' }),
        create,
      },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn(tx),
      ),
    };
    const service = new HouseholdService(prisma as unknown as PrismaService);
    await expect(
      service.approve({
        plan: minimalPlan,
        confirm: true,
        expectedRevision: 'old',
      }),
    ).rejects.toThrow('changed in another session');
    expect(create).not.toHaveBeenCalled();
  });
  it('creates an immutable version, leaving legacy data alone', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'version' });
    const tx = {
      $queryRaw: jest.fn(),
      householdPlanVersion: {
        findFirst: jest.fn().mockResolvedValue(null),
        create,
      },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn(tx),
      ),
    };
    const service = new HouseholdService(prisma as unknown as PrismaService);
    jest
      .spyOn(service, 'preview')
      .mockResolvedValue({ revision: 'version' } as never);
    await service.approve({
      plan: minimalPlan,
      confirm: true,
      expectedRevision: null,
    });
    expect(create).toHaveBeenCalledWith({ data: { plan: minimalPlan } });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });
});
