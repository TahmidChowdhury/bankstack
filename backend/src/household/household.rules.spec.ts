import { summarize, diffPlans } from './household.rules';
import { HouseholdPlan, HouseholdRecord } from './household.types';
import { validatePlan } from './household.validation';
const record = (patch: Partial<HouseholdRecord> = {}): HouseholdRecord => ({
  id: 'bill',
  name: 'Bill',
  kind: 'bill',
  category: 'housing',
  owner: 'Household',
  amount: null,
  balance: null,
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
  includeInForecast: true,
  mortgage: null,
  evidence: {
    status: 'confirmed',
    observedOn: null,
    source: 'Test fixture',
    notes: '',
  },
  fieldEvidence: {},
  ...patch,
});
const plan = (...records: HouseholdRecord[]): HouseholdPlan => ({
  asOf: '2026-10-10',
  records,
});

describe('household financial rules', () => {
  it('calendar explicit deposits override template amounts, including null and zero', () => {
    const pay = record({
      id: 'pay',
      kind: 'income',
      amount: 999,
      frequency: 'semimonthly',
      payDays: [15, 31],
      expectedDeposits: [
        {
          id: 'first',
          date: '2026-10-15',
          amount: null,
          fundingAccountId: null,
          evidence: { ...record().evidence },
        },
        {
          id: 'second',
          date: '2026-10-31',
          amount: 0,
          fundingAccountId: null,
          evidence: { ...record().evidence },
        },
      ],
    });
    const s = summarize(plan(pay), '2026-10');
    expect(s.events.map((e) => e.amount)).toEqual([null, 0]);
    expect(s.income).toBe(0);
    expect(s.missing).toContain('Bill: expected deposit amount unknown');
    pay.amount = 0;
    pay.expectedDeposits![1].amount = 400;
    expect(summarize(plan(pay), '2026-10').income).toBe(400);
  });
  it('calendar prepayment coverage ends before a new recurring rate', () => {
    const history = record({
      id: 'prepaid',
      amount: 200,
      frequency: 'once',
      includeInForecast: false,
    });
    const covered = record({
      id: 'dues',
      amount: 50,
      day: 1,
      endsOn: '2026-12-31',
      prepaidCoverage: [
        {
          startsOn: '2026-09-01',
          endsOn: '2026-12-31',
          sourceRecordId: history.id,
          evidence: { ...history.evidence, observedOn: '2026-10-10' },
        },
      ],
    });
    const p = plan(
      history,
      covered,
      record({ id: 'new', amount: 90, day: 1, startsOn: '2027-01-01' }),
    );
    expect(summarize(p, '2026-10').obligations).toBe(0);
    expect(summarize(p, '2027-01').obligations).toBe(90);
  });
  it('ends rent and starts HOA in January without spreading a historical one-time payment', () => {
    const p = plan(
      record({ id: 'rent', amount: 2200, endsOn: '2026-08-31' }),
      record({ id: 'hoa', amount: 75, startsOn: '2027-01-01' }),
      record({
        id: 'prepaid',
        amount: 250,
        frequency: 'once',
        includeInForecast: false,
      }),
    );
    expect(summarize(p, '2026-10').obligations).toBe(0);
    expect(summarize(p, '2027-01').obligations).toBe(75);
  });
  it('counts semimonthly payroll twice and clamps month end, without including unknown contributions', () => {
    const p = plan(
      record({
        id: 'pay',
        kind: 'income',
        amount: 3658.69,
        frequency: 'semimonthly',
        payDays: [15, 31],
      }),
      record({
        id: 'spouse',
        kind: 'income',
        includeInForecast: false,
        evidence: {
          status: 'unknown',
          observedOn: null,
          source: 'Fixture',
          notes: '',
        },
      }),
    );
    const s = summarize(p, '2027-02');
    expect(s.income).toBe(7317.38);
    expect(s.events.map((e) => e.date)).toEqual(['2027-02-15', '2027-02-28']);
    expect(s.missing).toContain('Bill: excluded until verified');
  });
  it('keeps unknown balances/minimums nullable and out of known totals, without estimated minimums', () => {
    const p = plan(record({ kind: 'debt', category: 'credit-card' }));
    const s = summarize(p, '2026-10');
    expect(s.obligations).toBe(0);
    expect(s.knownCardDebt).toBe(0);
    expect(s.missing).toContain('Bill: payment amount unknown');
    expect(p.records[0].balance).toBeNull();
    expect(p.records[0].amount).toBeNull();
  });
  it('counts a mortgage total once and does not amortize an unverified principal', () => {
    const p = plan(
      record({
        kind: 'debt',
        category: 'mortgage',
        amount: 3116.97,
        day: 1,
        apr: 6.374,
        mortgage: {
          originalPrincipal: 365500,
          originalTermMonths: 360,
          principalInterest: 2280.01,
          taxEscrow: 732.67,
          insuranceEscrow: 40.33,
          pmi: 63.96,
          servicer: null,
          autopay: null,
          reconciliationMonth: '2026-10',
          reportedPaid: true,
          bankDebit: null,
          servicerPayment: null,
        },
      }),
    );
    const s = summarize(p, '2026-10');
    expect(s.obligations).toBe(3116.97);
    expect(s.mortgage?.components).toBe(3116.97);
    expect(s.mortgage?.reconciled).toBe(false);
    expect(s.mortgage?.nextPrincipal).toBeNull();
    expect(s.amortization).toEqual([]);
    p.records[0].balance = 365000;
    p.records[0].mortgage!.bankDebit = 3116.97;
    p.records[0].mortgage!.servicerPayment = 3116.97;
    expect(summarize(p, '2026-10').mortgage?.reconciled).toBe(true);
    expect(summarize(p, '2026-11').mortgage?.reconciled).toBe(false);
    expect(summarize(p, '2026-10').amortization[0].interest).toBe(1938.76);
  });
  it('includes undated known bills in totals without inventing a date', () => {
    const s = summarize(plan(record({ amount: 75, day: null })), '2027-01');
    expect(s.obligations).toBe(75);
    expect(s.events).toEqual([]);
    expect(s.undated).toEqual([
      { recordId: 'bill', name: 'Bill', amount: 75, autopay: null },
    ]);
  });
  it('handles mid-month effective dates and annual occurrences', () => {
    const p = plan(
      record({ id: 'new', amount: 50, day: 1, startsOn: '2026-10-15' }),
      record({
        id: 'annual',
        amount: 95,
        frequency: 'annual',
        occurrenceOn: '2026-11-01',
      }),
    );
    expect(summarize(p, '2026-10').obligations).toBe(0);
    expect(summarize(p, '2026-11').obligations).toBe(145);
    expect(summarize(p, '2027-01').obligations).toBe(50);
  });
  it('distinguishes reserves and debt balances from payment obligations', () => {
    const s = summarize(
      plan(
        record({
          id: 'reserve',
          kind: 'project',
          amount: 100,
          target: 5000,
          balance: 200,
        }),
        record({
          id: 'debt',
          kind: 'debt',
          category: 'credit-card',
          balance: 2000,
          amount: 50,
        }),
      ),
      '2026-10',
    );
    expect(s.reserves).toBe(100);
    expect(s.obligations).toBe(50);
    expect(s.knownCardDebt).toBe(2000);
    expect(s.allocations[0]).toEqual({
      owner: 'Household',
      income: 0,
      obligations: 50,
      reserves: 100,
    });
  });
  it('keeps card-funded bills separate from cash repayments', () => {
    const s = summarize(
      plan(
        record({ id: 'subscription', amount: 20, paymentMethod: 'card' }),
        record({
          id: 'minimum',
          kind: 'debt',
          category: 'credit-card',
          amount: 35,
        }),
      ),
      '2026-10',
    );
    expect(s.obligations).toBe(35);
    expect(s.cardCharges).toBe(20);
  });
  it('shows undated one-time commitments without turning them into recurring bills', () => {
    const p = plan(record({ amount: 125, frequency: 'once' }));
    for (const month of ['2026-10', '2026-11']) {
      const s = summarize(p, month);
      expect(s.obligations).toBe(0);
      expect(s.commitments).toEqual([{ name: 'Bill', amount: 125 }]);
      expect(s.events).toEqual([]);
    }
  });
  it('keeps confirmed zero obligations free of missing-date warnings', () => {
    const s = summarize(plan(record({ amount: 0, day: null })), '2026-10');
    expect(s.obligations).toBe(0);
    expect(s.events).toEqual([]);
    expect(s.missing).toEqual([]);
  });
  it('does not request monthly reserves for excluded historical project costs', () => {
    const s = summarize(
      plan(record({ kind: 'project', target: 2500, includeInForecast: false })),
      '2026-10',
    );
    expect(s.reserves).toBe(0);
    expect(s.missing).toEqual([]);
  });
  it('detects field changes without modifying history', () => {
    const old = plan(record({ amount: 50 }));
    const next = structuredClone(old);
    next.records[0].amount = 75;
    expect(diffPlans(old, next)).toEqual([
      { name: 'Bill', field: 'amount', before: 50, after: 75 },
    ]);
    expect(old.records[0].amount).toBe(50);
  });
  it('rejects malformed, duplicate or invented required fields and inconsistent escrow', () => {
    expect(validatePlan(plan(record()))).toBeDefined();
    expect(() => validatePlan(plan(record({ amount: -1 })))).toThrow();
    expect(() => validatePlan(plan(record({ day: 32 })))).toThrow();
    expect(() =>
      validatePlan(plan(record({ startsOn: '2026-02-30' }))),
    ).toThrow();
    expect(() => validatePlan(plan(record(), record()))).toThrow();
    const invalid = record();
    delete (invalid as Partial<HouseholdRecord>).balance;
    expect(() => validatePlan(plan(invalid))).toThrow();
    expect(() =>
      validatePlan(
        plan(
          record({
            kind: 'debt',
            category: 'mortgage',
            amount: 3000,
            mortgage: {
              originalPrincipal: null,
              originalTermMonths: null,
              principalInterest: 2000,
              taxEscrow: 700,
              insuranceEscrow: 50,
              pmi: 60,
              servicer: null,
              autopay: null,
              reconciliationMonth: null,
              reportedPaid: null,
              bankDebit: null,
              servicerPayment: null,
            },
          }),
        ),
      ),
    ).toThrow();
  });
});

