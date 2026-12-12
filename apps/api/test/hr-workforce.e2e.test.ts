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
const suffix = randomUUID().slice(0, 8);
let organizationId: string | undefined;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const register = async (label: string) => {
  const email = `workforce-${label.toLowerCase()}-${suffix}@example.com`;
  const signup = await http
    .post("/api/v1/auth/register")
    .send({ email, name: label, password: "StrongSecret123!" });
  assert.equal(signup.status, 201, JSON.stringify(signup.body));
  const activated = await http
    .post("/api/v1/auth/activate-account")
    .send({ token: signup.body.activationToken });
  assert.equal(activated.status, 201, JSON.stringify(activated.body));
  return {
    access: activated.body.accessToken as string,
    user: await prisma.user.findUniqueOrThrow({ where: { email } }),
  };
};

try {
  const owner = await register("Owner");
  const hr = await register("Reviewer");
  const employee = await register("Employee");
  const organization = await http
    .post("/api/v1/organizations")
    .set(auth(owner.access))
    .send({ name: "HR Manufacturing Test", businessType: "FACTORY" });
  assert.equal(organization.status, 201, JSON.stringify(organization.body));
  organizationId = organization.body.id as string;
  const org = `/api/v1/organizations/${organizationId}`;
  const createdBranch = await http
    .post(`${org}/branches`)
    .set(auth(owner.access))
    .send({ name: "Production", code: "HR-PLANT" });
  assert.equal(createdBranch.status, 201, JSON.stringify(createdBranch.body));
  const branchId = createdBranch.body.id as string;
  const adminRole = await prisma.role.findFirstOrThrow({
    where: { code: "ADMIN", isSystemRole: true },
  });
  const workerRole = await prisma.role.findFirstOrThrow({
    where: { code: "CASHIER", isSystemRole: true },
  });
  await prisma.organizationUser.createMany({
    data: [
      {
        organizationId,
        userId: hr.user.id,
        branchId,
        roleId: adminRole.id,
        employeeNumber: "0002",
      },
      {
        organizationId,
        userId: employee.user.id,
        branchId,
        roleId: workerRole.id,
        employeeNumber: "0003",
      },
    ],
  });
  const staff = await prisma.staffProfile.create({
    data: {
      organizationId,
      userId: employee.user.id,
      displayName: "Plant employee",
      employeeNumber: "0003",
      jobTitle: "Packing operator",
      createdBy: owner.user.id,
      branches: { create: { organizationId, branchId } },
    },
  });
  const t = `${org}/timekeeping/${branchId}`;
  const payroll = `${org}/payroll/${branchId}`;
  const day = new Date(Date.now() + 3 * 3_600_000 - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const month = day.slice(0, 7);
  const at = (time: string) => `${day}T${time}:00+03:00`;
  const post = (path: string, body: object, token = owner.access) =>
    http.post(path).set(auth(token)).send(body);
  const expect = async (
    operation: request.Response | PromiseLike<request.Response>,
    status: number,
  ) => {
    const response = await operation;
    assert.equal(response.status, status, JSON.stringify(response.body));
    return response.body;
  };

  await expect(
    post(`${t}/devices`, { name: "Factory clock" }, employee.access),
    403,
  );
  const device = await expect(
    post(`${t}/devices`, { name: "Factory clock" }),
    201,
  );
  assert.match(device.token, /^[\w-]{43}$/);
  const setup = `${t}/devices/${device.id}/setup`;
  await expect(
    post(setup, { action: "LINK", staffId: staff.id, employeeCode: "FP-01" }),
    201,
  );
  const punch = (
    direction: "IN" | "OUT",
    shiftRef: string,
    time: string,
    extra = {},
    token = device.token,
  ) =>
    post(
      `/api/v1/timekeeping/devices/${device.id}/punches`,
      {
        direction,
        shiftRef,
        eventRef: `${shiftRef}-${direction}`,
        employeeCode: "FP-01",
        punchedAt: at(time),
        ...extra,
      },
      token,
    );
  await expect(punch("IN", "regular", "08:00", {}, "x".repeat(43)), 401);
  await expect(
    punch("IN", "regular", "08:00", { template: "raw-template" }),
    400,
  );
  assert.equal(
    (await expect(punch("OUT", "regular", "18:00", { breakMinutes: 30 }), 201))
      .status,
    "PENDING",
  );
  assert.equal(
    (await expect(punch("IN", "regular", "08:00"), 201)).status,
    "POSTED",
  );
  assert.equal(
    (await expect(punch("IN", "regular", "08:00"), 201)).duplicate,
    true,
  );
  await expect(punch("IN", "regular", "08:01"), 409);
  const attendance = await prisma.restaurantAttendance.findUniqueOrThrow({
    where: { staffId_workDate: { staffId: staff.id, workDate: day } },
  });
  assert.equal(attendance.source, "FINGERPRINT");
  assert.equal(attendance.breakMinutes, 30);
  assert.equal(attendance.employeeUserId, employee.user.id);
  const before = await expect(
    http
      .patch(`${payroll}/staff/${staff.id}`)
      .set(auth(owner.access))
      .send({
        period: month,
        expectedUpdatedAt: null,
        input: { basicMinor: 5_000_000 },
      }),
    200,
  );
  await expect(
    post(`${t}/rates`, {
      roleId: workerRole.id,
      effectiveOn: day,
      hourlyMinor: 30_000,
      ordinaryBps: 10000,
      restBps: 20000,
    }),
    400,
  );
  await expect(
    post(`${t}/rates`, {
      roleId: workerRole.id,
      effectiveOn: day,
      hourlyMinor: 30_000,
      ordinaryBps: 15000,
      restBps: 20000,
    }),
    201,
  );
  const scheduled = {
    staffId: staff.id,
    startsAt: at("16:00"),
    endsAt: at("18:00"),
    kind: "ORDINARY",
    reason: "Verified production dispatch",
  };
  const shift = await expect(post(`${t}/overtime`, scheduled), 201);
  await expect(post(`${t}/overtime`, scheduled), 409);
  await expect(
    post(`${t}/overtime/${shift.id}/review`, {
      decision: "APPROVED",
      minutes: 91,
      note: "Verify packing roster",
    }),
    400,
  );
  const approved = await expect(
    post(`${t}/overtime/${shift.id}/review`, {
      decision: "APPROVED",
      minutes: 90,
      note: "Matched clock and roster",
    }),
    201,
  );
  assert.equal(approved.amountMinor, 67_500);
  const reopened = await expect(
    post(`${t}/overtime/${shift.id}/review`, {
      decision: "REOPEN",
      note: "Confirm clock records",
    }),
    201,
  );
  assert.equal(reopened.status, "SCHEDULED");
  assert.equal(reopened.amountMinor, null);
  await expect(
    post(`${t}/overtime/${shift.id}/review`, {
      decision: "APPROVED",
      minutes: 90,
      note: "Rechecked clock and roster",
    }),
    201,
  );
  const taken = new Date(`${day}T00:00:00Z`);
  taken.setUTCDate(taken.getUTCDate() === 1 ? 2 : taken.getUTCDate() - 1);
  const sickDate = taken.toISOString().slice(0, 10);
  await prisma.employeeRequest.create({
    data: {
      organizationId,
      branchId,
      staffProfileId: staff.id,
      requesterId: employee.user.id,
      kind: "SICK",
      subject: "Approved sick leave",
      startsOn: sickDate,
      endsOn: sickDate,
      status: "APPROVED",
      sickHalfUnits: 4,
    },
  });
  await expect(
    post(`${payroll}/entries/${before.id}/approve`, {
      expectedUpdatedAt: before.updatedAt,
    }),
    409,
  );
  const recalculated = await expect(
    http
      .patch(`${payroll}/staff/${staff.id}`)
      .set(auth(owner.access))
      .send({
        period: month,
        expectedUpdatedAt: before.updatedAt,
        input: { basicMinor: 5_000_000 },
      }),
    200,
  );
  assert.equal(recalculated.calculation.grossMinor, 5_067_500);
  assert.equal(recalculated.calculation.workforce.protectedSickLeave.length, 1);
  assert.equal(recalculated.calculation.workforce.absenceDeductionMinor, 0);
  await expect(
    post(`${payroll}/entries/${recalculated.id}/approve`, {
      expectedUpdatedAt: recalculated.updatedAt,
    }),
    201,
  );
  await expect(
    post(`${t}/overtime/${shift.id}/review`, {
      decision: "REOPEN",
      note: "Payroll should prevent this",
    }),
    409,
  );
  await expect(punch("OUT", "after-lock", "18:00"), 201);
  assert.equal(
    (await expect(punch("IN", "after-lock", "08:00"), 201)).status,
    "REVIEW",
  );
  assert.equal(
    (
      await http
        .get(`${org}/my-timekeeping/register.pdf?month=${month}`)
        .set(auth(employee.access))
    ).status,
    200,
  );
  await expect(post(setup, { action: "REVOKE" }), 201);
  await expect(punch("IN", "revoked", "08:00"), 401);

  const cases = `${org}/hr-cases`;
  const separation = await expect(
    post(cases, {
      branchId,
      staffId: staff.id,
      category: "MISCONDUCT_DISMISSAL",
      title: "Test exit",
      summary: "An HR custodian is documenting an example decision.",
      employmentStart: "2024-01-01",
      effectiveOn: day,
      employmentRole: "Packing operator",
      workplace: "Production plant, Nairobi",
    }),
    201,
  );
  const casePath = `${cases}/desk/${separation.id}`;
  const act = async (action: string, token = owner.access) => {
    const row = await expect(http.get(casePath).set(auth(token)), 200);
    return post(
      `${casePath}/actions`,
      {
        action,
        details: "Reference for documented HR process.",
        version: row.updatedAt,
      },
      token,
    );
  };
  await expect(await act("CLOSE"), 403);
  await expect(await act("CLOSE", hr.access), 409);
  for (const action of ["NOTICE", "HEARING", "FINAL_DUES"])
    await expect(await act(action), 201);
  await expect(await act("CLOSE", hr.access), 201);
  const certificate = `${cases}/my-documents/${separation.id}/certificate.pdf`;
  assert.equal(
    (await http.get(certificate).set(auth(employee.access))).status,
    200,
  );
  assert.equal(
    (await http.get(certificate).set(auth(owner.access))).status,
    404,
  );
  assert.equal(
    (await http.get(`${casePath}/hearing.pdf`).set(auth(employee.access)))
      .status,
    403,
  );
  const companyCase = await expect(
    post(cases, {
      branchId,
      category: "SUPPLIER_DISPUTE",
      title: "Supplier issue",
      summary: "A documented supplier issue for custodian review.",
    }),
    201,
  );
  assert.equal(companyCase.employeeUserId, null);
  console.log(
    "HR workforce E2E passed: authenticated clock, replay, overtime, sick pay protection, payroll locking, separation evidence and private PDFs.",
  );
} finally {
  if (organizationId)
    await prisma.organization
      .delete({ where: { id: organizationId } })
      .catch(() => undefined);
  await app.close();
}
