import { studentLoanPreview } from './student-loan-preview';
import { importPreview } from './financial-records.preview';
const source = {
  as_of: '2026-02-01',
  source: 'Synthetic screenshot transcription',
  servicer: 'Fixture servicer',
  total_balance: '30.30',
  next_due_date: '2026-03-04',
  monthly_payment_last_observed: '7.25',
  monthly_payment_current_required: null,
  loan_groups: [
    {
      group: 'A',
      type: 'subsidized',
      balance: '10.10',
      apr_percent: '3.125',
      due_date: '2026-03-04',
    },
    {
      group: 'B',
      type: 'unsubsidized',
      balance: '20.20',
      apr_percent: '6.550',
      due_date: '2026-03-04',
    },
    {
      group: 'C',
      type: 'subsidized',
      balance: '0.00',
      apr_percent: '2.000',
      due_date: null,
    },
  ],
};
describe('student loan group preview', () => {
  it('retains distinct APRs, dated evidence and zero balances under one parent', () => {
    const result = studentLoanPreview(source);
    expect(result.groupTotal).toBe('30.30');
    expect(result.balancesReconciled).toBe(true);
    expect(result.loanGroups).toHaveLength(3);
    expect(result.loanGroups[2]).toMatchObject({
      balance: '0.00',
      dueDate: null,
      preserveInHistory: true,
    });
    expect(result.loanGroups[0]).toMatchObject({
      apr: '3.125000',
      effectiveAt: '2026-02-01',
      source: source.source,
      verification: 'user_reported',
    });
  });
  it('keeps historic payment distinct and does not allocate it to groups', () => {
    const result = studentLoanPreview(source);
    expect(result.currentRequiredPayment).toBeNull();
    expect(result.lastObservedPayment).toBe('7.25');
    expect(result.lastObservedPaymentDate).toBeNull();
    expect(result.loanGroups.every((g) => g.minimumPayment === null)).toBe(
      true,
    );
  });
  it('counts the parent once, keeps its APR unknown and previews exact due date', () => {
    const result = importPreview(source, []);
    expect(result.rows).toHaveLength(1);
    expect(result.proposedTotals.knownNonMortgageDebt).toBe('30.30');
    expect(result.rows[0].changes).toEqual(
      expect.arrayContaining([
        {
          field: 'dueDate',
          before: null,
          after: '2026-03-04',
          previousValueKnown: false,
          blocked: false,
          reason: null,
        },
      ]),
    );
    expect(
      result.rows[0].changes.find((c) => c.field === 'apr')?.after,
    ).toBeNull();
    expect(
      result.rows[0].changes.find((c) => c.field === 'minimumPayment')?.after,
    ).toBeNull();
    expect(result.proposedTotals.knownMonthlyMinimums).toBe('0.00');
    expect(result.proposedTotals.missingMinimumRows).toHaveLength(1);
    expect(result.activationAvailable).toBe(false);
  });
  it('rejects mismatched totals and duplicate group identities', () => {
    expect(() =>
      studentLoanPreview({ ...source, total_balance: '31.00' }),
    ).toThrow('reconcile');
    expect(() =>
      studentLoanPreview({
        ...source,
        loan_groups: [source.loan_groups[0], source.loan_groups[0]],
      }),
    ).toThrow('Duplicate');
  });
  it('does not fabricate omitted group facts or monthly required payment', () => {
    const omitted = {
      ...source,
      loan_groups: [{ group: 'A', type: 'subsidized' }],
    } as Record<string, unknown>;
    delete omitted.monthly_payment_current_required;
    const result = studentLoanPreview(omitted);
    expect(result.loanGroups[0].balance).toBeUndefined();
    expect(result.loanGroups[0].apr).toBeUndefined();
    expect(result.currentRequiredPayment).toBeUndefined();
    expect(result.balancesReconciled).toBe(false);
    expect(
      importPreview(omitted, []).rows[0].changes.some(
        (c) => c.field === 'minimumPayment',
      ),
    ).toBe(false);
  });
  it('rejects invalid dates and excess precision', () => {
    expect(() =>
      studentLoanPreview({ ...source, next_due_date: '2026-02-30' }),
    ).toThrow('source date');
    expect(() =>
      studentLoanPreview({
        ...source,
        loan_groups: [{ ...source.loan_groups[0], balance: '10.101' }],
      }),
    ).toThrow('precision');
  });
});