describe('payment calendar', () => {
  it('keeps a dated payment visible when its amount is unknown, without adding zero as a fact', () => {
    const summary = summarize(
      plan(
        record({
          amount: null,
          day: 12,
          autopay: false,
          paymentMethod: 'bank',
        }),
      ),
      '2026-10',
    );
    expect(summary.events[0]).toMatchObject({
      date: '2026-10-12',
      amount: null,
      autopay: false,
      paymentStatus: 'not-confirmed',
      recordId: 'bill',
    });
    expect(summary.obligations).toBe(0);
    expect(summary.missing).toContain('Bill: payment amount unknown');
  });
  it('preserves exact next due dates without assuming a recurring schedule', () => {
    const p = plan(
      record({
        amount: null,
        dueOn: '2026-11-05',
        day: 5,
        frequency: 'monthly',
      }),
    );
    expect(summarize(p, '2026-10').events).toHaveLength(0);
    expect(summarize(p, '2026-11').events[0]).toMatchObject({
      date: '2026-11-05',
      amount: null,
    });
    expect(summarize(p, '2026-12').events).toHaveLength(0);
  });
  it('keeps unknown date and amount in the unscheduled list', () => {
    const summary = summarize(
      plan(record({ amount: null, day: null })),
      '2026-10',
    );
    expect(summary.undated).toEqual([
      { recordId: 'bill', name: 'Bill', amount: null, autopay: null },
    ]);
    expect(summary.events).toHaveLength(0);
  });
  it('does not treat enabled autopay as proof of payment', () => {
    expect(
      summarize(plan(record({ amount: 25, day: 2, autopay: true })), '2026-10')
        .events[0].paymentStatus,
    ).toBe('not-confirmed');
  });
  it('honors effective dates and skips known zero obligations', () => {
    const p = plan(
      record({ id: 'ended', amount: null, day: 2, endsOn: '2026-09-30' }),
      record({ id: 'zero', amount: 0, day: 2 }),
      record({ id: 'partial', amount: null, day: 2, startsOn: '2026-10-15' }),
    );
    expect(summarize(p, '2026-10').events).toHaveLength(0);
  });
  it('accepts old JSON without dueOn and validates new exact dates', () => {
    expect(validatePlan(plan(record()))).toBeDefined();
    expect(() => validatePlan(plan(record({ dueOn: '2026-02-30' })))).toThrow(
      'dueOn',
    );
  });
});

