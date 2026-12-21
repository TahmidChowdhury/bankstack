import { PrismaService } from '../prisma/prisma.service';
import {
  hasSourceTransfer,
  observedSpending,
} from './financial-records.spending';

describe('imported transaction spending evidence', () => {
  const row = {
    amount: 30,
    date: new Date('2026-09-20T00:00:00Z'),
    pending: false,
    category: 'OTHER / OTHER_OTHER',
    merchantName: 'Synthetic purchase',
    description: null,
    providerRemovedAt: null,
    classifications: [],
    importedSource: null,
  };

  it('recognizes either preserved source relationship without requiring a paired local transaction', () => {
    expect(hasSourceTransfer({})).toBe(false);
    expect(hasSourceTransfer({ importedSource: null })).toBe(false);
    expect(
      hasSourceTransfer({
        importedSource: {
          transferAccountId: null,
          transferTransactionId: null,
        },
      }),
    ).toBe(false);
    expect(
      hasSourceTransfer({
        importedSource: {
          transferAccountId: 'source-account',
          transferTransactionId: null,
        },
      }),
    ).toBe(true);
    expect(
      hasSourceTransfer({
        importedSource: {
          transferAccountId: null,
          transferTransactionId: 'source-transaction',
        },
      }),
    ).toBe(true);
  });

  it.each(['true', 'false'])(
    'excludes movements using supported evidence when financial record editing is %s',
    async (enabled) => {
      const before = process.env.FINANCIAL_RECORDS_ENABLED;
      process.env.FINANCIAL_RECORDS_ENABLED = enabled;
      try {
        const {
          importedSource: _source,
          classifications: _classifications,
          providerRemovedAt: _removed,
          ...legacyRow
        } = row;
        const supportedRow = enabled === 'true' ? row : legacyRow;
        const findMany = jest.fn().mockResolvedValue([
          supportedRow,
          enabled === 'true'
            ? {
                ...row,
                importedSource: {
                  transferAccountId: 'source-account',
                  transferTransactionId: null,
                },
              }
            : {
                ...legacyRow,
                category: 'transfers / transfers_other_transfer_out',
              },
          { ...supportedRow, pending: true },
          { ...supportedRow, amount: -30, category: 'income / income_salary' },
        ]);
        const rows = await observedSpending(
          { transaction: { findMany } } as unknown as PrismaService,
          new Date('2026-09-01T00:00:00Z'),
          new Date('2026-09-30T23:59:59Z'),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].sourceTransfer).toBe(false);
        const select = findMany.mock.calls[0][0].select;
        if (enabled === 'true')
          expect(select.importedSource).toEqual({
            select: { transferAccountId: true, transferTransactionId: true },
          });
        else {
          expect(select.importedSource).toBeUndefined();
          expect(select.classifications).toBeUndefined();
          expect(select.providerRemovedAt).toBeUndefined();
        }
      } finally {
        if (before === undefined) delete process.env.FINANCIAL_RECORDS_ENABLED;
        else process.env.FINANCIAL_RECORDS_ENABLED = before;
      }
    },
  );
});
