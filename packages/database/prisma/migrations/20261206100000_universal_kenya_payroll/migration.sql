ALTER TABLE "restaurant_payroll_entries"
  ADD COLUMN "employeeName" TEXT,
  ADD COLUMN "employeeNumber" TEXT,
  ADD COLUMN "calculation" JSONB,
  ADD COLUMN "employeeTaxDetails" JSONB,
  ADD COLUMN "approvalUserId" UUID,
  ADD COLUMN "paidAt" TIMESTAMP(3),
  ADD COLUMN "paymentMethod" TEXT,
  ADD COLUMN "paymentReference" TEXT,
  ADD COLUMN "paymentUserId" UUID,
  ADD CONSTRAINT "restaurant_payroll_payment_requires_approval"
    CHECK ("paidAt" IS NULL OR ("approvedAt" IS NOT NULL AND "paymentMethod" IS NOT NULL));

CREATE TABLE "kenya_payroll_profiles" (
  "staffId" UUID PRIMARY KEY REFERENCES "staff_profiles"("id") ON DELETE CASCADE,
  "basicMinor" INTEGER NOT NULL DEFAULT 0 CHECK ("basicMinor" >= 0),
  "resident" BOOLEAN NOT NULL DEFAULT true,
  "kraPin" TEXT,
  "nssfNumber" TEXT,
  "shaNumber" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

INSERT INTO "permissions" ("id", "code", "description") VALUES
  (gen_random_uuid(), 'payroll.read', 'View payroll and payroll documents'),
  (gen_random_uuid(), 'payroll.manage', 'Prepare payroll and record attendance'),
  (gen_random_uuid(), 'payroll.approve', 'Approve payroll and record salary payments')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE p."code" IN ('payroll.read', 'payroll.manage', 'payroll.approve')
  AND (
    (r."isSystemRole" AND r."code" IN ('OWNER', 'ADMIN', 'ORGANIZATION_ADMIN'))
    OR (
      SELECT count(*) FROM "role_permissions" rp
      JOIN "permissions" legacy ON legacy."id" = rp."permissionId"
      WHERE rp."roleId" = r."id" AND legacy."code" IN ('organization.update', 'staff.update')
    ) = 2
  )
ON CONFLICT DO NOTHING;