describe('actionable missing facts', () => {
  it('uses stable IDs for all missing debt essentials and removes resolved items', () => {
    const debt = record({
      id: 'student',
      name: 'Loan',
      kind: 'debt',
      category: 'student-loan',
      accountId: 'account-1',
    });
    const summary = summarize(plan(debt), '2026-10');
    expect(summary.attention?.map((item) => item.field)).toEqual([
      'balance',
      'apr',
      'amount',
      'day',
    ]);
    expect(
      summary.attention?.every(
        (item) => item.recordId === 'student' && item.accountId === 'account-1',
      ),
    ).toBe(true);
    expect(
      summarize(
        plan({ ...debt, balance: 100, apr: 0, amount: 20, day: 15 }),
        '2026-10',
      ).attention,
    ).toEqual([]);
  });
  it('targets annual dates and validates optional freshness metadata on old and new plans', () => {
    expect(
      summarize(
        plan(record({ frequency: 'annual', amount: 20 })),
        '2026-10',
      ).attention?.at(-1)?.field,
    ).toBe('occurrenceOn');
    const p = plan(record());
    expect(validatePlan(p)).toBe(p);
    p.records[0].fieldEvidence.balance = {
      status: 'confirmed',
      observedOn: '2026-10-10',
      updatedOn: '2026-10-12',
      retrievedOn: '2026-10-11',
      source: 'Fixture',
      notes: '',
    };
    expect(validatePlan(p)).toBe(p);
    p.records[0].fieldEvidence.balance.updatedOn = '2026-02-30';
    expect(() => validatePlan(p)).toThrow();
  });
});
