CREATE TABLE "discipline_cases" (
  "id" UUID PRIMARY KEY,
  "organizationId" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "branchId" UUID NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  "employeeId" UUID NOT NULL,
  "employeeName" TEXT NOT NULL,
  "employeeNumber" TEXT NOT NULL,
  "issuerId" UUID NOT NULL,
  "custodianId" UUID,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('SHOW_CAUSE', 'WARNING', 'PIP')),
  "title" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN' CHECK ("status" IN ('OPEN', 'ESCALATED', 'APPEALED', 'CLOSED')),
  "responseBy" TIMESTAMP(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "discipline_cases_organizationId_employeeId_createdAt_idx" ON "discipline_cases" ("organizationId", "employeeId", "createdAt");
CREATE INDEX "discipline_cases_organizationId_branchId_status_createdAt_idx" ON "discipline_cases" ("organizationId", "branchId", "status", "createdAt");

CREATE TABLE "discipline_entries" (
  "id" UUID PRIMARY KEY,
  "caseId" UUID NOT NULL REFERENCES "discipline_cases"("id") ON DELETE CASCADE,
  "authorId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "shared" BOOLEAN NOT NULL DEFAULT true,
  "fileName" TEXT,
  "file" BYTEA,
  "emailStatus" TEXT,
  "emailedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "discipline_entries_caseId_createdAt_idx" ON "discipline_entries" ("caseId", "createdAt");

INSERT INTO "permissions" ("id","code","description") VALUES
  (gen_random_uuid(), 'hr.discipline.issue', 'Issue disciplinary notices and PIPs for assigned branch staff'),
  (gen_random_uuid(), 'hr.discipline.manage', 'Review confidential cases, assign custodians, and issue outcomes')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("roleId","permissionId")
SELECT r."id", p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."isSystemRole" AND
  ((r."code" IN ('OWNER','ADMIN','ORGANIZATION_ADMIN') AND p."code" IN ('hr.discipline.issue','hr.discipline.manage'))
  OR (r."code" = 'POS_SUPERVISOR' AND p."code" = 'hr.discipline.issue'))
ON CONFLICT DO NOTHING;
