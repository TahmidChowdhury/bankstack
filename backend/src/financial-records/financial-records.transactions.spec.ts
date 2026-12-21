import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  parseFinancialContextTransactions,
  type FinancialContextJsonObject,
} from './financial-records.transactions';

function fixture() {
  const row = (
    transaction_id: string,
    account_id: string,
    amount: number,
    date: string,
    extra: Record<string, unknown> = {},
  ) => ({
    transaction_id,
    account_id,
    item_id: `source-item-${account_id}`,
    amount,
    normalized_amount: -amount,
    iso_currency_code: 'USD',
    date,
    datetime: date,
    posted_datetime: date,
    pending: false,
    name: 'Synthetic transaction',
    merchant_name: 'Synthetic merchant',
    personal_finance_category_primary: 'shopping',
    personal_finance_category_detailed: 'shopping_general',
    personal_finance_category_confidence_level: 'HIGH',
    transfer_to_account_id: null as string | null,
    transfer_transaction_id: null as string | null,
    transfer_counterparty_entity_id: null,
    category: null,
    category_id: null,
    ...extra,
  });
  return {
    schema_version: '1.0',
    generated_at: '2025-02-20',
    timezone: 'America/New_York',
    currency: 'USD',
    purpose: 'Synthetic café evidence ☕',
    accounts: [
      {
        provider_account_id: 'source-checking',
        stable_id: 'synthetic-checking',
        institution: 'Synthetic institution',
        name: 'Synthetic checking',
        transactions_in_export: 3,
        observed_transaction_range: {
          earliest: '2025-02-10',
          latest: '2025-02-19',
        },
      },
      {
        provider_account_id: 'source-saving',
        stable_id: 'synthetic-saving',
        institution: 'Synthetic institution',
        name: 'Synthetic saving',
        transactions_in_export: 1,
        observed_transaction_range: {
          earliest: '2025-02-11',
          latest: '2025-02-11',
        },
      },
      {
        provider_account_id: 'source-mechanism',
        stable_id: 'synthetic-mechanism',
        institution: 'Synthetic institution',
        name: 'Synthetic payment mechanism',
        transactions_in_export: 0,
        observed_transaction_range: null,
      },
    ],
    transactions: {
      range_start: '2025-02-01',
      range_end: '2025-02-20',
      count: 4,
      provider_sign_convention: 'positive=outflow, negative=inflow',
      rows: [
        row('transfer-out', 'source-checking', 31.25, '2025-02-10', {
          transfer_to_account_id: 'source-saving',
          transfer_transaction_id: 'transfer-in',
          transfer_counterparty_entity_id: 'synthetic-entity',
          personal_finance_category_primary: 'transfers',
          personal_finance_category_detailed: 'transfers_account_transfer_out',
        }),
        row('transfer-in', 'source-saving', -31.25, '2025-02-11', {
          transfer_to_account_id: 'source-checking',
          transfer_transaction_id: 'transfer-out',
          personal_finance_category_primary: 'transfers',
          personal_finance_category_detailed: 'transfers_account_transfer_in',
        }),
        row('payroll', 'source-checking', -1876.54, '2025-02-15', {
          name: 'Example Employer salary',
          merchant_name: 'Example Employer',
          personal_finance_category_primary: 'income',
          personal_finance_category_detailed: 'income_salary',
          datetime: '2025-02-15T01:32:00-05:00',
          posted_datetime: '2025-02-16T06:32:00Z',
        }),
        row('purchase', 'source-checking', 12.3, '2025-02-19', {
          pending: true,
          name: 'Synthetic café ☕',
          category: ['Food', 'Coffee'],
          category_id: 123456.0,
          extension_field: { keep: [null, false, 0, 'source detail'] },
        }),
      ],
    },
  };
}

const parse = (source = fixture()) =>
  parseFinancialContextTransactions(JSON.stringify(source, null, 2));
const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');

