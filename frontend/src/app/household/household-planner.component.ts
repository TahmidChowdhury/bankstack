import { LoadingSkeletonComponent } from '../components/loading-skeleton/loading-skeleton.component';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Optional,
  Output,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { RouterLink, ActivatedRoute } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type { HouseholdPlan } from '../../../../backend/src/household/household.types';
import type { SupplementPreview } from '../../../../backend/src/household/household.supplement.types';
import { paymentStatuses, paymentFields } from './planner.constants';
import type {
  PaymentFacts,
  PaymentState,
  PlannerAccount,
  PlannerOptions,
  PlannerResult,
} from '../../../../backend/src/household/household.planner.types';

type AccountChoice = { id: string; name: string; type: string };
type PlannerNextStep = {
  key: string;
  title: string;
  description: string;
  action: 'cash' | 'payment' | 'coverage' | 'plan' | 'debt' | 'timeline';
  accountId?: string;
  recordId?: string | null;
  dueOn?: string | null;
};
@Component({
  selector: 'app-household-planner',
  standalone: true,
  imports: [LoadingSkeletonComponent, CommonModule, FormsModule, RouterLink],
  templateUrl: './household-planner.component.html',
  styleUrl: './household-planner.component.scss',
})
export class HouseholdPlannerComponent implements OnChanges {
  @Output() coverageReview = new EventEmitter<{
    startsOn: string;
    endsOn: string;
    reviewed: boolean;
  }>();
  @Output() observationSaved = new EventEmitter<void>();
  coverageStartsOn = this.today();
  coverageEndsOn = new Date(new Date(this.today() + 'T00:00:00Z').getTime() + 89 * 86400000)
    .toISOString()
    .slice(0, 10);
  coverageConfirmed = false;
  reviewCoverage() {
    if (this.coverageConfirmed)
      this.coverageReview.emit({
        startsOn: this.coverageStartsOn,
        endsOn: this.coverageEndsOn,
        reviewed: true,
      });
  }
  @Input() compact = false;
  @Output() detailsRequested = new EventEmitter<void>();
  @Output() planDetailsRequested = new EventEmitter<void>();
  @Input() plan: HouseholdPlan | null = null;
  @Input() accounts: unknown[] = [];
  result: PlannerResult | null = null;
  get availableCashDisplay(): string | null {
    const p = this.result;
    if (!p) return null;
    if (p.household.availableCash !== null) return p.household.availableCash;
    return p.accounts.some((a) => a.openingAvailable !== null)
      ? p.household.knownAvailableCash
      : null;
  }
  payments: PaymentState[] = [];
  loading = false;
  saving = false;
  error = '';
  paymentError = '';
  message = '';
  private request = 0;
  options: PlannerOptions = {
    asOf: this.today(),
    horizonDays: 30,
    proposedOn: this.today(),
    mode: 'expected',
    strategy: 'avalanche',
    payrollDelayDays: 0,
    extraPayment: null,
    unexpectedExpense: null,
    bufferOverride: null,
    fundingAccountId: null,
    obligationChanges: [],
  };
  statuses = paymentStatuses;
  selectedRecord = '';
  selectedCreditor = '';
  cycleKey = this.today().slice(0, 7);
  attemptKey = '';
  paymentScope: 'requirement' | 'attempt' = 'requirement';
  facts: PaymentFacts = {};
  source = '';
  observedAt = '';
  confirmed = false;
  reviewing = false;
  baseline: PaymentFacts = {};
  editing = false;
  idempotencyKey = '';
  expenseRecord = '';
  expenseAmount: string | null = null;
  selectedTimeline = '';
  timelineView: 'events' | 'daily' = 'events';
  private openedAccountLink = false;
  supplementText = '';
  supplementPreview: SupplementPreview | null = null;
  supplementConfirmed = false;
  supplementBusy = false;
  supplementError = '';
  private supplementRequest = 0;
  supplementChanged() {
    this.supplementRequest++;
    this.supplementPreview = null;
    this.supplementConfirmed = false;
    this.supplementError = '';
  }
  async reviewSupplement() {
    if (!this.http) return;
    this.supplementChanged();
    const request = this.supplementRequest;
    this.supplementBusy = true;
    try {
      const supplement = JSON.parse(this.supplementText);
      const preview = await firstValueFrom(
        this.http.post<SupplementPreview>(
          'http://localhost:3000/household/payments/supplement/preview',
          { supplement },
        ),
      );
      if (request === this.supplementRequest) this.supplementPreview = preview;
    } catch (error) {
      if (request === this.supplementRequest) this.supplementError = this.errorMessage(error);
    } finally {
      this.supplementBusy = false;
      this.cdr.markForCheck();
    }
  }
  async saveSupplement() {
    const preview = this.supplementPreview;
    if (
      !this.http ||
      !preview ||
      !this.supplementConfirmed ||
      preview.blocked ||
      preview.alreadyImported ||
      !preview.appendCount
    )
      return;
    this.supplementBusy = true;
    this.supplementError = '';
    try {
      await firstValueFrom(
        this.http.post('http://localhost:3000/household/payments/supplement/approve', {
          supplement: JSON.parse(this.supplementText),
          expectedPreviewHash: preview.expectedPreviewHash,
          confirm: true,
        }),
      );
      this.supplementChanged();
      this.message =
        'Reviewed observations added to history. External payment settings are unchanged.';
      this.observationSaved.emit();
      await this.refresh();
    } catch (error) {
      this.supplementError = this.errorMessage(error);
      this.supplementConfirmed = false;
      this.supplementPreview = null;
    } finally {
      this.supplementBusy = false;
      this.cdr.markForCheck();
    }
  }
  displayFact(field: string, value: unknown) {
    if (value === null || value === undefined) return 'Unknown';
    if (field.endsWith('AccountId'))
      return this.choices().find((a) => a.id === value)?.name ?? String(value);
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    return String(value);
  }
  fieldLabel(field: string) {
    return (
      (
        {
          autopay: 'Autopay enrollment',
          autopayRule: 'Autopay rule',
          status: 'Payment status',
          minimumDue: 'Minimum due',
          statementBalance: 'Statement balance',
          dueOn: 'Due date',
          scheduledAmount: 'Scheduled amount',
          withdrawalOn: 'Withdrawal date',
          fundingAccountId: 'Funding account',
        } as Record<string, string>
      )[field] ?? field.replace(/([A-Z])/g, ' $1')
    );
  }
  get blockerGroups() {
    const groups = new Map<string, { name: string; kind: string; reasons: string[] }>();
    const names = [
      ...(this.plan?.records.map((r) => r.name) ?? []),
      ...this.choices().map((a) => a.name),
    ].sort((a, b) => b.length - a.length);
    for (const reason of this.result?.recommendation.blockers ?? []) {
      const kind =
        /earlier|settlement|conflict|reconcil|excluded obligation|coverage is not explicitly linked/i.test(
          reason,
        )
          ? 'Records to reconcile'
          : 'Facts to review';
      const name =
        names.find((name) => reason.startsWith(`${name}:`)) ?? 'Household coverage and settings';
      const key = `${kind}:${name}`;
      if (!groups.has(key)) groups.set(key, { name, kind, reasons: [] });
      const text =
        name === 'Household coverage and settings' ? reason : reason.slice(name.length + 1).trim();
      if (!groups.get(key)!.reasons.includes(text)) groups.get(key)!.reasons.push(text);
    }
    return [...groups.values()].sort(
      (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name),
    );
  }
  get paymentGroups() {
    const groups = new Map<
      string,
      { name: string; recordId: string | null; dueOn: string | null; reasons: string[] }
    >();
    for (const item of this.result?.unverified ?? []) {
      const key = item.recordId ?? item.occurrenceId ?? item.name;
      if (!groups.has(key)) groups.set(key, { ...item, reasons: [] });
      const reason = `${item.dueOn ? item.dueOn + ' · ' : ''}${item.reason}`;
      if (!groups.get(key)!.reasons.includes(reason)) groups.get(key)!.reasons.push(reason);
    }
    return [...groups.values()];
  }
  get blockerSections() {
    const sections = new Map<string, Map<string, string[]>>();
    for (const group of this.blockerGroups)
      for (const reason of group.reasons) {
        const topic =
          group.kind === 'Records to reconcile'
            ? 'Records to reconcile'
            : /payroll|paycheck|deposit|income/i.test(reason)
              ? 'Expected income'
              : /APR|interest|promotional|debt balance|rate /i.test(reason)
                ? 'Debt balances and rates'
                : /reserve amount|budget|spending|coverage/i.test(reason)
                  ? 'Household coverage and budgets'
                  : /buffer|available|balance|funding|destination account|USD/i.test(reason)
                    ? 'Available cash and funding'
                    : /payment|withdrawal|due |attempt|scheduling|requirement|creditor/i.test(
                          reason,
                        )
                      ? 'Payment arrangements'
                      : 'Household coverage and budgets';
        if (!sections.has(topic)) sections.set(topic, new Map());
        const groups = sections.get(topic)!;
        if (!groups.has(group.name)) groups.set(group.name, []);
        groups.get(group.name)!.push(reason);
      }
    return [...sections].map(([name, groups]) => ({
      name,
      groups: [...groups].map(([name, reasons]) => ({ name, reasons })),
    }));
  }
  get nextSteps(): PlannerNextStep[] {
    const result = this.result;
    if (!result || result.recommendation.amount !== null) return [];
    const steps: PlannerNextStep[] = [];
    const shortfall = result.accounts
      .filter((account) => account.earliestShortfall !== null)
      .sort((a, b) => a.earliestShortfall!.date.localeCompare(b.earliestShortfall!.date))[0];
    if (shortfall) {
      const event = shortfall.earliestShortfall!;
      steps.push({
        key: 'shortfall',
        title: `Review ${shortfall.name} first`,
        description: `${event.name} shows a potential ${this.money(event.amount)} shortfall on ${this.date(event.date)}. Review this account's timeline before paying extra.`,
        action: 'timeline',
        accountId: shortfall.accountId,
      });
    }
    const topics = new Set(this.blockerSections.map((section) => section.name));
    if (topics.has('Records to reconcile'))
      steps.push({
        key: 'reconciliation',
        title: 'Reconcile earlier payments',
        description:
          'Match the bank debit and creditor posting, and check whether pending payments are already included in available funds.',
        action: 'payment',
      });
    if (result.unverified.length || topics.has('Payment arrangements')) {
      const payment = [...result.unverified].sort((a, b) =>
        (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999'),
      )[0];
      steps.push({
        key: 'payments',
        title: 'Confirm required payments',
        description: payment
          ? `${payment.name}${payment.dueOn ? ` · due ${this.date(payment.dueOn)}` : ''}. Review the amount, withdrawal date, funding account and payment status.`
          : 'Review minimums, withdrawal dates and funding accounts. Autopay enrollment alone does not confirm a payment.',
        action: 'payment',
        recordId: payment?.recordId,
        dueOn: payment?.dueOn,
      });
    }
    const staleCash = result.accounts.find(
      (account) => account.openingAvailable === null || account.evidence.observedOn !== result.asOf,
    );
    if (staleCash || !result.accounts.length)
      steps.push({
        key: 'cash',
        title: 'Check today’s available funds',
        description: staleCash
          ? `Update ${staleCash.name} with the available balance you checked today. Future paychecks stay projected.`
          : 'Add or review a bank account and record a dated available balance. Each funding account is checked separately.',
        action: 'cash',
        accountId: staleCash?.accountId,
      });
    if (topics.has('Available cash and funding'))
      steps.push({
        key: 'funding',
        title: 'Review funding links and buffers',
        description:
          'Choose the actual withdrawal and deposit accounts, then review checking and protected savings buffers in your plan.',
        action: 'plan',
      });
    if (topics.has('Household coverage and budgets'))
      steps.push({
        key: 'coverage',
        title: 'Finish the household coverage review',
        description:
          'Include bills, minimums, everyday spending and reserves for the forecast dates. Unknown costs keep the extra-payment amount unavailable.',
        action: 'coverage',
      });
    if (topics.has('Expected income'))
      steps.push({
        key: 'income',
        title: 'Review expected payroll',
        description:
          'Confirm the expected deposit amount, date and destination in your plan. A future deposit does not increase cash available today.',
        action: 'plan',
      });
    if (topics.has('Debt balances and rates'))
      steps.push({
        key: 'debt',
        title: 'Update debt balances and rates',
        description:
          'Review dated balances, APRs and any promotional terms in Accounts so the payoff order can be calculated.',
        action: 'debt',
      });
    if (!steps.length)
      steps.push({
        key: 'review',
        title: 'Review the missing planning inputs',
        description:
          'Open the evidence details below to resolve the inputs holding back a payment recommendation.',
        action: 'plan',
      });
    return steps;
  }
  get capacityLabel() {
    const recommendation = this.result?.recommendation;
    if (recommendation?.amount === null || !recommendation) return 'Review needed';
    if (this.result?.options.mode === 'hypothetical') return 'Simulation only';
    return recommendation.actionable ? 'Ready to review' : 'Future estimate';
  }
  get capacityDescription() {
    const result = this.result;
    if (!result || result.recommendation.amount === null)
      return 'Complete the next steps before choosing an extra payment.';
    if (!result.recommendation.actionable)
      return 'This is a read-only scenario. Check fresh available funds on the payment date before acting.';
    return Number(result.recommendation.amount) === 0
      ? 'Current cash is needed for required payments and protected reserves. No extra capacity is available.'
      : 'After required payments, spending reserves and account buffers. Review the allocation before making a payment.';
  }
  date(value: string) {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${value}T12:00:00Z`));
  }
  showTimeline(accountId?: string) {
    if (accountId) this.selectedTimeline = accountId;
    document.querySelector('.timeline')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  showCoverageReview() {
    const details = document.querySelector<HTMLDetailsElement>('.coverage-review');
    if (details) {
      details.open = true;
      details.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }
  constructor(
    @Optional() private readonly http: HttpClient | null,
    private readonly cdr: ChangeDetectorRef,
    @Optional() private readonly route: ActivatedRoute | null,
  ) {}
  ngOnChanges() {
    this.supplementChanged();
    this.coverageConfirmed = false;
    if (this.plan?.cashflowCoverage) {
      this.coverageStartsOn = this.plan.cashflowCoverage.startsOn;
      this.coverageEndsOn = this.plan.cashflowCoverage.endsOn;
    }
    if (this.plan && this.http) void this.refresh();
  }
  today() {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }
  money(value: string | number | null | undefined) {
    return value == null
      ? 'Unavailable'
      : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(
          Number(value),
        );
  }
  choices(type?: string) {
    return (this.accounts as AccountChoice[]).filter((a) => !type || a.type === type);
  }
  get obligations() {
    return this.plan?.records.filter((r) => ['bill', 'debt'].includes(r.kind)) ?? [];
  }
  get currentPayment() {
    return this.payments.find(
      (p) =>
        p.householdRecordId === (this.selectedRecord || null) &&
        p.creditorAccountId === (this.selectedCreditor || null) &&
        p.cycleKey === this.cycleKey,
    );
  }
  get changes() {
    return paymentFields
      .filter(
        (f) =>
          Object.hasOwn(this.facts, f) &&
          JSON.stringify(this.facts[f]) !== JSON.stringify(this.baseline[f]),
      )
      .map((f) => ({ field: f, before: this.baseline[f] ?? null, after: this.facts[f] ?? null }));
  }
  get timeline() {
    return (
      this.result?.accounts.find((a) => a.accountId === this.selectedTimeline) ??
      this.result?.accounts[0]
    );
  }
  cashAccountNeedsReview(account: PlannerAccount) {
    return (
      account.openingAvailable === null ||
      account.evidence.observedOn !== this.result?.asOf ||
      account.buffer === null ||
      account.requiredPayments === null ||
      account.blockers.length > 0
    );
  }
  get orderedCashAccounts() {
    return [...(this.result?.accounts ?? [])].sort((a, b) => {
      const shortfallOrder = (a.earliestShortfall?.date ?? '9999').localeCompare(
        b.earliestShortfall?.date ?? '9999',
      );
      return (
        shortfallOrder ||
        Number(this.cashAccountNeedsReview(b)) - Number(this.cashAccountNeedsReview(a)) ||
        a.name.localeCompare(b.name)
      );
    });
  }
  async refresh() {
    if (!this.http || !this.plan) return;
    const request = ++this.request;
    this.loading = true;
    this.error = '';
    this.result = null;
    const options = structuredClone(this.options);
    options.asOf = this.today();
    if (options.mode === 'hypothetical' && this.expenseRecord)
      options.obligationChanges = [{ recordId: this.expenseRecord, amount: this.expenseAmount }];
    else options.obligationChanges = [];
    try {
      const [result, payments] = await Promise.all([
        firstValueFrom(
          this.http.post<PlannerResult>('http://localhost:3000/household/planner', {
            plan: this.plan,
            options,
          }),
        ),
        firstValueFrom(this.http.get<PaymentState[]>('http://localhost:3000/household/payments')),
      ]);
      if (request !== this.request) return;
      this.result = result;
      this.payments = payments;
      const requested = this.route?.snapshot?.queryParamMap?.get('paymentAccount');
      if (requested && !this.openedAccountLink && this.choices().some((a) => a.id === requested)) {
        this.openedAccountLink = true;
        const r = this.plan.records.find((r) => r.accountId === requested);
        this.openPayment(r?.id ?? '');
        this.selectedCreditor = requested;
        this.loadFacts();
      }
      if (!this.selectedTimeline) this.selectedTimeline = result.accounts[0]?.accountId ?? '';
    } catch (e) {
      if (request === this.request) this.error = this.errorMessage(e);
    } finally {
      if (request === this.request) {
        this.loading = false;
        this.cdr.markForCheck();
      }
    }
  }
  invalidate() {
    this.result = null;
    this.error = '';
    this.request++;
    this.loading = false;
  }
  setMode() {
    if (this.options.mode !== 'hypothetical') {
      this.options.strategy = 'avalanche';
      this.options.extraPayment = null;
      this.options.unexpectedExpense = null;
      this.options.bufferOverride = null;
      this.expenseRecord = '';
    }
    this.invalidate();
  }
  simulate(amount: string) {
    this.options.mode = 'hypothetical';
    this.options.extraPayment = amount;
    this.options.fundingAccountId =
      this.options.fundingAccountId ??
      this.result?.recommendation.fundingAccountId ??
      this.result?.accounts[0]?.accountId ??
      null;
    void this.refresh();
  }
  openPayment(recordId = '', dueOn: string | null = null) {
    const r = this.plan?.records.find((r) => r.id === recordId);
    this.selectedRecord = recordId;
    this.selectedCreditor = r?.accountId ?? '';
    this.cycleKey = dueOn?.slice(0, 7) ?? this.today().slice(0, 7);
    this.paymentScope = 'requirement';
    this.attemptKey = '';
    this.editing = true;
    this.loadFacts();
    setTimeout(() =>
      document
        .querySelector('.payment-editor')
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
    );
  }
  loadFacts() {
    const payment = this.currentPayment;
    const facts =
      this.paymentScope === 'requirement'
        ? payment?.requirement
        : payment?.attempts.find((a) => a.key === this.attemptKey)?.facts;
    this.baseline = structuredClone(facts ?? {});
    this.facts = structuredClone(facts ?? {});
    this.confirmed = false;
    this.reviewing = false;
    this.source = '';
    this.observedAt = '';
    this.paymentError = '';
    this.idempotencyKey = crypto.randomUUID();
  }
  identityChanged() {
    this.loadFacts();
  }
  chooseRecord() {
    this.selectedCreditor =
      this.plan?.records.find((r) => r.id === this.selectedRecord)?.accountId ?? '';
    this.loadFacts();
  }
  changed() {
    this.confirmed = false;
    this.reviewing = false;
    this.idempotencyKey = crypto.randomUUID();
  }
  setFact(field: keyof PaymentFacts, value: unknown) {
    Object.assign(this.facts, { [field]: value === '' ? null : value });
    this.changed();
  }
  get currentAttempts() {
    return this.currentPayment?.attempts ?? [];
  }
  async savePayment() {
    if (!this.http || !this.confirmed || !this.reviewing || !this.changes.length) return;
    this.saving = true;
    this.paymentError = '';
    const record = this.plan?.records.find((r) => r.id === this.selectedRecord);
    const account = this.choices().find((a) => a.id === this.selectedCreditor);
    try {
      if (!this.observedAt) throw new Error('Supply the source observation timestamp.');
      const facts = Object.fromEntries(this.changes.map((c) => [c.field, c.after]));
      await firstValueFrom(
        this.http.post('http://localhost:3000/household/payments/observations', {
          plan: this.plan,
          householdRecordId: this.selectedRecord || null,
          creditorAccountId: this.selectedCreditor || null,
          name: record?.name ?? account?.name,
          cycleKey: this.cycleKey,
          attemptKey: this.paymentScope === 'attempt' ? this.attemptKey : null,
          facts,
          source: this.source,
          observedAt: new Date(this.observedAt).toISOString(),
          expectedRevision: this.currentPayment?.revision ?? null,
          idempotencyKey: this.idempotencyKey,
          confirm: true,
          verification: 'user_reported',
        }),
      );
      this.editing = false;
      this.message =
        'Payment observation saved as user-reported evidence. Household draft and external payment settings are unchanged.';
      this.observationSaved.emit();
      await this.refresh();
    } catch (e) {
      this.paymentError = this.errorMessage(e);
    } finally {
      this.saving = false;
      this.cdr.markForCheck();
    }
  }
  errorMessage(error: unknown) {
    const e = error as { error?: { message?: string | string[] }; message?: string };
    const message = e.error?.message ?? e.message ?? 'Unable to load planning evidence.';
    return Array.isArray(message) ? message.join(' ') : message;
  }
}
