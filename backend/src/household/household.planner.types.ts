export const paymentStatuses = [
  'unknown',
  'not_scheduled',
  'scheduled',
  'pending',
  'posted',
  'failed',
  'canceled',
] as const;
export type PaymentStatus = (typeof paymentStatuses)[number];
export const paymentFields = [
  'statementBalance',
  'minimumDue',
  'dueOn',
  'scheduledAmount',
  'withdrawalOn',
  'fundingAccountId',
  'autopay',
  'autopayRule',
  'status',
  'bankDebitAmount',
  'bankDebitOn',
  'bankTransactionId',
  'creditorPostedAmount',
  'creditorPostedOn',
  'creditorReference',
  'pendingIncluded',
] as const;
export type PaymentField = (typeof paymentFields)[number];
export interface PaymentEvidence {
  observationId: string;
  source: string;
  verification: string;
  observedAt: string;
  recordedAt: string;
}
export interface PaymentFacts {
  statementBalance?: string | null;
  minimumDue?: string | null;
  dueOn?: string | null;
  scheduledAmount?: string | null;
  withdrawalOn?: string | null;
  fundingAccountId?: string | null;
  autopay?: boolean | null;
  autopayRule?: 'minimum' | 'statement' | 'fixed' | 'unknown' | null;
  status?: PaymentStatus | null;
  bankDebitAmount?: string | null;
  bankDebitOn?: string | null;
  bankTransactionId?: string | null;
  creditorPostedAmount?: string | null;
  creditorPostedOn?: string | null;
  creditorReference?: string | null;
  pendingIncluded?: 'yes' | 'no' | 'unknown' | null;
}
export interface PaymentState {
  id: string;
  name: string;
  householdRecordId: string | null;
  creditorAccountId: string | null;
  cycleKey: string;
  revision: string | null;
  requirement: PaymentFacts;
  evidence: Partial<Record<PaymentField, PaymentEvidence>>;
  attempts: {
    key: string;
    facts: PaymentFacts;
    evidence: Partial<Record<PaymentField, PaymentEvidence>>;
  }[];
  history: {
    id: string;
    attemptKey: string | null;
    fields: string[];
    facts: PaymentFacts;
    source: string;
    verification: string;
    observedAt: string;
    recordedAt: string;
  }[];
}
export interface PlannerOptions {
  asOf: string;
  horizonDays: 30 | 60 | 90;
  proposedOn: string;
  fundingAccountId?: string | null;
  mode: 'confirmed' | 'expected' | 'hypothetical';
  strategy: 'avalanche' | 'snowball';
  payrollDelayDays: number;
  extraPayment: string | null;
  unexpectedExpense: string | null;
  bufferOverride: string | null;
  obligationChanges: { recordId: string; amount: string | null }[];
}
export interface PlannerEvent {
  id: string;
  recordId: string | null;
  occurrenceId: string | null;
  date: string;
  name: string;
  kind:
    | 'withdrawal'
    | 'income'
    | 'transfer_in'
    | 'transfer_out'
    | 'extra'
    | 'unexpected';
  amount: string | null; // signed: positive inflow, negative outflow
  basis: 'user_reported' | 'bank_verified' | 'projected' | 'hypothetical';
  status: string;
  dueOn: string | null;
  balanceAfter: string | null;
  confirmedAfter: string | null;
}
export interface PlannerAccount {
  accountId: string;
  name: string;
  openingAvailable: string | null;
  evidence: {
    observedOn: string | null;
    source: string | null;
    verification: string | null;
  };
  buffer: string | null;
  reserves: string;
  requiredPayments: string | null;
  knownRequired: string;
  projectedIncome: string;
  lowestBalance: string | null;
  lowestConfirmedBalance: string | null;
  earliestShortfall: { date: string; amount: string; name: string } | null;
  blockers: string[];
  timeline: PlannerEvent[];
  daily: {
    date: string;
    closingBalance: string | null;
    confirmedBalance: string | null;
  }[];
  safeExtra: string | null;
}
export interface PlannerResult {
  asOf: string;
  endsOn: string;
  options: PlannerOptions;
  paymentsEnabled: boolean;
  payrollEvidence: {
    recordId: string;
    accountId: string | null;
    deposits: number;
    lastDate: string | null;
    lastAmount: string | null;
    observedDelayDays: number;
    notes: string;
  }[];
  household: {
    availableCash: string | null;
    knownAvailableCash: string;
    projectedIncome: string | null;
    projectedIncomeBeforeMortgage: string | null;
    confirmedUpcomingIncome: string;
    nextPaycheck: string | null;
    nextPaycheckAmount: string | null; // Projected inflows on the next expected pay date.
    requiredBeforePaycheck: string | null;
    knownRequiredBeforePaycheck: string | null; // Dated outflow subtotal; null when payday is unknown.
    nextMortgage: {
      name: string;
      date: string | null;
      amount: string | null;
    } | null;
    minimumPayments: string | null;
  };
  accounts: PlannerAccount[];
  blockers: string[];
  unverified: {
    recordId: string | null;
    occurrenceId: string | null;
    name: string;
    dueOn: string | null;
    reason: string;
  }[];
  recommendation: {
    amount: string | null;
    fundingAccountId: string | null;
    proposedOn: string;
    actionable: boolean;
    confidence:
      | 'unavailable'
      | 'reviewed_manual'
      | 'bank_evidence'
      | 'hypothetical';
    blockers: string[];
    protectedObligations: string[];
    lowestRemaining: string | null;
    allocations: {
      accountId: string;
      name: string;
      apr: string;
      amount: string;
      reason: string;
    }[];
  };
  payoff: {
    estimatedInterest: string | null;
    months: number | null;
    baselineInterest: string | null;
    interestSaved: string | null;
    assumptions: string[];
  };
}
