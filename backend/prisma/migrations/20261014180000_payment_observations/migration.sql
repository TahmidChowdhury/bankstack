BEGIN;
CREATE TABLE "PaymentOccurrence" (
  "id" TEXT NOT NULL, "identityKey" TEXT NOT NULL,
  "householdRecordId" TEXT, "creditorAccountId" TEXT,
  "name" TEXT NOT NULL, "cycleKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentOccurrence_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "PaymentObservation" (
  "id" TEXT NOT NULL, "occurrenceId" TEXT NOT NULL, "attemptKey" TEXT,
  "fields" TEXT[] NOT NULL,
  "statementBalance" DECIMAL(20,2), "minimumDue" DECIMAL(20,2), "dueOn" DATE,
  "scheduledAmount" DECIMAL(20,2), "withdrawalOn" DATE, "fundingAccountId" TEXT,
  "autopay" BOOLEAN, "status" TEXT,
  "bankDebitAmount" DECIMAL(20,2), "bankDebitOn" DATE, "bankTransactionId" TEXT,
  "creditorPostedAmount" DECIMAL(20,2), "creditorPostedOn" DATE, "creditorReference" TEXT,
  "pendingIncluded" TEXT, "source" TEXT NOT NULL, "verification" TEXT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL, "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "idempotencyKey" TEXT NOT NULL,
  CONSTRAINT "PaymentObservation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentObservation_occurrenceId_fkey" FOREIGN KEY ("occurrenceId")
    REFERENCES "PaymentOccurrence"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PaymentOccurrence_identityKey_key" ON "PaymentOccurrence"("identityKey");
CREATE INDEX "PaymentOccurrence_creditorAccountId_cycleKey_idx" ON "PaymentOccurrence"("creditorAccountId", "cycleKey");
CREATE INDEX "PaymentOccurrence_householdRecordId_cycleKey_idx" ON "PaymentOccurrence"("householdRecordId", "cycleKey");
CREATE UNIQUE INDEX "PaymentObservation_idempotencyKey_key" ON "PaymentObservation"("idempotencyKey");
CREATE INDEX "PaymentObservation_occurrenceId_observedAt_idx" ON "PaymentObservation"("occurrenceId", "observedAt");
COMMIT;
