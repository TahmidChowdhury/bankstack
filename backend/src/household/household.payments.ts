import { PaymentOccurrence, PaymentObservation } from '@prisma/client';
import {
  PaymentFacts,
  PaymentField,
  PaymentState,
} from './household.planner.types';

// Projection is field-specific; a newer recording time never changes source freshness.
export function paymentStates(
  rows: (PaymentOccurrence & { observations: PaymentObservation[] })[],
  asOf: Date,
): PaymentState[] {
  return rows.map((row) => {
    const history = row.observations.filter((o) => o.observedAt <= asOf);
    const ordered = [...history].sort(
      (a, b) =>
        b.observedAt.getTime() - a.observedAt.getTime() ||
        Number(b.verification === 'bank_verified') -
          Number(a.verification === 'bank_verified') ||
        b.recordedAt.getTime() - a.recordedAt.getTime() ||
        b.id.localeCompare(a.id),
    );
    const project = (attemptKey: string | null) => {
      const facts: PaymentFacts = {};
      const evidence: PaymentState['evidence'] = {};
      for (const o of ordered.filter((o) => o.attemptKey === attemptKey))
        for (const field of o.fields as PaymentField[]) {
          if (Object.hasOwn(facts, field)) continue;
          const value = o[field];
          Object.assign(facts, {
            [field]:
              value instanceof Date
                ? value.toISOString().slice(0, 10)
                : value === null
                  ? null
                  : typeof value === 'boolean'
                    ? value
                    : value.toString(),
          });
          evidence[field] = {
            observationId: o.id,
            source: o.source,
            verification: o.verification,
            observedAt: o.observedAt.toISOString(),
            recordedAt: o.recordedAt.toISOString(),
          };
        }
      return { facts, evidence };
    };
    const requirement = project(null);
    const latestRecorded = [...row.observations].sort(
      (a, b) =>
        b.recordedAt.getTime() - a.recordedAt.getTime() ||
        b.id.localeCompare(a.id),
    )[0];
    return {
      id: row.id,
      name: row.name,
      householdRecordId: row.householdRecordId,
      creditorAccountId: row.creditorAccountId,
      cycleKey: row.cycleKey,
      revision: latestRecorded?.id ?? null,
      requirement: requirement.facts,
      evidence: requirement.evidence,
      attempts: [
        ...new Set(
          history
            .map((o) => o.attemptKey)
            .filter((k): k is string => k !== null),
        ),
      ].map((key) => ({ key, ...project(key) })),
      history: [...history]
        .sort(
          (a, b) =>
            a.recordedAt.getTime() - b.recordedAt.getTime() ||
            a.id.localeCompare(b.id),
        )
        .map((o) => ({
          id: o.id,
          attemptKey: o.attemptKey,
          fields: o.fields,
          facts: Object.fromEntries(
            o.fields.map((field) => {
              const v = o[field as PaymentField];
              return [
                field,
                v instanceof Date
                  ? v.toISOString().slice(0, 10)
                  : v === null
                    ? null
                    : typeof v === 'boolean'
                      ? v
                      : v.toString(),
              ];
            }),
          ),
          source: o.source,
          verification: o.verification,
          observedAt: o.observedAt.toISOString(),
          recordedAt: o.recordedAt.toISOString(),
        })),
    };
  });
}
