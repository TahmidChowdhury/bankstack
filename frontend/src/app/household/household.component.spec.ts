import { provideRouter } from '@angular/router';
import { ChangeDetectorRef } from '@angular/core';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { HouseholdComponent } from './household.component';
import { HouseholdService, HouseholdPreview, HouseholdRecord } from './household.service';

const record: HouseholdRecord = {
  id: 'cash',
  name: 'Fixture cash',
  kind: 'cash',
  category: 'checking',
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
  includeInForecast: false,
  mortgage: null,
  evidence: { status: 'unknown', observedOn: null, source: 'Fixture', notes: '' },
  fieldEvidence: {},
};
const preview: HouseholdPreview = {
  revision: null,
  staged: true,
  plan: { asOf: '2026-10-10', records: [record] },
  diff: [],
  legacy: { accounts: [], income: [], bills: [] },
  history: [],
};
const funding = {
  asOf: '2026-10-11',
  nextPaycheck: '2026-10-15',
  complete: false,
  missing: ['Available balance unknown'],
  payroll: [],
  accounts: [],
};
const summary = {
  month: '2026-10',
  income: 0,
  obligations: 0,
  cardCharges: 0,
  reserves: 0,
  beforeVariableSpending: 0,
  knownCash: 0,
  knownCardDebt: 0,
  missing: [],
  events: [],
  undated: [],
  commitments: [],
  mortgage: null,
  allocations: [],
  amortization: [],
};

