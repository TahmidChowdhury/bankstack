import type {
  BufferRecommendation,
  FundingForecast,
  HouseholdPlan,
} from './household.types';
import { spendingDecision } from '../financial-records/financial-records.spending';
export interface BufferTransaction {
  accountId: string;
  amount: number;
  date: Date;
  pending: boolean;
  providerRemovedAt?: Date | null;
  sourceTransfer?: boolean;
  category: string | null;
  merchantName: string | null;
  description: string | null;
  classifications?: { kind: string; projectId?: string | null }[];
}
// Category and employer evidence are both required; an employer name alone is not payroll.
export function isPayrollDeposit(t: BufferTransaction, employer: string) {
  const label = employer.trim().toLowerCase().split(/\s+/)[0];
  const text = `${t.merchantName ?? ''} ${t.description ?? ''}`;
  const category = t.category ?? '';
  return !!(
    label &&
    !t.pending &&
    !t.providerRemovedAt &&
    !t.sourceTransfer &&
    !t.classifications?.length &&
    t.amount < 0 &&
    /INCOME|SALARY/i.test(category) &&
    (/SALARY/i.test(category) ||
      /payroll|salary|direct deposit|paycheck/i.test(text)) &&
    text.toLowerCase().includes(label)
  );
}
const dayMs = 86400000;
const shift = (d: string, days: number) =>
  new Date(Date.parse(d + 'T00:00:00Z') + days * dayMs)
    .toISOString()
    .slice(0, 10);
const days = (a: string, b: string) =>
  Math.round((Date.parse(b) - Date.parse(a)) / dayMs);
const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const quantile = (ns: number[], p: number) =>
  [...ns].sort((a, b) => a - b)[Math.ceil(p * ns.length) - 1] ?? 0;
