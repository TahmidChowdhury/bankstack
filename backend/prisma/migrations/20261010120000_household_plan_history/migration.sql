CREATE TABLE "HouseholdPlanVersion" (
    "id" TEXT NOT NULL,
    "plan" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HouseholdPlanVersion_pkey" PRIMARY KEY ("id")
);
