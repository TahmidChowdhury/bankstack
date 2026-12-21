import { Prisma } from '@prisma/client';
import { householdPlanner, PlanningAccount } from './household.planner';
import { HouseholdPlan, HouseholdRecord } from './household.types';
import {
  PaymentState,
  PlannerOptions,
  PaymentFacts,
} from './household.planner.types';
import { occurrenceDates } from './household.schedule';
import { validatePlan } from './household.validation';
import { plannerOptions } from './household.planner.service';
const observed = '2026-10-14T12:00:00Z';
const evidence = {
  status: 'confirmed' as const,
  observedOn: '2026-10-14',
  source: 'Synthetic',
  notes: '',
};
export const fixtureRecord = (
  patch: Partial<HouseholdRecord> = {},
): HouseholdRecord => ({
  id: 'card-record',
  name: 'Synthetic card',
  kind: 'debt',
  category: 'credit-card',
  owner: 'Household',
  amount: 100,
  balance: 1200,
  target: null,
  apr: 24,
  promoEndsOn: null,
  day: 20,
  payDays: [],
  frequency: 'monthly',
  startsOn: null,
  endsOn: null,
  occurrenceOn: null,
  fundingAccount: null,
  fundingAccountId: 'checking',
  accountId: 'card',
  withdrawalDay: 19,
  paymentMethod: 'bank',
  autopay: true,
  includeInForecast: true,
  mortgage: null,
  evidence,
  fieldEvidence: {},
  ...patch,
});
export const fixtureAccount = (
  patch: Partial<PlanningAccount> = {},
): PlanningAccount => ({
  id: 'checking',
  plaidAccountId: null,
  plaidItemId: null,
  name: 'Synthetic checking',
  type: 'depository',
  subtype: 'checking',
  institution: 'Synthetic',
  currentBalance: 1000,
  availableBalance: 1000,
  creditLimit: null,
  minimumPayment: null,
  dueDayOfMonth: null,
  apr: null,
  debtKind: null,
  currency: 'USD',
  owner: null,
  archivedAt: null,
  createdAt: new Date(observed),
  updatedAt: new Date(observed),
  dueDate: null,
  exact: {},
  ratePeriods: [],
  fieldSources: Object.fromEntries(
    ['availableBalance', 'currentBalance', 'minimumPayment', 'apr'].map((f) => [
      f,
      {
        observationId: `obs-${f}`,
        effectiveAt: new Date(observed),
        recordedAt: new Date(observed),
        source: 'Synthetic',
        verification: 'user_reported',
      },
    ]),
  ),
  ...patch,
});
const paymentEvidence = {
  observationId: 'payment-obs',
  source: 'Synthetic',
  verification: 'user_reported',
  observedAt: observed,
  recordedAt: observed,
};
export const fixturePayment = (
  patch: Partial<PaymentState> = {},
): PaymentState => ({
  id: 'payment',
  name: 'Synthetic card',
  householdRecordId: 'card-record',
  creditorAccountId: 'card',
  cycleKey: '2026-10',
  revision: 'revision',
  requirement: {
    minimumDue: '100.00',
    dueOn: '2026-10-20',
    statementBalance: '1200.00',
    autopay: true,
  },
  evidence: { minimumDue: paymentEvidence, dueOn: paymentEvidence },
  attempts: [
    {
      key: 'first',
      facts: {
        status: 'scheduled',
        scheduledAmount: '100.00',
        withdrawalOn: '2026-10-19',
        fundingAccountId: 'checking',
      },
      evidence: Object.fromEntries(
        ['status', 'scheduledAmount', 'withdrawalOn', 'fundingAccountId'].map(
          (f) => [f, paymentEvidence],
        ),
      ),
    },
  ],
  history: [],
  ...patch,
});
const options: PlannerOptions = {
  asOf: '2026-10-14',
  horizonDays: 30,
  proposedOn: '2026-10-14',
  mode: 'expected',
  strategy: 'avalanche',
  fundingAccountId: 'checking',
  payrollDelayDays: 0,
  extraPayment: null,
  unexpectedExpense: null,
  bufferOverride: null,
  obligationChanges: [],
};
const bank = fixtureAccount();
const card = fixtureAccount({
  id: 'card',
  name: 'Synthetic card',
  type: 'credit',
  subtype: 'credit card',
  availableBalance: null,
  currentBalance: 1200,
  minimumPayment: 100,
  dueDayOfMonth: 20,
  apr: 24,
  debtKind: 'credit_card',
});
const cash = fixtureRecord({
  id: 'cash',
  kind: 'cash',
  accountId: null,
  amount: null,
  minimumBuffer: 100,
  includeInForecast: false,
  withdrawalDay: null,
});
const income = fixtureRecord({
  id: 'payroll',
  name: 'Synthetic payroll',
  kind: 'income',
  accountId: null,
  amount: 5000,
  frequency: 'biweekly',
  anchorOn: '2026-10-15',
  withdrawalDay: null,
});
const plan: HouseholdPlan = {
  asOf: '2026-10-14',
  cashflowCoverage: {
    startsOn: '2026-10-14',
    endsOn: '2027-01-31',
    reviewed: true,
  },
  records: [cash, income, fixtureRecord()],
};
const run = (
  p = plan,
  a = [bank, card],
  payments = [fixturePayment()],
  o: Partial<PlannerOptions> = {},
) => householdPlanner(p, a, payments, { ...options, ...o }, true);

