import { ViewHeightDirective } from './view-height.directive';
import { LoadingSkeletonComponent } from '../components/loading-skeleton/loading-skeleton.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnInit, ViewChild } from '@angular/core';
import { HouseholdPlannerComponent } from './household-planner.component';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import {
  FundingForecast,
  HouseholdService,
  HouseholdPreview,
  HouseholdSummary,
  HouseholdRecord,
  Kind,
} from './household.service';

@Component({
  selector: 'app-household',
  standalone: true,
  imports: [
    ViewHeightDirective,
    LoadingSkeletonComponent,
    CommonModule,
    FormsModule,
    RouterLink,
    HouseholdPlannerComponent,
  ],
  templateUrl: './household.component.html',
  styleUrl: './household.component.scss',
})
export class HouseholdComponent implements OnInit {
  @ViewChild(HouseholdPlannerComponent) planner?: HouseholdPlannerComponent;
  changeSourceOn: string | null = null;
  async reviewCoverage(coverage: { startsOn: string; endsOn: string; reviewed: boolean }) {
    if (!this.preview) return;
    const plan = structuredClone(this.preview.plan);
    plan.cashflowCoverage = coverage;
    try {
      this.preview = await firstValueFrom(this.api.preview(plan));
      this.dirty = true;
      this.reviewed = false;
      this.confirmed = false;
      this.message =
        'Coverage review saved to the draft. Review and confirm separately to activate a household version.';
      await this.refreshSummary();
    } catch (e) {
      this.handle(e);
    } finally {
      this.cdr.markForCheck();
    }
  }
  paymentEvidence(record: HouseholdRecord) {
    this.view = 'cashflow';
    this.planner?.openPayment(record.id, record.dueOn ?? null);
    this.cdr.markForCheck();
  }
  addDeposit() {
    if (!this.editor) return;
    this.editor.expectedDeposits ??= [];
    this.editor.expectedDeposits.push({
      id: crypto.randomUUID(),
      date: this.localDate(),
      amount: null,
      fundingAccountId: null,
      evidence: {
        ...this.editor.evidence,
        status: 'unknown',
        observedOn: null,
        source: 'Manual expected deposit',
      },
    });
  }
  get prepaymentSources() {
    return (
      this.preview?.plan.records.filter(
        (r) =>
          r.id !== this.editor?.id &&
          ['bill', 'debt'].includes(r.kind) &&
          r.frequency === 'once' &&
          !r.includeInForecast &&
          r.amount !== null &&
          r.amount > 0,
      ) ?? []
    );
  }
  addPrepaidCoverage() {
    if (!this.editor) return;
    this.editor.prepaidCoverage ??= [];
    this.editor.prepaidCoverage.push({
      startsOn: '',
      endsOn: '',
      sourceRecordId: '',
      evidence: {
        status: 'unknown',
        observedOn: null,
        source: 'Manual prepayment review',
        notes: '',
      },
    });
  }
  view: 'overview' | 'cashflow' | 'details' | 'history' = 'overview';
  scheduleView: 'list' | 'calendar' = 'list';
  get scheduleDays() {
    const days = new Map<string, HouseholdSummary['events']>();
    for (const event of this.summary?.events ?? []) {
      const events = days.get(event.date) ?? [];
      events.push(event);
      days.set(event.date, events);
    }
    const today = this.localDate();
    return [...days.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, events]) => ({ date, events, today: date === today }));
  }
  preview: HouseholdPreview | null = null;
  summary: HouseholdSummary | null = null;
  funding: FundingForecast | null = null;
  month = this.localDate().slice(0, 7);
  private summaryRequest = 0;
  busy = false;
  error = '';
  message = '';
  dirty = false;
  confirmed = false;
  reviewed = false;
  spending: {
    startsOn: string;
    endsOn: string;
    observedTransactions: number;
    excludedTransactions: number;
    categories: {
      category: string;
      transactions: number;
      total90Days: number;
      monthlyEstimate: number;
      project: boolean;
    }[];
  } | null = null;
  editor: HouseholdRecord | null = null;
  highlightedField = '';
  balanceDateChanged = false;
  balanceDate(r: HouseholdRecord): string | null {
    const evidence = r.fieldEvidence['balance'];
    // Earlier manual edits stored the edit date in observedOn; it is not a balance date.
    if (evidence?.source === 'User edit in Bankstack' && !evidence.updatedOn) return null;
    return evidence?.observedOn ?? null;
  }
  formatDate(value: string | null | undefined): string {
    return value
      ? new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(
          new Date(value.slice(0, 10) + 'T12:00:00'),
        )
      : 'Unknown';
  }
  setBalanceDate(value: string | null) {
    if (!this.editor) return;
    this.balanceDateChanged = true;
    this.editor.fieldEvidence['balance'] = {
      ...(this.editor.fieldEvidence['balance'] ?? this.editor.evidence),
      observedOn: value || null,
    };
  }
  get otherMissing() {
    return (
      this.summary?.missing.filter(
        (label) => !this.summary?.attention?.some((item) => item.label === label),
      ) ?? []
    );
  }
  accountField(field: string) {
    return (
      (
        { balance: 'currentBalance', amount: 'minimumPayment', day: 'dueDayOfMonth' } as Record<
          string,
          string
        >
      )[field] ?? field
    );
  }
  dateAttention(id: string) {
    return (
      this.summary?.attention?.find(
        (item) =>
          item.recordId === id &&
          ['day', 'payDays', 'occurrenceOn', 'dueOn', 'frequency'].includes(item.field),
      ) ?? {
        recordId: id,
        field: 'day',
        accountId: this.preview?.plan.records.find((r) => r.id === id)?.accountId,
      }
    );
  }
  editAttention(id: string, field: string) {
    this.editEvent(id);
    this.highlightedField = field;
    setTimeout(() => {
      const control = document.querySelector<HTMLElement>(`.editor [data-field="${field}"]`);
      control?.closest('details')?.setAttribute('open', '');
      control?.focus();
      control?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }
  groups: { label: string; kinds: Kind[] }[] = [
    { label: 'Income & household contributions', kinds: ['income'] },
    { label: 'Mortgage, bills & debt payments', kinds: ['bill', 'debt'] },
    { label: 'Cash snapshots', kinds: ['cash'] },
    { label: 'Maintenance reserves & spending budgets', kinds: ['project', 'budget'] },
    { label: 'Receivables & transition items', kinds: ['receivable'] },
    { label: 'Explicit transfers', kinds: ['transfer'] },
  ];
  constructor(
    private readonly api: HouseholdService,
    private readonly cdr: ChangeDetectorRef,
  ) {}
  ngOnInit() {
    void this.load();
  }
  private localDate() {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const part = (type: string) => parts.find((p) => p.type === type)!.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  }
  money(n: number | null) {
    return n == null
      ? 'Unknown'
      : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
  }
  fundingChoices(record: HouseholdRecord) {
    const card = record.kind === 'bill' && record.paymentMethod === 'card';
    return (this.preview?.legacy.accounts ?? []).filter(
      (value): value is { id: string; name: string; type: string; subtype: string | null } => {
        const account = value as { id?: string; type?: string; archivedAt?: unknown };
        return (
          !!account.id && account.type === (card ? 'credit' : 'depository') && !account.archivedAt
        );
      },
    );
  }
  creditorChoices() {
    return (this.preview?.legacy.accounts ?? []).filter(
      (value): value is { id: string; name: string } => {
        const account = value as { id?: string; type?: string; archivedAt?: unknown };
        return (
          !!account.id && ['credit', 'loan'].includes(account.type ?? '') && !account.archivedAt
        );
      },
    );
  }
  fundingLabel(id: string | null) {
    const account = this.preview?.legacy.accounts.find(
      (value) => (value as { id: string }).id === id,
    ) as { name: string } | undefined;
    return account?.name ?? 'Account not linked';
  }
  acceptBuffer(accountId: string) {
    const recommendation = this.funding?.accounts.find(
      (a) => a.accountId === accountId,
    )?.bufferRecommendation;
    const cash = this.preview?.plan.records.find(
      (r) => r.kind === 'cash' && r.fundingAccountId === accountId,
    );
    if (!cash || recommendation?.suggested == null) return;
    this.editAttention(cash.id, 'minimumBuffer');
    if (this.editor) this.editor.minimumBuffer = recommendation.suggested;
    this.message =
      'Estimated buffer placed in the editor. Accept or override, then save the draft and review before permanent saving. It is not available cash.';
  }
  records(kinds: Kind[]) {
    return this.preview?.plan.records.filter((r) => kinds.includes(r.kind)) ?? [];
  }
  get mortgageRecord() {
    return this.preview?.plan.records.find((r) => r.mortgage !== null);
  }
  describe(value: unknown): string {
    if (value == null) return '—';
    if (typeof value === 'object' && 'name' in value) {
      const r = value as HouseholdRecord;
      return `${r.name} · ${r.frequency} · payment ${this.money(r.amount)} · balance ${this.money(r.balance)}`;
    }
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  payDay(index: number): number | null {
    return this.editor?.payDays.at(index) ?? null;
  }
  setPayDay(index: number, value: number | null) {
    if (!this.editor) return;
    if (value == null) this.editor.payDays = [];
    else
      this.editor.payDays =
        index === 0
          ? [value, this.editor.payDays.at(1) ?? 31]
          : [this.editor.payDays.at(0) ?? 15, value];
  }
  async load() {
    this.busy = true;
    this.error = '';
    try {
      this.preview = await firstValueFrom(this.api.load());
      this.dirty = false;
      this.reviewed = false;
      this.confirmed = false;
      await this.refreshSummary();
    } catch (e) {
      this.handle(e);
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }
  readonly weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  get monthTitle() {
    const [year, month] = this.month.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(
      new Date(year, month - 1, 1),
    );
  }
  get calendarDays() {
    const [year, month] = this.month.split('-').map(Number);
    if (!year || !month || month < 1 || month > 12) return [];
    const first = new Date(year, month - 1, 1).getDay();
    const count = new Date(year, month, 0).getDate();
    const events = this.summary?.month === this.month ? this.summary.events : [];
    return Array.from({ length: Math.ceil((first + count) / 7) * 7 }, (_, index) => {
      const day = index - first + 1;
      const date = day > 0 && day <= count ? `${this.month}-${String(day).padStart(2, '0')}` : null;
      return {
        day,
        date,
        today: date === this.localDate(),
        events: date ? events.filter((e) => e.date === date) : [],
      };
    });
  }
  get manualPayments() {
    return (
      this.summary?.events.filter(
        (e) =>
          e.kind !== 'income' &&
          e.autopay === false &&
          e.paymentStatus !== 'reconciled' &&
          e.paymentStatus !== 'reported-paid',
      ) ?? []
    );
  }
  get unknownAutopay() {
    return (
      this.summary?.events.filter(
        (e) =>
          e.kind !== 'income' &&
          e.autopay == null &&
          e.paymentStatus !== 'reconciled' &&
          e.paymentStatus !== 'reported-paid',
      ) ?? []
    );
  }
  autopayLabel(event: HouseholdSummary['events'][number]) {
    return event.kind === 'income'
      ? 'Income'
      : event.autopay === true
        ? event.autopayRule === 'minimum'
          ? 'Minimum autopay enrolled'
          : event.autopayRule === 'statement'
            ? 'Statement autopay enrolled'
            : 'Autopay enrolled'
        : event.autopay === false
          ? 'Manual payment'
          : 'Autopay unknown';
  }
  paymentLabel(event: HouseholdSummary['events'][number]) {
    if (event.reconciliationNote) return event.reconciliationNote;
    if (event.observedPaymentStatus) {
      const labels: Record<string, string> = {
        unknown: 'Status unknown',
        not_scheduled: 'Not scheduled',
        scheduled: 'Scheduled',
        pending: 'Pending',
        posted: 'Posted status recorded',
        failed: 'Failed',
        canceled: 'Canceled',
      };
      const verification =
        event.paymentVerification === 'bank_verified'
          ? 'Bank-verified evidence'
          : event.paymentVerification === 'user_reported'
            ? 'User-reported evidence'
            : 'Unverified evidence';
      return `${labels[event.observedPaymentStatus] ?? 'Status unknown'} · ${verification}`;
    }
    return event.paymentStatus === 'reconciled'
      ? 'Payment matched'
      : event.paymentStatus === 'reported-paid'
        ? 'Reported paid'
        : 'Payment not confirmed';
  }
  reviewScheduledPayment(event: HouseholdSummary['events'][number]) {
    if (!['bill', 'debt'].includes(event.kind)) return;
    // An inferred earlier cycle is not an established payment occurrence.
    if (event.reconciliationNote) {
      this.editEvent(event.recordId);
      return;
    }
    this.view = 'cashflow';
    this.planner?.openPayment(event.recordId, event.date);
    this.cdr.markForCheck();
  }
  editEvent(id: string) {
    const record = this.preview?.plan.records.find((r) => r.id === id);
    if (record) {
      this.edit(record);
    }
  }
  async moveMonth(offset: number) {
    const [year, month] = this.month.split('-').map(Number);
    const next = new Date(year, month - 1 + offset, 1);
    this.month = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
    await this.refreshSummary();
  }
  async refreshSummary() {
    if (!this.preview || !/^\d{4}-\d{2}$/.test(this.month)) return;
    const request = ++this.summaryRequest;
    this.summary = null;
    this.funding = null;
    try {
      const [summary, funding] = await Promise.all([
        firstValueFrom(this.api.summary(this.month, this.preview.plan)),
        firstValueFrom(this.api.funding(this.localDate(), this.preview.plan)),
      ]);
      if (request === this.summaryRequest) {
        this.summary = summary;
        this.funding = funding;
      }
    } catch (e) {
      if (request === this.summaryRequest) {
        this.summary = null;
        this.handle(e);
      }
    } finally {
      this.cdr.markForCheck();
    }
  }
  edit(r: HouseholdRecord) {
    this.changeSourceOn = null;
    this.editor = {
      ...structuredClone(r),
      fundingAccountId: r.fundingAccountId ?? null,
      withdrawalOn: r.withdrawalOn ?? null,
      withdrawalDay: r.withdrawalDay ?? null,
      minimumBuffer: r.minimumBuffer ?? null,
    };
    this.highlightedField = '';
    this.balanceDateChanged = false;
    this.message = '';
    this.scrollToEditor();
  }
  private scrollToEditor() {
    setTimeout(() =>
      document.querySelector('.editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    );
  }
  cancelEdit() {
    this.editor = null;
  }
  add(kind: Kind) {
    this.changeSourceOn = null;
    this.highlightedField = '';
    this.balanceDateChanged = false;
    this.editor = {
      id: crypto.randomUUID(),
      name: '',
      kind,
      category: kind === 'debt' ? 'credit-card' : kind === 'project' ? 'reserve' : 'other',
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
        status: 'unknown',
        observedOn: null,
        source: 'User entry in Bankstack',
        notes: '',
      },
      fieldEvidence: {},
    };
    this.scrollToEditor();
  }
  async saveEdit() {
    if (!this.editor || !this.preview) return;
    this.busy = true;
    this.error = '';
    const draft = structuredClone(this.preview.plan);
    const record = structuredClone(this.editor);
    if (draft.cashflowCoverage) draft.cashflowCoverage.reviewed = false;
    // Blank controls preserve unknowns. An explicit numeric zero remains a zero.
    for (const key of [
      'dueOn',
      'withdrawalOn',
      'fundingAccountId',
      'accountId',
      'startsOn',
      'endsOn',
      'occurrenceOn',
      'promoEndsOn',
      'spendingHistoryStartsOn',
      'spendingHistoryEndsOn',
      'paymentIntermediary',
      'fundingAccount',
      'anchorOn',
      'arrivalOn',
      'destinationAccountId',
    ] as const)
      if (record[key] === '') record[key] = null;
    if (record.evidence.observedOn === '') record.evidence.observedOn = null;
    if (record.mortgage) {
      if (record.mortgage.reconciliationMonth === '') record.mortgage.reconciliationMonth = null;
      if (record.mortgage.servicer === '') record.mortgage.servicer = null;
    }
    const index = draft.records.findIndex((r) => r.id === record.id);
    const previous = draft.records[index];
    for (const key of Object.keys(record) as (keyof HouseholdRecord)[]) {
      if (
        !['evidence', 'fieldEvidence'].includes(key) &&
        JSON.stringify(previous?.[key]) !== JSON.stringify(record[key])
      ) {
        record.fieldEvidence[key] = {
          status: record[key] == null ? 'unknown' : 'confirmed',
          observedOn:
            key === 'balance' && this.balanceDateChanged
              ? (record.fieldEvidence['balance']?.observedOn ?? null)
              : key === 'balance'
                ? null
                : this.changeSourceOn,
          updatedOn: this.localDate(),
          source: 'User edit in Bankstack',
          notes: 'Explicitly entered in review; other fields retain their original evidence.',
        };
      }
    }
    if (this.balanceDateChanged && record.fieldEvidence['balance']) {
      record.fieldEvidence['balance'].updatedOn = this.localDate();
      record.fieldEvidence['balance'].source = 'User edit in Bankstack';
    }
    if (index >= 0) draft.records[index] = record;
    else draft.records.push(record);
    try {
      this.preview = await firstValueFrom(this.api.preview(draft));
      this.editor = null;
      this.dirty = true;
      this.reviewed = false;
      this.confirmed = false;
      this.message = 'Draft updated. Review the changes below before saving.';
      await this.refreshSummary();
    } catch (e) {
      this.handle(e);
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }
  async reviewSpending() {
    if (!this.preview) return;
    this.busy = true;
    this.error = '';
    try {
      this.spending = await firstValueFrom(this.api.spending(this.preview.plan.asOf));
    } catch (e) {
      this.handle(e);
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }
  async review() {
    if (!this.preview) return;
    this.busy = true;
    this.error = '';
    const expected = this.preview.revision;
    try {
      const next = await firstValueFrom(this.api.preview(this.preview.plan));
      if (next.revision !== expected)
        throw new Error('The saved plan changed. Reload before reviewing your changes.');
      this.preview = next;
      this.reviewed = true;
      this.confirmed = false;
      setTimeout(() =>
        document
          .querySelector('.review-panel')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      );
    } catch (e) {
      this.handle(e);
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }
  async approve() {
    if (!this.preview || !this.confirmed || !this.reviewed) return;
    this.busy = true;
    this.error = '';
    try {
      this.preview = await firstValueFrom(
        this.api.approve(this.preview.plan, this.preview.revision),
      );
      this.dirty = false;
      this.reviewed = false;
      this.confirmed = false;
      this.message =
        'Household plan saved as a new version. Previous versions and original records are preserved.';
      await this.refreshSummary();
    } catch (e) {
      this.handle(e);
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }
  async restoreDraft(id: string) {
    if (!this.preview) return;
    this.busy = true;
    this.error = '';
    const expected = this.preview.revision;
    try {
      const plan = await firstValueFrom(this.api.version(id));
      const next = await firstValueFrom(this.api.preview(plan));
      if (next.revision !== expected) throw new Error('The saved plan changed. Reload first.');
      this.preview = next;
      this.dirty = true;
      this.reviewed = false;
      this.confirmed = false;
      this.message = 'Historical version loaded as a draft. Review and confirm to restore.';
      await this.refreshSummary();
    } catch (e) {
      this.handle(e);
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }
  private handle(e: unknown) {
    const response = e as { error?: { message?: string | string[] }; message?: string };
    this.error = String(
      response.error?.message ?? response.message ?? 'Unable to load household plan.',
    );
  }
}
