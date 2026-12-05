ALTER TABLE "organizations"
  ADD COLUMN "loyaltyEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "loyaltyStepMinor" INTEGER NOT NULL DEFAULT 10000 CHECK ("loyaltyStepMinor" > 0),
  ADD COLUMN "loyaltyPointsPerStep" INTEGER NOT NULL DEFAULT 1 CHECK ("loyaltyPointsPerStep" BETWEEN 1 AND 100),
  ADD COLUMN "loyaltyExpiryDays" INTEGER CHECK ("loyaltyExpiryDays" BETWEEN 1 AND 3650);
ALTER TABLE "sale_loyalty_awards" ADD COLUMN "expiresAt" TIMESTAMP(3);
