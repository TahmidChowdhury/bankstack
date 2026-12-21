BEGIN;

-- Additive import evidence and explicit identity mapping. Existing rows are untouched.
CREATE TABLE "FinancialSourceAccount" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sourceNamespace" TEXT NOT NULL,
  "sourceAccountId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "sourceIdentity" JSONB NOT NULL,
  "importBatchId" TEXT NOT NULL REFERENCES "FinancialImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "FSAccount_source_identity_key"
  ON "FinancialSourceAccount"("sourceNamespace", "sourceAccountId");

CREATE TABLE "FinancialTransactionSource" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sourceNamespace" TEXT NOT NULL,
  "sourceTransactionId" TEXT NOT NULL,
  "sourceAccountId" TEXT NOT NULL,
  "sourceSha256" TEXT NOT NULL,
  "rowHash" TEXT NOT NULL,
  "sourceDate" TEXT NOT NULL,
  "amount" DECIMAL(20,2) NOT NULL,
  "pending" BOOLEAN NOT NULL,
  "verification" TEXT NOT NULL DEFAULT 'user_reported' CHECK ("verification" = 'user_reported'),
  "transferAccountId" TEXT,
  "transferTransactionId" TEXT,
  "raw" JSONB NOT NULL,
  "rawUTF8" TEXT NOT NULL,
  "importBatchId" TEXT NOT NULL REFERENCES "FinancialImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "FTSource_source_transaction_key"
  ON "FinancialTransactionSource"("sourceNamespace", "sourceTransactionId");
CREATE INDEX "FTSource_account_date_idx"
  ON "FinancialTransactionSource"("sourceNamespace", "sourceAccountId", "sourceDate");

ALTER TABLE "Transaction" ADD COLUMN "importedSourceId" TEXT;
CREATE UNIQUE INDEX "Transaction_importedSourceId_key" ON "Transaction"("importedSourceId");
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_importedSourceId_fkey"
  FOREIGN KEY ("importedSourceId") REFERENCES "FinancialTransactionSource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER "FinancialSourceAccount_immutable" BEFORE UPDATE OR DELETE ON "FinancialSourceAccount"
  FOR EACH ROW EXECUTE FUNCTION "reject_financial_history_mutation"();
CREATE TRIGGER "FinancialTransactionSource_immutable" BEFORE UPDATE OR DELETE ON "FinancialTransactionSource"
  FOR EACH ROW EXECUTE FUNCTION "reject_financial_history_mutation"();

CREATE FUNCTION "protect_imported_transaction"() RETURNS trigger AS $$
BEGIN
  IF OLD."importedSourceId" IS NOT NULL OR (TG_OP = 'UPDATE' AND NEW."importedSourceId" IS NOT NULL) THEN
    RAISE EXCEPTION 'Imported transaction history is append-only';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "Transaction_imported_immutable" BEFORE UPDATE OR DELETE ON "Transaction"
  FOR EACH ROW EXECUTE FUNCTION "protect_imported_transaction"();

COMMIT;
