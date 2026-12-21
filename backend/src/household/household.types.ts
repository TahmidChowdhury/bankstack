export type Kind =
  | 'income'
  | 'bill'
  | 'cash'
  | 'debt'
  | 'project'
  | 'receivable'
  | 'transfer'
  | 'budget';
export type Verification = 'confirmed' | 'outdated' | 'unknown' | 'estimate';
export type Frequency =
  | 'monthly'
  | 'weekly'
  | 'biweekly'
  | 'semiannual'
  | 'irregular'
  | 'semimonthly'
  | 'annual'
  | 'once'
  | 'unknown';
export interface Evidence {
  status: Verification;
  observedOn: string | null; // Source date, never a retrieval or edit timestamp.
  updatedOn?: string | null; // Manual edit date; absent on older versions.
  retrievedOn?: string | null;
  source: string;
  notes: string;
}
export interface Mortgage {
  originalPrincipal: number | null;
  originalTermMonths: number | null;
  principalInterest: number | null;
  taxEscrow: number | null;
  insuranceEscrow: number | null;
  pmi: number | null;
  servicer: string | null;
  autopay: boolean | null;
  reconciliationMonth: string | null;
  reportedPaid: boolean | null;
  bankDebit: number | null;
  servicerPayment: number | null;
}
export interface HouseholdRecord {
  prepaidCoverage?: {
    startsOn: string;
    endsOn: string;
    sourceRecordId: string;
    evidence: Evidence;
  }[]; // Reviewed coverage only; the historical payment remains a separate record.
  anchorOn?: string | null; // Weekly/biweekly schedule anchor; never inferred from a nickname.
  payrollDelayDays?: number | null;
  destinationAccountId?: string | null; // Explicit transfer receiving account.
  arrivalOn?: string | null;
  expectedDeposits?: {
    id: string;
    date: string;
    amount: number | null;
    fundingAccountId: string | null;
    evidence: Evidence;
  }[];
  fundingAccountId?: string | null; // Explicit source/deposit Account ID; never matched by name.
  withdrawalOn?: string | null; // Exact next withdrawal, independent of creditor due date.
  withdrawalDay?: number | null; // Confirmed monthly withdrawal day; 31 clamps to month end.
  minimumBuffer?: number | null; // Cash record's linked checking buffer; absent means unset.
  protectedCashBuffer?: number | null; // Explicit planner buffer, including protected savings.
  spendingHistoryStartsOn?: string | null;
  spendingHistoryEndsOn?: string | null;
  spendingHistoryReviewed?: boolean; // Explicit review of account transaction coverage/classifications.
  preferredFundingAccount?: boolean; // Cash setting only; never automatically moves money or overrides links.
  paymentIntermediary?: string | null; // Separate from actual bank funding account.
  accountId?: string | null; // explicit stable link; absent on older saved versions
  id: string;
  name: string;
  kind: Kind;
  category: string;
  owner: string;
  amount: number | null; // Per occurrence; project/budget amounts are monthly reserves.
  balance: number | null;
  target: number | null;
  apr: number | null;
  promoEndsOn: string | null;
  dueOn?: string | null; // Exact supplied occurrence; no inferred monthly repetition.
  day: number | null;
  payDays: number[];
  frequency: Frequency;
  startsOn: string | null;
  endsOn: string | null;
  occurrenceOn: string | null;
  fundingAccount: string | null;
  paymentMethod: 'bank' | 'card' | 'unknown';
  autopay: boolean | null;
  includeInForecast: boolean;
  mortgage: Mortgage | null;
  evidence: Evidence;
  fieldEvidence: Record<string, Evidence>;
}
export interface HouseholdPlan {
  asOf: string;
  records: HouseholdRecord[];
  cashflowCoverage?: { startsOn: string; endsOn: string; reviewed: boolean };
}
export interface FundingForecast {
  asOf: string;
  nextPaycheck: string | null;
  complete: boolean;
  missing: string[];
  payroll: {
    recordId: string;
    name: string;
    date: string;
    accountId: string | null;
    amount: number | null;
  }[];
  accounts: {
    accountId: string;
    name: string;
    subtype: string | null;
    preferred?: boolean;
    availableBalance: number | null;
    availableOn: string | null;
    balanceSource: string | null;
    balanceVerification: string | null;
    currentBalance: number | null;
    minimumBuffer: number | null;
    bufferRecommendation?: BufferRecommendation;
    protectedReserves: number;
    knownPayments: number;
    required: number | null;
    complete: boolean;
    missing: string[];
    shortfall: { date: string; payment: string; amountNeeded: number } | null;
    undatedWithdrawals?: {
      recordId: string;
      name: string;
      amount: number | null;
      dueOn: string | null;
      paymentIntermediary: string | null;
    }[];
    withdrawals: {
      recordId: string;
      name: string;
      date: string;
      paymentIntermediary?: string | null;
      dueOn: string | null;
      amount: number | null;
      projectedBalance: number | null;
    }[];
  }[];
}
export interface BufferRecommendation {
  suggested: number | null;
  confidence: 'insufficient' | 'moderate';
  missing: string[];
  assumptions: string[];
  coverage: {
    startsOn: string | null;
    endsOn: string | null;
    reviewed: boolean;
    transactions: number;
    excluded: number;
    periods: number;
    payrollDeposits: number;
  };
  breakdown: {
    normalSpending: number;
    alreadyProtectedBudget: number;
    uncoveredSpending: number;
    variability: number;
    delayDays: number;
    delaySpending: number;
    delayBills: number;
  } | null;
}
export interface PlanDiff {
  name: string;
  field: string;
  before: unknown;
  after: unknown;
}
export interface HouseholdPreview {
  revision: string | null;
  staged: boolean;
  plan: HouseholdPlan;
  diff: PlanDiff[];
  legacy: { accounts: unknown[]; income: unknown[]; bills: unknown[] };
  history: { id: string; createdAt: string }[];
}
export interface HouseholdSummary {
  month: string;
  income: number;
  obligations: number;
  cardCharges: number;
  reserves: number;
  beforeVariableSpending: number;
  knownCash: number;
  knownCardDebt: number;
  missing: string[];
  attention?: {
    recordId: string;
    accountId?: string | null;
    field: string;
    label: string;
  }[];
  events: {
    date: string;
    name: string;
    amount: number | null;
    kind: string;
    projected: boolean;
    recordId: string;
    autopay: boolean | null;
    fundingAccount: string | null;
    autopayRule?: string | null;
    paymentStatus: 'not-confirmed' | 'reported-paid' | 'reconciled';
    observedPaymentStatus?: string | null;
    reconciliationNote?: string;
    paymentVerification?: string | null;
  }[];
  undated: {
    recordId: string;
    name: string;
    amount: number | null;
    autopay: boolean | null;
  }[];
  commitments: { name: string; amount: number | null }[];
  allocations: {
    owner: string;
    income: number;
    obligations: number;
    reserves: number;
  }[];
  amortization: {
    payment: number;
    interest: number;
    principal: number;
    remaining: number;
  }[];
  mortgage: {
    components: number | null;
    matches: boolean | null;
    reconciled: boolean;
    nextInterest: number | null;
    nextPrincipal: number | null;
  } | null;
}