describe('cash allocation planner', () => {
  it('shows dated payments through payday separately from incomplete forecast totals', () => {
    const payment = fixturePayment();
    payment.attempts[0].facts.withdrawalOn = '2026-10-15';
    const p = { ...plan, cashflowCoverage: undefined };
    const result = run(p, undefined, [payment]);
    expect(result.household.nextPaycheck).toBe('2026-10-15');
    expect(result.household.nextPaycheckAmount).toBe('5000.00');
    expect(result.household.knownRequiredBeforePaycheck).toBe('100.00');
    expect(result.household.requiredBeforePaycheck).toBeNull();
    expect(result.recommendation.amount).toBeNull();
    expect(result.household.confirmedUpcomingIncome).toBe('0.00');

    payment.attempts[0].facts.withdrawalOn = '2026-10-16';
    expect(
      run(p, undefined, [payment]).household.knownRequiredBeforePaycheck,
    ).toBe('0.00');

    payment.attempts[0].facts.withdrawalOn = '2026-10-15';
    payment.attempts[0].facts.scheduledAmount = null;
    const unknown = run(p, undefined, [payment]);
    expect(unknown.household.knownRequiredBeforePaycheck).toBe('0.00');
    expect(unknown.household.requiredBeforePaycheck).toBeNull();
    expect(unknown.recommendation.amount).toBeNull();
    expect(
      unknown.accounts[0].timeline.find((e) => e.kind === 'withdrawal')!.amount,
    ).toBeNull();

    const noPayday = run({ ...p, records: [cash, fixtureRecord()] });
    expect(noPayday.household.knownRequiredBeforePaycheck).toBeNull();
    expect(noPayday.household.nextPaycheckAmount).toBeNull();
  });
  it('reserves an uncertain attempt once while keeping extra allocation blocked', () => {
    const payment = fixturePayment();
    payment.attempts[0].facts.status = 'unknown';
    payment.requirement.autopayRule = 'minimum';
    const result = run(undefined, undefined, [payment]);
    expect(result.accounts[0].knownRequired).toBe('100.00');
    expect(result.recommendation.amount).toBeNull();
    expect(
      result.unverified.some((i) =>
        i.reason.includes('scheduling is unverified'),
      ),
    ).toBe(true);
  });
  it('retains the next recurring minimum across a month boundary without inventing its withdrawal', () => {
    const account = fixtureAccount({
      ...card,
      dueDayOfMonth: 20,
      dueDate: new Date('2026-10-27T00:00:00Z'),
      fieldSources: {
        ...card.fieldSources,
        minimumPayment: {
          ...card.fieldSources.minimumPayment!,
          verification: 'bank_verified',
        },
      },
    });
    const payment = fixturePayment();
    payment.requirement.dueOn = '2026-10-27';
    payment.attempts[0].facts.withdrawalOn = '2026-10-27';
    const result = run(
      { ...plan, records: [cash, fixtureRecord({ withdrawalDay: null })] },
      [bank, account],
      [payment],
      { asOf: '2026-10-22', proposedOn: '2026-10-22' },
    );
    expect(result.endsOn).toBe('2026-11-20');
    expect(result.household.minimumPayments).toBe('200.00');
    expect(result.accounts[0].knownRequired).toBe('100.00');
    expect(result.recommendation.amount).toBeNull();
    expect(
      result.unverified.some((item) =>
        item.reason.includes('no resolved withdrawal'),
      ),
    ).toBe(true);
  });
  it('uses explicit semimonthly deposit facts, including unknowns, split accounts and delays', () => {
    const payroll = {
      ...income,
      frequency: 'semimonthly' as const,
      payDays: [15, 31],
      expectedDeposits: [
        {
          id: 'first',
          date: '2026-10-15',
          amount: null,
          fundingAccountId: 'checking',
          evidence,
        },
        {
          id: 'second',
          date: '2026-10-31',
          amount: 400,
          fundingAccountId: 'checking',
          evidence,
        },
        {
          id: 'split',
          date: '2026-10-31',
          amount: 100,
          fundingAccountId: 'savings',
          evidence,
        },
      ],
    };
    const p = { ...plan, records: [cash, payroll] };
    const result = run(
      p,
      [bank, fixtureAccount({ id: 'savings', subtype: 'savings' })],
      [],
      { payrollDelayDays: 2 },
    );
    const deposits = result.accounts.flatMap((a) =>
      a.timeline.filter((e) => e.kind === 'income'),
    );
    expect(deposits.map((e) => e.amount).sort()).toEqual(
      [null, '100.00', '400.00'].sort(),
    );
    expect(deposits.every((e) => e.basis === 'projected')).toBe(true);
    expect(result.household.projectedIncome).toBeNull();
    expect(result.household.nextPaycheck).toBe('2026-10-17');
    expect(result.household.nextPaycheckAmount).toBeNull();
    expect(result.recommendation.amount).toBeNull();
    expect(
      result.accounts
        .find((a) => a.accountId === 'savings')!
        .timeline.find((e) => e.kind === 'income')!.amount,
    ).toBe('100.00');
    expect(
      run(
        {
          ...p,
          records: [
            cash,
            {
              ...payroll,
              amount: 0,
              expectedDeposits: payroll.expectedDeposits.slice(1),
            },
          ],
        },
        [bank],
        [],
      ).accounts[0].timeline.some((e) => e.amount === '400.00'),
    ).toBe(true);
  });
  it('labels an earlier inferred cycle as reconciliation when the newer requirement is saved', () => {
    const r = fixtureRecord({ day: 3 });
    const account = { ...card, dueDayOfMonth: 3, minimumPayment: null };
    const next = fixturePayment({
      cycleKey: '2026-11',
      requirement: { minimumDue: '80', dueOn: '2026-11-03' },
      attempts: [],
    });
    const result = run(
      { ...plan, records: [cash, r] },
      [bank, account],
      [next],
    );
    expect(
      result.unverified.filter((i) =>
        i.reason.includes('Earlier inferred billing cycle'),
      ),
    ).toHaveLength(1);
    expect(
      result.unverified.some((i) => i.reason.includes('Required amount')),
    ).toBe(false);
    expect(result.recommendation.amount).toBeNull();
    const previous = fixturePayment({
      id: 'older',
      cycleKey: '2026-10',
      requirement: { minimumDue: null, dueOn: '2026-10-03' },
      attempts: [],
    });
    expect(
      run(
        { ...plan, records: [cash, r] },
        [bank, account],
        [next, previous],
      ).unverified.some((i) => i.occurrenceId === 'older'),
    ).toBe(true);
  });
  it('excludes explicitly prepaid dates while preserving historical records and later increases', () => {
    const historical = fixtureRecord({
      id: 'prepaid',
      accountId: null,
      kind: 'bill',
      frequency: 'once',
      amount: 240,
      includeInForecast: false,
      withdrawalDay: null,
    });
    const hoa = fixtureRecord({
      id: 'hoa',
      accountId: null,
      kind: 'bill',
      day: 1,
      amount: 60,
      endsOn: '2026-12-31',
      paymentMethod: 'unknown',
      fundingAccountId: null,
      withdrawalDay: null,
      prepaidCoverage: [
        {
          startsOn: '2026-09-01',
          endsOn: '2026-12-31',
          sourceRecordId: historical.id,
          evidence,
        },
      ],
    });
    const increased = {
      ...hoa,
      id: 'hoa-next',
      amount: 90,
      startsOn: '2027-01-01',
      endsOn: null,
      paymentMethod: 'bank' as const,
      fundingAccountId: 'checking',
      withdrawalDay: 1,
      prepaidCoverage: [],
    };
    const p = { ...plan, records: [cash, historical, hoa, increased] };
    expect(validatePlan(p)).toEqual(p);
    const before = JSON.stringify(p);
    const result = run(p, [bank], []);
    expect(result.accounts[0].timeline).toEqual([]);
    expect(
      result.unverified.filter((i) =>
        [hoa.id, historical.id].includes(i.recordId ?? ''),
      ),
    ).toEqual([]);
    expect(JSON.stringify(p)).toBe(before);
    const uncovered = run(
      {
        ...p,
        records: p.records.map((r) =>
          r.id === hoa.id ? { ...r, prepaidCoverage: [] } : r,
        ),
      },
      [bank],
      [],
    );
    expect(
      uncovered.unverified.some(
        (i) =>
          i.recordId === hoa.id &&
          i.reason === 'Cash payment method is unknown.',
      ),
    ).toBe(true);
    const january = run(p, [bank], [], {
      asOf: '2027-01-01',
      proposedOn: '2027-01-01',
    });
    expect(
      january.accounts[0].timeline.some(
        (e) => e.recordId === increased.id && e.amount === '-90.00',
      ),
    ).toBe(true);
    expect(() =>
      validatePlan({
        ...p,
        records: [
          cash,
          historical,
          {
            ...hoa,
            prepaidCoverage: [
              { ...hoa.prepaidCoverage![0], sourceRecordId: 'missing' },
            ],
          },
        ],
      }),
    ).toThrow('historical');
  });
  it('requires later-cycle evidence throughout longer horizons, including account-only observations', () => {
    expect(
      run(undefined, undefined, undefined, { horizonDays: 60 }).recommendation
        .amount,
    ).toBeNull();
    const accountOnly = { ...plan, records: [cash, income] };
    expect(
      run(
        accountOnly,
        [bank, card],
        [fixturePayment({ householdRecordId: null })],
      ).recommendation.amount,
    ).toBe('800.00');
    expect(
      run(
        accountOnly,
        [bank, card],
        [fixturePayment({ householdRecordId: null })],
        { horizonDays: 90 },
      ).recommendation.amount,
    ).toBeNull();
  });
  it('preserves multiple weekly requirements when only one occurrence has observations', () => {
    const bill = fixtureRecord({
      id: 'weekly',
      name: 'Weekly obligation',
      kind: 'bill',
      accountId: null,
      frequency: 'weekly',
      anchorOn: '2026-10-15',
      withdrawalDay: null,
      withdrawalOn: '2026-10-15',
    });
    const p = fixturePayment({
      id: 'weekly-payment',
      householdRecordId: 'weekly',
      creditorAccountId: null,
      cycleKey: '2026-10-15',
      requirement: { minimumDue: '100', dueOn: '2026-10-15' },
      attempts: [
        {
          ...fixturePayment().attempts[0],
          facts: {
            ...fixturePayment().attempts[0].facts,
            withdrawalOn: '2026-10-15',
          },
        },
      ],
    });
    const result = run(
      { ...plan, records: [...plan.records, bill] },
      [bank, card],
      [fixturePayment(), p],
    );
    expect(result.recommendation.amount).toBeNull();
    expect(result.unverified.some((i) => i.recordId === 'weekly')).toBe(true);
    expect(
      result.accounts[0].timeline.filter(
        (e) => e.id === 'required:weekly:withdrawal:2026-10-15',
      ),
    ).toHaveLength(1);
  });
  it('withholds surplus without reviewed household coverage and after its horizon expires', () => {
    expect(
      run({ ...plan, cashflowCoverage: undefined }).recommendation.amount,
    ).toBeNull();
    expect(
      run({
        ...plan,
        cashflowCoverage: {
          startsOn: '2026-10-14',
          endsOn: '2026-10-20',
          reviewed: true,
        },
      }).recommendation.amount,
    ).toBeNull();
  });
  it('supports multiple irregular deposits on the same day without inferring receipt', () => {
    const irregular = fixtureRecord({
      id: 'irregular',
      kind: 'income',
      accountId: null,
      frequency: 'irregular',
      amount: null,
      withdrawalDay: null,
      expectedDeposits: [
        {
          id: 'a',
          date: '2026-10-15',
          amount: 100,
          fundingAccountId: 'checking',
          evidence,
        },
        {
          id: 'b',
          date: '2026-10-15',
          amount: 200,
          fundingAccountId: 'checking',
          evidence,
        },
      ],
    });
    const result = run({
      ...plan,
      records: [cash, fixtureRecord(), irregular],
    });
    expect(result.household.projectedIncome).toBe('300.00');
    expect(
      result.accounts[0].timeline.filter((e) => e.kind === 'income'),
    ).toHaveLength(2);
    expect(result.recommendation.amount).toBe('800.00');
  });
  it('reduces hypothetical capacity for an unexpected expense', () => {
    expect(
      run(undefined, undefined, undefined, {
        mode: 'hypothetical',
        unexpectedExpense: '50',
      }).recommendation.amount,
    ).toBe('750.00');
  });
  it('applies hypothetical obligation costs to scheduled cash-flow events', () => {
    const result = run(undefined, undefined, undefined, {
      mode: 'hypothetical',
      obligationChanges: [{ recordId: 'card-record', amount: '200' }],
    });
    expect(result.accounts[0].knownRequired).toBe('200.00');
    expect(result.recommendation.amount).toBe('700.00');
    expect(
      result.accounts[0].timeline.find((e) => e.kind === 'withdrawal')?.basis,
    ).toBe('hypothetical');
  });
  it('withholds another account’s surplus while required obligations elsewhere have a shortfall', () => {
    const result = run(
      plan,
      [
        fixtureAccount({ availableBalance: 50 }),
        card,
        fixtureAccount({
          id: 'savings',
          subtype: 'savings',
          availableBalance: 5000,
        }),
      ],
      undefined,
      { fundingAccountId: 'savings' },
    );
    expect(result.recommendation.amount).toBeNull();
    expect(result.recommendation.blockers.join(' ')).toContain(
      'funding shortfall',
    );
  });
  it('uses historical employer deposits only as projected payroll evidence and delay protection', () => {
    const payroll = {
      ...income,
      name: 'Synthetic employer',
      frequency: 'weekly' as const,
      anchorOn: '2026-09-01',
    };
    const transactions = [
      '2026-09-03',
      '2026-09-10',
      '2026-09-17',
      '2026-09-24',
    ].map((date) => ({
      accountId: 'checking',
      amount: -500,
      date: new Date(date),
      pending: false,
      category: 'INCOME_WAGES_SALARY',
      merchantName: 'Synthetic employer',
      description: 'Salary',
    }));
    const result = householdPlanner(
      { ...plan, records: [cash, fixtureRecord(), payroll] },
      [bank, card],
      [fixturePayment()],
      options,
      true,
      transactions,
    );
    expect(result.payrollEvidence[0].observedDelayDays).toBe(2);
    expect(result.household.confirmedUpcomingIncome).toBe('0.00');
  });
  it.each([
    {
      label: 'an early Friday deposit before a Saturday payday',
      asOf: '2026-10-22',
      septemberDate: '2026-09-15',
      latestDate: '2026-10-15',
      delay: 0,
      nextPaycheck: '2026-10-31',
    },
    {
      label: 'an early deposit whose scheduled payday is after as-of',
      asOf: '2026-10-30',
      septemberDate: '2026-09-15',
      latestDate: '2026-10-29',
      delay: 0,
      nextPaycheck: '2026-10-31',
    },
    {
      label: 'a genuinely late semimonthly deposit',
      asOf: '2026-10-22',
      septemberDate: '2026-09-17',
      latestDate: '2026-10-15',
      delay: 2,
      nextPaycheck: '2026-11-02',
    },
  ])('matches the nearest scheduled day for $label', (fixture) => {
    const payroll = fixtureRecord({
      ...income,
      name: 'Synthetic employer',
      frequency: 'semimonthly',
      anchorOn: null,
      payDays: [15, 31],
      expectedDeposits: [
        {
          id: 'next-unknown',
          date: '2026-10-31',
          amount: null,
          fundingAccountId: 'checking',
          evidence,
        },
      ],
    });
    const transactions = [
      '2026-08-14',
      '2026-08-31',
      fixture.septemberDate,
      '2026-09-30',
      fixture.latestDate,
    ].map((date) => ({
      accountId: 'checking',
      amount: -500,
      date: new Date(date + 'T00:00:00Z'),
      pending: false,
      category: 'income / income_salary',
      merchantName: 'Synthetic employer',
      description: 'Synthetic salary',
    }));
    const result = householdPlanner(
      { ...plan, records: [cash, payroll] },
      [
        fixtureAccount({
          ...bank,
          fieldSources: {
            ...bank.fieldSources,
            availableBalance: {
              ...bank.fieldSources.availableBalance!,
              effectiveAt: new Date(fixture.asOf + 'T00:00:00Z'),
            },
          },
        }),
      ],
      [],
      { ...options, asOf: fixture.asOf, proposedOn: fixture.asOf },
      true,
      transactions,
    );
    expect(result.payrollEvidence[0]).toMatchObject({
      deposits: 5,
      lastDate: fixture.latestDate,
      observedDelayDays: fixture.delay,
    });
    expect(result.household.nextPaycheck).toBe(fixture.nextPaycheck);
    expect(result.household.nextPaycheckAmount).toBeNull();
    expect(result.household.projectedIncome).toBeNull();
    expect(result.household.confirmedUpcomingIncome).toBe('0.00');
    expect(result.accounts[0].openingAvailable).toBe('1000');
    expect(result.recommendation.amount).toBeNull();
    expect(
      result.accounts[0].timeline.find(
        (entry) => entry.id === 'income:payroll:2026-10-31:next-unknown',
      )?.amount,
    ).toBeNull();
  });
  it('protects requirements and buffer without crediting future payroll to today’s capacity', () => {
    const result = run();
    expect(result.recommendation.amount).toBe('800.00');
    expect(result.recommendation.actionable).toBe(true);
    expect(result.accounts[0].knownRequired).toBe('100.00');
    expect(result.household.projectedIncome).toBe('15000.00');
    expect(result.recommendation.allocations[0].accountId).toBe('card');
  });
  it('distinguishes a calculated zero from unavailable inputs', () => {
    expect(
      run(plan, [fixtureAccount({ availableBalance: 150 }), card])
        .recommendation.amount,
    ).toBe('0.00');
    expect(
      run(plan, [fixtureAccount({ availableBalance: null }), card])
        .recommendation.amount,
    ).toBeNull();
  });
  it('keeps checking shortfalls visible when savings has ample cash', () => {
    const result = run(
      plan,
      [
        fixtureAccount({ availableBalance: 50 }),
        card,
        fixtureAccount({
          id: 'savings',
          name: 'Synthetic savings',
          subtype: 'savings',
          availableBalance: 9999,
        }),
      ],
      undefined,
      { mode: 'confirmed' },
    );
    expect(result.accounts[0].earliestShortfall).not.toBeNull();
    expect(result.recommendation.amount).toBe('0.00');
  });
  it('blocks stale and undated available funds', () => {
    const a = fixtureAccount();
    a.fieldSources.availableBalance.effectiveAt = new Date('2026-10-13');
    expect(run(plan, [a, card]).recommendation.amount).toBeNull();
    a.fieldSources.availableBalance.verification = 'provider_undated';
    expect(run(plan, [a, card]).accounts[0].openingAvailable).toBeNull();
  });
  it('does not infer scheduling from autopay or minimums', () => {
    expect(
      run(plan, [bank, card], [fixturePayment({ attempts: [] })]).recommendation
        .amount,
    ).toBeNull();
    expect(
      run(plan, [bank, card], []).unverified.some((i) =>
        i.reason.includes('enrollment'),
      ),
    ).toBe(true);
  });
  it.each(['minimumDue', 'dueOn'] as const)(
    'preserves explicitly unknown %s',
    (field) => {
      const p = fixturePayment();
      p.requirement[field] = null;
      expect(run(plan, [bank, card], [p]).recommendation.amount).toBeNull();
    },
  );
  it('blocks unknown withdrawal amounts, dates or funding accounts', () => {
    for (const field of [
      'scheduledAmount',
      'withdrawalOn',
      'fundingAccountId',
    ] as const) {
      const p = fixturePayment();
      p.attempts[0].facts[field] = null;
      expect(run(plan, [bank, card], [p]).recommendation.amount).toBeNull();
    }
  });
  it('covers a minimum with split attempts without double-counting', () => {
    const p = fixturePayment();
    p.attempts[0].facts.scheduledAmount = '60.00';
    p.attempts.push({
      ...p.attempts[0],
      key: 'second',
      facts: {
        ...p.attempts[0].facts,
        scheduledAmount: '40.00',
        withdrawalOn: '2026-10-18',
      },
    });
    const result = run(plan, [bank, card], [p]);
    expect(result.accounts[0].knownRequired).toBe('100.00');
    expect(result.recommendation.amount).toBe('800.00');
  });
  it('reserves a full scheduled statement payment instead of adding its minimum', () => {
    const p = fixturePayment();
    p.attempts[0].facts.scheduledAmount = '300.00';
    expect(run(plan, [bank, card], [p]).accounts[0].knownRequired).toBe(
      '300.00',
    );
  });
  it.each(['failed', 'canceled'] as const)(
    'does not let %s attempts discharge requirements',
    (status) => {
      const p = fixturePayment();
      p.attempts[0].facts.status = status;
      expect(run(plan, [bank, card], [p]).recommendation.amount).toBeNull();
      p.attempts.push({
        ...p.attempts[0],
        key: 'replacement',
        facts: {
          ...p.attempts[0].facts,
          status: 'scheduled',
          withdrawalOn: '2026-10-18',
        },
      });
      expect(run(plan, [bank, card], [p]).accounts[0].knownRequired).toBe(
        '100.00',
      );
    },
  );
  it('does not re-deduct a pending hold explicitly reflected in today’s available balance', () => {
    const p = fixturePayment();
    p.attempts[0].facts.status = 'pending';
    p.attempts[0].facts.pendingIncluded = 'yes';
    p.attempts[0].evidence.pendingIncluded = paymentEvidence;
    expect(run(plan, [bank, card], [p]).accounts[0].knownRequired).toBe('0.00');
    p.attempts[0].facts.pendingIncluded = 'unknown';
    expect(run(plan, [bank, card], [p]).recommendation.amount).toBeNull();
  });
  it('never treats user-reported posted status alone as settled', () => {
    const p = fixturePayment();
    p.attempts[0].facts.status = 'posted';
    expect(run(plan, [bank, card], [p]).recommendation.amount).toBeNull();
    Object.assign(p.attempts[0].facts, {
      bankDebitAmount: '100.00',
      bankDebitOn: '2026-10-13',
      creditorPostedAmount: '100.00',
      creditorPostedOn: '2026-10-13',
    });
    for (const f of [
      'bankDebitAmount',
      'bankDebitOn',
      'creditorPostedAmount',
      'creditorPostedOn',
    ])
      Object.assign(p.attempts[0].evidence, { [f]: paymentEvidence });
    expect(run(plan, [bank, card], [p]).accounts[0].knownRequired).toBe('0.00');
    expect(run(plan, [bank, card], [p]).recommendation.confidence).toBe(
      'reviewed_manual',
    );
  });
  it('reserves overlapping same-day withdrawals before payroll', () => {
    const p = fixturePayment();
    p.attempts[0].facts.withdrawalOn = '2026-10-15';
    p.attempts[0].facts.scheduledAmount = '1100.00';
    const result = run(plan, [bank, card], [p]);
    expect(result.accounts[0].timeline[0].kind).toBe('withdrawal');
    expect(result.accounts[0].earliestShortfall?.date).toBe('2026-10-15');
    expect(result.recommendation.amount).toBe('0.00');
  });
  it('protects mortgage total once and includes HOA separately', () => {
    const mortgage = fixtureRecord({
      id: 'mortgage',
      name: 'Synthetic mortgage',
      accountId: null,
      category: 'mortgage',
      amount: 500,
      day: 20,
    });
    const hoa = fixtureRecord({
      id: 'hoa',
      name: 'Synthetic HOA',
      kind: 'bill',
      accountId: null,
      category: 'hoa',
      amount: 40,
      day: 20,
    });
    const payments = [
      fixturePayment(),
      fixturePayment({
        id: 'mortgage-payment',
        householdRecordId: 'mortgage',
        creditorAccountId: null,
        requirement: { minimumDue: '500', dueOn: '2026-10-20' },
        attempts: [
          {
            ...fixturePayment().attempts[0],
            facts: {
              ...fixturePayment().attempts[0].facts,
              scheduledAmount: '500',
            },
          },
        ],
      }),
      fixturePayment({
        id: 'hoa-payment',
        householdRecordId: 'hoa',
        creditorAccountId: null,
        requirement: { minimumDue: '40', dueOn: '2026-10-20' },
        attempts: [
          {
            ...fixturePayment().attempts[0],
            facts: {
              ...fixturePayment().attempts[0].facts,
              scheduledAmount: '40',
            },
          },
        ],
      }),
    ];
    const result = run(
      { ...plan, records: [...plan.records, mortgage, hoa] },
      [bank, card],
      payments,
    );
    expect(result.accounts[0].knownRequired).toBe('640.00');
    expect(result.recommendation.amount).toBe('260.00');
  });
  it('holds budgets/reserves for every month and keeps unknown reserve values blocked', () => {
    const r = fixtureRecord({
      id: 'budget',
      kind: 'budget',
      accountId: null,
      amount: 100,
    });
    const p = { ...plan, records: [...plan.records, r] };
    expect(run(p).accounts[0].reserves).toBe('200.00');
    expect(run(p).recommendation.amount).toBe('600.00');
    r.amount = null;
    expect(run(p).recommendation.amount).toBeNull();
  });
  it('delays projected payroll without changing confirmed cash', () => {
    const base = run(),
      delay = run(undefined, undefined, undefined, { payrollDelayDays: 5 });
    expect(delay.household.nextPaycheck).toBe('2026-10-20');
    expect(delay.recommendation.amount).toBe(base.recommendation.amount);
  });
  it('offers future-date allocation only as a hypothetical result', () => {
    expect(
      run(undefined, undefined, undefined, { proposedOn: '2026-10-15' })
        .recommendation.amount,
    ).toBeNull();
    expect(
      run(undefined, undefined, undefined, {
        mode: 'hypothetical',
        proposedOn: '2026-10-15',
      }).recommendation.actionable,
    ).toBe(false);
    const projected = run(undefined, undefined, undefined, {
      mode: 'hypothetical',
      proposedOn: '2026-10-16',
    });
    expect(projected.recommendation.amount).toBe('1100.00');
    expect(projected.recommendation.actionable).toBe(false);
  });
  it('simulates extra payments and expenses without mutating inputs', () => {
    const before = JSON.stringify([plan, bank, card]);
    const result = run(undefined, undefined, undefined, {
      mode: 'hypothetical',
      extraPayment: '250',
      unexpectedExpense: '50',
    });
    expect(result.accounts[0].lowestConfirmedBalance).toBe('600.00');
    expect(result.recommendation.amount).toBe('250.00');
    expect(JSON.stringify([plan, bank, card])).toBe(before);
  });
  it('flags extra scenarios that exceed safe capacity', () => {
    const result = run(undefined, undefined, undefined, {
      mode: 'hypothetical',
      extraPayment: '900',
    });
    expect(result.recommendation.amount).toBeNull();
    expect(result.recommendation.blockers.join(' ')).toContain('exceeds');
  });
  it('blocks definitive ranking for missing APRs and unresolved promotions', () => {
    expect(
      run(plan, [bank, { ...card, apr: null }]).recommendation.amount,
    ).toBeNull();
    const promo = {
      id: 'rate',
      accountId: 'card',
      startsAt: new Date('2026-10-01'),
      endsAt: new Date('2026-10-31'),
      apr: new Prisma.Decimal(0),
      subsequentApr: null,
      applicableBalance: null,
      scope: 'whole_balance',
      deferredInterest: false,
      source: 'Synthetic',
      recordedAt: new Date(observed),
    };
    expect(
      run(plan, [
        bank,
        { ...card, ratePeriods: [promo] },
      ]).recommendation.blockers.join(' '),
    ).toContain('post-promotion');
    promo.subsequentApr = new Prisma.Decimal(26) as never;
    expect(
      run(plan, [bank, { ...card, ratePeriods: [promo] }]).recommendation
        .allocations[0].apr,
    ).toBe('0');
  });
  it('uses the known subsequent APR after a promotion expires without discarding history', () => {
    const expired = {
      id: 'expired-rate',
      accountId: 'card',
      startsAt: new Date('2026-09-01'),
      endsAt: new Date('2026-09-30'),
      apr: new Prisma.Decimal(0),
      subsequentApr: new Prisma.Decimal(24),
      applicableBalance: null,
      scope: 'whole_balance',
      deferredInterest: false,
      source: 'Synthetic',
      recordedAt: new Date(observed),
    };
    const older = {
      ...expired,
      id: 'older-rate',
      startsAt: new Date('2026-08-01'),
      endsAt: new Date('2026-08-31'),
      subsequentApr: new Prisma.Decimal(30),
    };
    const account = { ...card, apr: 6, ratePeriods: [expired, older] };
    const before = JSON.stringify(account);
    const result = run(plan, [bank, account]);
    expect(result.recommendation.amount).toBe('800.00');
    expect(result.recommendation.allocations[0].apr).toBe('24');
    expect(result.payoff).toEqual(run().payoff);
    expect(
      run(plan, [bank, { ...account, ratePeriods: [older, expired] }]).payoff,
    ).toEqual(result.payoff);
    expect(JSON.stringify(account)).toBe(before);

    const boundary = { ...expired, endsAt: new Date('2026-10-14') };
    expect(
      run(plan, [bank, { ...card, ratePeriods: [boundary] }]).recommendation
        .allocations[0].apr,
    ).toBe('0');
    expect(
      run(plan, [bank, { ...card, ratePeriods: [boundary] }], undefined, {
        mode: 'hypothetical',
        proposedOn: '2026-10-15',
      }).recommendation.allocations[0].apr,
    ).toBe('24');
  });
  it('keeps expired promotional terms blocked when unknown, unsupported or conflicting', () => {
    const expired = {
      id: 'expired-rate',
      accountId: 'card',
      startsAt: new Date('2026-09-01'),
      endsAt: new Date('2026-09-30'),
      apr: new Prisma.Decimal(0),
      subsequentApr: new Prisma.Decimal(24),
      applicableBalance: null,
      scope: 'whole_balance',
      deferredInterest: false,
      source: 'Synthetic',
      recordedAt: new Date(observed),
    };
    for (const patch of [
      { subsequentApr: null },
      { startsAt: null },
      { apr: null },
      { scope: 'purchases' },
      { deferredInterest: true },
    ]) {
      const result = run(plan, [
        bank,
        { ...card, ratePeriods: [{ ...expired, ...patch }] },
      ]);
      expect(result.recommendation.amount).toBeNull();
      expect(result.recommendation.allocations).toEqual([]);
      expect(result.payoff.months).toBeNull();
    }
    const overlapping = {
      ...expired,
      id: 'overlapping-rate',
      startsAt: new Date('2026-08-01'),
      endsAt: new Date('2026-09-10'),
      subsequentApr: new Prisma.Decimal(30),
    };
    const result = run(plan, [
      bank,
      { ...card, ratePeriods: [expired, overlapping] },
    ]);
    expect(result.recommendation.amount).toBeNull();
    expect(result.recommendation.blockers.join(' ')).toContain(
      'terms unresolved',
    );
    expect(result.payoff.months).toBeNull();
  });
  it('ranks avalanche by APR, caps at balances, and exposes a next target', () => {
    const small = { ...card, currentBalance: 300 };
    const other = fixtureAccount({
      id: 'loan',
      name: 'Synthetic loan',
      type: 'loan',
      subtype: 'personal',
      debtKind: 'other_loan',
      currentBalance: 1500,
      minimumPayment: 50,
      apr: 10,
    });
    const r = fixtureRecord({
      id: 'loan-record',
      accountId: 'loan',
      name: 'Synthetic loan',
      amount: 50,
    });
    const p = fixturePayment({
      id: 'loan-payment',
      householdRecordId: 'loan-record',
      creditorAccountId: 'loan',
      requirement: { minimumDue: '50', dueOn: '2026-10-20' },
      attempts: [
        {
          ...fixturePayment().attempts[0],
          facts: {
            ...fixturePayment().attempts[0].facts,
            scheduledAmount: '50',
          },
        },
      ],
    });
    const result = run(
      { ...plan, records: [...plan.records, r] },
      [bank, small, other],
      [fixturePayment(), p],
    );
    expect(
      result.recommendation.allocations.map((a) => [a.accountId, a.amount]),
    ).toEqual([
      ['card', '200.00'],
      ['loan', '550.00'],
    ]);
  });
  it('shows paired transfer legs and never lets projected arrivals create today’s safe cash', () => {
    const transfer = fixtureRecord({
      id: 'transfer',
      kind: 'transfer',
      accountId: null,
      amount: 200,
      withdrawalOn: '2026-10-16',
      arrivalOn: '2026-10-17',
      fundingAccountId: 'savings',
      destinationAccountId: 'checking',
    });
    const result = run(
      {
        ...plan,
        records: [
          ...plan.records,
          transfer,
          fixtureRecord({
            id: 'savings-buffer',
            kind: 'cash',
            accountId: null,
            fundingAccountId: 'savings',
            withdrawalDay: null,
            amount: null,
            includeInForecast: false,
            protectedCashBuffer: 0,
          }),
        ],
      },
      [
        bank,
        card,
        fixtureAccount({
          id: 'savings',
          subtype: 'savings',
          availableBalance: 500,
        }),
      ],
    );
    expect(
      result.accounts[0].timeline.some((e) => e.kind === 'transfer_in'),
    ).toBe(true);
    expect(
      result.accounts[1].timeline.some((e) => e.kind === 'transfer_out'),
    ).toBe(true);
    expect(result.recommendation.amount).toBe('800.00');
  });
  it('does not count card-funded purchases as another bank outflow', () => {
    const r = fixtureRecord({
      id: 'purchase',
      kind: 'bill',
      accountId: null,
      paymentMethod: 'card',
      fundingAccountId: 'card',
      amount: 20,
    });
    expect(
      run({ ...plan, records: [...plan.records, r] }).accounts[0].knownRequired,
    ).toBe('100.00');
  });
  it('confirmed view does not add projected deposits', () => {
    const result = run(undefined, undefined, undefined, { mode: 'confirmed' });
    expect(result.accounts[0].daily.at(-1)?.closingBalance).toBe('900.00');
  });
});
describe('schedule and option boundaries', () => {
  it('distinguishes biweekly from semimonthly, clamps leap day and handles semiannual/irregular dates', () => {
    expect(
      occurrenceDates(
        fixtureRecord({ frequency: 'biweekly', anchorOn: '2026-10-01' }),
        '2026-10-01',
        '2026-10-31',
      ),
    ).toEqual(['2026-10-01', '2026-10-15', '2026-10-29']);
    expect(
      occurrenceDates(
        fixtureRecord({ frequency: 'semimonthly', payDays: [15, 31] }),
        '2028-02-01',
        '2028-02-29',
      ),
    ).toEqual(['2028-02-15', '2028-02-29']);
    expect(
      occurrenceDates(
        fixtureRecord({ frequency: 'semiannual', occurrenceOn: '2026-02-28' }),
        '2026-08-01',
        '2026-08-31',
      ),
    ).toEqual(['2026-08-28']);
    expect(
      occurrenceDates(
        fixtureRecord({ frequency: 'weekly', anchorOn: '2026-10-01' }),
        '2026-10-14',
        '2026-10-30',
      ),
    ).toEqual(['2026-10-15', '2026-10-22', '2026-10-29']);
  });
  it('keeps old plan JSON valid and validates new nullable schedule fields', () => {
    expect(validatePlan(plan)).toBe(plan);
    expect(() =>
      validatePlan({
        ...plan,
        records: [fixtureRecord({ anchorOn: '2026-02-30' })],
      }),
    ).toThrow();
  });
  it('validates horizons, source date, money precision and simulation scope', () => {
    expect(plannerOptions({}, '2026-10-14').horizonDays).toBe(30);
    for (const input of [
      { horizonDays: 45 },
      { extraPayment: '100' },
      { asOf: '2026-10-13' },
      {
        mode: 'hypothetical',
        extraPayment: '1.001',
        fundingAccountId: 'checking',
      },
      { strategy: 'snowball' },
    ])
      expect(() => plannerOptions(input, '2026-10-14')).toThrow();
  });
});
