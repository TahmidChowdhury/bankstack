import { LoadingSkeletonComponent } from '../components/loading-skeleton/loading-skeleton.component';
import { ChangeDetectorRef, Component, OnInit, OnDestroy, Optional } from '@angular/core';
import { RouterLink, ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ApiService, Account, LoanGroupHistory } from '../services/api.service';

type EditForm = {
  name: string;
  currentBalance: number | null;
  availableBalance: number | null;
  creditLimit: number | null;
  apr: number | null;
  minimumPayment: number | null;
  dueDayOfMonth: number | null;
};

type MissingDebtDetail = { field: keyof EditForm; label: string };

@Component({
  selector: 'app-accounts',
  standalone: true,
  imports: [LoadingSkeletonComponent, CommonModule, FormsModule, RouterLink],
  templateUrl: './accounts.component.html',
  styleUrl: './accounts.component.scss',
})
export class AccountsComponent implements OnInit, OnDestroy {
  accounts: Account[] = [];
  search = '';
  highlightedField = '';
  private routeSubscription?: Subscription;
  private requestedAccount = '';
  private requestedField = '';
  loanGroupHistory: Record<string, LoanGroupHistory[]> = {};
  groupErrors: Record<string, string> = {};
  groupLoading: Record<string, boolean> = {};
  loadLoanGroups(account: Account, open: boolean) {
    if (!open || this.loanGroupHistory[account.id] || this.groupLoading[account.id]) return;
    this.groupLoading[account.id] = true;
    this.api.getAccountHistory(account.id).subscribe({
      next: (history) => {
        this.loanGroupHistory[account.id] = history.loanGroups;
        this.groupLoading[account.id] = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.groupErrors[account.id] =
          'Loan-group history is unavailable. Financial-record setup may still need review.';
        this.groupLoading[account.id] = false;
        this.cdr.markForCheck();
      },
    });
  }
  balanceSourceDate(account: Account) {
    const source = account.fieldSources?.['currentBalance'];
    return source?.verification === 'bank_verified' ? source.effectiveAt : null;
  }
  manualDate(account: Account) {
    const sources = Object.values(account.fieldSources ?? {})
      .filter((s) => s.source === 'manual account edit')
      .map((s) => s.recordedAt)
      .sort();
    return sources.at(-1) ?? null;
  }
  ngOnDestroy() {
    this.routeSubscription?.unsubscribe();
  }
  private openRequestedAccount() {
    const account = this.accounts.find((a) => a.id === this.requestedAccount);
    if (!account) return;
    this.search = '';
    this.openEdit(account);
    this.highlightedField = [
      'currentBalance',
      'availableBalance',
      'creditLimit',
      'apr',
      'minimumPayment',
      'dueDayOfMonth',
    ].includes(this.requestedField)
      ? this.requestedField
      : '';
    this.cdr.markForCheck();
    setTimeout(() => {
      this.cdr.detectChanges();
      const control = document.querySelector<HTMLElement>(
        `.edit-form [data-field="${this.highlightedField || 'currentBalance'}"]`,
      );
      control?.focus();
      control?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  get filteredAccounts(): Account[] {
    const query = this.search.trim().toLowerCase();
    return this.accounts.filter((a) => `${a.name} ${a.institution}`.toLowerCase().includes(query));
  }
  loading = true;
  error: string | null = null;

  editingId: string | null = null;
  editForm: EditForm = {
    name: '',
    currentBalance: null,
    availableBalance: null,
    creditLimit: null,
    apr: null,
    minimumPayment: null,
    dueDayOfMonth: null,
  };
  confirmAvailableBalance = false;
  saving = false;
  saveError: string | null = null;

  constructor(
    private api: ApiService,
    private cdr: ChangeDetectorRef,
    @Optional() private route: ActivatedRoute | null,
  ) {}

  ngOnInit(): void {
    this.routeSubscription = this.route?.queryParamMap.subscribe((params) => {
      this.requestedAccount = params.get('account') ?? '';
      this.requestedField = params.get('field') ?? '';
      this.openRequestedAccount();
    });
    this.loadAccounts();
  }

  loadAccounts(): void {
    this.loading = true;
    this.error = null;
    this.api.getAccounts().subscribe({
      next: (accounts) => {
        this.accounts = accounts;
        this.openRequestedAccount();
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.error = 'Failed to load accounts.';
        this.loading = false;
        this.cdr.markForCheck();
        console.error(err);
      },
    });
  }

  openEdit(account: Account): void {
    this.confirmAvailableBalance = false;
    this.editingId = account.id;
    this.highlightedField = '';
    this.editForm = {
      name: account.name,
      currentBalance: account.currentBalance,
      availableBalance: account.availableBalance,
      creditLimit: account.creditLimit,
      apr: account.apr,
      minimumPayment: account.minimumPayment,
      dueDayOfMonth: account.dueDayOfMonth,
    };
    this.saveError = null;
  }

  cancelEdit(): void {
    this.editingId = null;
    this.saveError = null;
  }

  saveEdit(account: Account): void {
    this.saving = true;
    this.saveError = null;
    const calculatedAvailableForCredit =
      account.type === 'credit' &&
      this.editForm.creditLimit !== null &&
      this.editForm.currentBalance !== null
        ? Number((this.editForm.creditLimit - this.editForm.currentBalance).toFixed(2))
        : account.type === 'credit' && this.editForm.currentBalance === null
          ? null
          : this.editForm.availableBalance;

    const payload: Parameters<ApiService['updateAccount']>[1] = {};
    for (const key of Object.keys(this.editForm) as (keyof EditForm)[]) {
      if (key === 'availableBalance' && account.type === 'credit') continue;
      if (this.editForm[key] !== account[key])
        Object.assign(payload, { [key]: this.editForm[key] });
    }
    if (account.type === 'depository' && this.confirmAvailableBalance)
      payload.availableBalance = this.editForm.availableBalance;
    if (account.type === 'credit' && ('currentBalance' in payload || 'creditLimit' in payload))
      payload.availableBalance = calculatedAvailableForCredit;
    if (!Object.keys(payload).length) {
      this.saving = false;
      this.cancelEdit();
      return;
    }
    this.api.updateAccount(account.id, payload).subscribe({
      next: (updated) => {
        const idx = this.accounts.findIndex((a) => a.id === account.id);
        if (idx !== -1) this.accounts[idx] = { ...updated, lastSyncedAt: account.lastSyncedAt };
        this.saving = false;
        this.editingId = null;
        this.cdr.markForCheck();
      },
      error: () => {
        this.saveError =
          'Could not save. Financial-record editing may still need setup review; your entries are preserved.';
        this.saving = false;
        this.cdr.markForCheck();
      },
    });
  }

  get creditAccounts(): Account[] {
    return this.filteredAccounts.filter((a) => a.type === 'credit');
  }

  get depositoryAccounts(): Account[] {
    return this.filteredAccounts.filter((a) => a.type === 'depository');
  }

  get loanAccounts(): Account[] {
    return this.filteredAccounts.filter((a) => a.type === 'loan');
  }

  get investmentAccounts(): Account[] {
    return this.filteredAccounts.filter((a) => a.type === 'investment');
  }

  getAccountTypeLabel(type: string): string {
    const labels: Record<string, string> = {
      depository: 'Bank Account',
      credit: 'Credit Card',
      investment: 'Investment',
      loan: 'Loan',
    };
    return labels[type] || type;
  }

  getBalanceInsight(account: Account): { label: string; amount: number } | null {
    if (account.availableBalance === null || account.currentBalance === null) return null;

    const delta = Number((account.currentBalance - account.availableBalance).toFixed(2));
    if (Math.abs(delta) < 0.01) return null;

    return {
      label: delta > 0 ? 'Pending / Holds' : 'Pending Credits',
      amount: Math.abs(delta),
    };
  }

  getCreditSummary(account: Account): { limit: number; utilization: number } | null {
    if (
      account.type !== 'credit' ||
      account.currentBalance === null ||
      account.creditLimit === null
    )
      return null;

    const limit = Number(account.creditLimit.toFixed(2));
    if (limit <= 0) return null;

    const utilization = Number(((Math.max(0, account.currentBalance) / limit) * 100).toFixed(1));
    return {
      limit,
      utilization,
    };
  }

  missingDebtDetails(account: Account): MissingDebtDetail[] {
    const fields: MissingDebtDetail[] = [
      { field: 'currentBalance', label: 'Balance' },
      { field: 'minimumPayment', label: 'Minimum payment' },
      { field: 'dueDayOfMonth', label: 'Due day' },
      { field: 'apr', label: 'APR' },
    ];
    if (account.type === 'credit') fields.push({ field: 'creditLimit', label: 'Credit limit' });
    return fields.filter(
      ({ field }) =>
        account[field] === null &&
        !(field === 'dueDayOfMonth' && (account.minimumPayment === 0 || account.dueDate)),
    );
  }

  reviewDebtDetails(account: Account): void {
    this.openEdit(account);
    const field = this.missingDebtDetails(account)[0]?.field ?? '';
    this.highlightedField = field;
    this.cdr.markForCheck();
    setTimeout(() => {
      if (this.editingId !== account.id) return;
      this.cdr.detectChanges();
      document.querySelector<HTMLElement>(`.edit-form [data-field="${field}"]`)?.focus();
    });
  }

  getUtilizationClass(utilization: number): 'low' | 'medium' | 'high' {
    if (utilization >= 70) return 'high';
    if (utilization >= 30) return 'medium';
    return 'low';
  }

  getDerivedAvailableCredit(): number | null {
    if (this.editForm.currentBalance === null) return null;
    if (this.editForm.creditLimit === null) return this.editForm.availableBalance;
    return Number((this.editForm.creditLimit - this.editForm.currentBalance).toFixed(2));
  }
}
