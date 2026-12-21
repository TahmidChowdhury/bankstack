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
  name: 'Synthetic bill',
  kind: 'bill',
  category: 'other',
  owner: 'Household',
  amount: 40,
  balance: null,
  target: null,
  apr: null,
  promoEndsOn: null,
  dueOn: null,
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
  autopay: true,
  includeInForecast: true,
  mortgage: null,
  evidence,
  fieldEvidence: {},
  ...patch,
});
const account = (patch: Partial<FundingAccount> = {}): FundingAccount => ({
  id: 'checking-a',
  name: 'Synthetic checking A',
  type: 'depository',
  subtype: 'checking',
  currency: 'USD',
  archivedAt: null,
  currentBalance: 900,
  availableBalance: 100,
  fieldSources: {
    availableBalance: {
      observationId: 'observation',
      effectiveAt: new Date('2026-10-11T12:00:00Z'),
      recordedAt: new Date('2026-10-12T12:00:00Z'),
      source: 'Synthetic available balance',
      verification: 'user_reported',
    },
  },
  ...patch,
});
const payroll = record({
  id: 'payroll',
  name: 'Synthetic payroll',
  kind: 'income',
  amount: 600,
  frequency: 'semimonthly',
  payDays: [15, 31],
  withdrawalDay: null,
});
const buffer = record({
  id: 'buffer-a',
  kind: 'cash',
  amount: null,
  minimumBuffer: 25,
  includeInForecast: false,
  withdrawalDay: null,
});
const plan = (...records: HouseholdRecord[]): HouseholdPlan => ({
  asOf: '2026-10-11',
  records: [payroll, buffer, ...records],
});
const forecast = (
  p = plan(record({})),
  accounts = [account()],
  asOf = '2026-10-11',
) => fundingForecast(p, accounts, asOf);

