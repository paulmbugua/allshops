INSERT INTO "permissions" ("id", "code", "description")
VALUES (gen_random_uuid(), 'learning.manage', 'Manage staff training and assignments')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "roles" ("id", "name", "code", "isSystemRole", "updatedAt")
SELECT gen_random_uuid(), 'HR Manager', 'HR_MANAGER', true, CURRENT_TIMESTAMP
WHERE NOT EXISTS (
  SELECT 1 FROM "roles" WHERE "organizationId" IS NULL AND "code" = 'HR_MANAGER'
);

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r CROSS JOIN "permissions" p
WHERE r."organizationId" IS NULL AND r."isSystemRole"
  AND (
    (r."code" IN ('OWNER', 'ADMIN') AND p."code" = 'learning.manage')
    OR (r."code" = 'HR_MANAGER' AND p."code" IN (
      'organization.read', 'branch.read',
      'staff.read', 'staff.create', 'staff.update',
      'staff_availability.read', 'staff_availability.manage',
      'hr.requests.manage', 'hr.discipline.issue', 'hr.discipline.manage',
      'hr.clock.read', 'hr.clock.manage', 'hr.overtime.schedule', 'hr.overtime.approve',
      'hr.cases.manage', 'learning.manage', 'payroll.read', 'payroll.manage'
    ))
  )
ON CONFLICT DO NOTHING;
