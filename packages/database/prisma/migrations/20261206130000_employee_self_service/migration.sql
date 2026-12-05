CREATE TABLE "leave_calendars" (
  "branchId" UUID PRIMARY KEY REFERENCES "branches"("id") ON DELETE CASCADE,
  "weekdays" INTEGER[] NOT NULL,
  "holidays" TEXT[] NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "leave_allowances" (
  "id" UUID PRIMARY KEY,
  "staffProfileId" UUID NOT NULL REFERENCES "staff_profiles"("id") ON DELETE CASCADE,
  "startsOn" TEXT NOT NULL,
  "endsOn" TEXT NOT NULL,
  "annualUnits" INTEGER NOT NULL CHECK ("annualUnits" >= 0),
  "sickFullUnits" INTEGER NOT NULL CHECK ("sickFullUnits" >= 0),
  "sickHalfUnits" INTEGER NOT NULL CHECK ("sickHalfUnits" >= 0),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  UNIQUE ("staffProfileId", "startsOn"),
  CHECK ("startsOn" <= "endsOn")
);

CREATE TABLE "employee_requests" (
  "id" UUID PRIMARY KEY,
  "organizationId" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "branchId" UUID NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  "requesterId" UUID NOT NULL,
  "staffProfileId" UUID,
  "allowanceId" UUID REFERENCES "leave_allowances"("id") ON DELETE SET NULL,
  "timeOffId" UUID UNIQUE REFERENCES "staff_time_off"("id") ON DELETE SET NULL,
  "kind" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "details" TEXT,
  "startsOn" TEXT,
  "endsOn" TEXT,
  "annualUnits" INTEGER NOT NULL DEFAULT 0,
  "sickFullUnits" INTEGER NOT NULL DEFAULT 0,
  "sickHalfUnits" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "employee_requests_organizationId_requesterId_createdAt_idx" ON "employee_requests" ("organizationId", "requesterId", "createdAt");
CREATE INDEX "employee_requests_organizationId_branchId_status_createdAt_idx" ON "employee_requests" ("organizationId", "branchId", "status", "createdAt");
CREATE INDEX "employee_requests_staffProfileId_startsOn_endsOn_idx" ON "employee_requests" ("staffProfileId", "startsOn", "endsOn");

CREATE TABLE "employee_request_messages" (
  "id" UUID PRIMARY KEY,
  "requestId" UUID NOT NULL REFERENCES "employee_requests"("id") ON DELETE CASCADE,
  "authorId" UUID NOT NULL,
  "authorRole" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "employee_request_messages_requestId_createdAt_idx" ON "employee_request_messages" ("requestId", "createdAt");

INSERT INTO "permissions" ("id", "code", "description") VALUES (gen_random_uuid(), 'hr.requests.manage', 'Manage confidential employee requests and leave')
ON CONFLICT ("code") DO NOTHING;
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."isSystemRole" AND r."code" IN ('OWNER', 'ADMIN', 'ORGANIZATION_ADMIN') AND p."code" = 'hr.requests.manage'
ON CONFLICT DO NOTHING;