function paydays(start: string, end: string) {
  const out: string[] = [];
  const d = new Date(start + 'T00:00:00Z');
  d.setUTCDate(1);
  while (d.toISOString().slice(0, 10) <= end) {
    const y = d.getUTCFullYear(),
      m = d.getUTCMonth();
    for (const day of [15, new Date(Date.UTC(y, m + 1, 0)).getUTCDate()])
      out.push(new Date(Date.UTC(y, m, day)).toISOString().slice(0, 10));
    d.setUTCMonth(m + 1);
  }
  return out.sort();
}
export function bufferRecommendations(
  plan: HouseholdPlan,
  forecast: FundingForecast,
  transactions: BufferTransaction[],
) {
  for (const account of forecast.accounts.filter(
    (a) => a.subtype === 'checking',
  )) {
    const setting = plan.records.find(
      (r) => r.kind === 'cash' && r.fundingAccountId === account.accountId,
    );
    const start = setting?.spendingHistoryStartsOn ?? null,
      end = setting?.spendingHistoryEndsOn ?? null;
    const reviewed =
      setting?.spendingHistoryReviewed === true &&
      (setting.fieldEvidence.spendingHistoryReviewed ?? setting.evidence)
        .status === 'confirmed';
    const recommendation: BufferRecommendation = {
      suggested: null,
      confidence: 'insufficient',
      missing: [],
      assumptions: [
        'Estimate from this checking account only; no pooling or assumed transfers.',
        'Complete reviewed history must cover the last 90 days through yesterday. Four complete semimonthly periods and four payroll deposits are the minimum sample.',
        'Normal spending uses median daily spending across complete pay periods. Variability uses the 90th percentile minus median, scaled to the remaining period.',
        'Payroll delay stress test uses the greater of observed delay and two business days; weekends are included, holidays are not modeled.',
        'Entered budgets already protected in the funding forecast offset normal spending; maintenance and savings reserves remain separate.',
        'This recommendation is estimated protection, not available cash or confirmation of funded autopay.',
      ],
      coverage: {
        startsOn: start,
        endsOn: end,
        reviewed,
        transactions: 0,
        excluded: 0,
        periods: 0,
        payrollDeposits: 0,
      },
      breakdown: null,
    };
    account.bufferRecommendation = recommendation;
    const missing = recommendation.missing;
    if (
      !reviewed ||
      !start ||
      !end ||
      start > shift(forecast.asOf, -90) ||
      end < shift(forecast.asOf, -1) ||
      end >= forecast.asOf
    )
      missing.push(
        'Review complete transaction coverage and classifications for the last 90 days through yesterday; transaction timestamps alone do not prove coverage.',
      );
    if (forecast.missing.length)
      missing.push(
        `Required payment amounts, schedules or account coverage remain incomplete (${forecast.missing.length} items; see the funding checklist).`,
      );
    missing.push(
      ...account.missing.filter(
        (m) => !/Available balance|Minimum checking buffer/.test(m),
      ),
    );
    const payroll = plan.records.find(
      (r) =>
        r.kind === 'income' &&
        r.includeInForecast &&
        r.frequency === 'semimonthly' &&
        r.fundingAccountId === account.accountId &&
        r.evidence.status === 'confirmed' &&
        [...r.payDays].sort((a, b) => a - b).join(',') === '15,31',
    );
    if (!payroll)
      missing.push(
        'A confirmed payroll deposit link to this account is needed to estimate payroll-delay exposure.',
      );
    if (!forecast.nextPaycheck) missing.push('Next paycheck is not confirmed.');
    const windowStart = shift(forecast.asOf, -90),
      windowEnd = shift(forecast.asOf, -1);
    const rows = transactions.filter(
      (t) =>
        t.accountId === account.accountId &&
        t.date.toISOString().slice(0, 10) >= windowStart &&
        t.date.toISOString().slice(0, 10) <= windowEnd,
    );
    recommendation.coverage.transactions = rows.length;
    const spending = rows.filter((t) => {
      const kind = t.classifications?.[0];
      const text = `${t.category ?? ''} ${t.merchantName ?? ''} ${t.description ?? ''}`;
      const project =
        kind?.projectId ||
        /home.improvement|home depot|lowe'?s|flooring|contractor|renovation/i.test(
          text,
        );
      const bill =
        /rent.and.utilities|bank.fees|aidvantage|verizon|state farm|amazon prime|icloud|acorns.*subscription|transfer|loan.payment|credit.card.payment|payment.*credit|autopay|mortgage|escrow/i.test(
          text,
        );
      const usable = !project && !bill && spendingDecision(t, kind?.kind);
      if (usable && !t.category && !kind)
        missing.push('Unclassified posted spending needs review.');
      return usable;
    });
    recommendation.coverage.excluded = rows.length - spending.length;
    const schedule = paydays(shift(windowStart, -32), forecast.asOf);
    const periods = schedule
      .slice(1)
      .map((finish, i) => ({ start: shift(schedule[i], 1), finish }))
      .filter((p) => p.start >= windowStart && p.finish <= windowEnd);
    recommendation.coverage.periods = periods.length;
    if (periods.length < 4)
      missing.push(
        'At least four complete semimonthly spending periods are needed.',
      );
    const deposits = rows.filter((t) =>
      isPayrollDeposit(t, payroll?.name ?? ''),
    );
    const depositDates = [
      ...new Set(deposits.map((t) => t.date.toISOString().slice(0, 10))),
    ];
    recommendation.coverage.payrollDeposits = depositDates.length;
    if (depositDates.length < 4)
      missing.push(
        'At least four identifiable employment payroll deposits on this account are needed; transfers and generic credits are not payroll evidence.',
      );
    if (!spending.length)
      missing.push(
        'No reviewed normal spending sample is available for this account.',
      );
    if (missing.length) {
      recommendation.missing = [...new Set(missing)];
      continue;
    }
    const daily = periods.map(
      (p) =>
        spending
          .filter((t) => {
            const d = t.date.toISOString().slice(0, 10);
            return d >= p.start && d <= p.finish;
          })
          .reduce((s, t) => s + t.amount, 0) /
        (days(p.start, p.finish) + 1),
    );
    const sortedDaily = [...daily].sort((a, b) => a - b);
    const median =
        (sortedDaily[Math.floor((sortedDaily.length - 1) / 2)] +
          sortedDaily[Math.floor(sortedDaily.length / 2)]) /
        2,
      high = quantile(daily, 0.9);
    const remaining = days(forecast.asOf, forecast.nextPaycheck!) + 1;
    let stressEnd = forecast.nextPaycheck!,
      business = 0;
    while (business < 2) {
      stressEnd = shift(stressEnd, 1);
      const dow = new Date(stressEnd + 'T00:00:00Z').getUTCDay();
      if (dow !== 0 && dow !== 6) business++;
    }
    const observedDelays = depositDates.map((d) => {
      const nearest = [...schedule].sort(
        (a, b) => Math.abs(days(a, d)) - Math.abs(days(b, d)),
      )[0];
      return Math.max(0, days(nearest, d));
    });
    if (observedDelays.some((d) => d > 7)) {
      missing.push(
        'Payroll deposits do not consistently match the confirmed cadence; review payroll identification.',
      );
      continue;
    }
    const delay = Math.max(
      days(forecast.nextPaycheck!, stressEnd),
      ...observedDelays,
    );
    const delayEnd = shift(forecast.nextPaycheck!, delay);
    let delayBills = 0;
    for (const r of plan.records.filter(
      (r) =>
        ['bill', 'debt'].includes(r.kind) &&
        r.includeInForecast &&
        r.fundingAccountId === account.accountId &&
        r.paymentMethod === 'bank',
    )) {
      const dates = r.withdrawalOn
        ? [r.withdrawalOn]
        : r.withdrawalDay != null
          ? paydays(forecast.asOf, delayEnd)
              .map((d) => d.slice(0, 7))
              .filter((m, i, all) => all.indexOf(m) === i)
              .map((m) => {
                const [y, month] = m.split('-').map(Number);
                return `${m}-${String(Math.min(r.withdrawalDay!, new Date(Date.UTC(y, month, 0)).getUTCDate())).padStart(2, '0')}`;
              })
          : [];
      for (const d of dates)
        if (
          d > forecast.nextPaycheck! &&
          d <= delayEnd &&
          (!r.startsOn || d >= r.startsOn) &&
          (!r.endsOn || d <= r.endsOn)
        )
          delayBills += r.amount ?? 0;
    }
    const budget = plan.records
      .filter(
        (r) =>
          r.kind === 'budget' &&
          r.includeInForecast &&
          r.fundingAccountId === account.accountId,
      )
      .reduce((s, r) => s + (r.amount ?? 0), 0);
    const normal = round(median * remaining),
      uncovered = round(Math.max(0, normal - budget));
    const variability = round(Math.max(0, high - median) * remaining),
      delaySpending = round(high * delay);
    recommendation.breakdown = {
      normalSpending: normal,
      alreadyProtectedBudget: round(budget),
      uncoveredSpending: uncovered,
      variability,
      delayDays: delay,
      delaySpending,
      delayBills: round(delayBills),
    };
    recommendation.suggested = round(
      uncovered + variability + delaySpending + delayBills,
    );
    recommendation.confidence = 'moderate';
  }
  return forecast;
}
