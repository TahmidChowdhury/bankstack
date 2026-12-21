// Browser-safe constants; shared backend contracts are imported as types only.
export const paymentStatuses = [
  'unknown',
  'not_scheduled',
  'scheduled',
  'pending',
  'posted',
  'failed',
  'canceled',
] as const;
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
