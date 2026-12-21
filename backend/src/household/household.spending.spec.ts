import { spendingBaseline, SpendingTransaction } from './household.spending';
const row = (
  patch: Partial<SpendingTransaction> = {},
): SpendingTransaction => ({
  amount: 30,
  date: new Date('2026-10-01'),
  pending: false,
  category: 'FOOD_AND_DRINK',
  merchantName: 'Fixture grocery',
  description: null,
  ...patch,
});
it('excludes transfers, repayments, housing, refunds, uncategorized and pending items and separates projects', () => {
  const result = spendingBaseline([
    row(),
    row({ amount: 60 }),
    row({ category: 'TRANSFER_OUT' }),
    row({ category: 'LOAN_PAYMENTS' }),
    row({ merchantName: 'Bilt housing payment' }),
    row({ amount: -10 }),
    row({ pending: true }),
    row({ category: null }),
    row({ merchantName: 'Verizon' }),
    row({
      amount: 900,
      merchantName: 'Home Depot',
      category: 'GENERAL_MERCHANDISE',
    }),
  ]);
  expect(result.excludedTransactions).toBe(7);
  expect(result.categories.find((c) => !c.project)?.monthlyEstimate).toBe(30);
  expect(result.categories.find((c) => c.project)?.total90Days).toBe(900);
});
it('excludes source-linked movements whose source category resembles a purchase', () => {
  const result = spendingBaseline([
    row(),
    row({ sourceTransfer: true, category: 'OTHER' }),
  ]);
  expect(result.excludedTransactions).toBe(1);
  expect(result.categories).toHaveLength(1);
  expect(result.categories[0].total90Days).toBe(30);
});
