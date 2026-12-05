CREATE TABLE "restaurant_payroll_entries" (
  "id" UUID PRIMARY KEY,
  "branchId" UUID NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  "staffId" UUID NOT NULL REFERENCES "staff_profiles"("id") ON DELETE CASCADE,
  "period" TEXT NOT NULL,
  "basicMinor" INTEGER NOT NULL CHECK ("basicMinor" >= 0),
  "extraMinor" INTEGER NOT NULL CHECK ("extraMinor" >= 0),
  "taxMinor" INTEGER NOT NULL CHECK ("taxMinor" >= 0),
  "statutoryMinor" INTEGER NOT NULL CHECK ("statutoryMinor" >= 0),
  "advanceMinor" INTEGER NOT NULL CHECK ("advanceMinor" >= 0),
  "netMinor" INTEGER NOT NULL CHECK ("netMinor" >= 0),
  "approvedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  UNIQUE ("staffId", "period")
);
CREATE INDEX "restaurant_payroll_entries_branchId_period_idx" ON "restaurant_payroll_entries" ("branchId", "period");

CREATE TABLE "restaurant_attendance" (
  "id" UUID PRIMARY KEY,
  "branchId" UUID NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  "staffId" UUID NOT NULL REFERENCES "staff_profiles"("id") ON DELETE CASCADE,
  "workDate" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "endedAt" TIMESTAMP(3) NOT NULL,
  "breakMinutes" INTEGER NOT NULL CHECK ("breakMinutes" >= 0),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  UNIQUE ("staffId", "workDate"),
  CHECK ("startedAt" < "endedAt")
);
CREATE INDEX "restaurant_attendance_branchId_workDate_idx" ON "restaurant_attendance" ("branchId", "workDate");
