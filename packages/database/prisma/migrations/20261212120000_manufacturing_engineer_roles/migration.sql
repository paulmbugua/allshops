INSERT INTO "permissions" ("id", "code", "description")
VALUES (gen_random_uuid(), 'manufacturing.recipe.edit', 'Edit mixing recipes for configured production SKUs')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "roles" ("id", "name", "code", "isSystemRole", "updatedAt")
SELECT gen_random_uuid(), candidate.name, candidate.code, true, CURRENT_TIMESTAMP
FROM (VALUES ('Production Engineer', 'PRODUCTION_ENGINEER'), ('Quality Reviewer', 'QUALITY_REVIEWER')) AS candidate(name, code)
WHERE NOT EXISTS (
  SELECT 1 FROM "roles" r WHERE r."organizationId" IS NULL AND r."code" = candidate.code
);

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."organizationId" IS NULL AND r."isSystemRole" AND (
  (r."code" IN ('OWNER', 'ADMIN') AND p."code" = 'manufacturing.recipe.edit')
  OR (r."code" = 'PRODUCTION_ENGINEER' AND p."code" IN ('organization.read', 'branch.read', 'manufacturing.read', 'manufacturing.recipe.edit', 'manufacturing.run'))
  OR (r."code" = 'QUALITY_REVIEWER' AND p."code" IN ('organization.read', 'branch.read', 'manufacturing.read', 'manufacturing.quality'))
)
ON CONFLICT DO NOTHING;
