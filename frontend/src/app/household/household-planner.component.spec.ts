import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { HouseholdPlannerComponent } from './household-planner.component';
import type { HouseholdPlan } from '../../../../backend/src/household/household.types';
import type {
  PlannerResult,
  PlannerAccount,
  PaymentState,
} from '../../../../backend/src/household/household.planner.types';
const plan: HouseholdPlan = { asOf: '2026-10-14', records: [] };
const result = (): PlannerResult => ({
  asOf: '2026-10-14',
  endsOn: '2026-11-12',
  options: {
    asOf: '2026-10-14',
    horizonDays: 30,
    proposedOn: '2026-10-14',
    mode: 'expected',
    strategy: 'avalanche',
    payrollDelayDays: 0,
    extraPayment: null,
    unexpectedExpense: null,
    bufferOverride: null,
    fundingAccountId: null,
    obligationChanges: [],
  },
  paymentsEnabled: true,
  payrollEvidence: [],
  household: {
    availableCash: null,
    knownAvailableCash: '100.00',
    projectedIncome: null,
    projectedIncomeBeforeMortgage: null,
    confirmedUpcomingIncome: '0.00',
    nextPaycheck: null,
    nextPaycheckAmount: null,
    requiredBeforePaycheck: null,
    knownRequiredBeforePaycheck: null,
    nextMortgage: null,
    minimumPayments: null,
  },
  accounts: [],
  blockers: ['Unknown inputs'],
  unverified: [],
  recommendation: {
    amount: null,
    fundingAccountId: null,
    proposedOn: '2026-10-14',
    actionable: false,
    confidence: 'unavailable',
    blockers: ['Same-day available funds are required.'],
    protectedObligations: [],
    lowestRemaining: null,
    allocations: [],
  },
  payoff: {
    estimatedInterest: null,
    months: null,
    baselineInterest: null,
    interestSaved: null,
    assumptions: [],
  },
});
const payment: PaymentState = {
  id: 'p',
  name: 'Synthetic',
  householdRecordId: null,
  creditorAccountId: 'card',
  cycleKey: '2026-10',
  revision: 'rev1',
  requirement: { minimumDue: '50.00' },
  evidence: {},
  attempts: [],
  history: [],
};
const cashAccount = (overrides: Partial<PlannerAccount> = {}): PlannerAccount => ({
  accountId: 'checking',
  name: 'Synthetic checking',
  openingAvailable: '900.00',
  evidence: {
    observedOn: '2026-10-14',
    source: 'Synthetic bank evidence',
    verification: 'user_reported',
  },
  buffer: '100.00',
  reserves: '250.00',
  requiredPayments: '50.00',
  knownRequired: '50.00',
  projectedIncome: '0.00',
  lowestBalance: '850.00',
  lowestConfirmedBalance: '850.00',
  earliestShortfall: null,
  blockers: [],
  timeline: [],
  daily: [],
  safeExtra: null,
  ...overrides,
});
describe('household planner UI', () => {
  let http: { post: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
  beforeEach(async () => {
    http = { post: vi.fn(() => of(result())), get: vi.fn(() => of([])) };
    await TestBed.configureTestingModule({
      imports: [HouseholdPlannerComponent],
      providers: [provideRouter([]), { provide: HttpClient, useValue: http }],
    }).compileComponents();
  });
  it('renders unavailable values and explicit blockers instead of zeros', async () => {
    const f = TestBed.createComponent(HouseholdPlannerComponent);
    f.componentInstance.plan = plan;
    await f.componentInstance.refresh();
    f.detectChanges();
    const text = f.nativeElement.textContent;
    expect(text).toContain('Unavailable');
    expect(text).toContain('Same-day available funds');
    expect(text).toContain('Known subtotal');
  });
  it('labels the payday subtotal and projected paycheck without implying a complete total', () => {
    const f = TestBed.createComponent(HouseholdPlannerComponent);
    const c = f.componentInstance;
    c.plan = plan;
    c.compact = true;
    c.result = result();
    Object.assign(c.result.household, {
      nextPaycheck: '2026-10-15',
      nextPaycheckAmount: '1200.00',
      knownRequiredBeforePaycheck: '0.00',
    });
    f.detectChanges();
    const text = f.nativeElement.textContent;
    expect(text).toContain('Known due before payday');
    expect(text).toContain('$0.00');
    expect(text).toContain('$1,200.00 projected');
    expect(text).toContain('Subtotal only');
    expect(text).toContain('total needs review');
    expect(text).toContain('Needs review');
  });
  it('keeps known cash visible when another account is unknown without converting all unknown cash to zero', () => {
    for (const compact of [false, true]) {
      for (const available of ['100.00', null, '0.00']) {
        const f = TestBed.createComponent(HouseholdPlannerComponent);
        const c = f.componentInstance;
        c.compact = compact;
        c.result = result();
        c.result.household.knownAvailableCash = available ?? '0.00';
        c.result.accounts = [
          cashAccount({ openingAvailable: available }),
          cashAccount({ accountId: 'unknown', openingAvailable: null }),
        ];
        f.detectChanges();
        const metric = () => f.nativeElement.querySelector('.metrics article');
        expect(metric().textContent).toContain('Known available cash');
        expect(metric().querySelector('strong').textContent).toContain(
          available === null ? 'Unavailable' : available === '0.00' ? '$0.00' : '$100.00',
        );
        expect(metric().textContent).toContain('other account balances needed');
      }
    }
  });
  it('leads with the earliest account shortfall and keeps missing cash unavailable', () => {
    const f = TestBed.createComponent(HouseholdPlannerComponent);
    const c = f.componentInstance;
    c.plan = plan;
    c.result = result();
    c.result.accounts = [
      {
        accountId: 'checking-later',
        name: 'Later checking',
        openingAvailable: null,
        evidence: { observedOn: null, source: null, verification: null },
        buffer: null,
        reserves: '0.00',
        requiredPayments: null,
        knownRequired: '100.00',
        projectedIncome: '0.00',
        lowestBalance: null,
        lowestConfirmedBalance: null,
        earliestShortfall: { date: '2026-10-20', amount: '20.00', name: 'Synthetic utility' },
        blockers: [],
        timeline: [],
        daily: [],
        safeExtra: null,
      },
      {
        accountId: 'checking-first',
        name: 'Earlier checking',
        openingAvailable: '100.00',
        evidence: { observedOn: '2026-10-14', source: 'Synthetic', verification: 'user_reported' },
        buffer: '50.00',
        reserves: '0.00',
        requiredPayments: '150.00',
        knownRequired: '150.00',
        projectedIncome: '0.00',
        lowestBalance: '-50.00',
        lowestConfirmedBalance: '-50.00',
        earliestShortfall: { date: '2026-10-16', amount: '50.00', name: 'Synthetic minimum' },
        blockers: [],
        timeline: [],
        daily: [],
        safeExtra: null,
      },
    ];
    f.detectChanges();
    const firstStep = f.nativeElement.querySelector('.step-list li');
    expect(firstStep.textContent).toContain('Review Earlier checking first');
    expect(firstStep.textContent).toContain('$50.00');
    expect(firstStep.textContent).toContain('Oct 16');
    expect(f.nativeElement.querySelector('.capacity-summary').textContent).toContain(
      'finish the setup',
    );
    expect(f.nativeElement.querySelector('.payoff-queue')).toBeNull();
    const cashLink = f.nativeElement.querySelector('.step-list a');
    expect(cashLink.getAttribute('href')).toContain('account=checking-later');
    expect(cashLink.getAttribute('href')).toContain('field=availableBalance');
  });
  it('renders engine allocations in order and labels hypothetical amounts as simulations', () => {
    const f = TestBed.createComponent(HouseholdPlannerComponent);
    const c = f.componentInstance;
    c.plan = plan;
    c.result = result();
    c.result.options.mode = 'hypothetical';
    Object.assign(c.result.recommendation, {
      amount: '125.00',
      actionable: false,
      confidence: 'hypothetical',
      blockers: [],
      allocations: [
        {
          accountId: 'high',
          name: 'Higher APR card',
          apr: '28',
          amount: '100.00',
          reason: 'Highest applicable APR.',
        },
        {
          accountId: 'low',
          name: 'Lower APR card',
          apr: '19',
          amount: '25.00',
          reason: 'Next applicable APR.',
        },
      ],
    });
    f.detectChanges();
    const text = f.nativeElement.textContent;
    expect(text).toContain('Simulation only');
    expect(text).toContain('read-only scenario');
    expect(text).not.toContain('SAFE EXTRA PAYMENT TODAY');
    const rows = f.nativeElement.querySelectorAll('.allocation-list li');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Higher APR card');
    expect(rows[0].textContent).toContain('$100.00');
    expect(rows[1].textContent).toContain('Lower APR card');
    const compact = TestBed.createComponent(HouseholdPlannerComponent);
    compact.componentInstance.compact = true;
    compact.componentInstance.result = c.result;
    compact.detectChanges();
    expect(compact.nativeElement.textContent).not.toContain('Safe extra debt payment');
    expect(compact.nativeElement.textContent).toContain('Simulation only');
  });
  it('distinguishes confirmed zero extra capacity from missing evidence', () => {
    const f = TestBed.createComponent(HouseholdPlannerComponent);
    const c = f.componentInstance;
    c.plan = plan;
    c.result = result();
    Object.assign(c.result.recommendation, { amount: '0.00', actionable: true, blockers: [] });
    f.detectChanges();
    const capacity = f.nativeElement.querySelector('.capacity-summary').textContent;
    expect(capacity).toContain('$0.00');
    expect(capacity).toContain('No extra capacity is available');
    expect(f.nativeElement.querySelector('.next-steps')).toBeNull();
    expect(f.nativeElement.querySelector('.payoff-queue').textContent).toContain(
      'No extra payment fits',
    );
  });
  it('prioritizes account shortfalls without reordering source data or merging cash', () => {
    const f = TestBed.createComponent(HouseholdPlannerComponent);
    const c = f.componentInstance;
    c.result = result();
    c.result.accounts = [
      cashAccount({ accountId: 'ready', name: 'Dated checking' }),
      cashAccount({
        accountId: 'unknown',
        name: 'Unknown checking',
        openingAvailable: null,
        evidence: { observedOn: null, source: null, verification: null },
        buffer: null,
        requiredPayments: null,
      }),
      cashAccount({
        accountId: 'shortfall',
        name: 'Shortfall checking',
        openingAvailable: '75.00',
        earliestShortfall: {
          date: '2026-10-16',
          amount: '25.00',
          name: 'Synthetic bill',
        },
      }),
    ];
    f.detectChanges();
    const cards = f.nativeElement.querySelectorAll('.account-summary article');
    expect(cards).toHaveLength(3);
    expect(cards[0].textContent).toContain('Shortfall checking');
    expect(cards[0].textContent).toContain('$25.00 shortfall on Oct 16');
    expect(cards[0].querySelector('.account-cash strong').textContent).toContain('$75.00');
    expect(cards[1].textContent).toContain('Inputs need review');
    expect(cards[1].querySelector('.account-cash strong').textContent).toContain('Unavailable');
    expect(cards[1].textContent).toContain('Source date unknown');
    expect(cards[1].querySelector('a').getAttribute('href')).toContain('account=unknown');
    expect(cards[2].textContent).toContain('Source 2026-10-14');
    expect(cards[2].querySelector('.account-forecast').open).toBe(false);
    expect(cards[2].querySelector('.account-forecast').textContent).toContain('$100.00');
    expect(c.result.accounts.map((a) => a.accountId)).toEqual(['ready', 'unknown', 'shortfall']);
    const timeline = f.nativeElement.querySelector('.timeline');
    timeline.scrollIntoView = vi.fn();
    cards[0].querySelector('button').click();
    expect(c.selectedTimeline).toBe('shortfall');
    expect(timeline.scrollIntoView).toHaveBeenCalledOnce();
  });
  it('shows a funding setup action when no account timeline can be built', () => {
    const f = TestBed.createComponent(HouseholdPlannerComponent);
    const c = f.componentInstance;
    c.result = result();
    const emit = vi.spyOn(c.planDetailsRequested, 'emit');
    f.detectChanges();
    const empty = f.nativeElement.querySelector('.cash-empty');
    expect(empty.textContent).toContain('No funding accounts in this forecast');
    expect(empty.querySelector('a').getAttribute('href')).toBe('/accounts');
    empty.querySelector('button').click();
    expect(emit).toHaveBeenCalledOnce();
    expect(f.nativeElement.querySelector('.timeline')).toBeNull();
  });
  it('discards stale responses and clears stale results when controls change', async () => {
    const older = new Subject<PlannerResult>();
    http.post.mockReturnValueOnce(older);
    const c = TestBed.createComponent(HouseholdPlannerComponent).componentInstance;
    c.plan = plan;
    const pending = c.refresh();
    await c.refresh();
    const current = c.result;
    older.next({ ...result(), asOf: '2026-01-01' });
    older.complete();
    await pending;
    expect(c.result).toBe(current);
    c.invalidate();
    expect(c.result).toBeNull();
  });
  it('shows request errors without retaining earlier calculated amounts', async () => {
    const c = TestBed.createComponent(HouseholdPlannerComponent).componentInstance;
    c.plan = plan;
    await c.refresh();
    http.post.mockReturnValueOnce(
      throwError(() => ({ error: { message: 'Evidence unavailable' } })),
    );
    await c.refresh();
    expect(c.result).toBeNull();
    expect(c.error).toContain('Evidence unavailable');
  });
  it('requires review and confirmation and sends only changed facts with the expected revision', async () => {
    const c = TestBed.createComponent(HouseholdPlannerComponent).componentInstance;
    c.plan = plan;
    c.accounts = [{ id: 'card', name: 'Synthetic card', type: 'credit' }];
    c.payments = [payment];
    c.selectedCreditor = 'card';
    c.cycleKey = '2026-10';
    c.loadFacts();
    c.setFact('minimumDue', '60.00');
    c.source = 'Synthetic statement';
    c.observedAt = '2026-10-14T08:00';
    await c.savePayment();
    expect(http.post).not.toHaveBeenCalled();
    c.reviewing = true;
    c.confirmed = true;
    http.post.mockReturnValueOnce(of(payment));
    await c.savePayment();
    const payload = http.post.mock.calls[0][1];
    expect(payload.facts).toEqual({ minimumDue: '60.00' });
    expect(payload.expectedRevision).toBe('rev1');
    expect(payload.verification).toBe('user_reported');
    expect(payload.confirm).toBe(true);
  });
  it('clearing a fact keeps explicit unknown and invalidates previous confirmation', () => {
    const c = TestBed.createComponent(HouseholdPlannerComponent).componentInstance;
    c.facts = { minimumDue: '50' };
    c.baseline = { minimumDue: '50' };
    c.confirmed = true;
    c.reviewing = true;
    c.setFact('minimumDue', '');
    expect(c.changes[0].after).toBeNull();
    expect(c.confirmed).toBe(false);
    expect(c.reviewing).toBe(false);
  });
  it('groups repeated warnings by record and separates reconciliation from facts', () => {
    const c = TestBed.createComponent(HouseholdPlannerComponent).componentInstance;
    c.accounts = [{ id: 'card', name: 'Synthetic card', type: 'credit' }];
    c.result = result();
    c.result.recommendation.blockers = [
      'Synthetic card: Amount unknown.',
      'Synthetic card: Funding unknown.',
      'Synthetic card: Earlier cycle needs reconciliation.',
      'Synthetic card: Amount unknown.',
    ];
    expect(c.blockerGroups).toHaveLength(2);
    expect(c.blockerGroups.find((g) => g.kind === 'Facts to review')!.reasons).toHaveLength(2);
    expect(c.blockerGroups.find((g) => g.kind === 'Records to reconcile')!.reasons).toHaveLength(1);
  });
  it('requires a supplement preview and confirmation, then invalidates them on editing', async () => {
    const c = TestBed.createComponent(HouseholdPlannerComponent).componentInstance;
    c.supplementText = JSON.stringify({ schemaVersion: 1, observations: [] });
    const preview = {
      contentHash: 'hash',
      expectedPreviewHash: 'revision',
      alreadyImported: false,
      changes: [],
      appendCount: 1,
      blocked: false,
    };
    await c.saveSupplement();
    expect(http.post).not.toHaveBeenCalled();
    http.post.mockReturnValueOnce(of(preview));
    await c.reviewSupplement();
    expect(http.post.mock.calls[0][0]).toContain('/preview');
    c.supplementConfirmed = true;
    c.supplementChanged();
    expect(c.supplementConfirmed).toBe(false);
    expect(c.supplementPreview).toBeNull();
    c.supplementPreview = preview;
    c.supplementConfirmed = true;
    await c.saveSupplement();
    expect(http.post.mock.calls[1][1]).toEqual(
      expect.objectContaining({ confirm: true, expectedPreviewHash: 'revision' }),
    );
    expect(c.supplementPreview).toBeNull();
  });
  it('rejects truncated JSON and ignores outdated preview responses', async () => {
    const c = TestBed.createComponent(HouseholdPlannerComponent).componentInstance;
    c.supplementText = '{';
    await c.reviewSupplement();
    expect(c.supplementError).toBeTruthy();
    expect(http.post).not.toHaveBeenCalled();
    c.supplementText = '{}';
    const pending = new Subject<unknown>();
    http.post.mockReturnValueOnce(pending);
    const request = c.reviewSupplement();
    c.supplementChanged();
    pending.next({ appendCount: 1 });
    pending.complete();
    await request;
    expect(c.supplementPreview).toBeNull();
  });
  it('keeps simulations read-only and household coverage draft-only', () => {
    const c = TestBed.createComponent(HouseholdPlannerComponent).componentInstance;
    const emit = vi.spyOn(c.coverageReview, 'emit');
    c.reviewCoverage();
    expect(emit).not.toHaveBeenCalled();
    c.coverageConfirmed = true;
    c.reviewCoverage();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ reviewed: true }));
    expect(http.post).not.toHaveBeenCalled();
  });
});
