import { Account, AccountObservation, Prisma } from '@prisma/client';
import {
  decimal,
  projectAccount,
  totals,
  requireKnown,
  contentHash,
} from './financial-records.rules';
import { importPreview } from './financial-records.preview';
import { spendingDecision } from './financial-records.spending';
import { appendObservation } from './financial-records.repository';
import { FinancialRecordsController } from './financial-records.controller';
import { PrismaService } from '../prisma/prisma.service';
import { DebtService } from '../debt/debt.service';
import { PlaidService } from '../plaid/plaid.service';
import { ConfigService } from '@nestjs/config';
import { SnapshotService } from '../snapshot/snapshot.service';

const base = (overrides: Partial<Account> = {}) =>
  ({
    id: 'card-1',
    name: 'Fixture card',
    type: 'credit',
    subtype: null,
    plaidAccountId: 'provider-1',
    plaidItemId: null,
    institution: 'Fixture bank',
    currentBalance: 100,
    availableBalance: null,
    creditLimit: null,
    minimumPayment: 10,
    dueDayOfMonth: 8,
    apr: 12,
    updatedAt: new Date('2026-01-01'),
    createdAt: new Date('2026-01-01'),
    debtKind: null,
    currency: 'USD',
    owner: null,
    archivedAt: null,
    ...overrides,
  }) as Account;
const obs = (overrides: Partial<AccountObservation> = {}) =>
  ({
    id: 'obs-1',
    accountId: 'card-1',
    effectiveAt: new Date('2026-02-01'),
    recordedAt: new Date('2026-02-02'),
    source: 'fixture',
    verification: 'user_reported',
    fields: ['balance'],
    balance: new Prisma.Decimal('120.11'),
    availableBalance: null,
    creditLimit: null,
    minimumPayment: null,
    apr: null,
    dueDayOfMonth: null,
    dueDate: null,
    importBatchId: null,
    idempotencyKey: 'fixture-key',
    ...overrides,
  }) as AccountObservation;
const snapshot = {
  as_of: '2026-02-01',
  source: 'user_confirmed',
  mortgage_excluded: true,
  debts: [{ name: 'Fixture card', balance: '123.45', apr: null }],
};

