-- Additive servicer detail tables. Groups belong to one parent account.
BEGIN;
CREATE TABLE "StudentLoanGroup" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "servicerGroupId" TEXT NOT NULL,
    "loanType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StudentLoanGroup_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "StudentLoanGroupObservation" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "verification" TEXT NOT NULL,
    "fields" TEXT[],
    "balance" DECIMAL(20,2),
    "apr" DECIMAL(9,6),
    "dueDate" TIMESTAMP(3),
    "minimumPayment" DECIMAL(20,2),
    "importBatchId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    CONSTRAINT "StudentLoanGroupObservation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StudentLoanGroup_accountId_servicerGroupId_key" ON "StudentLoanGroup"("accountId", "servicerGroupId");
CREATE UNIQUE INDEX "StudentLoanGroupObservation_idempotencyKey_key" ON "StudentLoanGroupObservation"("idempotencyKey");
CREATE INDEX "StudentLoanGroupObservation_groupId_effectiveAt_idx" ON "StudentLoanGroupObservation"("groupId", "effectiveAt");
ALTER TABLE "StudentLoanGroup" ADD CONSTRAINT "StudentLoanGroup_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StudentLoanGroupObservation" ADD CONSTRAINT "StudentLoanGroupObservation_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StudentLoanGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StudentLoanGroupObservation" ADD CONSTRAINT "StudentLoanGroupObservation_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "FinancialImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER "StudentLoanGroupObservation_immutable" BEFORE UPDATE OR DELETE ON "StudentLoanGroupObservation" FOR EACH ROW EXECUTE FUNCTION "reject_financial_history_mutation"();
ALTER TABLE "StudentLoanGroup" ADD CONSTRAINT "StudentLoanGroup_type_check" CHECK ("loanType" IN ('subsidized','unsubsidized'));
ALTER TABLE "StudentLoanGroupObservation" ADD CONSTRAINT "StudentLoanGroupObservation_amount_check" CHECK ("balance" >= 0 AND ("minimumPayment" IS NULL OR "minimumPayment" >= 0));
ALTER TABLE "StudentLoanGroupObservation" ADD CONSTRAINT "StudentLoanGroupObservation_apr_check" CHECK ("apr" BETWEEN 0 AND 100);
ALTER TABLE "StudentLoanGroupObservation" ADD CONSTRAINT "StudentLoanGroupObservation_fields_check" CHECK ("fields" IS NOT NULL AND "fields" <@ ARRAY['balance','apr','dueDate','minimumPayment']::text[]);

COMMIT;
