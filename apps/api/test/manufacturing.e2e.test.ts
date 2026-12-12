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
const login = (token: string) => ({ Authorization: `Bearer ${token}` });
const key = () => randomUUID();
const password = "SafeTestPass_123!";
let organizationId: string | undefined;

try {
  const registration = await http.post("/api/v1/auth/register").send({
    email: `manufacturing-owner-${suffix}@example.com`,
    password,
    name: "Manufacturing QA",
  });
  assert.equal(registration.status, 201);
  const activation = await http
    .post("/api/v1/auth/activate-account")
    .send({ token: registration.body.activationToken });
  assert.equal(activation.status, 201);
  const owner = activation.body.accessToken as string;
  const org = await http
    .post("/api/v1/organizations")
    .set(login(owner))
    .send({ name: "Distillery test plant", businessType: "FACTORY" });
  assert.equal(org.status, 201, JSON.stringify(org.body));
  organizationId = org.body.id as string;
  const base = `/api/v1/organizations/${organizationId}`;
  const f = `${base}/manufacturing`;
  const branch = async (name: string, code: string) => {
    const result = await http
      .post(`${base}/branches`)
      .set(login(owner))
      .send({ name, code });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.id as string;
  };
  const branchId = await branch("Plant", "PLANT");
  const distribution = await branch("Distribution", "DISTRIBUTION");
  const location = (branchId: string) =>
    prisma.stockLocation.findFirstOrThrow({
      where: { organizationId, branchId, isDefault: true },
    });
  const plant = await location(branchId);
  const depot = await location(distribution);
  const roles = await http.get(`${base}/roles`).set(login(owner));
  const operatorRole = roles.body.find(
    (row: { code: string }) => row.code === "INVENTORY_MANAGER",
  ).id;
  const invite = async (
    branchId: string | null,
    roleId: string,
    name: string,
  ) => {
    const invited = await http
      .post(`${base}/users`)
      .set(login(owner))
      .send({
        roleId,
        branchId,
        name,
        email: `manufacturing-${name}-${suffix}@example.com`,
      });
    assert.equal(invited.status, 201, JSON.stringify(invited.body));
    const accepted = await http
      .post("/api/v1/auth/accept-invite")
      .send({ token: invited.body.invitationToken, password });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    return accepted.body.accessToken as string;
  };
  const operator = await invite(branchId, operatorRole, "Operator");
  const depotOperator = await invite(distribution, operatorRole, "Depot");
  const engineerRole = roles.body.find(
    (row: { code: string }) => row.code === "PRODUCTION_ENGINEER",
  ).id;
  const reviewerRole = roles.body.find(
    (row: { code: string }) => row.code === "QUALITY_REVIEWER",
  ).id;
  const engineer = await invite(null, engineerRole, "Engineer");
  const reviewer = await invite(branchId, reviewerRole, "Reviewer");
  const unit = await prisma.unit.findFirstOrThrow({
    where: { organizationId },
  });
  const litres = await prisma.unit.upsert({
    where: { organizationId_symbol: { organizationId, symbol: "L" } },
    create: {
      organizationId,
      symbol: "L",
      name: "Test litres",
      normalizedName: "test litres",
    },
    update: {},
  });
  const product = async (sku: string, unitId = unit.id) => {
    const created = await http.post(`${base}/products`).set(login(owner)).send({
      name: sku,
      sku,
      unitId,
      type: "STOCK_ITEM",
      trackInventory: true,
      priceMinor: 10_000,
      costMinor: 1_000,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.id as string;
  };
  const spirit = await product("PURCHASED MATERIAL");
  const bottle = await product("PACKAGING");
  const liquid = await product("BULK SPIRIT", litres.id);
  const packaged = await product("250 ML FINISHED");
  const spec = (id: string, data: object) =>
    http
      .patch(`${f}/specs/${id}`)
      .set(login(owner))
      .send({ revision: 0, ...data });
  for (const id of [spirit, bottle])
    assert.equal((await spec(id, { stage: "INPUT", recipe: [] })).status, 200);
  assert.equal(
    (
      await spec(liquid, {
        stage: "BULK",
        minAbvBps: 3950,
        maxAbvBps: 4050,
        recipe: [{ productId: spirit, perUnit: "0.8" }],
      })
    ).status,
    200,
  );
  const updatedRecipe = (token: string, data: object) =>
    http.patch(`${f}/specs/${liquid}/recipe`).set(login(token)).send(data);
  const initialRecipe = await prisma.manufacturingSpec.findUniqueOrThrow({
    where: { productId: liquid },
    select: { revision: true },
  });
  const ratio = { revision: initialRecipe.revision, recipe: [{ productId: spirit, perUnit: "1" }] };
  assert.equal((await updatedRecipe(reviewer, ratio)).status, 403);
  assert.equal(
    (await updatedRecipe(engineer, { ...ratio, minAbvBps: 0 })).status,
    400,
  );
  const recipeSaved = await updatedRecipe(engineer, ratio);
  assert.equal(recipeSaved.status, 200, JSON.stringify(recipeSaved.body));
  assert.equal(recipeSaved.body.minAbvBps, 3950);
  assert.equal(recipeSaved.body.revision, ratio.revision + 1);
  assert.equal((await updatedRecipe(engineer, ratio)).status, 409);
  assert.equal(
    (
      await http
        .patch(`${f}/specs/${liquid}`)
        .set(login(engineer))
        .send({ ...ratio })
    ).status,
    403,
  );
  const changedUnit = await http
    .patch(`${base}/products/${liquid}`)
    .set(login(owner))
    .send({ unitId: unit.id });
  if (unit.id !== litres.id) assert.equal(changedUnit.status, 409);
  const packagedSpec = {
    stage: "FINISHED",
    packMl: 250,
    minAbvBps: 3950,
    maxAbvBps: 4050,
    stampRequired: true,
    permitRef: "CERT-DEMO",
    recipe: [
      { productId: liquid, perUnit: "0.25" },
      { productId: bottle, perUnit: "1" },
    ],
  };
  assert.equal((await spec(packaged, packagedSpec)).status, 200);
  const supplier = await http
    .post(`${base}/suppliers`)
    .set(login(owner))
    .send({ name: "Sample Supplier" });
  assert.equal(supplier.status, 201);
  const purchase = await http
    .post(`${base}/purchases`)
    .set(login(owner))
    .set("Idempotency-Key", key())
    .send({
      branchId,
      supplierId: supplier.body.id,
      purchaseDate: new Date().toISOString(),
      items: [{ productId: spirit, quantity: "30", unitCostMinor: 135 }],
    });
  assert.equal(purchase.status, 201, JSON.stringify(purchase.body));
  const receipt = await http
    .post(`${base}/purchases/${purchase.body.id}/receive`)
    .set(login(owner))
    .set("Idempotency-Key", key())
    .send({
      locationId: plant.id,
      items: [{ purchaseItemId: purchase.body.items[0].id, quantity: "30" }],
    });
  assert.equal(receipt.status, 201, JSON.stringify(receipt.body));
  const opening = (id: string) =>
    http
      .post(`${base}/inventory/opening-stock`)
      .set(login(owner))
      .set("Idempotency-Key", key())
      .send({ branchId, locationId: plant.id, productId: id, quantity: "80" });
  assert.equal((await opening(bottle)).status, 201);
  assert.equal((await opening(packaged)).status, 409);
  const lotFor = (productId: string) =>
    prisma.manufacturingLot.findFirstOrThrow({
      where: { organizationId, productId },
    });
  const ingredient = await lotFor(spirit);
  const bottles = await lotFor(bottle);
  const intake = (id: string, token: string, lotCode: string) =>
    http
      .patch(`${f}/lots/${id}/intake`)
      .set(login(token))
      .send({ supplierLot: lotCode, intakeRef: "GRN-DEMO-001" });
  assert.equal(
    (await intake(ingredient.id, depotOperator, "FOREIGN")).status,
    404,
  );
  assert.equal((await intake(ingredient.id, operator, "SUP-R001")).status, 200);
  assert.equal((await intake(bottles.id, operator, "PACK-R001")).status, 200);
  const trace = (id: string) =>
    http.get(`${f}/lots/${id}/trace`).set(login(owner));
  assert.equal(
    (await trace(ingredient.id)).body.purchases[0].supplier.name,
    "Sample Supplier",
  );
  const create = async (productId: string, code: string, planned: string) => {
    const created = await http.post(`${f}/batches`).set(login(engineer)).send({
      productId,
      code,
      planned,
      locationId: plant.id,
      equipmentRef: "TANK-01",
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.id as string;
  };
  const action = (id: string, step: string, data: object, token = engineer) =>
    http.post(`${f}/batches/${id}/${step}`).set(login(token)).send(data);
  const bulk = await create(liquid, "BULK-001", "20");
  const laterRevision = await updatedRecipe(engineer, {
    revision: recipeSaved.body.revision,
    recipe: [{ productId: spirit, perUnit: "0.9" }],
  });
  assert.equal(laterRevision.status, 200, JSON.stringify(laterRevision.body));
  const plannedBatch = await http.get(`${f}/batches/${bulk}`).set(login(engineer));
  assert.equal(plannedBatch.body.snapshot.revision, recipeSaved.body.revision);
  assert.equal(plannedBatch.body.snapshot.recipe[0].perUnit, "1");
  assert.equal(
    (await http.post(`${f}/batches`).set(login(reviewer)).send({})).status,
    403,
  );
  assert.equal(
    (
      await action(
        bulk,
        "start",
        { materials: [{ lotId: ingredient.id, quantity: "20" }] },
        reviewer,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await action(bulk, "start", {
        materials: [{ lotId: ingredient.id, quantity: "21" }],
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await action(bulk, "start", {
        materials: [{ lotId: ingredient.id, quantity: "20" }],
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await action(bulk, "start", {
        materials: [{ lotId: ingredient.id, quantity: "20" }],
      })
    ).status,
    409,
  );
  const made = await action(bulk, "complete", { actual: "20", abvBps: 4000 });
  assert.equal(made.status, 201);
  assert.equal(made.body.alcoholLitres, "8");
  const quality = {
    decision: "RELEASE",
    note: "Sample tests reviewed",
    qualityRef: "LAB-REF-001",
  };
  assert.equal((await action(bulk, "review", quality)).status, 403);
  assert.equal((await action(bulk, "review", quality, reviewer)).status, 201);
  const bulkLot = await lotFor(liquid);
  const finished = await create(packaged, "FILL-001", "64");
  assert.equal(
    (
      await action(finished, "start", {
        materials: [
          { lotId: bulkLot.id, quantity: "16" },
          { lotId: bottles.id, quantity: "64" },
        ],
      })
    ).status,
    201,
  );
  assert.equal(
    (await action(finished, "complete", { actual: "64", abvBps: 4000 })).status,
    201,
  );
  const checkout = (productId: string, branchId = plant.branchId) =>
    http
      .post(`${base}/sales/checkout`)
      .set(login(owner))
      .set("Idempotency-Key", key())
      .send({
        branchId,
        items: [{ productId, quantity: "1" }],
        payments: [{ method: "CASH", amountMinor: 10_000 }],
      });
  assert.equal((await checkout(liquid)).status, 409);
  assert.equal((await checkout(packaged)).status, 409);
  assert.equal((await action(finished, "review", quality, owner)).status, 400);
  const stamps = await http.post(`${f}/stamps`).set(login(owner)).send({
    locationId: plant.id,
    productId: packaged,
    egmsPack: "PACKET-001",
    received: 70,
  });
  assert.equal(stamps.status, 201, JSON.stringify(stamps.body));
  assert.equal(
    (
      await action(
        finished,
        "review",
        {
          ...quality,
          stampStockId: stamps.body.id,
          stampsApplied: 64,
          stampsDamaged: 2,
          activationRef: "EGMS-0001",
        },
        reviewer,
      )
    ).status,
    201,
  );
  const produced = await lotFor(packaged);
  const shipped = await checkout(packaged);
  assert.equal(shipped.status, 201, JSON.stringify(shipped.body));
  const movement = await prisma.stockMovement.findFirstOrThrow({
    where: { referenceId: shipped.body.id, movementType: "SALE" },
  });
  assert.equal(movement.unitCostMinor, 1034);
  assert.equal((await trace(produced.id)).body.sales[0].id, shipped.body.id);
  const transferred = await http
    .post(`${base}/inventory/transfers`)
    .set(login(owner))
    .set("Idempotency-Key", key())
    .send({
      fromBranchId: branchId,
      fromLocationId: plant.id,
      toBranchId: distribution,
      toLocationId: depot.id,
      items: [{ productId: packaged, quantity: "5" }],
    });
  assert.equal(transferred.status, 201, JSON.stringify(transferred.body));
  for (const step of ["send", "receive"]) {
    const posted = await http
      .post(`${base}/inventory/transfers/${transferred.body.id}/${step}`)
      .set(login(owner))
      .set("Idempotency-Key", key())
      .send({});
    assert.equal(posted.status, 201, JSON.stringify(posted.body));
  }
  assert.equal((await trace(produced.id)).body.transfers[0].status, "RECEIVED");
  const recalled = await http
    .post(`${f}/lots/${ingredient.id}/recall`)
    .set(login(owner))
    .send({ note: "Supplier recall exercise" });
  assert.equal(recalled.status, 201, JSON.stringify(recalled.body));
  assert.deepEqual(
    new Set(recalled.body.affectedLots),
    new Set([ingredient.id, bulkLot.id, produced.id]),
  );
  assert.equal((await checkout(packaged, distribution)).status, 409);
  const reportMonth = new Date(Date.now() + 3 * 3_600_000)
    .toISOString()
    .slice(0, 7);
  const report = await http
    .get(`${f}/register.csv?month=${reportMonth}`)
    .set(login(owner));
  assert.equal(report.status, 200);
  assert.match(report.text, /Litres of pure alcohol/);
  assert.match(report.text, /FILL-001/);
  const dispatch = await http
    .get(`${f}/register.csv?month=${reportMonth}&view=dispatch`)
    .set(login(owner));
  assert.equal(dispatch.status, 200, dispatch.text);
  assert.match(dispatch.text, /TRANSFER_OUT/);
  assert.match(dispatch.text, /TRANSFER_IN/);
  const custody = await http
    .get(`${f}/register.csv?month=${reportMonth}&view=stamps`)
    .set(login(owner));
  assert.equal(custody.status, 200, custody.text);
  assert.match(custody.text, /PACKET-001/);
  assert.match(custody.text, /DAMAGED/);
  const pdf = await http
    .get(`${f}/batches/${finished}/record.pdf`)
    .set(login(owner));
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers["content-type"] ?? "", /application\/pdf/);
  console.log(
    "Manufacturing E2E passed: purchase lot, bulk production, stamps, QA, sale, transfer and downstream recall.",
  );
} finally {
  if (organizationId) {
    await prisma.stockTransfer.deleteMany({ where: { organizationId } });
    await prisma.organization
      .delete({ where: { id: organizationId } })
      .catch(() => undefined);
  }
  await app.close();
}
