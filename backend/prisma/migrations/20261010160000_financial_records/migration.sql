BEGIN;

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "currency" TEXT NOT NULL DEFAULT 'USD',
ADD COLUMN     "debtKind" TEXT,
ADD COLUMN     "owner" TEXT,
ALTER COLUMN "plaidAccountId" DROP NOT NULL,
ALTER COLUMN "currentBalance" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "providerRemovedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AccountObservation" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "verification" TEXT NOT NULL,
    "fields" TEXT[],
    "balance" DECIMAL(20,2),
    "availableBalance" DECIMAL(20,2),
    "creditLimit" DECIMAL(20,2),
    "minimumPayment" DECIMAL(20,2),
    "apr" DECIMAL(9,6),
    "dueDayOfMonth" INTEGER,
    "dueDate" TIMESTAMP(3),
    "importBatchId" TEXT,
    "idempotencyKey" TEXT NOT NULL,

    CONSTRAINT "AccountObservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DebtRatePeriod" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "apr" DECIMAL(9,6),
    "subsequentApr" DECIMAL(9,6),
    "applicableBalance" DECIMAL(20,2),
    "scope" TEXT NOT NULL,
    "deferredInterest" BOOLEAN,
    "source" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DebtRatePeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MortgageDetails" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "servicer" TEXT,
    "originalPrincipal" DECIMAL(20,2),
    "originalTermMonths" INTEGER,
    "totalPayment" DECIMAL(20,2),
    "principalInterest" DECIMAL(20,2),
    "taxEscrow" DECIMAL(20,2),
    "insuranceEscrow" DECIMAL(20,2),
    "pmi" DECIMAL(20,2),
    "autopay" BOOLEAN,

    CONSTRAINT "MortgageDetails_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialImportBatch" (
    "id" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREVIEW',
    "preview" JSONB NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancialImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransactionClassification" (
    "id" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "eventKey" TEXT,
    "projectId" TEXT,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TransactionClassification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountObservation_idempotencyKey_key" ON "AccountObservation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AccountObservation_accountId_effectiveAt_idx" ON "AccountObservation"("accountId", "effectiveAt");

-- CreateIndex
CREATE INDEX "DebtRatePeriod_accountId_startsAt_idx" ON "DebtRatePeriod"("accountId", "startsAt");

-- CreateIndex
CREATE INDEX "MortgageDetails_accountId_effectiveAt_idx" ON "MortgageDetails"("accountId", "effectiveAt");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialImportBatch_contentHash_key" ON "FinancialImportBatch"("contentHash");

-- CreateIndex
CREATE INDEX "TransactionClassification_transactionId_createdAt_idx" ON "TransactionClassification"("transactionId", "createdAt");

-- AddForeignKey
ALTER TABLE "AccountObservation" ADD CONSTRAINT "AccountObservation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountObservation" ADD CONSTRAINT "AccountObservation_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "FinancialImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtRatePeriod" ADD CONSTRAINT "DebtRatePeriod_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MortgageDetails" ADD CONSTRAINT "MortgageDetails_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransactionClassification" ADD CONSTRAINT "TransactionClassification_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Enforce append-only financial evidence. Corrections must append new versions.
CREATE FUNCTION "reject_financial_history_mutation"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Financial history is append-only; append a correction instead';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "AccountObservation_immutable" BEFORE UPDATE OR DELETE ON "AccountObservation" FOR EACH ROW EXECUTE FUNCTION "reject_financial_history_mutation"();
CREATE TRIGGER "DebtRatePeriod_immutable" BEFORE UPDATE OR DELETE ON "DebtRatePeriod" FOR EACH ROW EXECUTE FUNCTION "reject_financial_history_mutation"();
CREATE TRIGGER "MortgageDetails_immutable" BEFORE UPDATE OR DELETE ON "MortgageDetails" FOR EACH ROW EXECUTE FUNCTION "reject_financial_history_mutation"();
CREATE TRIGGER "TransactionClassification_immutable" BEFORE UPDATE OR DELETE ON "TransactionClassification" FOR EACH ROW EXECUTE FUNCTION "reject_financial_history_mutation"();
ALTER TABLE "Account" ADD CONSTRAINT "Account_debtKind_check" CHECK ("debtKind" IS NULL OR "debtKind" IN ('credit_card','student_loan','mortgage','other_loan'));
ALTER TABLE "AccountObservation" ADD CONSTRAINT "AccountObservation_due_day_check" CHECK ("dueDayOfMonth" BETWEEN 1 AND 31);
ALTER TABLE "AccountObservation" ADD CONSTRAINT "AccountObservation_apr_check" CHECK ("apr" BETWEEN 0 AND 100);
ALTER TABLE "AccountObservation" ADD CONSTRAINT "AccountObservation_minimum_check" CHECK ("minimumPayment" >= 0);
ALTER TABLE "AccountObservation" ADD CONSTRAINT "AccountObservation_verification_check" CHECK ("verification" IN ('user_reported','provider_reported','bank_verified','legacy'));
ALTER TABLE "DebtRatePeriod" ADD CONSTRAINT "DebtRatePeriod_dates_check" CHECK ("startsAt" IS NULL OR "endsAt" IS NULL OR "startsAt" <= "endsAt");
ALTER TABLE "DebtRatePeriod" ADD CONSTRAINT "DebtRatePeriod_apr_check" CHECK ("apr" BETWEEN 0 AND 100 AND ("subsequentApr" IS NULL OR "subsequentApr" BETWEEN 0 AND 100));
ALTER TABLE "TransactionClassification" ADD CONSTRAINT "TransactionClassification_kind_check" CHECK ("kind" IN ('spending','transfer','debt_payment','mortgage_payment','escrow_component','renovation_funding'));
ALTER TABLE "AccountObservation" ADD CONSTRAINT "AccountObservation_fields_check" CHECK ("fields" IS NOT NULL AND "fields" <@ ARRAY['balance','availableBalance','creditLimit','minimumPayment','apr','dueDayOfMonth','dueDate']::text[]);

COMMIT;
