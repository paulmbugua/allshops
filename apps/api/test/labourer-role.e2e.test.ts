import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { prisma } from "@allshops/database";
import request from "supertest";
import { AppModule } from "../src/app.module.js";
import { configureApi } from "../src/configure-api.js";

const app = (
  await Test.createTestingModule({ imports: [AppModule] }).compile()
).createNestApplication();
configureApi(app);
await app.init();
const http = request(app.getHttpServer());
const password = "SafeTestPass_123!";
const suffix = randomUUID();
const email = (person: string) =>
  person + "-labourer-" + suffix + "@example.com";
const auth = (token: string) => ({ Authorization: "Bearer " + token });
let organizationId: string | undefined;

try {
  const registration = await http.post("/api/v1/auth/register").send({
    name: "Test owner",
    email: email("owner"),
    password,
  });
  assert.equal(registration.status, 201, registration.text);
  const activation = await http.post("/api/v1/auth/activate-account").send({
    token: registration.body.activationToken,
  });
  assert.equal(activation.status, 201, activation.text);
  const owner = auth(activation.body.accessToken);
  const org = await http.post("/api/v1/organizations").set(owner).send({
    name: "Labourer role test",
    businessType: "FACTORY",
  });
  assert.equal(org.status, 201, org.text);
  organizationId = org.body.id;
  const base = "/api/v1/organizations/" + organizationId;
  const branches = await http.get(base + "/branches").set(owner);
  const branch =
    branches.body[0] ??
    (
      await http
        .post(base + "/branches")
        .set(owner)
        .send({ name: "Plant", code: "PLANT" })
    ).body;
  assert.ok(branch.id);
  const roles = await http.get(base + "/roles").set(owner);
  const role = roles.body.find(
    (row: { code: string }) => row.code === "LABOURER",
  );
  assert.ok(role);
  const invite = (person: string, branchId: string | null) =>
    http
      .post(base + "/users")
      .set(owner)
      .send({
        email: email(person),
        name: person,
        roleId: role.id,
        branchId,
      });

  const unscoped = await invite("First", null);
  assert.equal(unscoped.status, 403, unscoped.text);
  let personalRequestId: string | undefined;
  for (const person of ["First", "Second"]) {
    const invited = await invite(person, branch.id);
    assert.equal(invited.status, 201, invited.text);
    const accepted = await http.post("/api/v1/auth/accept-invite").send({
      token: invited.body.invitationToken,
      password,
    });
    assert.equal(accepted.status, 201, accepted.text);
    const employee = auth(accepted.body.accessToken);
    const me = await http.get("/api/v1/auth/me").set(employee);
    assert.deepEqual(
      me.body.memberships.find(
        (row: { organizationId: string }) =>
          row.organizationId === organizationId,
      ).permissions,
      ["employee.self_service"],
    );

    for (const endpoint of [
      "/employee-requests/my",
      "/my-payslips",
      "/learning/my",
      "/discipline/my",
      "/my-timekeeping/register.pdf?month=2026-12",
    ]) {
      const result = await http.get(base + endpoint).set(employee);
      assert.equal(result.status, 200, endpoint + " " + result.text);
    }
    for (const endpoint of [
      "",
      "/employee-requests/inbox",
      "/discipline/desk",
      "/learning/admin",
      "/payroll/branches",
      "/reports/dashboard",
      "/support/diagnostics",
      "/products",
      "/users",
    ]) {
      const result = await http.get(base + endpoint).set(employee);
      assert.equal(result.status, 403, endpoint + " " + result.text);
    }

    if (person === "First") {
      const result = await http
        .post(base + "/employee-requests/my")
        .set(employee)
        .send({
          branchId: branch.id,
          kind: "PAYROLL_QUERY",
          subject: "Personal payroll question",
        });
      assert.equal(result.status, 201, result.text);
      personalRequestId = result.body.id;
      assert.ok(personalRequestId);
    } else {
      const mine = await http.get(base + "/employee-requests/my").set(employee);
      assert.deepEqual(mine.body.items, []);
      const other = await http
        .get(base + "/employee-requests/my/" + personalRequestId)
        .set(employee);
      assert.equal(other.status, 404, other.text);
    }
  }
  console.log("Labourer role E2E passed.");
} finally {
  if (organizationId)
    await prisma.organization.delete({ where: { id: organizationId } });
  await prisma.user.deleteMany({
    where: { email: { in: ["owner", "First", "Second"].map(email) } },
  });
  await app.close();
  await prisma.$disconnect();
}
