INSERT INTO "permissions" ("id", "code", "description")
VALUES (gen_random_uuid(), 'employee.self_service', 'Use your own employee portal')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "roles" ("id", "name", "code", "isSystemRole", "updatedAt")
SELECT gen_random_uuid(), 'Labourer', 'LABOURER', true, CURRENT_TIMESTAMP
WHERE NOT EXISTS (
  SELECT 1 FROM "roles" WHERE "organizationId" IS NULL AND "code" = 'LABOURER'
);

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r CROSS JOIN "permissions" p
WHERE r."organizationId" IS NULL AND r."isSystemRole" AND r."code" IN ('LABOURER', 'OWNER', 'ADMIN', 'MANAGER', 'BRANCH_MANAGER')
  AND p."code" = 'employee.self_service'
ON CONFLICT DO NOTHING;
