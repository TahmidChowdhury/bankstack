import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { AccountsComponent } from './accounts.component';
import { ApiService, Account } from '../services/api.service';

describe('AccountsComponent', () => {
  let component: AccountsComponent;
  let apiServiceSpy: {
    getAccounts: ReturnType<typeof vi.fn>;
    updateAccount: ReturnType<typeof vi.fn>;
  };

  const baseCreditAccount: Account = {
    id: 'acc-1',
    plaidAccountId: 'plaid-acc-1',
    name: 'Test Card',
    type: 'credit',
    subtype: 'credit card',
    institution: 'Test Bank',
    currentBalance: 500,
    availableBalance: 1500,
    creditLimit: 2000,
    minimumPayment: 25,
    dueDayOfMonth: 15,
    apr: 18.99,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  beforeEach(async () => {
    apiServiceSpy = { getAccounts: vi.fn(), updateAccount: vi.fn() };
    apiServiceSpy.getAccounts.mockReturnValue(of([]));

    await TestBed.configureTestingModule({
      imports: [AccountsComponent],
      providers: [provideRouter([]), { provide: ApiService, useValue: apiServiceSpy }],
    }).compileComponents();

    const fixture = TestBed.createComponent(AccountsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('derives available credit from credit limit and current balance', () => {
    component.editForm.currentBalance = 640.55;
    component.editForm.creditLimit = 2000;

    expect(component.getDerivedAvailableCredit()).toBe(1359.45);
  });

  it('uses the explicit saved limit and preserves utilization over 100 percent', () => {
    expect(component.getCreditSummary({ ...baseCreditAccount, creditLimit: 400 })).toEqual({
      limit: 400,
      utilization: 125,
    });
    expect(component.getCreditSummary({ ...baseCreditAccount, creditLimit: null })).toBeNull();
    expect(component.getCreditSummary({ ...baseCreditAccount, currentBalance: -10 })).toEqual({
      limit: 2000,
      utilization: 0,
    });
  });

  it('keeps known zero terms and lists only missing repayment details', () => {
    const account = {
      ...baseCreditAccount,
      currentBalance: 0,
      apr: 0,
      minimumPayment: 0,
      dueDayOfMonth: null,
      creditLimit: null,
    };
    expect(component.missingDebtDetails(account)).toEqual([
      { field: 'creditLimit', label: 'Credit limit' },
    ]);
  });

  it('shows missing terms without requiring details to be opened', () => {
    apiServiceSpy.getAccounts.mockReturnValue(
      of([{ ...baseCreditAccount, apr: null, creditLimit: null }]),
    );
    const fixture = TestBed.createComponent(AccountsComponent);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('.account-card.credit') as HTMLElement;
    expect(card.querySelector('.debt-essentials')?.textContent).toContain('Unknown');
    expect(card.querySelector('.missing-details')?.textContent).toContain('2 details to review');
    expect(card.querySelector('.unknown-usage')?.textContent).toContain('credit limit unknown');
    expect(card.querySelector('.payment-link')?.getAttribute('href')).toBe(
      '/dashboard?paymentAccount=acc-1',
    );
    fixture.destroy();
  });
  it('shows an exact due date without asking for an invented recurring due day', () => {
    const account = {
      ...baseCreditAccount,
      dueDayOfMonth: null,
      dueDate: '2027-02-05T00:00:00.000Z',
    };
    expect(component.missingDebtDetails(account)).toEqual([]);
    apiServiceSpy.getAccounts.mockReturnValue(of([account]));
    const fixture = TestBed.createComponent(AccountsComponent);
    fixture.detectChanges();
    const terms = fixture.nativeElement.querySelector('.debt-essentials');
    expect(terms.textContent).toContain('Due date');
    expect(terms.textContent).toContain('Feb 5, 2027');
    fixture.destroy();
  });

  it('opens the first missing term on the same stable account without saving', async () => {
    apiServiceSpy.getAccounts.mockReturnValue(of([{ ...baseCreditAccount, creditLimit: null }]));
    const fixture = TestBed.createComponent(AccountsComponent);
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.missing-details button') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.editingId).toBe(baseCreditAccount.id);
    expect(fixture.componentInstance.highlightedField).toBe('creditLimit');
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute('data-field')).toBe('creditLimit'),
    );
    expect(apiServiceSpy.updateAccount).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('saves credit accounts with derived availableBalance', () => {
    component.accounts = [baseCreditAccount];
    component.editForm = {
      name: baseCreditAccount.name,
      currentBalance: 900,
      availableBalance: 9999,
      creditLimit: 2500,
      apr: baseCreditAccount.apr,
      minimumPayment: baseCreditAccount.minimumPayment,
      dueDayOfMonth: baseCreditAccount.dueDayOfMonth,
    };

    const returnedAccount: Account = {
      ...baseCreditAccount,
      currentBalance: 900,
      creditLimit: 2500,
      availableBalance: 1600,
    };

    apiServiceSpy.updateAccount.mockReturnValue(of(returnedAccount));

    component.saveEdit(baseCreditAccount);

    expect(apiServiceSpy.updateAccount).toHaveBeenCalled();
    const [, payload] = apiServiceSpy.updateAccount.mock.calls.at(-1)!;
    expect(payload.availableBalance).toBe(1600);
  });
  it('preserves cleared balances as unknown and does not derive credit from them', () => {
    component.openEdit(baseCreditAccount);
    component.editForm.currentBalance = null;
    apiServiceSpy.updateAccount.mockReturnValue(of({ ...baseCreditAccount, currentBalance: null }));
    expect(component.getDerivedAvailableCredit()).toBeNull();
    component.saveEdit(baseCreditAccount);
    expect(apiServiceSpy.updateAccount.mock.calls.at(-1)![1].currentBalance).toBeNull();
    expect(component.getCreditSummary({ ...baseCreditAccount, currentBalance: null })).toBeNull();
  });
  it('renders unknown balances and loan principals without substituting zero', () => {
    const fixture = TestBed.createComponent(AccountsComponent);
    apiServiceSpy.getAccounts.mockReturnValue(
      of([
        { ...baseCreditAccount, currentBalance: null },
        {
          ...baseCreditAccount,
          id: 'loan',
          type: 'loan',
          currentBalance: null,
          apr: null,
          minimumPayment: null,
        },
      ]),
    );
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Unknown');
    expect(fixture.nativeElement.textContent).toContain('Principal: Unknown');
  });
});

describe('account edit provenance', () => {
  it('does not reassert unchanged balance facts when only APR changes', async () => {
    const api = {
      getAccounts: vi.fn(() => of([])),
      updateAccount: vi.fn((id, payload) => of({ id, ...payload })),
    };
    await TestBed.configureTestingModule({
      imports: [AccountsComponent],
      providers: [{ provide: ApiService, useValue: api }],
    }).compileComponents();
    const fixture = TestBed.createComponent(AccountsComponent);
    const c = fixture.componentInstance;
    const a = {
      id: 'loan',
      name: 'Synthetic loan',
      type: 'loan',
      currentBalance: 100,
      availableBalance: null,
      creditLimit: null,
      apr: null,
      minimumPayment: 10,
      dueDayOfMonth: 15,
    } as Account;
    c.openEdit(a);
    c.editForm.apr = 0;
    c.saveEdit(a);
    expect(api.updateAccount).toHaveBeenCalledWith('loan', { apr: 0 });
    fixture.destroy();
  });
  it('never uses sync or manual edit time as a balance source date', async () => {
    await TestBed.configureTestingModule({
      imports: [AccountsComponent],
      providers: [{ provide: ApiService, useValue: { getAccounts: () => of([]) } }],
    }).compileComponents();
    const c = TestBed.createComponent(AccountsComponent).componentInstance;
    const a = {
      lastSyncedAt: '2026-10-11T00:00:00Z',
      fieldSources: {
        currentBalance: {
          effectiveAt: '2026-10-12T00:00:00Z',
          recordedAt: '2026-10-12T00:00:00Z',
          source: 'manual account edit',
          verification: 'user_reported',
        },
      },
    } as unknown as Account;
    expect(c.balanceSourceDate(a)).toBeNull();
    expect(c.manualDate(a)).toBe('2026-10-12T00:00:00Z');
    a.fieldSources!['currentBalance'].verification = 'bank_verified';
    a.fieldSources!['currentBalance'].source = 'Statement';
    a.fieldSources!['currentBalance'].effectiveAt = '2026-10-10T00:00:00Z';
    expect(c.balanceSourceDate(a)).toBe('2026-10-10T00:00:00Z');
  });
});

describe('attention navigation', () => {
  it('opens a loan by stable ID and focuses the highlighted missing field', async () => {
    const { ActivatedRoute, convertToParamMap } = await import('@angular/router');
    const api = {
      getAccounts: vi.fn(() =>
        of([
          {
            id: 'loan-1',
            name: 'Synthetic loan',
            institution: 'Fixture',
            type: 'loan',
            currentBalance: null,
            availableBalance: null,
            creditLimit: null,
            apr: null,
            minimumPayment: null,
            dueDayOfMonth: null,
          },
        ]),
      ),
      updateAccount: vi.fn(),
    };
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    await TestBed.configureTestingModule({
      imports: [AccountsComponent],
      providers: [
        { provide: ApiService, useValue: api },
        {
          provide: ActivatedRoute,
          useValue: { queryParamMap: of(convertToParamMap({ account: 'loan-1', field: 'apr' })) },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(AccountsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('data-field')).toBe('apr'));
    expect(fixture.componentInstance.editingId).toBe('loan-1');
    expect(
      fixture.nativeElement.querySelector('.field-highlight input').getAttribute('data-field'),
    ).toBe('apr');
    expect(api.updateAccount).not.toHaveBeenCalled();
    fixture.destroy();
    HTMLElement.prototype.scrollIntoView = originalScroll;
  });
});

describe('available funds confirmation', () => {
  it('records unchanged available funds only when explicitly checked again', () => {
    const bank: Account = {
      id: 'synthetic-bank',
      plaidAccountId: null,
      name: 'Synthetic checking',
      type: 'depository',
      subtype: 'checking',
      institution: 'Fixture',
      currentBalance: 500,
      availableBalance: 200,
      creditLimit: null,
      minimumPayment: null,
      dueDayOfMonth: null,
      apr: null,
      createdAt: '2026-10-01',
      updatedAt: '2026-10-01',
    };
    const api = { updateAccount: vi.fn(() => of(bank)) };
    const c = new AccountsComponent(
      api as unknown as ApiService,
      { markForCheck: vi.fn() } as never,
      null,
    );
    c.openEdit(bank);
    c.saveEdit(bank);
    expect(api.updateAccount).not.toHaveBeenCalled();
    c.openEdit(bank);
    c.confirmAvailableBalance = true;
    c.saveEdit(bank);
    expect(api.updateAccount).toHaveBeenCalledWith(bank.id, { availableBalance: 200 });
    c.openEdit(bank);
    expect(c.confirmAvailableBalance).toBe(false);
  });
});
