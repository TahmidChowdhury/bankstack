import { PlaidService } from './plaid.service';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { SnapshotService } from '../snapshot/snapshot.service';

describe('Plaid funding evidence', () => {
  function fixture() {
    const tx = {
      $queryRaw: jest.fn(),
      account: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'fixture' }),
        update: jest.fn(),
      },
      accountObservation: {
        count: jest.fn().mockResolvedValue(1),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }) => data),
      },
    };
    const prisma = {
      $transaction: jest.fn().mockImplementation((fn) => fn(tx)),
      plaidItem: { update: jest.fn() },
      account: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const service = new PlaidService(
      {
        get: jest.fn((_key, fallback) => fallback),
      } as unknown as ConfigService,
      prisma as unknown as PrismaService,
      {} as SnapshotService,
    );
    const internal = service as unknown as {
      captureProviderBalance: (
        id: string,
        balances: {
          current: number | null;
          available: number | null;
          limit: number | null;
          last_updated_datetime?: string | null;
        },
      ) => Promise<void>;
      syncItem: (
        id: string,
        token: string,
        cursor: null,
      ) => Promise<{ balanceErrors: string[] }>;
      plaidClient: { transactionsSync: jest.Mock; accountsGet: jest.Mock };
    };
    return { service, internal, tx, prisma };
  }
  it.each([undefined, null, 'invalid', '2999-01-01T00:00:00Z'])(
    'does not turn an absent/invalid/future balance timestamp into fresh available evidence (%s)',
    async (timestamp) => {
      const { internal, tx } = fixture();
      await internal.captureProviderBalance('fixture', {
        current: 500,
        available: null,
        limit: null,
        last_updated_datetime: timestamp,
      });
      expect(tx.accountObservation.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          verification: 'provider_undated',
          availableBalance: null,
          source: 'Plaid cached balance; source observation date unknown',
        }),
      });
      expect(tx.account.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ availableBalance: null }),
        }),
      );
    },
  );
  it('preserves a provider balance update date instead of the sync/retrieval date', async () => {
    const { internal, tx } = fixture();
    await internal.captureProviderBalance('fixture', {
      current: 500,
      available: 420,
      limit: null,
      last_updated_datetime: '2025-01-01T15:00:00Z',
    });
    expect(tx.accountObservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        verification: 'provider_reported',
        effectiveAt: new Date('2025-01-01T15:00:00Z'),
        availableBalance: '420.00',
      }),
    });
  });
  it('reports balance refresh failure even when transactions successfully sync', async () => {
    const { internal } = fixture();
    internal.plaidClient.transactionsSync = jest.fn().mockResolvedValue({
      data: {
        added: [],
        modified: [],
        removed: [],
        next_cursor: 'fixture-cursor',
        has_more: false,
      },
    });
    internal.plaidClient.accountsGet = jest
      .fn()
      .mockRejectedValue(new Error('Synthetic failure'));
    const result = await internal.syncItem('fixture', 'synthetic-token', null);
    expect(result.balanceErrors.join(' ')).toContain(
      'available funds were not refreshed',
    );
  });
  it('disconnects without deleting account or transaction history', async () => {
    const { service, prisma } = fixture();
    await service.deleteItem('fixture');
    expect(prisma.plaidItem.update).toHaveBeenCalledWith({
      where: { id: 'fixture' },
      data: { status: 'DISCONNECTED', accessToken: '' },
    });
  });
  it('does not advance the cursor when a transaction has no local account', async () => {
    const { internal, prisma } = fixture();
    internal.plaidClient.transactionsSync = jest.fn().mockResolvedValue({
      data: {
        added: [
          { account_id: 'missing-fixture', transaction_id: 'synthetic-tx' },
        ],
        modified: [],
        removed: [],
        next_cursor: 'must-not-save',
        has_more: false,
      },
    });
    await expect(
      internal.syncItem('fixture', 'synthetic-token', null),
    ).rejects.toThrow('cursor was not advanced');
    expect(prisma.plaidItem.update).not.toHaveBeenCalled();
  });
});