describe('financial-context transaction adapter', () => {
  it('retains the original source, row bytes, source IDs and independent date precision', () => {
    const source = JSON.stringify(fixture(), null, 2)
      .replace('"amount": 12.3', '"amount": 12.30')
      .replace('"normalized_amount": -12.3', '"normalized_amount": -12.300');
    const result = parseFinancialContextTransactions(source);
    expect(result.sourceNamespace).toBe('chatgpt_finances');
    expect(result.rawUTF8).toBe(source);
    expect(result.sourceSha256).toBe(digest(source));
    expect(result.rows).toHaveLength(4);
    const row = result.rows[3];
    const bytes = Buffer.from(source).subarray(
      row.sourceByteStart,
      row.sourceByteEndExclusive,
    );
    expect(bytes.toString()).toBe(row.rawUTF8);
    expect(row.rawUTF8).toContain('"amount": 12.30');
    expect(row.rawUTF8).toContain('"normalized_amount": -12.300');
    expect(row.rawSha256).toBe(digest(bytes));
    expect(row.raw).toEqual(fixture().transactions.rows[3]);
    expect(row.raw.extension_field).toEqual({
      keep: [null, false, 0, 'source detail'],
    });
    expect(row.sourceJsonPointer).toBe('/transactions/rows/3');
    expect(row.sourceItemId).toBe('source-item-source-checking');
    expect(row.sourceAccountId).toBe('source-checking');
    expect(row.sourceStableAccountId).toBe('synthetic-checking');
    expect(row.sourceTransactionId).toBe('purchase');
    expect(row.sourceDate).toBe('2025-02-19');
    expect(row.sourceDatetime).toBe('2025-02-19');
    expect(row.sourceDatetimePrecision).toBe('date');
    expect(result.rows[2].sourceDatetime).toBe('2025-02-15T01:32:00-05:00');
    expect(result.rows[2].sourceDatetimePrecision).toBe('timestamp');
    expect(result.rows[2].sourcePostedDatetime).toBe('2025-02-16T06:32:00Z');
    expect(result.rows[2].sourcePostedDatetimePrecision).toBe('timestamp');
  });

  it('uses positive outflows and detailed original categories in the native projection', () => {
    const result = parse();
    expect(result.rows[3].amountDecimal).toBe('12.30');
    expect(result.rows[3].normalizedAmountDecimal).toBe('-12.30');
    expect(result.rows[3].projection).toEqual({
      amount: 12.3,
      date: new Date('2025-02-19T00:00:00.000Z'),
      merchantName: 'Synthetic merchant',
      description: 'Synthetic café ☕',
      category: 'shopping | shopping_general | ["Food","Coffee"]',
      pending: true,
    });
    expect(result.rows[2].projection.amount).toBe(-1876.54);
    expect(result.rows[2].projection.category).toBe('income | income_salary');
    expect(result.rows[0].categoryPrimary).toBe('transfers');
    expect(result.rows[0].categoryConfidence).toBe('HIGH');
    expect(result.rows[0].projection.category).toBe(
      'transfers | transfers_account_transfer_out',
    );
  });

  it('preserves reciprocal transfer IDs and different original transaction dates', () => {
    const result = parse();
    expect(result.rows[0].transferToSourceAccountId).toBe('source-saving');
    expect(result.rows[0].transferSourceTransactionId).toBe('transfer-in');
    expect(result.rows[0].transferCounterpartyEntityId).toBe(
      'synthetic-entity',
    );
    expect(result.rows[1].transferSourceTransactionId).toBe('transfer-out');
    expect(result.rows[0].sourceDate).toBe('2025-02-10');
    expect(result.rows[1].sourceDate).toBe('2025-02-11');
  });

  it('permits destination-only transfer evidence without inventing a missing counterpart', () => {
    const source = fixture();
    source.transactions.rows[0].transfer_transaction_id = null;
    source.transactions.rows[1].transfer_transaction_id = null;
    const result = parse(source);
    expect(result.rows[0].transferToSourceAccountId).toBe('source-saving');
    expect(result.rows[0].transferSourceTransactionId).toBeNull();
  });

  it('keeps coverage unreviewed and distinguishes absent rows from verified zero activity', () => {
    const result = parse();
    expect(result.coverage.reviewed).toBe(false);
    expect(result.coverage.perAccount[0]).toEqual({
      sourceAccountId: 'source-checking',
      declaredCount: 3,
      exportedCount: 3,
      observedStart: '2025-02-10',
      observedEnd: '2025-02-19',
      coverageStatus: 'unreviewed',
    });
    expect(result.coverage.perAccount[2]).toEqual({
      sourceAccountId: 'source-mechanism',
      declaredCount: 0,
      exportedCount: 0,
      observedStart: null,
      observedEnd: null,
      coverageStatus: 'no_exported_rows',
    });
  });

  it('does not replace an explicitly unknown timestamp or add mapping/funding assumptions', () => {
    const source = fixture();
    const row = source.transactions
      .rows[3] as unknown as FinancialContextJsonObject;
    row.datetime = null;
    delete row.posted_datetime;
    const result = parse(source);
    expect(result.rows[3].sourceDatetime).toBeNull();
    expect(result.rows[3].sourceDatetimePrecision).toBe('unknown');
    expect(result.rows[3].sourcePostedDatetime).toBeNull();
    expect(result.rows[3].sourcePostedDatetimePrecision).toBe('unknown');
    expect(result.rows[3]).not.toHaveProperty('accountId');
    expect(result.rows[3]).not.toHaveProperty('fundingAccountId');
    expect(result.rows[3].raw).not.toHaveProperty('posted_datetime');
  });

  it('retains explicitly unknown account coverage declarations without turning them into zero', () => {
    const source = fixture();
    const account = source.accounts[0] as unknown as FinancialContextJsonObject;
    account.transactions_in_export = null;
    account.observed_transaction_range = null;
    const result = parse(source);
    expect(result.accounts[0].raw.transactions_in_export).toBeNull();
    expect(result.accounts[0].raw.observed_transaction_range).toBeNull();
    expect(result.coverage.perAccount[0]).toEqual({
      sourceAccountId: 'source-checking',
      declaredCount: null,
      exportedCount: 3,
      observedStart: '2025-02-10',
      observedEnd: '2025-02-19',
      coverageStatus: 'unreviewed',
    });
    expect(result.coverage.reviewed).toBe(false);
  });

  it('uses semantic hashes for repeated source rows with reordered JSON keys', () => {
    const original = fixture();
    const reordered = fixture();
    reordered.transactions.rows[0] = Object.fromEntries(
      Object.entries(original.transactions.rows[0]).reverse(),
    ) as (typeof reordered.transactions.rows)[number];
    const left = parse(original);
    const right = parse(reordered);
    expect(left.rows[0].semanticSha256).toBe(right.rows[0].semanticSha256);
    expect(left.rows[0].rawSha256).not.toBe(right.rows[0].rawSha256);
    expect(left.sourceSha256).not.toBe(right.sourceSha256);
  });

  it.each([
    [
      'duplicate transaction IDs',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].transaction_id = 'payroll';
      },
    ],
    [
      'duplicate source account IDs',
      (source: ReturnType<typeof fixture>) => {
        source.accounts[1].provider_account_id = 'source-checking';
      },
    ],
    [
      'duplicate stable account IDs',
      (source: ReturnType<typeof fixture>) => {
        source.accounts[1].stable_id = 'synthetic-checking';
      },
    ],
    [
      'undeclared account',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].account_id = 'not-declared';
      },
    ],
    [
      'unknown transfer account',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[0].transfer_to_account_id = 'not-declared';
      },
    ],
    [
      'missing transfer counterpart',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[0].transfer_transaction_id = 'not-declared';
      },
    ],
    [
      'nonreciprocal transfer',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[1].transfer_transaction_id = null;
      },
    ],
    [
      'conflicting transfer amounts',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[1].amount = -30;
        source.transactions.rows[1].normalized_amount = 30;
      },
    ],
    [
      'invalid date',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].date = '2025-02-30';
      },
    ],
    [
      'date outside source range',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].date = '2025-03-01';
      },
    ],
    [
      'invalid source datetime',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].datetime = '2025-02-30T00:00:00Z';
      },
    ],
    [
      'undated time zone',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].datetime = '2025-02-19T01:30:00';
      },
    ],
    [
      'fractional cents',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].amount = 12.345;
      },
    ],
    [
      'unsafe amount',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].amount = 100000000000000;
      },
    ],
    [
      'wrong normalized sign',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].normalized_amount = 12.3;
      },
    ],
    [
      'unsupported sign convention',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.provider_sign_convention = 'positive=inflow';
      },
    ],
    [
      'non-USD currency',
      (source: ReturnType<typeof fixture>) => {
        source.currency = 'EUR';
      },
    ],
    [
      'mixed currency',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.rows[3].iso_currency_code = 'EUR';
      },
    ],
    [
      'source count mismatch',
      (source: ReturnType<typeof fixture>) => {
        source.transactions.count++;
      },
    ],
    [
      'account count mismatch',
      (source: ReturnType<typeof fixture>) => {
        source.accounts[0].transactions_in_export++;
      },
    ],
    [
      'account date range mismatch',
      (source: ReturnType<typeof fixture>) => {
        source.accounts[0].observed_transaction_range!.earliest = '2025-02-01';
      },
    ],
    [
      'invalid generated date',
      (source: ReturnType<typeof fixture>) => {
        source.generated_at = '2025-02-29';
      },
    ],
    [
      'invalid time zone',
      (source: ReturnType<typeof fixture>) => {
        source.timezone = 'not/a/timezone';
      },
    ],
  ])('rejects %s without mutating source records', (_label, mutate) => {
    const source = fixture();
    mutate(source);
    const before = JSON.stringify(source);
    expect(() => parse(source)).toThrow(BadRequestException);
    expect(JSON.stringify(source)).toBe(before);
  });

  it('rejects nonboolean pending indicators instead of treating them as posted', () => {
    const source = fixture();
    const row = source.transactions
      .rows[3] as unknown as FinancialContextJsonObject;
    row.pending = 'false';
    expect(() => parse(source)).toThrow('pending must be a boolean');
  });

  it('rejects invalid or ambiguous JSON rather than accepting its final duplicate value', () => {
    expect(() => parseFinancialContextTransactions('{')).toThrow(
      'not valid JSON',
    );
    const source = JSON.stringify(fixture()).replace(
      '"pending":false',
      '"pending":true,"pending":false',
    );
    expect(() => parseFinancialContextTransactions(source)).toThrow(
      'duplicate JSON object keys',
    );
    const escapedKey = JSON.stringify(fixture()).replace(
      '"pending":false',
      '"pending":true,"pend\\u0069ng":false',
    );
    expect(() => parseFinancialContextTransactions(escapedKey)).toThrow(
      'duplicate JSON object keys',
    );
  });

  it('rejects nonfinite JSON numbers without losing their lexical evidence to null', () => {
    const source = JSON.stringify(fixture()).replace(
      '"category_id":null',
      '"category_id":1e400',
    );
    expect(() => parseFinancialContextTransactions(source)).toThrow(
      'JSON numbers must be finite',
    );
  });

  it('permits a valid empty transaction source without manufacturing activity or coverage', () => {
    const source = fixture();
    source.transactions.rows = [];
    source.transactions.count = 0;
    for (const account of source.accounts) {
      account.transactions_in_export = 0;
      account.observed_transaction_range = null;
    }
    const result = parse(source);
    expect(result.rows).toEqual([]);
    expect(result.coverage.reviewed).toBe(false);
    expect(
      result.coverage.perAccount.every(
        (account) => account.coverageStatus === 'no_exported_rows',
      ),
    ).toBe(true);
  });
});
