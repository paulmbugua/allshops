BEGIN;

ALTER TABLE "organizations" ADD COLUMN "employeeLoginCode" TEXT
  NOT NULL DEFAULT upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
CREATE UNIQUE INDEX "organizations_employeeLoginCode_key" ON "organizations"("employeeLoginCode");

ALTER TABLE "organization_users" ADD COLUMN "legacyEmployeeNumber" TEXT;
ALTER TABLE "staff_profiles" ADD COLUMN "legacyEmployeeNumber" TEXT;

-- A membership and its linked staff profile share one employee identity.
CREATE TEMP TABLE employee_number_backfill ON COMMIT DROP AS
WITH people AS (
  SELECT m."organizationId", p.id AS staff_id, m.id AS membership_id,
    LEAST(m."createdAt", COALESCE(p."createdAt", m."createdAt")) AS joined_at
  FROM "organization_users" m
  LEFT JOIN "staff_profiles" p ON p."organizationId" = m."organizationId" AND p."userId" = m."userId"
  UNION ALL
  SELECT p."organizationId", p.id, NULL, p."createdAt"
  FROM "staff_profiles" p
  WHERE NOT EXISTS (
    SELECT 1 FROM "organization_users" m WHERE m."organizationId" = p."organizationId" AND m."userId" = p."userId"
  )
)
SELECT *, row_number() OVER (PARTITION BY "organizationId" ORDER BY joined_at, COALESCE(membership_id, staff_id)) AS number
FROM people;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM employee_number_backfill WHERE number > 9999) THEN
    RAISE EXCEPTION 'A company has more than 9,999 staff identities. Four-digit employee numbers cannot be assigned.';
  END IF;
END $$;

-- Move existing numbers out of the unique keys before assigning the new sequence.
UPDATE "organization_users" SET "legacyEmployeeNumber" = "employeeNumber", "employeeNumber" = 'backfill-' || id::text;
UPDATE "staff_profiles" SET "legacyEmployeeNumber" = "employeeNumber", "employeeNumber" = NULL;

UPDATE "organization_users" m SET "employeeNumber" = lpad(b.number::text, 4, '0')
FROM employee_number_backfill b WHERE b.membership_id = m.id;
UPDATE "staff_profiles" p SET "employeeNumber" = lpad(b.number::text, 4, '0')
FROM employee_number_backfill b WHERE b.staff_id = p.id;
UPDATE "organizations" o
SET "nextEmployeeNumber" = limits.last_number + 1
FROM (SELECT "organizationId", max(number)::int AS last_number FROM employee_number_backfill GROUP BY "organizationId") limits
WHERE limits."organizationId" = o.id;

ALTER TABLE "organization_users" ADD CONSTRAINT "organization_users_employee_number_format"
  CHECK ("employeeNumber" ~ '^[0-9]{4}$' AND "employeeNumber" <> '0000');
ALTER TABLE "staff_profiles" ALTER COLUMN "employeeNumber" SET NOT NULL;
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_employee_number_format"
  CHECK ("employeeNumber" ~ '^[0-9]{4}$' AND "employeeNumber" <> '0000');

COMMIT;
