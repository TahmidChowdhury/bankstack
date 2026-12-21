import {
  bufferRecommendations,
  BufferTransaction,
  isPayrollDeposit,
} from './household.buffer';
import { fundingForecast, FundingAccount } from './household.funding';
import { HouseholdPlan, HouseholdRecord } from './household.types';
import { validatePlan } from './household.validation';
const evidence = {
  status: 'confirmed' as const,
  observedOn: '2026-10-11',
  source: 'Synthetic fixture',
  notes: '',
};
const record = (patch: Partial<HouseholdRecord>): HouseholdRecord => ({
  id: 'bill',
  name: 'Fixture bill',
  kind: 'bill',
  category: 'other',
  owner: 'Household',
  amount: 40,
  balance: null,
  target: null,
  apr: null,
  promoEndsOn: null,
  day: 14,
  payDays: [],
  frequency: 'monthly',
  startsOn: null,
  endsOn: null,
  occurrenceOn: null,
  fundingAccount: null,
  fundingAccountId: 'checking-a',
  withdrawalDay: 13,
  paymentMethod: 'bank',
  autopay: null,
  includeInForecast: true,
  mortgage: null,
  evidence,
  fieldEvidence: {},
  ...patch,
});
const cash = record({
  id: 'cash',
  kind: 'cash',
  amount: null,
  minimumBuffer: null,
  includeInForecast: false,
  withdrawalDay: null,
  spendingHistoryStartsOn: '2026-07-01',
  spendingHistoryEndsOn: '2026-10-10',
  spendingHistoryReviewed: true,
});
const payroll = record({
  id: 'payroll',
  name: 'Fixture payroll',
  kind: 'income',
  frequency: 'semimonthly',
  payDays: [15, 31],
  amount: 600,
  withdrawalDay: null,
});
const account: FundingAccount = {
  id: 'checking-a',
  name: 'Fixture checking',
  type: 'depository',
  subtype: 'checking',
  currency: 'USD',
  archivedAt: null,
  availableBalance: null,
  currentBalance: 900,
  fieldSources: {},
};
const plan = (
  patch: Partial<HouseholdRecord> = {},
  extra: HouseholdRecord[] = [],
): HouseholdPlan => ({
  asOf: '2026-10-11',
  records: [payroll, { ...cash, ...patch }, record({}), ...extra],
});
function history(): BufferTransaction[] {
  const rows: BufferTransaction[] = [];
  for (let i = 0; i < 90; i++)
    rows.push({
      accountId: 'checking-a',
      amount: 10,
      date: new Date(Date.UTC(2026, 6, 13 + i)),
      pending: false,
      category: 'FOOD_AND_DRINK',
      merchantName: 'Fixture grocery',
      description: null,
    });
  for (const d of [
    '2026-07-15',
    '2026-07-31',
    '2026-08-15',
    '2026-08-31',
    '2026-09-15',
    '2026-09-30',
  ])
    rows.push({
      accountId: 'checking-a',
      amount: -600,
      date: new Date(d),
      pending: false,
      category: 'INCOME',
      merchantName: 'Fixture payroll',
      description: null,
    });
  return rows;
}
function run(p = plan(), rows = history()) {
  return bufferRecommendations(
    p,
    fundingForecast(p, [account], '2026-10-11'),
    rows,
  ).accounts[0];
}
it('recognizes salary-category employer credits without payroll wording and rejects non-employment movements', () => {
  const salary = {
    ...history()[90],
    category: 'income / income_salary',
    merchantName: 'FIXTURE COMPAN',
    description: 'FIXTURE COMPAN',
  };
  expect(isPayrollDeposit(salary, 'Fixture payroll')).toBe(true);
  expect(
    isPayrollDeposit(
      {
        ...salary,
        category: 'income',
        description: 'Fixture Company Paycheck',
      },
      'Fixture payroll',
    ),
  ).toBe(true);
  for (const patch of [
    {
      amount: 6,
      category: 'dining_drinks',
      description: 'Fixture Company Cafe',
    },
    {
      category: 'income_interest_earned',
      description: 'Interest earned',
      merchantName: 'Bank',
    },
    {
      category: 'other',
      description: 'Rental security deposit refund',
      merchantName: 'Former landlord',
    },
    { category: 'transfers_account_transfer_in' },
    { pending: true },
    { sourceTransfer: true },
    { classifications: [{ kind: 'transfer' }] },
  ])
    expect(isPayrollDeposit({ ...salary, ...patch }, 'Fixture payroll')).toBe(
      false,
    );
  const rows = history().map((t) =>
    t.amount < 0
      ? {
          ...t,
          category: 'income_salary',
          merchantName: 'FIXTURE COMPAN',
          description: 'FIXTURE COMPAN',
        }
      : t,
  );
  expect(
    run(undefined, rows).bufferRecommendation?.coverage.payrollDeposits,
  ).toBe(6);
});
it('separates normal spending, entered budgets, variability, delay exposure and delayed bills without asserting available cash', () => {
  const result = run(
    plan({}, [
      record({ id: 'budget', kind: 'budget', amount: 25 }),
      record({ id: 'delay-bill', amount: 70, day: 18, withdrawalDay: 16 }),
    ]),
  );
  expect(result.required).toBeNull();
  expect(result.complete).toBe(false);
  expect(result.bufferRecommendation).toMatchObject({
    suggested: 135,
    confidence: 'moderate',
    breakdown: {
      normalSpending: 50,
      alreadyProtectedBudget: 25,
      uncoveredSpending: 25,
      variability: 0,
      delayDays: 4,
      delaySpending: 40,
      delayBills: 70,
    },
  });
  expect(result.knownPayments).toBe(40);
  expect(result.minimumBuffer).toBeNull();
});
it('excludes transfers, double-counted repayments, renovations, pending/removed entries, and other accounts', () => {
  const rows = history();
  const base = rows[0];
  for (const patch of [
    { category: 'TRANSFER_OUT' },
    { merchantName: 'Credit card payment' },
    { merchantName: 'Home Depot renovation' },
    { pending: true },
    { providerRemovedAt: new Date() },
    { sourceTransfer: true, category: 'OTHER' },
    { accountId: 'checking-b' },
  ])
    rows.push({ ...base, amount: 5000, ...patch });
  expect(run(undefined, rows).bufferRecommendation?.suggested).toBe(90);
  expect(run(undefined, rows).bufferRecommendation?.coverage.excluded).toBe(12);
});
it.each([
  { spendingHistoryReviewed: false },
  { spendingHistoryEndsOn: '2026-10-01' },
  { spendingHistoryStartsOn: '2026-10-01' },
])(
  'withholds a recommendation without complete reviewed coverage (%j)',
  (patch) => {
    const result = run(plan(patch)).bufferRecommendation!;
    expect(result.suggested).toBeNull();
    expect(result.confidence).toBe('insufficient');
    expect(result.missing.join(' ')).toContain('coverage');
  },
);
it('withholds when amount/date/funding/cadence evidence is incomplete and does not mistake generic credits for payroll', () => {
  for (const patch of [
    { amount: null },
    { withdrawalDay: null },
    { fundingAccountId: null },
  ]) {
    const p = plan();
    p.records[2] = record(patch);
    expect(run(p).bufferRecommendation?.suggested).toBeNull();
  }
  const rows = history().map((r) =>
    r.amount < 0 ? { ...r, merchantName: 'Unrelated refund' } : r,
  );
  expect(run(undefined, rows).bufferRecommendation?.suggested).toBeNull();
  expect(
    run(undefined, rows).bufferRecommendation?.missing.join(' '),
  ).toContain('payroll deposits');
});
it('recalculates from changed history without changing accepted buffers or mutating records', () => {
  const p = plan({ minimumBuffer: 200 });
  const before = JSON.stringify(p);
  const first = run(p).bufferRecommendation!.suggested!;
  const higher = run(
    p,
    history().map((r) => (r.amount > 0 ? { ...r, amount: r.amount * 2 } : r)),
  );
  expect(higher.bufferRecommendation!.suggested).toBe(first * 2);
  expect(higher.minimumBuffer).toBe(200);
  expect(JSON.stringify(p)).toBe(before);
});
it('honors observed payroll delays and exposes variability rather than inventing fixed extra cash', () => {
  const rows = history().map((r) =>
    r.amount < 0
      ? { ...r, date: new Date(r.date.getTime() + 5 * 86400000) }
      : r.date.toISOString().startsWith('2026-09')
        ? { ...r, amount: 30 }
        : r,
  );
  const b = run(undefined, rows).bufferRecommendation!;
  expect(b.breakdown?.delayDays).toBe(5);
  expect(b.breakdown!.variability).toBeGreaterThan(0);
  expect(b.suggested).toBeGreaterThan(90);
});
it('validates new optional settings and rejects duplicate preferences, invalid coverage and intermediary misuse', () => {
  expect(() =>
    validatePlan(plan({ preferredFundingAccount: true })),
  ).not.toThrow();
  for (const patch of [
    { spendingHistoryStartsOn: '2026-02-30' },
    { spendingHistoryReviewed: 'yes' },
    { paymentIntermediary: 'Fixture intermediary' },
  ])
    expect(() =>
      validatePlan(plan(patch as Partial<HouseholdRecord>)),
    ).toThrow();
  expect(() =>
    validatePlan(
      plan({ preferredFundingAccount: true }, [
        record({
          id: 'cash-b',
          kind: 'cash',
          fundingAccountId: 'checking-b',
          preferredFundingAccount: true,
        }),
      ]),
    ),
  ).toThrow('preferred');
});
