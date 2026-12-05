ALTER TABLE "kenya_payroll_profiles" ADD COLUMN "payoutPhone" TEXT;
CREATE TABLE "payroll_payouts" (
  "id" UUID PRIMARY KEY,
  "entryId" UUID NOT NULL REFERENCES "restaurant_payroll_entries"("id") ON DELETE CASCADE,
  "reference" TEXT UNIQUE NOT NULL,
  "amountMinor" INTEGER NOT NULL CHECK ("amountMinor" > 0),
  "recipientCode" TEXT,
  "providerCode" TEXT,
  "status" TEXT NOT NULL,
  "mode" TEXT NOT NULL CHECK ("mode" IN ('test', 'live')),
  "initiatedBy" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "payroll_payouts_entryId_createdAt_idx" ON "payroll_payouts" ("entryId", "createdAt");
CREATE UNIQUE INDEX "payroll_payouts_one_active_per_entry" ON "payroll_payouts" ("entryId")
WHERE "status" IN ('PREPARING', 'PENDING', 'OTP', 'REVIEW', 'PAID');

CREATE TABLE "learning_courses" (
  "id" UUID PRIMARY KEY,
  "organizationId" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "materials" JSONB NOT NULL,
  "questions" JSONB NOT NULL,
  "passPercent" INTEGER NOT NULL CHECK ("passPercent" BETWEEN 1 AND 100),
  "publishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "learning_courses_organizationId_createdAt_idx" ON "learning_courses" ("organizationId", "createdAt");

CREATE TABLE "learning_assignments" (
  "id" UUID PRIMARY KEY,
  "courseId" UUID NOT NULL REFERENCES "learning_courses"("id") ON DELETE CASCADE,
  "userId" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "dueAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readLessons" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "completedAt" TIMESTAMP(3),
  UNIQUE ("courseId", "userId")
);
CREATE INDEX "learning_assignments_userId_createdAt_idx" ON "learning_assignments" ("userId", "createdAt");

CREATE TABLE "learning_attempts" (
  "id" UUID PRIMARY KEY,
  "assignmentId" UUID NOT NULL REFERENCES "learning_assignments"("id") ON DELETE CASCADE,
  "attemptKey" UUID NOT NULL,
  "answers" INTEGER[] NOT NULL,
  "score" INTEGER NOT NULL CHECK ("score" BETWEEN 0 AND 100),
  "passed" BOOLEAN NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("assignmentId", "attemptKey")
);
CREATE INDEX "learning_attempts_assignmentId_createdAt_idx" ON "learning_attempts" ("assignmentId", "createdAt");
