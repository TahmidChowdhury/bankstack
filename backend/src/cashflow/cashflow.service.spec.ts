import { CashflowService } from './cashflow.service';
import { PrismaService } from '../prisma/prisma.service';
import { forecastAccounts } from '../financial-records/financial-records.repository';
jest.mock('../financial-records/financial-records.repository', () => ({
  forecastAccounts: jest.fn(),
}));
describe('cashflow savings scenario', () => {
  afterEach(() => jest.useRealTimers());
  it('retains prior savings deductions on non-paydays and across later paychecks', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-14T12:00:00Z'));
    (forecastAccounts as jest.Mock).mockImplementation(
      async (_prisma, scope) =>
        scope === 'cash' ? [{ currentBalance: 1000 }] : [],
    );
    const prisma = {
      incomeSource: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ payDays: [15, 31], perPaycheckAmount: 500 }]),
      },
      recurringExpense: { findMany: jest.fn().mockResolvedValue([]) },
      plannedPayment: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const f = await new CashflowService(
      prisma as unknown as PrismaService,
    ).getForecast();
    const delta = (date: string) =>
      f.projectedBalance.find((p) => p.date === date)!.balance -
      f.projectedBalanceWithSavings.find((p) => p.date === date)!.balance;
    expect(delta('2026-10-14')).toBe(0);
    expect(delta('2026-10-15')).toBe(100);
    expect(delta('2026-10-16')).toBe(100);
    expect(delta('2026-10-31')).toBe(200);
    expect(delta('2026-11-01')).toBe(200);
  });
});
