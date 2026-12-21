import type { PaymentFacts } from './household.planner.types';

// Stable local identities are reviewed explicitly. Arbitrary financial exports are not this contract.
export interface PaymentSupplement {
  schemaVersion: 1;
  observations: {
    householdRecordId: string | null;
    creditorAccountId: string | null;
    cycleKey: string;
    attemptKey: string | null;
    source: string;
    observedAt: string;
    facts: PaymentFacts;
  }[];
}
export interface SupplementPreview {
  contentHash: string;
  expectedPreviewHash: string;
  alreadyImported: boolean;
  changes: {
    index: number;
    name: string;
    householdRecordId: string | null;
    creditorAccountId: string | null;
    cycleKey: string;
    attemptKey: string | null;
    source: string;
    observedAt: string;
    fields: {
      field: string;
      before: unknown;
      after: unknown;
      action: 'append' | 'unchanged' | 'older_evidence' | 'bank_conflict';
    }[];
  }[];
  appendCount: number;
  blocked: boolean;
}
