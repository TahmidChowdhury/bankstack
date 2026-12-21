BEGIN;
ALTER TABLE "PaymentObservation" ADD COLUMN "autopayRule" TEXT;
COMMIT;
