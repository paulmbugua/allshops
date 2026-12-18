import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Test } from "@nestjs/testing";
import { prisma } from "@allshops/database";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configureApi } from "../src/configure-api.js";

const module = await Test.createTestingModule({
  imports: [AppModule],
}).compile();
const app = module.createNestApplication();
configureApi(app);
await app.init();

const suffix = randomUUID().slice(0, 8);
const emails = {
  ownerA: `phase1-owner-a-${suffix}@example.com`,
  ownerB: `phase1-owner-b-${suffix}@example.com`,
  admin: `phase1-admin-${suffix}@example.com`,
  hr: `phase1-hr-${suffix}@example.com`,
  employee: `phase1-employee-${suffix}@example.com`,
  cashier: `phase1-cashier-${suffix}@example.com`,
};
const organizationIds: string[] = [];
const password = "StrongPass123!";
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const cookie = (response: request.Response): string => {
  const value = response.headers["set-cookie"];
  const first = Array.isArray(value) ? value[0] : value;
  assert.ok(first);
  return first.split(";")[0]!;
};

try {
  const registerA = await request(app.getHttpServer())
    .post("/api/v1/auth/register")
    .send({ name: "Owner A", email: emails.ownerA, password });
  assert.equal(registerA.status, 201);
  assert.ok(registerA.body.accessToken);
  assert.equal(registerA.body.refreshToken, undefined);
  const blockedBeforeActivation = await request(app.getHttpServer())
    .post("/api/v1/organizations")
    .set(bearer(registerA.body.accessToken))
    .send({ name: "Blocked Organization", businessType: "RETAIL" });
  assert.equal(blockedBeforeActivation.status, 403);
  assert.equal(blockedBeforeActivation.body.code, "EMAIL_ACTIVATION_REQUIRED");
  const activatedA = await request(app.getHttpServer())
    .post("/api/v1/auth/activate-account")
    .send({ token: registerA.body.activationToken });
  assert.equal(activatedA.status, 201);
  const tokenA = activatedA.body.accessToken as string;
  const refreshA = cookie(activatedA);

  const duplicate = await request(app.getHttpServer())
    .post("/api/v1/auth/register")
    .send({ name: "Duplicate", email: emails.ownerA.toUpperCase(), password });
  assert.equal(duplicate.status, 409);

  const invalidLogin = await request(app.getHttpServer())
    .post("/api/v1/auth/login")
    .send({ email: emails.ownerA, password: "WrongPass123!" });
  assert.equal(invalidLogin.status, 401);

  const unauthenticatedMe = await request(app.getHttpServer()).get(
    "/api/v1/auth/me",
  );
  assert.equal(unauthenticatedMe.status, 401);

  const createOrgA = await request(app.getHttpServer())
    .post("/api/v1/organizations")
    .set(bearer(tokenA))
    .send({ name: "Organization A", businessType: "RETAIL" });
  assert.equal(createOrgA.status, 201);
  const orgA = createOrgA.body.id as string;
  organizationIds.push(orgA);

  const createBranchA = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgA}/branches`)
    .set(bearer(tokenA))
    .send({ name: "Branch A", code: `A_${suffix.toUpperCase()}` });
  assert.equal(createBranchA.status, 201);
  const branchA = createBranchA.body.id as string;

  const registerB = await request(app.getHttpServer())
    .post("/api/v1/auth/register")
    .send({ name: "Owner B", email: emails.ownerB, password });
  assert.equal(registerB.status, 201);
  const activatedB = await request(app.getHttpServer())
    .post("/api/v1/auth/activate-account")
    .send({ token: registerB.body.activationToken });
  assert.equal(activatedB.status, 201);
  const tokenB = activatedB.body.accessToken as string;

  const createOrgB = await request(app.getHttpServer())
    .post("/api/v1/organizations")
    .set(bearer(tokenB))
    .send({ name: "Organization B", businessType: "GROCERY" });
  assert.equal(createOrgB.status, 201);
  const orgB = createOrgB.body.id as string;
  organizationIds.push(orgB);

  const createBranchB = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgB}/branches`)
    .set(bearer(tokenB))
    .send({ name: "Branch B", code: `B_${suffix.toUpperCase()}` });
  assert.equal(createBranchB.status, 201);
  const branchB = createBranchB.body.id as string;

  assert.equal(
    (
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${orgB}`)
        .set(bearer(tokenA))
    ).status,
    403,
  );
  assert.equal(
    (
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${orgA}`)
        .set(bearer(tokenB))
    ).status,
    403,
  );
  assert.equal(
    (
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${orgA}/branches/${branchB}`)
        .set(bearer(tokenA))
    ).status,
    404,
  );

  const roles = await request(app.getHttpServer())
    .get(`/api/v1/organizations/${orgA}/roles`)
    .set(bearer(tokenA));
  assert.equal(roles.status, 200);
  type RoleRow = {
    id: string;
    code: string;
    permissions: Array<{ permission: { code: string } }>;
  };
  const roleRows = roles.body as RoleRow[];
  const cashierRole = roleRows.find((role) => role.code === "CASHIER");
  const supervisorRole = (roles.body as RoleRow[]).find(
    (role) => role.code === "POS_SUPERVISOR",
  );
  const branchManagerRole = roleRows.find(
    (role) => role.code === "BRANCH_MANAGER",
  );
  const adminRole = roleRows.find((role) => role.code === "ADMIN");
  const hrRole = roleRows.find((role) => role.code === "HR_MANAGER");
  const ownerRole = roleRows.find((role) => role.code === "OWNER");
  assert.ok(cashierRole);
  assert.ok(supervisorRole);
  assert.ok(branchManagerRole);
  assert.ok(adminRole);
  assert.ok(hrRole);
  assert.ok(ownerRole);
  const rolePermissionCodes = (role: RoleRow) =>
    role.permissions.map(({ permission }) => permission.code);
  assert.ok(
    rolePermissionCodes(supervisorRole).includes("sync.conflict.resolve"),
  );
  assert.ok(
    !rolePermissionCodes(cashierRole).includes("sync.conflict.resolve"),
  );
  assert.ok(!rolePermissionCodes(branchManagerRole).includes("branch.create"));
  assert.ok(
    !rolePermissionCodes(branchManagerRole).includes("settings.update"),
  );

  const adminInvite = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgA}/users`)
    .set(bearer(tokenA))
    .send({ name: "Administrator", email: emails.admin, roleId: adminRole.id });
  assert.equal(adminInvite.status, 201);
  const adminAccept = await request(app.getHttpServer())
    .post("/api/v1/auth/accept-invite")
    .send({ token: adminInvite.body.invitationToken, password });
  assert.equal(adminAccept.status, 201);
  const adminToken = adminAccept.body.accessToken as string;
  const adminRoles = await request(app.getHttpServer())
    .get(`/api/v1/organizations/${orgA}/roles`)
    .set(bearer(adminToken));
  assert.equal(adminRoles.status, 200);
  assert.ok(
    !(adminRoles.body as RoleRow[]).some((role) => role.code === "OWNER"),
  );
  assert.ok(
    (adminRoles.body as RoleRow[]).some((role) => role.id === hrRole.id),
  );

  const organizationPath = `/api/v1/organizations/${orgA}`;
  const inviteHr = (branchId: string | null) =>
    request(app.getHttpServer())
      .post(`${organizationPath}/users`)
      .set(bearer(adminToken))
      .send({
        name: "HR Manager",
        email: emails.hr,
        roleId: hrRole.id,
        branchId,
      });
  const branchHrInvite = await inviteHr(branchA);
  assert.equal(branchHrInvite.status, 403);
  assert.equal(branchHrInvite.body.code, "ORGANIZATION_SCOPE_REQUIRED");
  const hrInvite = await inviteHr(null);
  assert.equal(hrInvite.status, 201, JSON.stringify(hrInvite.body));
  const hrAccepted = await request(app.getHttpServer())
    .post("/api/v1/auth/accept-invite")
    .send({ token: hrInvite.body.invitationToken, password });
  assert.equal(hrAccepted.status, 201);
  const hrHeaders = bearer(hrAccepted.body.accessToken);
  const hrClient = request(app.getHttpServer());
  for (const path of [
    "/staff",
    "/learning/admin",
    "/timekeeping/branches",
    "/hr-cases/options",
    "/payroll/branches",
  ]) {
    const result = await hrClient.get(organizationPath + path).set(hrHeaders);
    assert.equal(result.status, 200, `${path}: ${JSON.stringify(result.body)}`);
  }
  const staffProfile = await hrClient
    .post(organizationPath + "/staff")
    .set(hrHeaders)
    .send({ displayName: "HR-created employee", email: emails.employee });
  assert.equal(staffProfile.status, 201, JSON.stringify(staffProfile.body));
  const employeeNumber = staffProfile.body.employeeNumber as string;
  assert.match(employeeNumber, /^[0-9]{4}$/);
  const branchAssignment = await hrClient
    .post(`${organizationPath}/staff/${staffProfile.body.id}/branches`)
    .set(hrHeaders)
    .send({ branchId: branchA, isPrimary: true });
  assert.equal(
    branchAssignment.status,
    201,
    JSON.stringify(branchAssignment.body),
  );
  const staffPath = `${organizationPath}/staff/${staffProfile.body.id}`;
  assert.equal(
    (
      await hrClient
        .patch(staffPath)
        .set(hrHeaders)
        .send({ employeeNumber: "9999" })
    ).status,
    400,
  );
  const company = await hrClient.get(organizationPath).set(hrHeaders);
  const companyCode = company.body.employeeLoginCode as string;
  assert.match(companyCode, /^[A-F0-9]{12}$/);
  const employeeInvite = await hrClient
    .post(organizationPath + "/users")
    .set(bearer(adminToken))
    .send({
      name: "HR-created employee",
      email: emails.employee,
      branchId: branchA,
      roleId: cashierRole.id,
      staffProfileId: staffProfile.body.id,
    });
  assert.equal(employeeInvite.status, 201, JSON.stringify(employeeInvite.body));
  assert.equal(employeeInvite.body.employeeNumber, employeeNumber);
  const loginEmployee = (
    company: { companyCode: string } | { organizationId: string },
  ) =>
    hrClient
      .post("/api/v1/auth/login")
      .send({ ...company, employeeNumber, password });
  assert.equal((await loginEmployee({ companyCode })).status, 401);
  const activatedEmployee = await hrClient
    .post("/api/v1/auth/accept-invite")
    .send({ token: employeeInvite.body.invitationToken, password });
  assert.equal(activatedEmployee.status, 201);
  const employeeLogin = await loginEmployee({
    companyCode: companyCode.toLowerCase(),
  });
  assert.equal(employeeLogin.status, 201, JSON.stringify(employeeLogin.body));
  assert.equal(employeeLogin.body.signInOrganizationId, orgA);
  assert.equal(employeeLogin.body.user.email, emails.employee);
  assert.equal((await loginEmployee({ organizationId: orgA })).status, 201);
  assert.equal((await loginEmployee({ organizationId: orgB })).status, 401);
  // The same four digits and password in a different company must still
  // authenticate exactly the user belonging to the workspace in the link.
  await prisma.organizationUser.update({
    where: {
      organizationId_userId: {
        organizationId: orgB,
        userId: activatedB.body.user.id,
      },
    },
    data: { employeeNumber },
  });
  const linkedLoginA = await loginEmployee({ organizationId: orgA });
  assert.equal(linkedLoginA.status, 201);
  assert.equal(linkedLoginA.body.signInOrganizationId, orgA);
  assert.equal(linkedLoginA.body.user.email, emails.employee);
  const linkedLoginB = await loginEmployee({ organizationId: orgB });
  assert.equal(linkedLoginB.status, 201);
  assert.equal(linkedLoginB.body.signInOrganizationId, orgB);
  assert.equal(linkedLoginB.body.user.email, emails.ownerB);
  const codeA = company.body.staffCompanyCode as number;
  const companyB = await hrClient
    .get("/api/v1/organizations/" + orgB)
    .set(bearer(tokenB));
  const codeB = companyB.body.staffCompanyCode as number;
  for (const code of [codeA, codeB]) {
    assert.ok(Number.isInteger(code) && code >= 1 && code <= 999);
  }
  assert.notEqual(codeA, codeB);
  const numericA = await loginEmployee({ companyCode: String(codeA) });
  assert.equal(numericA.status, 201, numericA.text);
  assert.equal(numericA.body.signInOrganizationId, orgA);
  assert.equal(numericA.body.user.email, emails.employee);
  const numericB = await loginEmployee({ companyCode: String(codeB) });
  assert.equal(numericB.status, 201, numericB.text);
  assert.equal(numericB.body.signInOrganizationId, orgB);
  assert.equal(numericB.body.user.email, emails.ownerB);
  assert.equal((await loginEmployee({ companyCode: "1000" })).status, 400);


  const membershipPath = `${organizationPath}/users/${employeeInvite.body.membershipId}`;
  assert.equal(
    (
      await hrClient
        .patch(membershipPath)
        .set(bearer(adminToken))
        .send({ status: "SUSPENDED" })
    ).status,
    200,
  );
  assert.equal((await loginEmployee({ companyCode })).status, 401);
  const archived = await hrClient
    .patch(staffPath)
    .set(hrHeaders)
    .send({ isActive: false });
  assert.equal(archived.status, 200);
  assert.equal(archived.body.employeeNumber, employeeNumber);
  const otherStaff = await hrClient
    .post(organizationPath + "/staff")
    .set(hrHeaders)
    .send({ displayName: "Later hire" });
  assert.equal(otherStaff.status, 201);
  assert.notEqual(otherStaff.body.employeeNumber, employeeNumber);
  for (const path of ["/users", "/roles", "/products", "/sales"]) {
    assert.equal(
      (await hrClient.get(organizationPath + path).set(hrHeaders)).status,
      403,
      path,
    );
  }
  assert.equal(
    (
      await hrClient
        .patch(organizationPath)
        .set(hrHeaders)
        .send({ name: "Forbidden" })
    ).status,
    403,
  );
  assert.equal(
    (
      await hrClient
        .post(
          `${organizationPath}/payroll/${branchA}/entries/${randomUUID()}/approve`,
        )
        .set(hrHeaders)
        .send({})
    ).status,
    403,
  );
  assert.equal(
    (
      await hrClient
        .get(`/api/v1/organizations/${orgB}/hr-cases/options`)
        .set(hrHeaders)
    ).status,
    403,
  );

  const ownerEscalation = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgA}/users`)
    .set(bearer(adminToken))
    .send({
      name: "Forbidden owner",
      email: `forbidden-owner-${suffix}@example.com`,
      roleId: ownerRole.id,
    });
  assert.equal(ownerEscalation.status, 403);
  assert.equal(ownerEscalation.body.code, "ROLE_ESCALATION_FORBIDDEN");

  const unscopedSupervisor = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgA}/users`)
    .set(bearer(tokenA))
    .send({
      name: "Unscoped supervisor",
      email: `unscoped-${suffix}@example.com`,
      roleId: supervisorRole.id,
    });
  assert.equal(unscopedSupervisor.status, 403);
  assert.equal(unscopedSupervisor.body.code, "BRANCH_ASSIGNMENT_REQUIRED");

  const foreignBranchInvite = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgA}/users`)
    .set(bearer(tokenA))
    .send({
      name: "Foreign",
      email: `foreign-${suffix}@example.com`,
      roleId: cashierRole.id,
      branchId: branchB,
    });
  assert.equal(foreignBranchInvite.status, 404);

  const invite = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgA}/users`)
    .set(bearer(tokenA))
    .send({
      name: "Cashier",
      email: emails.cashier,
      roleId: cashierRole.id,
      branchId: branchA,
    });
  assert.equal(invite.status, 201);
  assert.ok(invite.body.invitationToken);

  const accept = await request(app.getHttpServer())
    .post("/api/v1/auth/accept-invite")
    .send({ token: invite.body.invitationToken, password });
  assert.equal(accept.status, 201);
  const cashierToken = accept.body.accessToken as string;

  const cashierMe = await request(app.getHttpServer())
    .get("/api/v1/auth/me")
    .set(bearer(cashierToken));
  assert.equal(cashierMe.status, 200);
  const cashierMembership = cashierMe.body.memberships.find(
    (membership: { organizationId: string }) =>
      membership.organizationId === orgA,
  );
  assert.ok(cashierMembership.permissions.includes("sale.create"));
  assert.ok(cashierMembership.permissions.includes("payment.record"));
  assert.ok(!cashierMembership.permissions.includes("inventory.adjust"));
  assert.ok(!cashierMembership.permissions.includes("sync.conflict.resolve"));

  const temporaryInvite = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgA}/users`)
    .set(bearer(tokenA))
    .send({
      name: "Temporary Cashier",
      email: `temporary-${suffix}@example.com`,
      roleId: cashierRole.id,
      branchId: branchA,
      clientSurface: "MOBILE",
    });
  assert.equal(temporaryInvite.status, 201);
  assert.ok(temporaryInvite.body.invitationToken);
  assert.ok(temporaryInvite.body.temporaryPassword);

  const activatedTemporary = await request(app.getHttpServer())
    .post("/api/v1/auth/activate-invitation")
    .send({ token: temporaryInvite.body.invitationToken });
  assert.equal(activatedTemporary.status, 201);
  assert.equal(activatedTemporary.body.passwordChangeRequired, true);
  assert.equal(activatedTemporary.body.organizationId, orgA);

  const temporaryLogin = await request(app.getHttpServer())
    .post("/api/v1/auth/login")
    .send({
      email: `temporary-${suffix}@example.com`,
      password: temporaryInvite.body.temporaryPassword,
    });
  assert.equal(temporaryLogin.status, 201);
  assert.equal(temporaryLogin.body.user.mustChangePassword, true);
  const temporaryToken = temporaryLogin.body.accessToken as string;

  const temporaryMe = await request(app.getHttpServer())
    .get("/api/v1/auth/me")
    .set(bearer(temporaryToken));
  assert.equal(temporaryMe.status, 200);
  assert.equal(temporaryMe.body.mustChangePassword, true);

  const blockedBeforePasswordChange = await request(app.getHttpServer())
    .get(`/api/v1/organizations/${orgA}/branches`)
    .set(bearer(temporaryToken));
  assert.equal(blockedBeforePasswordChange.status, 403);
  assert.equal(
    blockedBeforePasswordChange.body.code,
    "PASSWORD_CHANGE_REQUIRED",
  );

  const changedTemporaryPassword = await request(app.getHttpServer())
    .post("/api/v1/auth/change-temporary-password")
    .set(bearer(temporaryToken))
    .send({
      currentPassword: temporaryInvite.body.temporaryPassword,
      newPassword: `${password}-private`,
    });
  assert.equal(changedTemporaryPassword.status, 201);

  const allowedAfterPasswordChange = await request(app.getHttpServer())
    .get(`/api/v1/organizations/${orgA}/branches`)
    .set(bearer(temporaryToken));
  assert.equal(allowedAfterPasswordChange.status, 200);

  const deniedRoleDirectory = await request(app.getHttpServer())
    .get(`/api/v1/organizations/${orgA}/roles`)
    .set(bearer(cashierToken));
  assert.equal(deniedRoleDirectory.status, 403);

  const deniedConflictRecovery = await request(app.getHttpServer())
    .post(
      `/api/v1/organizations/${orgA}/sync/conflicts/${randomUUID()}/resolve`,
    )
    .set(bearer(cashierToken))
    .send({ action: "REJECT" });
  assert.equal(deniedConflictRecovery.status, 403);

  const reusedInvite = await request(app.getHttpServer())
    .post("/api/v1/auth/accept-invite")
    .send({ token: invite.body.invitationToken, password });
  assert.equal(reusedInvite.status, 401);

  const cashierBranches = await request(app.getHttpServer())
    .get(`/api/v1/organizations/${orgA}/branches`)
    .set(bearer(cashierToken));
  assert.equal(cashierBranches.status, 200);
  assert.deepEqual(
    (cashierBranches.body as Array<{ id: string }>).map((branch) => branch.id),
    [branchA],
  );

  const deniedBranch = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgA}/branches`)
    .set(bearer(cashierToken))
    .send({ name: "Forbidden", code: "FORBIDDEN" });
  assert.equal(deniedBranch.status, 403);
  const deniedInvite = await request(app.getHttpServer())
    .post(`/api/v1/organizations/${orgA}/users`)
    .set(bearer(cashierToken))
    .send({
      name: "Forbidden",
      email: `denied-${suffix}@example.com`,
      roleId: cashierRole.id,
    });
  assert.equal(deniedInvite.status, 403);
  const deniedOrganizationUpdate = await request(app.getHttpServer())
    .patch(`/api/v1/organizations/${orgA}`)
    .set(bearer(cashierToken))
    .send({ name: "Compromised" });
  assert.equal(deniedOrganizationUpdate.status, 403);

  const refresh = await request(app.getHttpServer())
    .post("/api/v1/auth/refresh")
    .set("Cookie", refreshA);
  assert.equal(refresh.status, 201);
  assert.ok(refresh.body.accessToken);
  assert.notEqual(cookie(refresh), refreshA);
  assert.equal(
    (
      await request(app.getHttpServer())
        .post("/api/v1/auth/refresh")
        .set("Cookie", refreshA)
    ).status,
    401,
  );

  const login = await request(app.getHttpServer())
    .post("/api/v1/auth/login")
    .send({ email: emails.ownerB, password });
  assert.equal(login.status, 201);
  const loginCookie = cookie(login);
  assert.equal(
    (
      await request(app.getHttpServer())
        .post("/api/v1/auth/logout")
        .set("Cookie", loginCookie)
    ).status,
    201,
  );
  assert.equal(
    (
      await request(app.getHttpServer())
        .post("/api/v1/auth/refresh")
        .set("Cookie", loginCookie)
    ).status,
    401,
  );

  console.log(
    "Phase 1 integration passed: auth rotation, tenant isolation, branch scope, invitations, and permission enforcement.",
  );
} finally {
  await prisma.organization.deleteMany({
    where: { id: { in: organizationIds } },
  });
  await prisma.user.deleteMany({
    where: { email: { in: Object.values(emails) } },
  });
  await app.close();
}
