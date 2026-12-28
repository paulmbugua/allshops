-- Update only standard KES list prices. Historical and due invoices are snapshots.
BEGIN;
UPDATE "plans" SET "monthlyPriceMinor" = 290000, "annualPriceMinor" = 2900000,
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "code" = 'BUSINESS' AND "currency" = 'KES'
  AND "monthlyPriceMinor" = 300000 AND "annualPriceMinor" = 3000000;

INSERT INTO "plan_features" ("id", "planId", "featureCode", "enabled")
SELECT gen_random_uuid(), p.id, f.code, true
FROM "plans" p CROSS JOIN (VALUES ('suppliers'), ('purchases')) AS f(code)
WHERE p.code = 'STARTER' AND p.currency = 'KES'
ON CONFLICT ("planId", "featureCode") DO UPDATE SET "enabled" = true;
COMMIT;
