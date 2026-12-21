import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export type FinancialContextJsonValue =
  | string
  | number
  | boolean
  | null
  | FinancialContextJsonValue[]
  | { [key: string]: FinancialContextJsonValue };
export type FinancialContextJsonObject = {
  [key: string]: FinancialContextJsonValue;
};

export const FINANCIAL_CONTEXT_TRANSACTION_NAMESPACE = 'chatgpt_finances';

export interface FinancialContextTransactionProjection {
  /** The provider's positive-outflow convention, also used by Transaction. */
  amount: number;
  /** A calendar-day key, not a claimed source timestamp. */
  date: Date;
  merchantName: string | null;
  description: string | null;
  category: string | null;
  pending: boolean;
}

export interface FinancialContextTransactionRow {
  sourceIndex: number;
  sourceJsonPointer: string;
  sourceByteStart: number;
  sourceByteEndExclusive: number;
  rawUTF8: string;
  raw: FinancialContextJsonObject;
  rawSha256: string;
  /** Ignores object-key order; rawSha256 and rawUTF8 preserve the exact source. */
  semanticSha256: string;
  sourceItemId: string;
  sourceAccountId: string;
  sourceStableAccountId: string;
  sourceTransactionId: string;
  amountDecimal: string;
  normalizedAmountDecimal: string;
  currency: string;
  sourceDate: string;
  sourceDatetime: string | null;
  sourceDatetimePrecision: 'date' | 'timestamp' | 'unknown';
  sourcePostedDatetime: string | null;
  sourcePostedDatetimePrecision: 'date' | 'timestamp' | 'unknown';
  pending: boolean;
  categoryPrimary: string | null;
  categoryDetailed: string | null;
  categoryConfidence: string | null;
  transferToSourceAccountId: string | null;
  transferSourceTransactionId: string | null;
  transferCounterpartyEntityId: string | null;
  projection: FinancialContextTransactionProjection;
}

export interface FinancialContextTransactionAccount {
  sourceAccountId: string;
  sourceStableAccountId: string;
  institution: string;
  name: string;
  raw: FinancialContextJsonObject;
}

export interface FinancialContextTransactionPackage {
  sourceNamespace: typeof FINANCIAL_CONTEXT_TRANSACTION_NAMESPACE;
  sourceSha256: string;
  schemaVersion: string;
  generatedOn: string;
  timezone: string;
  currency: string;
  rawUTF8: string;
  accounts: FinancialContextTransactionAccount[];
  rows: FinancialContextTransactionRow[];
  coverage: {
    declaredRangeStart: string;
    declaredRangeEnd: string;
    /** Import success and first/last activity never establish complete coverage. */
    reviewed: false;
    perAccount: {
      sourceAccountId: string;
      declaredCount: number | null;
      exportedCount: number;
      observedStart: string | null;
      observedEnd: string | null;
      coverageStatus: 'unreviewed' | 'no_exported_rows';
    }[];
  };
}

function fail(message: string): never {
  throw new BadRequestException(`Invalid transaction snapshot: ${message}`);
}

function record(value: unknown, field: string): FinancialContextJsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail(`${field} must be an object.`);
  return value as FinancialContextJsonObject;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim())
    fail(`${field} must be a nonempty string.`);
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') fail(`${field} must be a string or null.`);
  return value;
}

