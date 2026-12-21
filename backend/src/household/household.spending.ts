export interface SpendingTransaction {
  amount: number;
  date: Date;
  pending: boolean;
  sourceTransfer?: boolean;
  category: string | null;
  merchantName: string | null;
  description: string | null;
}
// Suggestions only: local Plaid data has primary categories, not enough detail to
// distinguish every grocery, dining or renovation purchase. No budgets are written.
export function spendingBaseline(rows: SpendingTransaction[]) {
  const buckets = new Map<string, { total: number; count: number }>();
  let excluded = 0;
  for (const row of rows) {
    const category = (row.category ?? '').toUpperCase().replace(/\s+/g, '_');
    const text =
      `${row.merchantName ?? ''} ${row.description ?? ''}`.toLowerCase();
    if (
      row.pending ||
      row.sourceTransfer ||
      row.amount <= 0 ||
      !category ||
      /TRANSFER|INCOME|LOAN_PAYMENT|BANK_FEES|RENT_AND_UTILITIES/.test(
        category,
      ) ||
      /mortgage|bilt.*(payment|housing|rent)|payment.*(credit|card)|credit.*payment|autopay|aidvantage|reimbursement|refund|verizon|state farm|amazon prime|icloud|acorns.*subscription/.test(
        text,
      )
    ) {
      excluded++;
      continue;
    }
    const project =
      /HOME_IMPROVEMENT/.test(category) ||
      /home depot|lowe'?s|flooring|contractor|renovation/.test(text);
    const key = project ? 'Home improvement (review separately)' : category;
    const bucket = buckets.get(key) ?? { total: 0, count: 0 };
    bucket.total += row.amount;
    bucket.count++;
    buckets.set(key, bucket);
  }
  return {
    observedTransactions: rows.length,
    excludedTransactions: excluded,
    categories: [...buckets]
      .map(([category, b]) => ({
        category,
        transactions: b.count,
        total90Days: Math.round(b.total * 100) / 100,
        monthlyEstimate: Math.round((b.total / 3) * 100) / 100,
        project: category.startsWith('Home improvement'),
      }))
      .sort((a, b) => b.total90Days - a.total90Days),
  };
}