describe('financial evidence', () => {
  it.each(['legacy', 'provider_undated'])(
    'preserves %s history without letting its later storage date override dated facts',
    (verification) => {
      const olderDated = obs({ fields: ['balance', 'apr'], apr: null });
      const fallback = obs({
        id: 'fallback',
        verification,
        effectiveAt: new Date('2026-03-01'),
        fields: ['balance', 'apr', 'minimumPayment'],
        balance: new Prisma.Decimal('999'),
        apr: new Prisma.Decimal('20'),
        minimumPayment: new Prisma.Decimal('25'),
      });
      const observations = [fallback, olderDated];
      const before = JSON.stringify(observations);
      const result = projectAccount(
        base(),
        observations,
        new Date('2026-04-01'),
      );
      expect(result.currentBalance).toBe(120.11);
      expect(result.apr).toBeNull();
      expect(result.minimumPayment).toBe(25);
      expect(result.fieldSources.minimumPayment.verification).toBe(
        verification,
      );
      expect(JSON.stringify(observations)).toBe(before);
      expect(
        projectAccount(base(), observations, new Date('2026-01-15'))
          .currentBalance,
      ).toBe(100);
    },
  );
  it('preserves source and recording timestamps separately in the account projection', () => {
    const observation = obs({
      effectiveAt: new Date('2026-10-10'),
      recordedAt: new Date('2026-10-12'),
      source: 'manual account edit',
    });
    const source = projectAccount(base(), [observation]).fieldSources
      .currentBalance;
    expect(source.effectiveAt).toEqual(new Date('2026-10-10'));
    expect(source.recordedAt).toEqual(new Date('2026-10-12'));
    expect(source.verification).toBe('user_reported');
  });
  it('stores decimal cents exactly and rejects invalid precision', () => {
    expect(decimal('0.10')).toBe('0.10');
    expect(decimal(null)).toBeNull();
    expect(() => decimal('1.001')).toThrow();
    expect(() => decimal('NaN')).toThrow();
    expect(
      totals([
        projectAccount(base({ currentBalance: 0.1 }), []),
        projectAccount(base({ id: 'second', currentBalance: 0.2 }), []),
      ]).creditCards,
    ).toBe('0.30');
  });
  it('explicit unknown replaces a fact while omitted fields preserve previous facts', () => {
    const result = projectAccount(base(), [
      obs({ fields: ['balance', 'apr'], balance: null, apr: null }),
    ]);
    expect(result.currentBalance).toBeNull();
    expect(result.apr).toBeNull();
    expect(result.minimumPayment).toBe(10);
    expect(totals([result]).missingBalances).toEqual(['card-1']);
    expect(() => requireKnown([result], ['currentBalance', 'apr'])).toThrow(
      'Forecast unavailable',
    );
  });
  it('older user facts never replace newer verified observations; ties favor verification', () => {
    const verified = obs({
      id: 'verified',
      verification: 'bank_verified',
      effectiveAt: new Date('2026-03-01'),
      balance: new Prisma.Decimal('80'),
    });
    expect(projectAccount(base(), [obs(), verified]).currentBalance).toBe(80);
    expect(
      projectAccount(base(), [
        obs({
          effectiveAt: verified.effectiveAt,
          recordedAt: new Date('2026-04-01'),
        }),
        verified,
      ]).currentBalance,
    ).toBe(80);
    expect(
      projectAccount(base(), [obs(), verified], new Date('2026-02-15'))
        .currentBalance,
    ).toBe(120.11);
  });
  it('does not backdate future cached values into historical months', () => {
    expect(
      projectAccount(
        base({ updatedAt: new Date('2026-05-01') }),
        [],
        new Date('2026-02-01'),
      ).currentBalance,
    ).toBeNull();
  });
  it('separates mortgage principal, nonmortgage debt and payment amounts', () => {
    const result = totals([
      projectAccount(base(), []),
      projectAccount(
        base({
          id: 'student',
          type: 'loan',
          subtype: 'student',
          currentBalance: 200,
        }),
        [],
      ),
      projectAccount(
        base({
          id: 'home',
          type: 'loan',
          subtype: 'mortgage',
          currentBalance: 1000,
        }),
        [],
      ),
    ]);
    expect(result.nonMortgageDebt).toBe('300.00');
    expect(result.mortgage).toBe('1000.00');
    expect(result.knownDebt).toBe('1300.00');
  });
  it('hashes identical reordered payloads identically', () => {
    expect(contentHash({ a: 1, b: null })).toBe(contentHash({ b: null, a: 1 }));
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 1, b: null }));
  });
  it('requires stable identity, even for identical names, and shows explicit unknown changes', () => {
    const accounts = [projectAccount(base(), [])];
    expect(importPreview(snapshot, accounts).rows[0].accountId).toBeNull();
    const preview = importPreview(snapshot, accounts, { '0': 'card-1' });
    expect(
      preview.rows[0].changes.find((c) => c.field === 'apr'),
    ).toMatchObject({ before: 12, after: null, previousValueKnown: true });
    expect(preview.activationAvailable).toBe(false);
    expect(() => importPreview(snapshot, accounts, { '0': 'missing' })).toThrow(
      'Mapped account',
    );
  });
  it('blocks older imported values and retains null promotional terms', () => {
    const account = projectAccount(base(), [
      obs({
        effectiveAt: new Date('2026-03-01'),
        verification: 'bank_verified',
      }),
    ]);
    const preview = importPreview(
      {
        ...snapshot,
        debts: [{ ...snapshot.debts[0], promotional_terms: null }],
      },
      [account],
      { '0': 'card-1' },
    );
    expect(preview.rows[0].changes[0].blocked).toBe(true);
    expect(preview.rows[0].promotionalTerms).toBeNull();
  });
  it('omitting APR creates no APR change; duplicate mappings fail', () => {
    const accounts = [projectAccount(base(), [])];
    const result = importPreview(
      { ...snapshot, debts: [{ name: 'Fixture', balance: 10 }] },
      accounts,
      { '0': 'card-1' },
    );
    expect(result.rows[0].changes.map((c) => c.field)).toEqual([
      'currentBalance',
    ]);
    expect(() =>
      importPreview(
        { ...snapshot, debts: [{ name: 'one' }, { name: 'two' }] },
        accounts,
        { '0': 'card-1', '1': 'card-1' },
      ),
    ).toThrow('Duplicate');
  });
  it('does not write import batches or activate financial records during preview', async () => {
    const prisma = {
      account: { findMany: jest.fn().mockResolvedValue([base()]) },
      financialImportBatch: { create: jest.fn() },
    };
    const controller = new FinancialRecordsController(
      prisma as unknown as PrismaService,
      {} as never,
      {} as never,
    );
    await controller.preview({ snapshot });
    expect(prisma.financialImportBatch.create).not.toHaveBeenCalled();
  });
  it('idempotent evidence retries do not create a second row; changed facts fail', async () => {
    const existing = obs();
    const tx = {
      accountObservation: {
        findUnique: jest.fn().mockResolvedValue(existing),
        create: jest.fn(),
      },
    };
    await appendObservation(
      tx as unknown as Prisma.TransactionClient,
      existing,
    );
    expect(tx.accountObservation.create).not.toHaveBeenCalled();
    await expect(
      appendObservation(tx as unknown as Prisma.TransactionClient, {
        ...existing,
        balance: 2,
      }),
    ).rejects.toThrow('different facts');
  });
});
describe('payment classification and retention', () => {
  const tx = { amount: 30, pending: false, category: 'GENERAL_MERCHANDISE' };
  it.each([
    'transfer',
    'debt_payment',
    'mortgage_payment',
    'escrow_component',
    'renovation_funding',
  ])('excludes %s from purchase spending', (kind) => {
    expect(spendingDecision(tx, kind)).toBe(false);
  });
  it('counts a card purchase once and never counts pending or removed transactions', () => {
    expect(spendingDecision(tx, 'spending')).toBe(true);
    expect(spendingDecision({ ...tx, pending: true }, 'spending')).toBe(false);
    expect(
      spendingDecision({ ...tx, providerRemovedAt: new Date() }, 'spending'),
    ).toBe(false);
    expect(
      spendingDecision({ ...tx, description: 'Credit card payment' }),
    ).toBe(false);
  });
  it('keeps source-linked movements out of spending even with an ordinary source category', () => {
    expect(spendingDecision({ ...tx, sourceTransfer: true })).toBe(false);
    expect(spendingDecision({ ...tx, sourceTransfer: true }, 'spending')).toBe(
      false,
    );
    expect(spendingDecision({ ...tx, sourceTransfer: false })).toBe(true);
  });
  it('disconnect never deletes accounts, transactions or snapshots', async () => {
    const prisma = {
      plaidItem: { update: jest.fn() },
      account: { deleteMany: jest.fn() },
      transaction: { deleteMany: jest.fn() },
      balanceSnapshot: { deleteMany: jest.fn() },
    };
    const service = new PlaidService(
      new ConfigService(),
      prisma as unknown as PrismaService,
      {} as SnapshotService,
    );
    await service.deleteItem('item-fixture');
    expect(prisma.plaidItem.update).toHaveBeenCalledWith({
      where: { id: 'item-fixture' },
      data: { status: 'DISCONNECTED', accessToken: '' },
    });
    expect(prisma.account.deleteMany).not.toHaveBeenCalled();
    expect(prisma.transaction.deleteMany).not.toHaveBeenCalled();
    expect(prisma.balanceSnapshot.deleteMany).not.toHaveBeenCalled();
  });
  it('unknown balances stay incomplete in debt summary', async () => {
    const prisma = {
      account: {
        findMany: jest.fn().mockResolvedValue([base({ currentBalance: null })]),
      },
    };
    const result = await new DebtService(
      prisma as unknown as PrismaService,
    ).getSummary();
    expect(result.netWorth).toBeNull();
    expect(result.totalDebt).toBeNull();
    expect(result.complete).toBe(false);
  });
  it('payoff cannot use unknown APR or minimum and never invents payments above budget', async () => {
    const prisma = {
      account: { findMany: jest.fn().mockResolvedValue([base({ apr: null })]) },
    };
    const service = new DebtService(prisma as unknown as PrismaService);
    await expect(service.calculatePayoffStrategy(50)).rejects.toThrow(
      'Forecast unavailable',
    );
    prisma.account.findMany.mockResolvedValue([base({ minimumPayment: 60 })]);
    await expect(service.calculatePayoffStrategy(50)).rejects.toThrow('below');
    prisma.account.findMany.mockResolvedValue([
      base({ apr: 0, minimumPayment: 10 }),
    ]);
    const result = await service.calculatePayoffStrategy(50);
    expect(result.avalancheOrder[0].monthsToPayoff).toBe(2);
    expect(result.avalancheOrder[0].interestPaid).toBe(0);
  });
});