function day(value: unknown, field: string): string {
  const source = text(value, field);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(source))
    fail(`${field} must be a calendar date.`);
  const date = new Date(`${source}T00:00:00.000Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== source
  )
    fail(`${field} is not a valid calendar date.`);
  return source;
}

function datetime(
  value: unknown,
  field: string,
): { value: string | null; precision: 'date' | 'timestamp' | 'unknown' } {
  const source = nullableText(value, field);
  if (source === null) return { value: null, precision: 'unknown' };
  if (/^\d{4}-\d{2}-\d{2}$/.test(source))
    return { value: day(source, field), precision: 'date' };
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      source,
    ) ||
    !Number.isFinite(Date.parse(source))
  )
    fail(`${field} must be a calendar date or an ISO timestamp with a zone.`);
  // Date.parse can normalize impossible dates; validate its written day too.
  day(source.slice(0, 10), field);
  return { value: source, precision: 'timestamp' };
}

function money(value: unknown, field: string): string {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isSafeInteger(Math.round(value * 100)) ||
    Math.abs(value * 100 - Math.round(value * 100)) > 0.000001
  )
    fail(`${field} must be a finite amount with at most two decimal places.`);
  return value.toFixed(2);
}

const hash = (value: string) =>
  createHash('sha256').update(value, 'utf8').digest('hex');

function canonical(value: FinancialContextJsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

interface SourceSpan {
  start: number;
  end: number;
}

/** JSON.parse validates syntax first; this pass retains lexical rows and rejects duplicate keys. */
function sourceRowSpans(source: string): SourceSpan[] {
  let cursor = 0;
  const rows: SourceSpan[] = [];
  const whitespace = () => {
    while (/\s/.test(source[cursor] ?? '') && cursor < source.length) cursor++;
  };
  const stringToken = () => {
    const start = cursor++;
    while (cursor < source.length) {
      const character = source[cursor++];
      if (character === '\\') cursor++;
      else if (character === '"') return source.slice(start, cursor);
    }
    return fail('unterminated string.');
  };
  const visit = (path: (string | number)[], depth: number) => {
    if (depth > 100) fail('JSON nesting exceeds the supported depth.');
    whitespace();
    const start = cursor;
    if (source[cursor] === '{') {
      cursor++;
      whitespace();
      const seen = new Set<string>();
      while (source[cursor] !== '}') {
        whitespace();
        const key = JSON.parse(stringToken()) as string;
        if (seen.has(key)) fail('duplicate JSON object keys are not allowed.');
        seen.add(key);
        whitespace();
        cursor++; // colon; syntax has already been checked
        visit([...path, key], depth + 1);
        whitespace();
        if (source[cursor] === ',') cursor++;
      }
      cursor++;
    } else if (source[cursor] === '[') {
      cursor++;
      whitespace();
      let index = 0;
      while (source[cursor] !== ']') {
        visit([...path, index++], depth + 1);
        whitespace();
        if (source[cursor] === ',') cursor++;
      }
      cursor++;
    } else if (source[cursor] === '"') stringToken();
    else {
      while (cursor < source.length && !/[\s,}\]]/.test(source[cursor]))
        cursor++;
      const token = source.slice(start, cursor);
      if (
        !['true', 'false', 'null'].includes(token) &&
        !Number.isFinite(Number(token))
      )
        fail('JSON numbers must be finite.');
    }
    if (
      path.length === 3 &&
      path[0] === 'transactions' &&
      path[1] === 'rows' &&
      typeof path[2] === 'number'
    )
      rows[path[2]] = { start, end: cursor };
  };
  visit([], 0);
  return rows;
}

/**
 * Validates only the transaction import contract. Account balances, payment states,
 * funding links and household settings are retained as source evidence, never applied.
 */
export function parseFinancialContextTransactions(
  rawUTF8: string,
): FinancialContextTransactionPackage {
  if (
    typeof rawUTF8 !== 'string' ||
    !rawUTF8.trim() ||
    Buffer.byteLength(rawUTF8, 'utf8') > 10 * 1024 * 1024
  )
    fail('supply a complete JSON document no larger than 10 MiB.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawUTF8);
  } catch {
    fail('the source is not valid JSON.');
  }
  const source = record(parsed, 'source');
  const spans = sourceRowSpans(rawUTF8);
  if (source.schema_version !== '1.0') fail('unsupported schema_version.');
  const generatedOn = day(source.generated_at, 'generated_at');
  const timezone = text(source.timezone, 'timezone');
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
  } catch {
    fail('timezone must identify a supported time zone.');
  }
  // The cash/debt planner has no FX conversion; mixed or non-USD amounts cannot enter it.
  if (source.currency !== 'USD')
    fail('only USD transaction snapshots are supported.');
  const currency = source.currency;
  if (!Array.isArray(source.accounts)) fail('accounts must be an array.');
  const stableIds = new Set<string>();
  const sourceAccounts = new Map<string, FinancialContextTransactionAccount>();
  const accounts = source.accounts.map((value, index) => {
    const raw = record(value, `accounts[${index}]`);
    const account: FinancialContextTransactionAccount = {
      sourceAccountId: text(raw.provider_account_id, 'provider_account_id'),
      sourceStableAccountId: text(raw.stable_id, 'stable_id'),
      institution: text(raw.institution, 'institution'),
      name: text(raw.name, 'account name'),
      raw,
    };
    if (
      sourceAccounts.has(account.sourceAccountId) ||
      stableIds.has(account.sourceStableAccountId)
    )
      fail('source account identities must be unique.');
    sourceAccounts.set(account.sourceAccountId, account);
    stableIds.add(account.sourceStableAccountId);
    return account;
  });
  const transactionSource = record(source.transactions, 'transactions');
  if (
    transactionSource.provider_sign_convention !==
    'positive=outflow, negative=inflow'
  )
    fail('unsupported or missing provider sign convention.');
  const declaredRangeStart = day(transactionSource.range_start, 'range_start');
  const declaredRangeEnd = day(transactionSource.range_end, 'range_end');
  if (declaredRangeStart > declaredRangeEnd)
    fail('transaction range is reversed.');
  if (
    !Array.isArray(transactionSource.rows) ||
    transactionSource.rows.length > 10000 ||
    transactionSource.count !== transactionSource.rows.length
  )
    fail('count must match the rows array, with at most 10000 rows.');
  const transactions = new Map<string, FinancialContextTransactionRow>();
  const rows = transactionSource.rows.map((value, sourceIndex) => {
    const raw = record(value, `transactions.rows[${sourceIndex}]`);
    const sourceAccountId = text(raw.account_id, 'account_id');
    const account = sourceAccounts.get(sourceAccountId);
    if (!account) fail('a transaction refers to an undeclared source account.');
    const sourceTransactionId = text(raw.transaction_id, 'transaction_id');
    if (transactions.has(sourceTransactionId))
      fail('transaction IDs must be unique within the source namespace.');
    const amountDecimal = money(raw.amount, 'amount');
    const normalizedAmountDecimal = money(
      raw.normalized_amount,
      'normalized_amount',
    );
    if (Number(amountDecimal) !== -Number(normalizedAmountDecimal))
      fail('normalized_amount conflicts with the declared sign convention.');
    if (raw.iso_currency_code !== currency)
      fail('transaction currency must match the USD document currency.');
    const sourceDate = day(raw.date, 'transaction date');
    if (sourceDate < declaredRangeStart || sourceDate > declaredRangeEnd)
      fail('a transaction date falls outside the declared source range.');
    if (typeof raw.pending !== 'boolean') fail('pending must be a boolean.');
    const sourceDatetime = datetime(raw.datetime, 'datetime');
    const sourcePostedDatetime = datetime(
      raw.posted_datetime,
      'posted_datetime',
    );
    const categoryPrimary = nullableText(
      raw.personal_finance_category_primary,
      'personal_finance_category_primary',
    );
    const categoryDetailed = nullableText(
      raw.personal_finance_category_detailed,
      'personal_finance_category_detailed',
    );
    const transferToSourceAccountId = nullableText(
      raw.transfer_to_account_id,
      'transfer_to_account_id',
    );
    const transferSourceTransactionId = nullableText(
      raw.transfer_transaction_id,
      'transfer_transaction_id',
    );
    const span = spans[sourceIndex];
    if (!span) fail('could not retain the original transaction row.');
    const rawRowUTF8 = rawUTF8.slice(span.start, span.end);
    const category = [
      categoryPrimary,
      categoryDetailed,
      raw.category == null
        ? null
        : typeof raw.category === 'string'
          ? raw.category
          : JSON.stringify(raw.category),
    ]
      .filter((value): value is string => !!value)
      .join(' | ');
    const row: FinancialContextTransactionRow = {
      sourceIndex,
      sourceJsonPointer: `/transactions/rows/${sourceIndex}`,
      sourceByteStart: Buffer.byteLength(rawUTF8.slice(0, span.start), 'utf8'),
      sourceByteEndExclusive: Buffer.byteLength(
        rawUTF8.slice(0, span.end),
        'utf8',
      ),
      rawUTF8: rawRowUTF8,
      raw,
      rawSha256: hash(rawRowUTF8),
      semanticSha256: hash(canonical(raw)),
      sourceItemId: text(raw.item_id, 'item_id'),
      sourceAccountId,
      sourceStableAccountId: account.sourceStableAccountId,
      sourceTransactionId,
      amountDecimal,
      normalizedAmountDecimal,
      currency,
      sourceDate,
      sourceDatetime: sourceDatetime.value,
      sourceDatetimePrecision: sourceDatetime.precision,
      sourcePostedDatetime: sourcePostedDatetime.value,
      sourcePostedDatetimePrecision: sourcePostedDatetime.precision,
      pending: raw.pending,
      categoryPrimary,
      categoryDetailed,
      categoryConfidence: nullableText(
        raw.personal_finance_category_confidence_level,
        'personal_finance_category_confidence_level',
      ),
      transferToSourceAccountId,
      transferSourceTransactionId,
      transferCounterpartyEntityId: nullableText(
        raw.transfer_counterparty_entity_id,
        'transfer_counterparty_entity_id',
      ),
      projection: {
        amount: Number(amountDecimal),
        date: new Date(`${sourceDate}T00:00:00.000Z`),
        merchantName: nullableText(raw.merchant_name, 'merchant_name'),
        description: nullableText(raw.name, 'name'),
        category: category || null,
        pending: raw.pending,
      },
    };
    transactions.set(sourceTransactionId, row);
    return row;
  });
  for (const row of rows) {
    if (
      row.transferToSourceAccountId &&
      !sourceAccounts.has(row.transferToSourceAccountId)
    )
      fail('a transfer refers to an undeclared destination account.');
    if (!row.transferSourceTransactionId) continue;
    const counterpart = transactions.get(row.transferSourceTransactionId);
    if (
      !counterpart ||
      counterpart === row ||
      counterpart.sourceAccountId !== row.transferToSourceAccountId ||
      counterpart.transferToSourceAccountId !== row.sourceAccountId ||
      counterpart.transferSourceTransactionId !== row.sourceTransactionId ||
      Number(counterpart.amountDecimal) !== -Number(row.amountDecimal)
    )
      fail(
        'transfer transaction references must identify reciprocal matching rows.',
      );
  }
  const perAccount = accounts.map((account) => {
    const accountRows = rows.filter(
      (row) => row.sourceAccountId === account.sourceAccountId,
    );
    const dates = accountRows.map((row) => row.sourceDate).sort();
    const observedStart = dates[0] ?? null;
    const observedEnd = dates.at(-1) ?? null;
    const declaredCount = account.raw.transactions_in_export;
    if (
      declaredCount != null &&
      (!Number.isInteger(declaredCount) || declaredCount !== accountRows.length)
    )
      fail('an account transaction count disagrees with its exported rows.');
    const declaredRange = account.raw.observed_transaction_range;
    if (declaredRange != null) {
      const range = record(declaredRange, 'observed_transaction_range');
      if (
        day(range.earliest, 'observed range earliest') !== observedStart ||
        day(range.latest, 'observed range latest') !== observedEnd
      )
        fail(
          'an account observed range disagrees with its exported row dates.',
        );
    }
    return {
      sourceAccountId: account.sourceAccountId,
      declaredCount: declaredCount == null ? null : Number(declaredCount),
      exportedCount: accountRows.length,
      observedStart,
      observedEnd,
      coverageStatus: accountRows.length
        ? ('unreviewed' as const)
        : ('no_exported_rows' as const),
    };
  });
  return {
    sourceNamespace: FINANCIAL_CONTEXT_TRANSACTION_NAMESPACE,
    sourceSha256: hash(rawUTF8),
    schemaVersion: source.schema_version,
    generatedOn,
    timezone,
    currency,
    rawUTF8,
    accounts,
    rows,
    coverage: {
      declaredRangeStart,
      declaredRangeEnd,
      reviewed: false,
      perAccount,
    },
  };
}