describe('household review flow', () => {
  it('loads a staged plan without approving it', async () => {
    const api = {
      load: vi.fn(() => of(preview)),
      funding: vi.fn(() => of(funding)),
      summary: vi.fn(() => of(summary)),
      approve: vi.fn(),
    };
    const component = new HouseholdComponent(
      api as unknown as HouseholdService,
      { markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
    );
    await component.load();
    expect(component.preview?.staged).toBe(true);
    expect(api.approve).not.toHaveBeenCalled();
    expect(component.confirmed).toBe(false);
  });
  it('keeps cleared amounts nullable and makes edits invalidate prior confirmation', async () => {
    const api = {
      preview: vi.fn((plan) => of({ ...preview, plan })),
      funding: vi.fn(() => of(funding)),
      summary: vi.fn(() => of(summary)),
      approve: vi.fn(),
    };
    const component = new HouseholdComponent(
      api as unknown as HouseholdService,
      { markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
    );
    component.preview = structuredClone(preview);
    component.edit({ ...record, balance: 100 });
    component.editor!.balance = null;
    component.editor!.startsOn = '';
    component.confirmed = true;
    component.reviewed = true;
    await component.saveEdit();
    expect(component.preview!.plan.records[0].balance).toBeNull();
    expect(component.preview!.plan.records[0].startsOn).toBeNull();
    expect(component.confirmed).toBe(false);
    expect(component.reviewed).toBe(false);
    expect(api.approve).not.toHaveBeenCalled();
  });
  it('requires both review and confirmation before approving', async () => {
    const api = {
      approve: vi.fn(() => of(preview)),
      funding: vi.fn(() => of(funding)),
      summary: vi.fn(() => of(summary)),
    };
    const component = new HouseholdComponent(
      api as unknown as HouseholdService,
      { markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
    );
    component.preview = structuredClone(preview);
    await component.approve();
    component.reviewed = true;
    await component.approve();
    expect(api.approve).not.toHaveBeenCalled();
    component.confirmed = true;
    await component.approve();
    expect(api.approve).toHaveBeenCalledWith(preview.plan, null);
  });
});

describe('calendar navigation and payment attention', () => {
  const event = (
    patch: Partial<import('./household.service').HouseholdSummary['events'][number]> = {},
  ) => ({
    recordId: 'bill',
    name: 'Fixture payment',
    date: '2026-10-12',
    amount: null,
    kind: 'debt',
    projected: false,
    autopay: false,
    fundingAccount: null,
    paymentStatus: 'not-confirmed' as const,
    ...patch,
  });
  const component = () =>
    new HouseholdComponent(
      {
        funding: vi.fn(() => of(funding)),
        summary: vi.fn(() => of(summary)),
      } as unknown as HouseholdService,
      { markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
    );
  it('aligns dates to weekdays and keeps unknown-amount events in the grid', () => {
    const c = component();
    c.month = '2026-10';
    c.summary = { ...summary, events: [event()] };
    expect(c.calendarDays.slice(0, 4).every((d) => d.date === null)).toBe(true);
    expect(c.calendarDays.find((d) => d.date === '2026-10-12')?.events[0].amount).toBeNull();
    expect(c.calendarDays.filter((d) => d.date).length).toBe(31);
  });
  it('separates manual payments from autopay and does not mark autopay paid', () => {
    const c = component();
    c.summary = {
      ...summary,
      events: [
        event(),
        event({ recordId: 'auto', autopay: true }),
        event({ recordId: 'unknown', autopay: null }),
        event({ recordId: 'income', kind: 'income' }),
        event({ recordId: 'paid', paymentStatus: 'reconciled' }),
      ],
    };
    expect(c.manualPayments.map((e) => e.recordId)).toEqual(['bill']);
    expect(c.unknownAutopay.map((e) => e.recordId)).toEqual(['unknown']);
    expect(c.paymentLabel(event({ autopay: true }))).toBe('Payment not confirmed');
  });
  it('groups the schedule chronologically without dropping unknown amounts or earlier cycles', () => {
    const c = component();
    c.summary = {
      ...summary,
      events: [
        event({ recordId: 'later', date: '2026-10-20' }),
        event({ recordId: 'earlier' }),
        event({ recordId: 'same-day', amount: 25 }),
      ],
    };
    expect(c.scheduleDays.map((day) => day.date)).toEqual(['2026-10-12', '2026-10-20']);
    expect(c.scheduleDays[0].events.map((item) => item.recordId)).toEqual(['earlier', 'same-day']);
    expect(c.scheduleDays[0].events[0].amount).toBeNull();
    expect(c.summary.events[0].recordId).toBe('later');
  });
  it('opens payment evidence for the selected occurrence, including a different planning month', () => {
    const c = component();
    const openPayment = vi.fn();
    c.planner = { openPayment } as unknown as HouseholdComponent['planner'];
    const selected = event({ date: '2027-01-12', observedPaymentStatus: 'pending' });
    c.reviewScheduledPayment(selected);
    expect(c.view).toBe('cashflow');
    expect(openPayment).toHaveBeenCalledWith('bill', '2027-01-12');
    expect(selected.observedPaymentStatus).toBe('pending');
    c.reviewScheduledPayment(event({ kind: 'income' }));
    c.reviewScheduledPayment(event({ kind: 'card-charge' }));
    expect(openPayment).toHaveBeenCalledTimes(1);
  });
  it('keeps inferred earlier cycles in plan review rather than opening a new payment occurrence', () => {
    const c = component();
    const openPayment = vi.fn();
    c.planner = { openPayment } as unknown as HouseholdComponent['planner'];
    const editEvent = vi.spyOn(c, 'editEvent');
    c.reviewScheduledPayment(event({ reconciliationNote: 'Earlier cycle needs reconciliation' }));
    expect(editEvent).toHaveBeenCalledWith('bill');
    expect(openPayment).not.toHaveBeenCalled();
    expect(c.view).toBe('overview');
  });
  it('distinguishes recorded status and its evidence from a matched payment', () => {
    const c = component();
    expect(
      c.paymentLabel(
        event({ observedPaymentStatus: 'posted', paymentVerification: 'user_reported' }),
      ),
    ).toBe('Posted status recorded · User-reported evidence');
    expect(
      c.paymentLabel(
        event({ observedPaymentStatus: 'scheduled', paymentVerification: 'bank_verified' }),
      ),
    ).toBe('Scheduled · Bank-verified evidence');
    expect(c.paymentLabel(event({ observedPaymentStatus: 'unrecognized' }))).toBe(
      'Status unknown · Unverified evidence',
    );
    expect(c.paymentLabel(event({ paymentStatus: 'reconciled' }))).toBe('Payment matched');
  });
  it('moves across year boundaries without activating data', async () => {
    const c = component();
    c.preview = structuredClone(preview);
    c.month = '2026-12';
    await c.moveMonth(1);
    expect(c.month).toBe('2027-01');
    await c.moveMonth(-1);
    expect(c.month).toBe('2026-12');
  });
});

describe('calendar rendering', () => {
  it('renders unknown dated amounts, manual/autopay labels, and the date-needed list', async () => {
    const { TestBed } = await import('@angular/core/testing');
    const data = {
      ...summary,
      month: '2026-10',
      events: [
        {
          recordId: 'manual',
          name: 'Synthetic manual debt',
          date: '2026-10-12',
          amount: null,
          kind: 'debt',
          projected: false,
          autopay: false,
          fundingAccount: null,
          paymentStatus: 'not-confirmed' as const,
        },
        {
          recordId: 'auto',
          name: 'Synthetic auto bill',
          date: '2026-10-20',
          amount: 25,
          kind: 'bill',
          projected: false,
          autopay: true,
          fundingAccount: null,
          paymentStatus: 'not-confirmed' as const,
        },
      ],
      undated: [
        { recordId: 'undated', name: 'Synthetic undated bill', amount: null, autopay: null },
      ],
    };
    const api = {
      load: vi.fn(() => of(preview)),
      funding: vi.fn(() => of(funding)),
      summary: vi.fn(() => of(data)),
      approve: vi.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [HouseholdComponent],
      providers: [provideRouter([]), { provide: HouseholdService, useValue: api }],
    }).compileComponents();
    const fixture = TestBed.createComponent(HouseholdComponent);
    fixture.componentInstance.month = '2026-10';
    fixture.detectChanges();
    await fixture.componentInstance.load();
    await fixture.whenStable();
    fixture.detectChanges();
    const calendar = fixture.nativeElement.querySelector('.payment-calendar');
    expect(calendar.textContent).toContain('October 2026');
    expect(calendar.textContent).toContain('Amount unknown');
    expect(calendar.textContent).toContain('Manual payment');
    expect(calendar.textContent).toContain('Autopay');
    expect(calendar.textContent).toContain('Date needed');
    expect(calendar.querySelectorAll('.calendar-event').length).toBe(0);
    expect(calendar.querySelectorAll('.schedule-day').length).toBe(2);
    expect(calendar.querySelectorAll('.schedule-row').length).toBe(2);
    expect(calendar.querySelector('.schedule-amount').textContent).toContain('Amount unknown');
    const paymentActions = calendar.querySelectorAll('.review-payment');
    expect(paymentActions.length).toBe(2);
    expect(paymentActions[0].getAttribute('aria-label')).toContain('Synthetic manual debt');
    const calendarButton = Array.from(fixture.nativeElement.querySelectorAll('button')).find(
      (button) => (button as HTMLButtonElement).textContent?.trim() === 'Calendar',
    ) as HTMLButtonElement;
    calendarButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(calendar.querySelectorAll('.calendar-event').length).toBe(2);
    const detailsButton = Array.from(fixture.nativeElement.querySelectorAll('button')).find(
      (button) => (button as HTMLButtonElement).textContent?.trim() === 'Plan details',
    ) as HTMLButtonElement;
    detailsButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.payment-calendar')).toBeNull();
    expect(fixture.nativeElement.querySelector('.record-group').closest('[hidden]')).toBeNull();
    expect(api.approve).not.toHaveBeenCalled();
    fixture.destroy();
    TestBed.resetTestingModule();
  });
});

describe('contextual editor and freshness', () => {
  it('keeps the source balance date distinct from manual edits and preserves untouched facts', async () => {
    const api = {
      preview: vi.fn((plan) => of({ ...preview, plan })),
      funding: vi.fn(() => of(funding)),
      summary: vi.fn(() => of(summary)),
    };
    const c = new HouseholdComponent(
      api as unknown as HouseholdService,
      { markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
    );
    const card = {
      ...record,
      kind: 'debt' as const,
      category: 'credit-card',
      balance: 100,
      apr: 19,
      fieldEvidence: { balance: { ...record.evidence, observedOn: '2026-10-01' } },
    };
    c.preview = { ...structuredClone(preview), plan: { ...preview.plan, records: [card] } };
    c.edit(card);
    c.editor!.apr = 0;
    await c.saveEdit();
    expect(c.preview!.plan.records[0].fieldEvidence['balance'].observedOn).toBe('2026-10-01');
    expect(
      c.balanceDate({
        ...card,
        fieldEvidence: {
          balance: {
            ...record.evidence,
            observedOn: '2026-10-10',
            source: 'User edit in Bankstack',
          },
        },
      }),
    ).toBeNull();
    c.edit(c.preview!.plan.records[0]);
    c.editor!.balance = 200;
    await c.saveEdit();
    const evidence = c.preview!.plan.records[0].fieldEvidence['balance'];
    expect(evidence.observedOn).toBeNull();
    expect(evidence.updatedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    c.edit(c.preview!.plan.records[0]);
    c.setBalanceDate('2026-10-10');
    await c.saveEdit();
    expect(c.preview!.plan.records[0].fieldEvidence['balance'].observedOn).toBe('2026-10-10');
  });
});

describe('funding safety', () => {
  it('keeps funding links, cleared dates and buffers in a reviewed draft without activating mappings', async () => {
    const api = {
      preview: vi.fn((plan) => of({ ...preview, plan })),
      summary: vi.fn(() => of(summary)),
      funding: vi.fn(() => of(funding)),
      approve: vi.fn(),
    };
    const c = new HouseholdComponent(
      api as unknown as HouseholdService,
      { markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
    );
    c.preview = structuredClone(preview);
    c.edit(record);
    c.editor!.fundingAccountId = 'synthetic-checking';
    c.editor!.minimumBuffer = 0;
    c.editor!.withdrawalOn = '';
    await c.saveEdit();
    expect(c.preview!.plan.records[0]).toMatchObject({
      fundingAccountId: 'synthetic-checking',
      minimumBuffer: 0,
      withdrawalOn: null,
    });
    expect(c.preview!.plan.records[0].accountId).toBeUndefined();
    expect(api.approve).not.toHaveBeenCalled();
  });
  it('ignores older funding responses after a newer draft or month selection', async () => {
    const { Subject } = await import('rxjs');
    const oldSummary = new Subject<typeof summary>();
    const oldFunding = new Subject<typeof funding>();
    const api = {
      summary: vi
        .fn()
        .mockReturnValueOnce(oldSummary)
        .mockReturnValue(of({ ...summary, month: '2026-11' })),
      funding: vi
        .fn()
        .mockReturnValueOnce(oldFunding)
        .mockReturnValue(of({ ...funding, missing: ['Newer draft'] })),
    };
    const c = new HouseholdComponent(
      api as unknown as HouseholdService,
      { markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
    );
    c.preview = structuredClone(preview);
    c.month = '2026-10';
    const old = c.refreshSummary();
    c.month = '2026-11';
    await c.refreshSummary();
    oldSummary.next(summary);
    oldFunding.next(funding);
    await old;
    expect(c.summary!.month).toBe('2026-11');
    expect(c.funding!.missing).toEqual(['Newer draft']);
  });
  it('renders incomplete evidence, separate accounts, a shortfall and the balance review path', async () => {
    const { TestBed } = await import('@angular/core/testing');
    const bank = {
      accountId: 'synthetic-checking',
      name: 'Synthetic checking',
      subtype: 'checking',
      availableBalance: 50,
      availableOn: '2026-10-11',
      balanceSource: 'Synthetic observation',
      balanceVerification: 'user_reported',
      currentBalance: 1000,
      minimumBuffer: null,
      protectedReserves: 0,
      knownPayments: 60,
      required: null,
      complete: false,
      missing: ['Minimum checking buffer is unset'],
      shortfall: { date: '2026-10-13', payment: 'Synthetic bill', amountNeeded: 10 },
      withdrawals: [
        {
          recordId: 'bill',
          name: 'Synthetic bill',
          date: '2026-10-13',
          dueOn: '2026-10-14',
          amount: 60,
          projectedBalance: -10,
        },
      ],
    };
    const data = {
      ...funding,
      accounts: [
        bank,
        {
          ...bank,
          accountId: 'synthetic-savings',
          name: 'Synthetic savings',
          subtype: 'savings',
          availableBalance: 500,
          shortfall: null,
          withdrawals: [],
        },
      ],
    };
    const api = {
      load: vi.fn(() => of(preview)),
      summary: vi.fn(() => of(summary)),
      funding: vi.fn(() => of(data)),
      approve: vi.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [HouseholdComponent],
      providers: [provideRouter([]), { provide: HouseholdService, useValue: api }],
    }).compileComponents();
    const fixture = TestBed.createComponent(HouseholdComponent);
    fixture.detectChanges();
    await fixture.componentInstance.load();
    await fixture.whenStable();
    fixture.detectChanges();
    const cashflowButton = Array.from(fixture.nativeElement.querySelectorAll('button')).find(
      (button) => (button as HTMLButtonElement).textContent?.trim() === 'Cash flow & debt',
    ) as HTMLButtonElement;
    cashflowButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const panel = fixture.nativeElement.querySelector('.funding-safety');
    expect(panel.textContent).toContain('Incomplete funding forecast');
    expect(panel.textContent).toContain('not substituted for available funds');
    expect(panel.textContent).toContain('Earliest known potential shortfall');
    expect(panel.textContent).toContain('Unset');
    expect(panel.querySelectorAll('.funding-account').length).toBe(2);
    expect(panel.querySelector('a').getAttribute('href')).toContain('field=availableBalance');
    expect(api.approve).not.toHaveBeenCalled();
    fixture.destroy();
    TestBed.resetTestingModule();
  });
});

it('places an estimated buffer in the draft editor without activating or silently replacing the plan', () => {
  const api = { approve: vi.fn() };
  const component = new HouseholdComponent(
    api as unknown as HouseholdService,
    { markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
  );
  const cash = { ...record, fundingAccountId: 'checking-a', minimumBuffer: 20 };
  component.preview = { ...preview, plan: { ...preview.plan, records: [cash] } };
  component.funding = {
    ...funding,
    accounts: [
      {
        accountId: 'checking-a',
        name: 'Fixture checking',
        subtype: 'checking',
        availableBalance: null,
        availableOn: null,
        balanceSource: null,
        balanceVerification: null,
        currentBalance: 500,
        minimumBuffer: 20,
        protectedReserves: 0,
        knownPayments: 40,
        required: null,
        complete: false,
        missing: [],
        shortfall: null,
        withdrawals: [],
        bufferRecommendation: {
          suggested: 75,
          confidence: 'moderate',
          missing: [],
          assumptions: ['Estimated, not available cash'],
          coverage: {
            startsOn: null,
            endsOn: null,
            reviewed: true,
            transactions: 90,
            excluded: 0,
            periods: 5,
            payrollDeposits: 6,
          },
          breakdown: null,
        },
      },
    ],
  };
  component.acceptBuffer('checking-a');
  expect(component.editor?.minimumBuffer).toBe(75);
  expect(component.preview.plan.records[0].minimumBuffer).toBe(20);
  expect(component.message).toContain('not available cash');
  expect(api.approve).not.toHaveBeenCalled();
  component.editor!.minimumBuffer = 90;
  expect(component.editor!.minimumBuffer).toBe(90);
  expect(component.preview.plan.records[0].minimumBuffer).toBe(20);
});