describe('account-level required funding', () => {
  it('uses the next explicit deposit amount and destination instead of the recurring template', () => {
    const p = structuredClone(plan());
    p.records[0].expectedDeposits = [
      {
        id: 'next',
        date: '2026-10-15',
        amount: null,
        fundingAccountId: null,
        evidence,
      },
    ];
    const result = forecast(p);
    expect(result.payroll).toEqual([
      expect.objectContaining({ amount: null, accountId: null }),
    ]);
    expect(result.complete).toBe(false);
    expect(result.missing).toContain(
      'Synthetic payroll: paycheck amount unknown.',
    );
  });
  it('does not reserve reviewed prepaid monthly dues again before payday', () => {
    const history = record({
      id: 'prepaid',
      frequency: 'once',
      includeInForecast: false,
      amount: 240,
      withdrawalDay: null,
    });
    const dues = record({
      day: 1,
      withdrawalDay: 1,
      prepaidCoverage: [
        {
          startsOn: '2026-09-01',
          endsOn: '2026-12-31',
          sourceRecordId: history.id,
          evidence,
        },
      ],
    });
    const result = forecast(plan(history, dues));
    expect(result.accounts[0].knownPayments).toBe(0);
    expect(result.missing).toEqual([]);
    expect(result.complete).toBe(true);
    const unreviewed = structuredClone(plan());
    unreviewed.records[0].expectedDeposits = [
      {
        id: 'next',
        date: '2026-10-15',
        amount: 700,
        fundingAccountId: 'checking-a',
        evidence: { ...evidence, status: 'unknown' },
      },
    ];
    expect(forecast(unreviewed).complete).toBe(false);
  });
  it('shows proposed preferences and intermediary routing without inventing withdrawal dates', () => {
    const p = plan(
      record({
        withdrawalDay: null,
        dueOn: '2026-10-14',
        paymentIntermediary: 'Synthetic intermediary',
      }),
    );
    p.records[1] = { ...p.records[1], preferredFundingAccount: true };
    const result = forecast(p);
    expect(result.accounts[0].preferred).toBe(true);
    expect(result.accounts[0].withdrawals).toEqual([]);
    expect(result.accounts[0].undatedWithdrawals).toEqual([
      expect.objectContaining({
        recordId: 'bill',
        dueOn: '2026-10-14',
        paymentIntermediary: 'Synthetic intermediary',
      }),
    ]);
    expect(result.complete).toBe(false);
  });
  it('keeps checking and savings isolated, includes buffers and detects the first shortfall', () => {
    const p = plan(
      record({ amount: 80 }),
      record({ id: 'later', amount: 10, withdrawalDay: 14 }),
      record({
        id: 'buffer-b',
        kind: 'cash',
        amount: null,
        fundingAccountId: 'checking-b',
        minimumBuffer: 0,
        includeInForecast: false,
      }),
      record({ id: 'other', fundingAccountId: 'checking-b', amount: 20 }),
    );
    const f = forecast(p, [
      account(),
      account({
        id: 'checking-b',
        name: 'Synthetic checking B',
        availableBalance: 200,
      }),
      account({
        id: 'savings',
        name: 'Synthetic savings',
        subtype: 'savings',
        availableBalance: 5000,
      }),
    ]);
    expect(f.complete).toBe(true);
    expect(f.accounts[0].required).toBe(115);
    expect(f.accounts[0].shortfall).toEqual({
      date: '2026-10-13',
      payment: 'Synthetic bill',
      amountNeeded: 5,
    });
    expect(f.accounts[0].withdrawals[1].projectedBalance).toBe(10);
    expect(f.accounts[1].required).toBe(20);
    expect(f.accounts[1].shortfall).toBeNull();
    expect(f.accounts[2].required).toBe(0);
  });
  it('includes payday withdrawals before crediting any projected payroll', () => {
    const f = forecast(plan(record({ amount: 150, withdrawalDay: 15 })));
    expect(f.nextPaycheck).toBe('2026-10-15');
    expect(f.accounts[0].shortfall?.amountNeeded).toBe(75);
    expect(f.accounts[0].withdrawals[0].projectedBalance).toBe(-50);
    expect(f.payroll[0].accountId).toBe('checking-a');
  });
  it.each([
    ['2026-02-16', '2026-02-28'],
    ['2028-02-16', '2028-02-29'],
    ['2026-12-31', '2026-12-31'],
    ['2027-01-01', '2027-01-15'],
  ])('clamps confirmed month-end payroll for %s', (asOf, next) => {
    expect(forecast(plan(), [account()], asOf).nextPaycheck).toBe(next);
  });
  it('keeps due dates separate and does not substitute them for withdrawals', () => {
    const f = forecast(
      plan(
        record({
          dueOn: '2026-11-02',
          withdrawalOn: '2026-10-13',
          withdrawalDay: null,
        }),
      ),
    );
    expect(f.accounts[0].withdrawals[0]).toMatchObject({
      date: '2026-10-13',
      dueOn: '2026-11-02',
    });
    const unknown = forecast(plan(record({ withdrawalDay: null })));
    expect(unknown.complete).toBe(false);
    expect(unknown.accounts[0].required).toBeNull();
    expect(unknown.accounts[0].missing.join(' ')).toContain(
      'withdrawal date unknown',
    );
  });
  it('does not repeat an exact withdrawal or invent an occurrence from an exact due date', () => {
    const f = forecast(plan(record({ withdrawalOn: '2026-10-12' })));
    expect(f.accounts[0].withdrawals).toHaveLength(1);
    const outside = forecast(
      plan(record({ withdrawalOn: '2026-11-02', dueOn: '2026-11-02' })),
    );
    expect(outside.accounts[0].withdrawals).toHaveLength(0);
  });
  it('requires current dated available evidence, never ledger balances or recorded timestamps', () => {
    for (const a of [
      account({ availableBalance: null }),
      account({ fieldSources: {} }),
      account({
        fieldSources: {
          availableBalance: {
            ...account().fieldSources.availableBalance,
            effectiveAt: new Date('2026-10-10'),
            recordedAt: new Date('2026-10-11'),
          },
        },
      }),
      account({
        fieldSources: {
          availableBalance: {
            ...account().fieldSources.availableBalance,
            verification: 'legacy',
          },
        },
      }),
      account({
        fieldSources: {
          availableBalance: {
            ...account().fieldSources.availableBalance,
            source: 'Plaid cached balance; source observation date unknown',
            verification: 'provider_undated',
          },
        },
      }),
    ]) {
      const f = forecast(undefined, [a]);
      expect(f.complete).toBe(false);
      expect(f.accounts[0].required).toBeNull();
      expect(f.accounts[0].withdrawals[0].projectedBalance).toBeNull();
    }
  });
  it('leaves buffers unset until chosen and preserves explicit zero', () => {
    const unset = forecast({ ...plan(), records: [payroll, record({})] });
    expect(unset.accounts[0].minimumBuffer).toBeNull();
    expect(unset.complete).toBe(false);
    // Duplicate settings are rejected by validation, rather than silently overriding.
    expect(() => validatePlan(plan({ ...buffer, minimumBuffer: 0 }))).toThrow(
      'Only one cash',
    );
    const explicit = forecast({
      asOf: '2026-10-11',
      records: [payroll, { ...buffer, minimumBuffer: 0 }, record({})],
    });
    expect(explicit.accounts[0].required).toBe(40);
  });
  it('keeps unknown payments, funding links, methods and deposit accounts incomplete', () => {
    for (const patch of [
      { amount: null },
      { fundingAccountId: null },
      { paymentMethod: 'unknown' as const },
      { withdrawalDay: null },
    ]) {
      const f = forecast(plan(record(patch)));
      expect(f.complete).toBe(false);
      expect(f.accounts[0].required).toBeNull();
    }
    const f = forecast({
      asOf: '2026-10-11',
      records: [{ ...payroll, fundingAccountId: null }, buffer, record({})],
    });
    expect(f.complete).toBe(false);
    expect(f.missing.join(' ')).toContain('deposit account');
  });
  it.each(['estimate', 'outdated', 'unknown'] as const)(
    'keeps a populated %s payment incomplete, including unverified zero',
    (status) => {
      for (const amount of [40, 0]) {
        const f = forecast(
          plan(
            record({
              amount,
              fieldEvidence: { amount: { ...evidence, status } },
            }),
          ),
        );
        expect(f.complete).toBe(false);
        expect(f.accounts[0].required).toBeNull();
        expect(f.accounts[0].missing.join(' ')).toContain(
          'amount is not confirmed',
        );
      }
    },
  );
  it('requires confirmation of recurring and exact withdrawal evidence', () => {
    const patches: Partial<HouseholdRecord>[] = [
      {
        fieldEvidence: {
          withdrawalDay: { ...evidence, status: 'outdated' as const },
        },
      },
      {
        withdrawalOn: '2026-10-13',
        fieldEvidence: {
          withdrawalOn: { ...evidence, status: 'estimate' as const },
        },
      },
    ];
    for (const patch of patches) {
      const f = forecast(plan(record(patch)));
      expect(f.complete).toBe(false);
      expect(f.accounts[0].required).toBeNull();
      expect(f.accounts[0].missing.join(' ')).toContain('not confirmed');
    }
  });
  it('does not use unconfirmed income to establish a funding period', () => {
    const f = forecast({
      asOf: '2026-10-11',
      records: [
        { ...payroll, evidence: { ...evidence, status: 'estimate' } },
        buffer,
      ],
    });
    expect(f.nextPaycheck).toBeNull();
    expect(f.complete).toBe(false);
  });
  it('protects entered reserves without treating the whole savings goal as a withdrawal', () => {
    const f = forecast(
      plan(
        record({}),
        record({ id: 'reserve', kind: 'project', amount: 20, target: 2000 }),
      ),
    );
    expect(f.accounts[0].protectedReserves).toBe(20);
    expect(f.accounts[0].required).toBe(85);
  });
  it('keeps past unconfirmed payments unresolved without recommending a duplicate', () => {
    const f = forecast(plan(record({ withdrawalDay: 8, day: 10 })));
    expect(f.accounts[0].withdrawals).toHaveLength(0);
    expect(f.accounts[0].required).toBeNull();
    expect(f.accounts[0].missing.join(' ')).toContain(
      'may already be processing or debited',
    );
  });
  it('does not count card purchases twice and flags uncovered creditor accounts', () => {
    const f = forecast(
      plan(
        record({
          id: 'purchase',
          paymentMethod: 'card',
          fundingAccountId: 'credit',
        }),
        record({ kind: 'debt', accountId: 'credit', amount: 35 }),
      ),
      [
        account(),
        account({
          id: 'credit',
          type: 'credit',
          subtype: 'credit card',
          currentBalance: 400,
        }),
      ],
    );
    expect(f.accounts[0].knownPayments).toBe(35);
    expect(f.complete).toBe(true);
    const uncovered = forecast(plan(), [
      account(),
      account({ id: 'credit', type: 'credit', currentBalance: 400 }),
    ]);
    expect(uncovered.complete).toBe(false);
    expect(uncovered.missing.join(' ')).toContain('repayment coverage');
  });
  it('honors excluded, ended, future and explicit zero obligations', () => {
    const f = forecast(
      plan(
        record({ id: 'ended', endsOn: '2026-09-30', amount: null }),
        record({ id: 'future', startsOn: '2026-11-01', amount: null }),
        record({ id: 'zero', amount: 0, withdrawalDay: null }),
        record({ id: 'excluded', kind: 'project', includeInForecast: false }),
      ),
    );
    expect(f.complete).toBe(true);
    expect(f.accounts[0].knownPayments).toBe(0);
  });
  it('validates nullable backward-compatible settings without mutating old JSON', () => {
    const old = record({});
    delete old.fundingAccountId;
    delete old.withdrawalDay;
    const p = { asOf: '2026-10-11', records: [old] };
    const before = JSON.stringify(p);
    expect(validatePlan(p)).toBe(p);
    expect(JSON.stringify(p)).toBe(before);
    for (const patch of [
      { withdrawalOn: '2026-02-30' },
      { withdrawalDay: 32 },
      { fundingAccountId: 42 },
      { minimumBuffer: -1 },
      { minimumBuffer: 25 },
    ])
      expect(() =>
        validatePlan({
          asOf: '2026-10-11',
          records: [record(patch as Partial<HouseholdRecord>)],
        }),
      ).toThrow();
  });
});

