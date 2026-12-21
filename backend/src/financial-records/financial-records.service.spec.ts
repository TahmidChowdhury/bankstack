import { FinancialRecordsService } from './financial-records.service';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';
describe('manual financial evidence endpoints', () => {
  const saved = process.env.FINANCIAL_RECORDS_ENABLED;
  beforeEach(() => {
    process.env.FINANCIAL_RECORDS_ENABLED = 'true';
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.FINANCIAL_RECORDS_ENABLED;
    else process.env.FINANCIAL_RECORDS_ENABLED = saved;
  });
  it('keeps writes disabled before reviewed migration deployment', async () => {
    delete process.env.FINANCIAL_RECORDS_ENABLED;
    const prisma = { account: { create: jest.fn() } };
    await expect(
      new FinancialRecordsService(
        prisma as unknown as PrismaService,
      ).createManual({
        name: 'Fixture',
        institution: 'Fixture bank',
        debtKind: 'student_loan',
      }),
    ).rejects.toThrow('migration review');
    expect(prisma.account.create).not.toHaveBeenCalled();
  });
  it('creates a manual loan identity with unknown balance and no fabricated provider ID', async () => {
    const prisma = { account: { create: jest.fn() } };
    await new FinancialRecordsService(
      prisma as unknown as PrismaService,
    ).createManual({
      name: 'Fixture',
      institution: 'Fixture bank',
      debtKind: 'student_loan',
    });
    expect(prisma.account.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        currentBalance: null,
        type: 'loan',
        debtKind: 'student_loan',
      }),
    });
    expect(
      prisma.account.create.mock.calls[0][0].data.plaidAccountId,
    ).toBeUndefined();
  });
  it('records zero promotional APR and unknown subsequent APR without inventing dates', async () => {
    const prisma = {
      account: { findUnique: jest.fn().mockResolvedValue({ id: 'fixture' }) },
      debtRatePeriod: { create: jest.fn() },
    };
    await new FinancialRecordsService(
      prisma as unknown as PrismaService,
    ).ratePeriod('fixture', {
      scope: 'whole_balance',
      apr: '0',
      subsequentApr: null,
    });
    expect(prisma.debtRatePeriod.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        apr: '0.000000',
        subsequentApr: null,
        startsAt: null,
        endsAt: null,
      }),
    });
  });
  it('preserves omitted mortgage components and validates the total once', async () => {
    const prior = {
      accountId: 'fixture',
      totalPayment: new Prisma.Decimal(100),
      principalInterest: new Prisma.Decimal(70),
      taxEscrow: new Prisma.Decimal(20),
      insuranceEscrow: new Prisma.Decimal(10),
      pmi: new Prisma.Decimal(0),
      originalPrincipal: null,
      originalTermMonths: null,
      servicer: null,
      autopay: null,
    };
    const prisma = {
      account: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            {
              id: 'fixture',
              type: 'loan',
              subtype: 'mortgage',
              updatedAt: new Date('2026-01-01'),
            },
          ]),
      },
      accountObservation: { findMany: jest.fn().mockResolvedValue([]) },
      mortgageDetails: {
        findMany: jest.fn().mockResolvedValue([prior]),
        findFirst: jest.fn().mockResolvedValue(prior),
        create: jest.fn(),
      },
      debtRatePeriod: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new FinancialRecordsService(
      prisma as unknown as PrismaService,
    );
    await service.mortgage('fixture', {
      effectiveOn: '2026-02-01',
      servicer: 'Fixture lender',
    });
    expect(prisma.mortgageDetails.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        totalPayment: '100.00',
        principalInterest: '70.00',
        taxEscrow: '20.00',
      }),
    });
    await expect(
      service.mortgage('fixture', {
        effectiveOn: '2026-02-01',
        totalPayment: '150.00',
      }),
    ).rejects.toThrow('components must equal');
    await service.mortgage('fixture', {
      effectiveOn: '2026-02-01',
      taxEscrow: null,
    });
    expect(
      prisma.mortgageDetails.create.mock.calls.at(-1)[0].data.taxEscrow,
    ).toBeNull();
  });
  it('classification requires confirmation and rejects stale review without a write', async () => {
    const create = jest.fn();
    const tx = {
      $queryRaw: jest.fn(),
      transaction: {
        findUnique: jest.fn().mockResolvedValue({ id: 'fixture' }),
      },
      transactionClassification: {
        findFirst: jest.fn().mockResolvedValue({ id: 'newer' }),
        create,
      },
    };
    const prisma = { $transaction: jest.fn(async (fn) => fn(tx)) };
    const service = new FinancialRecordsService(
      prisma as unknown as PrismaService,
    );
    await expect(
      service.classify('fixture', { kind: 'transfer', expectedRevision: null }),
    ).rejects.toThrow('confirmation');
    await expect(
      service.classify('fixture', {
        kind: 'transfer',
        confirm: true,
        expectedRevision: 'old',
      }),
    ).rejects.toThrow('changed');
    expect(create).not.toHaveBeenCalled();
    await service.classify('fixture', {
      kind: 'transfer',
      confirm: true,
      expectedRevision: 'newer',
      eventKey: 'reviewed-movement',
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        transactionId: 'fixture',
        kind: 'transfer',
        eventKey: 'reviewed-movement',
      }),
    });
  });
});
