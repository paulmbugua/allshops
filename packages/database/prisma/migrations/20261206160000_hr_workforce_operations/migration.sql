-- AlterTable
ALTER TABLE "restaurant_attendance" ADD COLUMN     "deviceShiftKey" TEXT,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'MANUAL';

-- CreateTable
CREATE TABLE "hr_clock_devices" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_clock_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_clock_enrollments" (
    "deviceId" UUID NOT NULL,
    "employeeCode" TEXT NOT NULL,
    "staffId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_clock_enrollments_pkey" PRIMARY KEY ("deviceId","employeeCode")
);

-- CreateTable
CREATE TABLE "hr_clock_punches" (
    "id" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "eventRef" TEXT NOT NULL,
    "shiftRef" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "punchedAt" TIMESTAMP(3) NOT NULL,
    "breakMinutes" INTEGER NOT NULL DEFAULT 0 CHECK ("breakMinutes" BETWEEN 0 AND 1439),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_clock_punches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_overtime_rates" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "roleId" UUID NOT NULL,
    "roleName" TEXT NOT NULL,
    "effectiveOn" TEXT NOT NULL,
    "hourlyMinor" INTEGER NOT NULL,
    "ordinaryBps" INTEGER NOT NULL,
    "restBps" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_overtime_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_overtime_shifts" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "employeeName" TEXT NOT NULL,
    "roleName" TEXT NOT NULL,
    "workDate" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "hourlyMinor" INTEGER NOT NULL,
    "multiplierBps" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "minutes" INTEGER,
    "amountMinor" INTEGER,
    "reviewNote" TEXT,
    "createdBy" UUID NOT NULL,
    "reviewedBy" UUID,
    "reviewedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hr_overtime_shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_cases" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "staffId" UUID,
    "employeeUserId" UUID,
    "employeeName" TEXT,
    "employmentStart" TEXT,
    "effectiveOn" TEXT,
    "employmentRole" TEXT,
    "workplace" TEXT,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "openedBy" UUID NOT NULL,
    "custodianId" UUID,
    "closedBy" UUID,
    "closedAt" TIMESTAMP(3),
    "outcome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hr_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_case_events" (
    "id" UUID NOT NULL,
    "caseId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_case_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hr_clock_devices_organizationId_branchId_idx" ON "hr_clock_devices"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "hr_clock_enrollments_deviceId_staffId_key" ON "hr_clock_enrollments"("deviceId", "staffId");

-- CreateIndex
CREATE INDEX "hr_clock_punches_deviceId_status_createdAt_idx" ON "hr_clock_punches"("deviceId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "hr_clock_punches_deviceId_eventRef_key" ON "hr_clock_punches"("deviceId", "eventRef");

-- CreateIndex
CREATE UNIQUE INDEX "hr_clock_punches_deviceId_staffId_shiftRef_direction_key" ON "hr_clock_punches"("deviceId", "staffId", "shiftRef", "direction");

-- CreateIndex
CREATE UNIQUE INDEX "hr_overtime_rates_organizationId_branchId_roleId_effectiveO_key" ON "hr_overtime_rates"("organizationId", "branchId", "roleId", "effectiveOn");

-- CreateIndex
CREATE INDEX "hr_overtime_shifts_organizationId_branchId_staffId_workDate_idx" ON "hr_overtime_shifts"("organizationId", "branchId", "staffId", "workDate", "status");

-- CreateIndex
CREATE INDEX "hr_cases_organizationId_branchId_status_createdAt_idx" ON "hr_cases"("organizationId", "branchId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "hr_cases_organizationId_employeeUserId_closedAt_idx" ON "hr_cases"("organizationId", "employeeUserId", "closedAt");

-- CreateIndex
CREATE INDEX "hr_case_events_caseId_createdAt_idx" ON "hr_case_events"("caseId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "restaurant_attendance_deviceShiftKey_key" ON "restaurant_attendance"("deviceShiftKey");

-- AddForeignKey
ALTER TABLE "hr_clock_devices" ADD CONSTRAINT "hr_clock_devices_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_clock_enrollments" ADD CONSTRAINT "hr_clock_enrollments_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "hr_clock_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_clock_punches" ADD CONSTRAINT "hr_clock_punches_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "hr_clock_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_overtime_rates" ADD CONSTRAINT "hr_overtime_rates_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_overtime_shifts" ADD CONSTRAINT "hr_overtime_shifts_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_cases" ADD CONSTRAINT "hr_cases_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_case_events" ADD CONSTRAINT "hr_case_events_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "hr_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "restaurant_attendance" ADD COLUMN "employeeUserId" UUID;
CREATE INDEX "restaurant_attendance_employeeUserId_workDate_idx" ON "restaurant_attendance" ("employeeUserId", "workDate");
ALTER TABLE "hr_clock_enrollments" ADD COLUMN "employeeUserId" UUID;
ALTER TABLE "hr_overtime_shifts" ADD COLUMN "employeeUserId" UUID;

ALTER TABLE "hr_clock_punches" ADD CHECK ("direction" IN ('IN','OUT') AND "status" IN ('PENDING','POSTED','REVIEW'));
ALTER TABLE "hr_overtime_rates" ADD CHECK ("hourlyMinor" > 0 AND "ordinaryBps" >= 15000 AND "restBps" >= 20000);
ALTER TABLE "hr_overtime_shifts" ADD CHECK ("endsAt" > "startsAt" AND "status" IN ('SCHEDULED','APPROVED','REJECTED'));
ALTER TABLE "hr_cases" ADD CHECK ("status" IN ('OPEN','ESCALATED','CLOSED'));

INSERT INTO "permissions" ("id","code","description") VALUES
  (gen_random_uuid(), 'hr.clock.read', 'View branch attendance and overtime'),
  (gen_random_uuid(), 'hr.clock.manage', 'Manage fingerprint clock credentials and staff mappings'),
  (gen_random_uuid(), 'hr.overtime.schedule', 'Schedule staff overtime'),
  (gen_random_uuid(), 'hr.overtime.approve', 'Configure role rates and approve payable overtime'),
  (gen_random_uuid(), 'hr.cases.manage', 'Manage confidential company cases and separations')
ON CONFLICT ("code") DO NOTHING;
INSERT INTO "role_permissions" ("roleId","permissionId")
SELECT r."id",p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."isSystemRole" AND p."code" IN ('hr.clock.read','hr.clock.manage','hr.overtime.schedule','hr.overtime.approve','hr.cases.manage')
  AND (r."code" IN ('OWNER','ADMIN','ORGANIZATION_ADMIN') OR
    (r."code" = 'POS_SUPERVISOR' AND p."code" IN ('hr.clock.read','hr.overtime.schedule')))
ON CONFLICT DO NOTHING;