describe('funding evidence boundaries', () => {
  it('uses the New York observation day for manual available funds rather than UTC or sync time', () => {
    const a = account({
      fieldSources: {
        availableBalance: {
          ...account().fieldSources.availableBalance,
          source: 'manual account edit',
          effectiveAt: new Date('2026-10-12T02:00:00Z'),
        },
      },
    });
    expect(forecast(undefined, [a]).accounts[0].availableOn).toBe('2026-10-11');
    expect(forecast(undefined, [a]).complete).toBe(true);
  });
  it('keeps unknown amounts visible and stops projecting a numeric balance after them', () => {
    const f = forecast(
      plan(
        record({ amount: null }),
        record({ id: 'later', withdrawalDay: 14, amount: 10 }),
      ),
    );
    expect(f.accounts[0].withdrawals.map((w) => w.projectedBalance)).toEqual([
      null,
      null,
    ]);
    expect(f.accounts[0].knownPayments).toBe(10);
    expect(f.accounts[0].shortfall).toBeNull();
  });
  it('requires review of past exact withdrawals instead of treating them as zero future obligations', () => {
    expect(
      forecast(plan(record({ withdrawalOn: '2026-09-13' }))).complete,
    ).toBe(false);
  });
  it('does not reserve an already reconciled mortgage occurrence again', () => {
    const f = forecast(
      plan(
        record({
          kind: 'debt',
          category: 'mortgage',
          amount: 40,
          day: 1,
          withdrawalDay: 13,
          mortgage: {
            originalPrincipal: null,
            originalTermMonths: null,
            principalInterest: null,
            taxEscrow: null,
            insuranceEscrow: null,
            pmi: null,
            servicer: null,
            autopay: true,
            reconciliationMonth: '2026-10',
            reportedPaid: true,
            bankDebit: 40,
            servicerPayment: 40,
          },
        }),
      ),
    );
    expect(f.accounts[0].knownPayments).toBe(0);
    expect(f.accounts[0].required).toBe(25);
  });
});
