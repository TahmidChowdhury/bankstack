import { HouseholdRecord } from './household.types';
export const prepaidOn = (r: HouseholdRecord, date: string, asOf: string) =>
  (r.prepaidCoverage ?? []).some(
    (c) =>
      c.startsOn <= date &&
      c.endsOn >= date &&
      c.evidence.status === 'confirmed' &&
      !!c.evidence.observedOn &&
      c.evidence.observedOn <= asOf,
  );
export const addDays = (date: string, days: number) =>
  new Date(new Date(`${date}T00:00:00Z`).getTime() + days * 86400000)
    .toISOString()
    .slice(0, 10);
export const clampedDay = (month: string, day: number) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(Math.min(day, new Date(Date.UTC(y, m, 0)).getUTCDate())).padStart(2, '0')}`;
};
export function monthsInRange(start: string, end: string): string[] {
  const months: string[] = [];
  let month = start.slice(0, 7);
  while (month <= end.slice(0, 7)) {
    months.push(month);
    const [y, m] = month.split('-').map(Number);
    month = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  }
  return months;
}
// Shared scheduling for the calendar and account timelines. Exact dates never repeat.
export function occurrenceDates(
  r: HouseholdRecord,
  start: string,
  end: string,
): string[] {
  let dates: string[] = [];
  if (r.dueOn) dates = [r.dueOn];
  else if (r.frequency === 'once')
    dates = r.occurrenceOn ? [r.occurrenceOn] : [];
  else if (r.frequency === 'irregular')
    dates = (r.expectedDeposits ?? []).map((d) => d.date);
  else if (['weekly', 'biweekly'].includes(r.frequency) && r.anchorOn) {
    const step = r.frequency === 'weekly' ? 7 : 14;
    const gap = Math.ceil(
      (new Date(`${start}T00:00:00Z`).getTime() -
        new Date(`${r.anchorOn}T00:00:00Z`).getTime()) /
        86400000 /
        step,
    );
    let date = addDays(r.anchorOn, Math.max(0, gap) * step);
    while (date <= end) {
      dates.push(date);
      date = addDays(date, step);
    }
  } else
    for (const month of monthsInRange(start, end)) {
      if (r.frequency === 'monthly' && r.day != null)
        dates.push(clampedDay(month, r.day));
      else if (r.frequency === 'semimonthly' && r.payDays.length === 2)
        dates.push(...r.payDays.map((d) => clampedDay(month, d)));
      else if (
        ['annual', 'semiannual'].includes(r.frequency) &&
        r.occurrenceOn
      ) {
        const origin = new Date(`${r.occurrenceOn}T00:00:00Z`);
        const [y, m] = month.split('-').map(Number);
        const delta =
          (y - origin.getUTCFullYear()) * 12 + (m - 1 - origin.getUTCMonth());
        if (delta >= 0 && delta % (r.frequency === 'annual' ? 12 : 6) === 0)
          dates.push(clampedDay(month, origin.getUTCDate()));
      }
    }
  if (r.kind === 'income')
    dates.push(...(r.expectedDeposits ?? []).map((d) => d.date));
  return [...new Set(dates)]
    .filter(
      (d) =>
        d >= start &&
        d <= end &&
        (!r.startsOn || d >= r.startsOn) &&
        (!r.endsOn || d <= r.endsOn),
    )
    .sort();
}

// Explicit occurrence facts override the recurring template, including explicit unknowns.
export function incomeOccurrences(
  r: HouseholdRecord,
  start: string,
  end: string,
) {
  return occurrenceDates(r, start, end).flatMap<{
    date: string;
    deposit: NonNullable<HouseholdRecord['expectedDeposits']>[number] | null;
  }>((date) => {
    const deposits = (r.expectedDeposits ?? []).filter((d) => d.date === date);
    return deposits.length
      ? deposits.map((deposit) => ({ date, deposit }))
      : [{ date, deposit: null }];
  });
}
