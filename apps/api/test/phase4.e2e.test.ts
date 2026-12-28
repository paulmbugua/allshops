import assert from "node:assert/strict";
import { allocateEmployeeNumber } from "../src/public-identifiers.js";
import { randomUUID } from "node:crypto";

import { Test } from "@nestjs/testing";
import { prisma } from "@allshops/database";
import request from "supertest";

import { AppModule } from "../src/app.module.js";
import { configureApi } from "../src/configure-api.js";
import { SalesService } from "../src/sales.service.js";
import { MailService } from "../src/mail.service.js";
import { RestaurantMailService } from "../src/restaurant-mail.service.js";
import { RestaurantSmsService } from "../src/restaurant-sms.service.js";

const module = await Test.createTestingModule({
  imports: [AppModule],
}).compile();
const app = module.createNestApplication();
configureApi(app);
await app.init();
const server = app.getHttpServer();
const suffix = randomUUID().slice(0, 8);
const password = "StrongPass123!";
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const key = () => randomUUID();
const organizations: string[] = [];

async function register(email: string, name: string) {
  const response = await request(server)
    .post("/api/v1/auth/register")
    .send({ email, name, password });
  assert.equal(response.status, 201);
  const activated = await request(server)
    .post("/api/v1/auth/activate-account")
    .send({ token: response.body.activationToken });
  assert.equal(activated.status, 201);
  return activated.body.accessToken as string;
}

async function organization(token: string, name: string) {
  const response = await request(server)
    .post("/api/v1/organizations")
    .set(bearer(token))
    .send({ name, businessType: "RETAIL" });
  assert.equal(response.status, 201);
  organizations.push(response.body.id);
  const branch = await request(server)
    .post(`/api/v1/organizations/${response.body.id}/branches`)
    .set(bearer(token))
    .send({
      name: "Main Branch",
      code: `P4_${randomUUID().slice(0, 8).toUpperCase()}`,
    });
  assert.equal(branch.status, 201);
  const location = await prisma.stockLocation.findFirstOrThrow({
    where: { branchId: branch.body.id, isDefault: true },
  });
  return {
    id: response.body.id as string,
    branchId: branch.body.id as string,
    locationId: location.id,
  };
}

async function invite(
  orgId: string,
  owner: string,
  email: string,
  roleId: string,
  branchId: string,
) {
  const invited = await request(server)
    .post(`/api/v1/organizations/${orgId}/users`)
    .set(bearer(owner))
    .send({ name: email.split("@")[0], email, roleId, branchId });
  assert.equal(invited.status, 201);
  const accepted = await request(server)
    .post("/api/v1/auth/accept-invite")
    .send({ token: invited.body.invitationToken, password });
  assert.equal(accepted.status, 201);
  return accepted.body.accessToken as string;
}

try {
  const owner = await register(
    `phase4-owner-${suffix}@example.com`,
    "Phase 4 Owner",
  );
  const org = await organization(owner, "Phase 4 Store");
  const ownerUser = await prisma.user.findUniqueOrThrow({
    where: { email: `phase4-owner-${suffix}@example.com` },
  });
  const unit = await prisma.unit.findFirstOrThrow({
    where: { organizationId: org.id },
  });
  const roles = await request(server)
    .get(`/api/v1/organizations/${org.id}/roles`)
    .set(bearer(owner));
  const cashierRole = roles.body.find(
    (row: { code: string }) => row.code === "CASHIER",
  ).id;
  const cashier = await invite(
    org.id,
    owner,
    `phase4-cashier-${suffix}@example.com`,
    cashierRole,
    org.branchId,
  );

  async function product(
    name: string,
    priceMinor: number,
    type = "STOCK_ITEM",
  ) {
    const response = await request(server)
      .post(`/api/v1/organizations/${org.id}/products`)
      .set(bearer(owner))
      .send({
        name,
        type,
        unitId: unit.id,
        priceMinor,
        costMinor: 150,
        trackInventory: type === "STOCK_ITEM",
        sku: `${name.replaceAll(" ", "-").toUpperCase()}-${randomUUID().slice(0, 6)}`,
      });
    assert.equal(response.status, 201);
    return response.body.id as string;
  }

  const stockId = await product("Phase Four Cola", 300);
  const opening = await request(server)
    .post(`/api/v1/organizations/${org.id}/inventory/opening-stock`)
    .set(bearer(owner))
    .set("Idempotency-Key", key())
    .send({
      branchId: org.branchId,
      locationId: org.locationId,
      productId: stockId,
      quantity: "20",
    });
  assert.equal(opening.status, 201);

  const supplierEndpoint = `/api/v1/organizations/${org.id}/suppliers`;
  const supplierResponse = await request(server)
    .post(supplierEndpoint)
    .set(bearer(owner))
    .send({
      name: "Doha Beverages LLC",
      contactName: "Fatima",
      phone: "+97455550000",
    });
  assert.equal(supplierResponse.status, 201);
  const supplierId = supplierResponse.body.id as string;
  const supplierUpdate = await request(server)
    .patch(`${supplierEndpoint}/${supplierId}`)
    .set(bearer(owner))
    .send({ notes: "Preferred supplier" });
  assert.equal(supplierUpdate.status, 200);
  assert.equal(supplierUpdate.body.notes, "Preferred supplier");

  const foreignOwner = await register(
    `phase4-foreign-${suffix}@example.com`,
    "Foreign Owner",
  );
  const foreign = await organization(foreignOwner, "Foreign Phase 4 Store");
  const foreignSupplier = await request(server)
    .post(`/api/v1/organizations/${foreign.id}/suppliers`)
    .set(bearer(foreignOwner))
    .send({ name: "Foreign Supplier" });
  assert.equal(foreignSupplier.status, 201);
  assert.equal(
    (
      await request(server)
        .get(`${supplierEndpoint}/${foreignSupplier.body.id}`)
        .set(bearer(owner))
    ).status,
    404,
  );
  const foreignUnit = await prisma.unit.findFirstOrThrow({
    where: { organizationId: foreign.id },
  });
  const foreignProduct = await request(server)
    .post(`/api/v1/organizations/${foreign.id}/products`)
    .set(bearer(foreignOwner))
    .send({
      name: "Foreign Stock",
      type: "STOCK_ITEM",
      unitId: foreignUnit.id,
      priceMinor: 100,
      trackInventory: true,
    });
  assert.equal(foreignProduct.status, 201);

  const purchaseEndpoint = `/api/v1/organizations/${org.id}/purchases`;
  const purchasePayload = {
    branchId: org.branchId,
    supplierId,
    purchaseDate: "2026-09-08T00:00:00.000Z",
    supplierInvoiceNumber: "SUP-998",
    items: [{ productId: stockId, quantity: "100", unitCostMinor: 170 }],
  };
  assert.equal(
    (
      await request(server)
        .post(purchaseEndpoint)
        .set(bearer(owner))
        .send({ ...purchasePayload, supplierId: foreignSupplier.body.id })
    ).status,
    404,
  );
  assert.equal(
    (
      await request(server)
        .post(purchaseEndpoint)
        .set(bearer(owner))
        .send({
          ...purchasePayload,
          items: [
            {
              productId: foreignProduct.body.id,
              quantity: "1",
              unitCostMinor: 100,
            },
          ],
        })
    ).status,
    404,
  );
  const purchase = await request(server)
    .post(purchaseEndpoint)
    .set(bearer(owner))
    .send(purchasePayload);
  assert.equal(purchase.status, 201);
  assert.match(purchase.body.purchaseNumber, /^PUR-\d{4}-\d{6}$/);
  assert.equal(purchase.body.totalMinor, 17_000);
  const purchaseId = purchase.body.id as string;
  const purchaseItemId = purchase.body.items[0].id as string;
  const receiveEndpoint = `${purchaseEndpoint}/${purchaseId}/receive`;
  const receiveKey = key();
  const receive60 = {
    locationId: org.locationId,
    items: [{ purchaseItemId, quantity: "60" }],
  };
  assert.equal(
    (
      await request(server)
        .post(receiveEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", receiveKey)
        .send(receive60)
    ).status,
    201,
  );
  const receiveRetry = await request(server)
    .post(receiveEndpoint)
    .set(bearer(owner))
    .set("Idempotency-Key", receiveKey)
    .send(receive60);
  assert.equal(receiveRetry.status, 201);
  assert.equal(receiveRetry.body.status, "PARTIALLY_RECEIVED");
  assert.equal(
    await prisma.stockMovement.count({
      where: { referenceId: purchaseId, movementType: "PURCHASE" },
    }),
    1,
  );
  assert.equal(
    (
      await request(server)
        .post(receiveEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", key())
        .send({
          locationId: org.locationId,
          items: [{ purchaseItemId, quantity: "41" }],
        })
    ).status,
    409,
  );
  const competingReceipts = await Promise.all(
    [key(), key()].map((idempotency) =>
      request(server)
        .post(receiveEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", idempotency)
        .send({
          locationId: org.locationId,
          items: [{ purchaseItemId, quantity: "40" }],
        }),
    ),
  );
  assert.deepEqual(
    competingReceipts.map((response) => response.status).sort(),
    [201, 409],
  );
  const received = await prisma.purchase.findUniqueOrThrow({
    where: { id: purchaseId },
    include: { items: true },
  });
  assert.equal(received.status, "RECEIVED");
  assert.equal(received.items[0]!.receivedQuantity.toString(), "100");
  const purchasePdf = await request(server).get(`${purchaseEndpoint}/${purchaseId}/pdf`).set(bearer(owner));
  assert.equal(purchasePdf.status, 200);
  assert.equal(purchasePdf.headers["content-type"], "application/pdf");
  assert.equal(purchasePdf.body.subarray(0, 4).toString(), "%PDF");
  const purchasesReport = await request(server)
    .get(`/api/v1/organizations/${org.id}/reports/print/purchases?branchId=${org.branchId}`)
    .set(bearer(owner));
  assert.equal(purchasesReport.status, 200);
  assert.equal(purchasesReport.body.subarray(0, 4).toString(), "%PDF");
  assert.equal((await request(server).get(`/api/v1/organizations/${foreign.id}/purchases/${purchaseId}/pdf`).set(bearer(foreignOwner))).status, 404);
  const balance = await prisma.inventoryBalance.findFirstOrThrow({
    where: {
      organizationId: org.id,
      productId: stockId,
      locationId: org.locationId,
    },
  });
  assert.equal(balance.quantity.toString(), "120");
  assert.equal(
    (await prisma.product.findUniqueOrThrow({ where: { id: stockId } }))
      .costMinor,
    170,
  );
  assert.equal(
    (
      await request(server)
        .post(`${purchaseEndpoint}/${purchaseId}/cancel`)
        .set(bearer(owner))
    ).status,
    409,
  );

  const supplierPaymentEndpoint = `${supplierEndpoint}/${supplierId}/payments`;
  const paymentKey = key();
  const supplierPart = {
    purchaseId,
    amountMinor: 10_000,
    method: "BANK_TRANSFER",
    reference: "TRX-123",
  };
  const supplierPaid = await request(server)
    .post(supplierPaymentEndpoint)
    .set(bearer(owner))
    .set("Idempotency-Key", paymentKey)
    .send(supplierPart);
  assert.equal(supplierPaid.status, 201);
  assert.equal(
    (
      await request(server)
        .post(supplierPaymentEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", paymentKey)
        .send(supplierPart)
    ).body.id,
    supplierPaid.body.id,
  );
  assert.equal(
    (await prisma.purchase.findUniqueOrThrow({ where: { id: purchaseId } }))
      .balanceMinor,
    7_000,
  );
  assert.equal(
    (
      await request(server)
        .post(supplierPaymentEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", key())
        .send({ purchaseId, amountMinor: 7_000, method: "CASH" })
    ).status,
    201,
  );
  assert.equal(
    (await prisma.purchase.findUniqueOrThrow({ where: { id: purchaseId } }))
      .balanceMinor,
    0,
  );
  assert.equal(
    (
      await request(server)
        .post(supplierPaymentEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", key())
        .send({ purchaseId, amountMinor: 1, method: "CASH" })
    ).status,
    409,
  );

  const paymentRacePurchase = await request(server)
    .post(purchaseEndpoint)
    .set(bearer(owner))
    .send({
      ...purchasePayload,
      supplierInvoiceNumber: "RACE",
      items: [{ productId: stockId, quantity: "1", unitCostMinor: 500 }],
    });
  assert.equal(paymentRacePurchase.status, 201);
  const supplierRace = await Promise.all(
    [key(), key()].map((idempotency) =>
      request(server)
        .post(supplierPaymentEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", idempotency)
        .send({
          purchaseId: paymentRacePurchase.body.id,
          amountMinor: 400,
          method: "CASH",
        }),
    ),
  );
  assert.deepEqual(
    supplierRace.map((response) => response.status).sort(),
    [201, 409],
  );
  assert.equal(
    (
      await prisma.purchase.findUniqueOrThrow({
        where: { id: paymentRacePurchase.body.id },
      })
    ).balanceMinor,
    100,
  );

  const customerEndpoint = `/api/v1/organizations/${org.id}/customers`;
  const customerResponse = await request(server)
    .post(customerEndpoint)
    .set(bearer(owner))
    .send({
      name: "Ahmed Ali",
      phone: "+97455551111",
      creditLimitMinor: 100_000,
    });
  assert.equal(customerResponse.status, 201);
  const customerId = customerResponse.body.id as string;
  assert.equal(
    (
      await request(server)
        .patch(`${customerEndpoint}/${customerId}`)
        .set(bearer(owner))
        .send({ language: "ar" })
    ).status,
    200,
  );
  const foreignCustomer = await request(server)
    .post(`/api/v1/organizations/${foreign.id}/customers`)
    .set(bearer(foreignOwner))
    .send({ name: "Foreign Customer" });
  assert.equal(foreignCustomer.status, 201);
  assert.equal(
    (
      await request(server)
        .get(`${customerEndpoint}/${foreignCustomer.body.id}`)
        .set(bearer(owner))
    ).status,
    404,
  );

  const checkoutEndpoint = `/api/v1/organizations/${org.id}/sales/checkout`;
  const creditPayload = {
    branchId: org.branchId,
    customerId,
    items: [{ productId: stockId, quantity: "100" }],
    payments: [{ method: "CASH", amountMinor: 10_000 }],
  };
  assert.equal(
    (
      await request(server)
        .post(checkoutEndpoint)
        .set(bearer(cashier))
        .set("Idempotency-Key", key())
        .send(creditPayload)
    ).status,
    403,
  );
  assert.equal(
    (
      await request(server)
        .post(checkoutEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", key())
        .send({ ...creditPayload, customerId: undefined })
    ).status,
    409,
  );
  const creditKey = key();
  const creditSale = await request(server)
    .post(checkoutEndpoint)
    .set(bearer(owner))
    .set("Idempotency-Key", creditKey)
    .send(creditPayload);
  assert.equal(creditSale.status, 201);
  assert.equal(creditSale.body.paymentStatus, "PARTIALLY_PAID");
  assert.equal(creditSale.body.balanceMinor, 20_000);
  assert.equal(
    (
      await request(server)
        .post(checkoutEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", creditKey)
        .send(creditPayload)
    ).body.id,
    creditSale.body.id,
  );
  assert.equal(
    await prisma.customerLedgerEntry.count({
      where: { referenceId: creditSale.body.id },
    }),
    1,
  );
  assert.equal(
    await prisma.stockMovement.count({
      where: { movementType: "SALE", referenceId: creditSale.body.id },
    }),
    1,
  );
  assert.equal(
    (await prisma.customer.findUniqueOrThrow({ where: { id: customerId } }))
      .balanceMinor,
    20_000,
  );
  assert.equal(
    (
      await prisma.inventoryBalance.findFirstOrThrow({
        where: { locationId: org.locationId, productId: stockId },
      })
    ).quantity.toString(),
    "20",
  );

  const customerPaymentEndpoint = `${customerEndpoint}/${customerId}/payments`;
  const repaymentKey = key();
  const repayment = {
    amountMinor: 15_000,
    method: "BANK_TRANSFER",
    reference: "CUST-1",
  };
  const repaid = await request(server)
    .post(customerPaymentEndpoint)
    .set(bearer(owner))
    .set("Idempotency-Key", repaymentKey)
    .send(repayment);
  assert.equal(repaid.status, 201);
  assert.equal(
    (
      await request(server)
        .post(customerPaymentEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", repaymentKey)
        .send(repayment)
    ).body.id,
    repaid.body.id,
  );
  assert.equal(
    (await prisma.customer.findUniqueOrThrow({ where: { id: customerId } }))
      .balanceMinor,
    5_000,
  );
  assert.equal(
    (await prisma.sale.findUniqueOrThrow({ where: { id: creditSale.body.id } }))
      .balanceMinor,
    5_000,
  );
  assert.equal(
    (
      await request(server)
        .post(customerPaymentEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", key())
        .send({ amountMinor: 5_001, method: "CASH" })
    ).status,
    409,
  );
  assert.equal(
    (
      await request(server)
        .post(customerPaymentEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", key())
        .send({ amountMinor: 5_000, method: "CASH" })
    ).status,
    201,
  );
  assert.equal(
    (await prisma.customer.findUniqueOrThrow({ where: { id: customerId } }))
      .balanceMinor,
    0,
  );
  assert.equal(
    (await prisma.sale.findUniqueOrThrow({ where: { id: creditSale.body.id } }))
      .paymentStatus,
    "PAID",
  );

  const serviceId = await product("Credit Service", 800, "SERVICE");
  const limitedCustomer = await request(server)
    .post(customerEndpoint)
    .set(bearer(owner))
    .send({ name: "Limited Customer", creditLimitMinor: 1_000 });
  const initialCredit = await request(server)
    .post(checkoutEndpoint)
    .set(bearer(owner))
    .set("Idempotency-Key", key())
    .send({
      branchId: org.branchId,
      customerId: limitedCustomer.body.id,
      items: [{ productId: serviceId, quantity: "1" }],
      payments: [],
    });
  assert.equal(initialCredit.status, 201);
  const smallServiceId = await product("Small Credit Service", 150, "SERVICE");
  const creditRace = await Promise.all(
    [key(), key()].map((idempotency) =>
      request(server)
        .post(checkoutEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", idempotency)
        .send({
          branchId: org.branchId,
          customerId: limitedCustomer.body.id,
          items: [{ productId: smallServiceId, quantity: "1" }],
          payments: [],
        }),
    ),
  );
  assert.deepEqual(
    creditRace.map((response) => response.status).sort(),
    [201, 409],
  );
  assert.equal(
    (
      await prisma.customer.findUniqueOrThrow({
        where: { id: limitedCustomer.body.id },
      })
    ).balanceMinor,
    950,
  );

  const repaymentCustomer = await request(server)
    .post(customerEndpoint)
    .set(bearer(owner))
    .send({ name: "Repayment Race", creditLimitMinor: 1_000 });
  const repaymentSale = await request(server)
    .post(checkoutEndpoint)
    .set(bearer(owner))
    .set("Idempotency-Key", key())
    .send({
      branchId: org.branchId,
      customerId: repaymentCustomer.body.id,
      items: [{ productId: smallServiceId, quantity: "1.3333" }],
      payments: [],
    });
  assert.equal(repaymentSale.status, 201);
  assert.equal(repaymentSale.body.totalMinor, 200);
  const repaymentRace = await Promise.all(
    [key(), key()].map((idempotency) =>
      request(server)
        .post(`${customerEndpoint}/${repaymentCustomer.body.id}/payments`)
        .set(bearer(owner))
        .set("Idempotency-Key", idempotency)
        .send({ amountMinor: 150, method: "CASH" }),
    ),
  );
  assert.deepEqual(
    repaymentRace.map((response) => response.status).sort(),
    [201, 409],
  );
  assert.equal(
    (
      await prisma.customer.findUniqueOrThrow({
        where: { id: repaymentCustomer.body.id },
      })
    ).balanceMinor,
    50,
  );

  const expenseCategoryEndpoint = `/api/v1/organizations/${org.id}/expense-categories`;
  const category = await request(server)
    .post(expenseCategoryEndpoint)
    .set(bearer(owner))
    .send({ name: "Electricity" });
  assert.equal(category.status, 201);
  assert.equal(
    (
      await request(server)
        .patch(`${expenseCategoryEndpoint}/${category.body.id}`)
        .set(bearer(owner))
        .send({ description: "Utility bills" })
    ).status,
    200,
  );
  const foreignCategory = await request(server)
    .post(`/api/v1/organizations/${foreign.id}/expense-categories`)
    .set(bearer(foreignOwner))
    .send({ name: "Foreign Expense" });
  const expenseEndpoint = `/api/v1/organizations/${org.id}/expenses`;
  const expensePayload = {
    branchId: org.branchId,
    categoryId: category.body.id,
    amountMinor: 125_000,
    paymentMethod: "BANK_TRANSFER",
    expenseDate: "2026-09-08T00:00:00.000Z",
    reference: "ELEC-1",
  };
  assert.equal(
    (
      await request(server)
        .post(expenseEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", key())
        .send({ ...expensePayload, branchId: foreign.branchId })
    ).status,
    404,
  );
  assert.equal(
    (
      await request(server)
        .post(expenseEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", key())
        .send({ ...expensePayload, categoryId: foreignCategory.body.id })
    ).status,
    404,
  );
  const expenseKey = key();
  const expense = await request(server)
    .post(expenseEndpoint)
    .set(bearer(owner))
    .set("Idempotency-Key", expenseKey)
    .send(expensePayload);
  assert.equal(expense.status, 201);
  assert.equal(
    (
      await request(server)
        .post(expenseEndpoint)
        .set(bearer(owner))
        .set("Idempotency-Key", expenseKey)
        .send(expensePayload)
    ).body.id,
    expense.body.id,
  );
  assert.equal(
    await prisma.expense.count({ where: { id: expense.body.id } }),
    1,
  );

  const walkIn = await request(server)
    .post(checkoutEndpoint)
    .set(bearer(owner))
    .set("Idempotency-Key", key())
    .send({
      branchId: org.branchId,
      items: [{ productId: smallServiceId, quantity: "2" }],
      payments: [{ method: "CASH", amountMinor: 300 }],
    });
  assert.equal(walkIn.status, 201);
  assert.equal(walkIn.body.paymentStatus, "PAID");
  assert.equal(walkIn.body.customerId, null);
  assert.equal(
    await prisma.customerLedgerEntry.count({
      where: { referenceId: walkIn.body.id },
    }),
    0,
  );

  const reconciliation = await request(server)
    .get(`/api/v1/organizations/${org.id}/inventory/reconciliation`)
    .set(bearer(owner));
  assert.equal(reconciliation.status, 200);
  assert.equal(reconciliation.body.consistent, true);
  const customerLedger = await prisma.customerLedgerEntry.aggregate({
    where: { customerId },
    _sum: { debitMinor: true, creditMinor: true },
  });
  assert.equal(
    (customerLedger._sum.debitMinor ?? 0) -
      (customerLedger._sum.creditMinor ?? 0),
    (await prisma.customer.findUniqueOrThrow({ where: { id: customerId } }))
      .balanceMinor,
  );

  const rollbackCustomer = await prisma.customer.create({
    data: {
      organizationId: org.id,
      name: "Rollback Customer",
      creditLimitMinor: 1_000,
      createdBy: ownerUser.id,
    },
  });
  const membership = await prisma.organizationUser.findFirstOrThrow({
    where: { organizationId: org.id, userId: ownerUser.id },
    include: {
      role: { include: { permissions: { include: { permission: true } } } },
    },
  });
  const beforeCounts = await Promise.all([
    prisma.sale.count({ where: { customerId: rollbackCustomer.id } }),
    prisma.customerLedgerEntry.count({
      where: { customerId: rollbackCustomer.id },
    }),
  ]);
  await assert.rejects(() =>
    module.get(SalesService).checkout(
      {
        organizationId: org.id,
        membershipId: membership.id,
        roleId: membership.roleId,
        roleCode: membership.role.code,
        branchId: membership.branchId,
        permissions: membership.role.permissions.map(
          (row) => row.permission.code,
        ),
      },
      ownerUser.id,
      {
        branchId: org.branchId,
        customerId: rollbackCustomer.id,
        items: [{ productId: smallServiceId, quantity: "1" }],
        payments: [],
      },
      key(),
      { failAfterSale: true },
    ),
  );
  assert.deepEqual(
    await Promise.all([
      prisma.sale.count({ where: { customerId: rollbackCustomer.id } }),
      prisma.customerLedgerEntry.count({
        where: { customerId: rollbackCustomer.id },
      }),
    ]),
    beforeCounts,
  );

  const retailStaff = await prisma.$transaction(async (tx) => tx.staffProfile.create({
    data: { organizationId: org.id, displayName: "Retail payroll test", createdBy: ownerUser.id,
      employeeNumber: await allocateEmployeeNumber(tx, org.id),
      branches: { create: { organizationId: org.id, branchId: org.branchId } } },
  }));
  const universalPay = `/api/v1/organizations/${org.id}/payroll/${org.branchId}`;
  const profileSave = await request(server).patch(`${universalPay}/profiles/${retailStaff.id}`).set(bearer(owner)).send({
    basicMinor: 5_000_000, resident: true, kraPin: "A123456789Z", shaNumber: "SHA-123", nssfNumber: "NSSF-123",
  });
  assert.equal(profileSave.status, 200, JSON.stringify(profileSave.body));
  const payrollPeriod = "2026-12";
  const preview = (period: string, input: object, token = owner) => request(server).post(`${universalPay}/preview`).set(bearer(token)).send({ period, input });
  const checked = await preview(payrollPeriod, { basicMinor: 5_000_000 });
  assert.equal(checked.status, 201, JSON.stringify(checked.body));
  assert.equal(checked.body.nssfMinor, 300_000);
  assert.equal(checked.body.shifMinor, 137_500);
  assert.equal(checked.body.housingMinor, 75_000);
  assert.equal(checked.body.taxableMinor, 4_487_500);
  assert.equal(checked.body.payeMinor, 584_585);
  assert.equal(checked.body.netMinor, 3_902_915);
  assert.equal((await preview("2026-01", { basicMinor: 20_000_000 })).body.nssfMinor, 432_000);
  assert.equal((await preview("2026-02", { basicMinor: 20_000_000 })).body.nssfMinor, 648_000);
  assert.equal((await preview(payrollPeriod, { basicMinor: 100_000 })).body.shifMinor, 30_000);
  assert.equal((await preview("2027-02", { basicMinor: 5_000_000 })).status, 400);
  assert.equal((await preview(payrollPeriod, { basicMinor: 5_000_000 }, cashier)).status, 403);
  const saveRetail = () => request(server).patch(`${universalPay}/staff/${retailStaff.id}`).set(bearer(owner)).send({
    period: payrollPeriod, input: { basicMinor: 5_000_000 }, expectedUpdatedAt: null,
  });
  const retailDraft = await saveRetail();
  assert.equal(retailDraft.status, 200, JSON.stringify(retailDraft.body));
  assert.equal(retailDraft.body.netMinor, checked.body.netMinor);
  assert.equal((await saveRetail()).status, 409);
  const retailEntry = `${universalPay}/entries/${retailDraft.body.id}`;
  assert.equal((await request(server).get(`${retailEntry}/payslip.pdf`).set(bearer(owner))).status, 404);
  assert.equal((await request(server).post(`${retailEntry}/approve`).set(bearer(owner)).send({ expectedUpdatedAt: retailDraft.body.updatedAt })).status, 201);
  const payslip = await request(server).get(`${retailEntry}/payslip.pdf`).set(bearer(owner));
  assert.equal(payslip.status, 200, JSON.stringify(payslip.body));
  assert.match(payslip.headers["content-type"] ?? "", /^application\/pdf/);
  assert.equal((await request(server).get(`${retailEntry}/payslip.pdf`).set(bearer(cashier))).status, 403);
  const currentRetail = () => prisma.restaurantPayrollEntry.findUniqueOrThrow({ where: { id: retailDraft.body.id } });
  const reopenRetail = (expectedUpdatedAt: Date) => request(server).post(`${retailEntry}/reopen`).set(bearer(owner)).send({
    reason: "Employee earnings corrected", expectedUpdatedAt: expectedUpdatedAt.toISOString(),
  });
  assert.equal((await reopenRetail((await currentRetail()).updatedAt)).status, 201);
  assert.equal((await request(server).get(`${retailEntry}/payslip.pdf`).set(bearer(owner))).status, 404);
  assert.equal((await request(server).post(`${retailEntry}/approve`).set(bearer(owner)).send({
    expectedUpdatedAt: (await currentRetail()).updatedAt.toISOString(),
  })).status, 201);
  const approvedRetail = await currentRetail();
  const payRetail = (reference: string) => request(server).post(`${retailEntry}/payment`).set(bearer(owner)).send({
    paidDate: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), method: "BANK_TRANSFER", reference, expectedUpdatedAt: approvedRetail.updatedAt.toISOString(),
  });
  assert.equal((await payRetail("Test salary payout")).status, 201);
  assert.equal((await payRetail("Test salary payout")).status, 201);
  assert.equal((await payRetail("Duplicate payout")).status, 409);
  assert.equal((await reopenRetail((await currentRetail()).updatedAt)).status, 409);
  const payrollRegister = await request(server).get(`${universalPay}/register.csv`).query({ period: payrollPeriod }).set(bearer(owner));
  assert.equal(payrollRegister.status, 200);
  assert.match(payrollRegister.text, /A123456789Z/);
  assert.match(payrollRegister.text, /39029\.15/);
  assert.equal((await request(server).get(`${universalPay}/p9-worksheet.csv`).query({ year: "2026", staffId: retailStaff.id }).set(bearer(owner))).status, 200);

  const cashierUser = await prisma.user.findUniqueOrThrow({ where: { email: `phase4-cashier-${suffix}@example.com` } });
  const linkAccount = await request(server).patch(`${universalPay}/profiles/${retailStaff.id}/account`)
    .set(bearer(owner)).send({ userId: cashierUser.id });
  assert.equal(linkAccount.status, 200, JSON.stringify(linkAccount.body));
  const employeeRequests = `/api/v1/organizations/${org.id}/employee-requests`;
  const branchSettings = `${employeeRequests}/settings/${org.branchId}`;
  const nowDay = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
  const nextMonday = new Date(`${nowDay}T00:00:00Z`);
  nextMonday.setUTCDate(nextMonday.getUTCDate() + ((8 - nextMonday.getUTCDay()) % 7 || 7));
  const leaveDate = (offset: number) => new Date(nextMonday.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  const configCalendar = (token: string) => request(server).patch(`${branchSettings}/calendar`).set(bearer(token))
    .send({ weekdays: [1, 2, 3, 4, 5], holidays: [leaveDate(1)] });
  assert.equal((await configCalendar(cashier)).status, 403);
  assert.equal((await configCalendar(owner)).status, 200);
  const allowances = `${branchSettings}/allowances/${retailStaff.id}`;
  const cycle = { startsOn: nowDay, endsOn: leaveDate(50), annualUnits: 84, sickFullUnits: 4, sickHalfUnits: 28, expectedUpdatedAt: null };
  assert.equal((await request(server).patch(allowances).set(bearer(owner)).send(cycle)).status, 200);
  assert.equal((await request(server).patch(allowances).set(bearer(owner)).send({ ...cycle, startsOn: leaveDate(7) })).status, 409);
  const leaveRequest = (kind: string, from: number, until: number) => request(server).post(`${employeeRequests}/my`).set(bearer(cashier))
    .send({ branchId: org.branchId, kind, subject: "Staff leave test", startsOn: leaveDate(from), endsOn: leaveDate(until) });
  const annual = await leaveRequest("ANNUAL", 0, 2);
  assert.equal(annual.status, 201, JSON.stringify(annual.body));
  assert.equal((await leaveRequest("SICK", 1, 3)).status, 409);
  const getThread = (id: string) => request(server).get(`${employeeRequests}/inbox/${id}`).set(bearer(owner));
  const decide = async (id: string, decision: string, evidenceReviewed = false) => {
    const thread = await getThread(id);
    return request(server).post(`${employeeRequests}/inbox/${id}/decide`).set(bearer(owner)).send({
      expectedUpdatedAt: thread.body.updatedAt, decision, evidenceReviewed, note: "HR reviewed this request",
    });
  };
  assert.equal((await request(server).get(`${employeeRequests}/my/${annual.body.id}`).set(bearer(owner))).status, 404);
  assert.equal((await request(server).get(`${employeeRequests}/inbox`).set(bearer(cashier))).status, 403);
  assert.equal((await decide(annual.body.id, "APPROVED")).status, 201);
  const bookedAnnual = (await getThread(annual.body.id)).body;
  assert.equal(bookedAnnual.annualUnits, 8);
  const blockedTime = await prisma.staffTimeOff.findUniqueOrThrow({ where: { id: bookedAnnual.timeOffId } });
  assert.equal(blockedTime.reason, "Approved leave");
  assert.equal(blockedTime.endAt.getTime() - blockedTime.startAt.getTime(), 3 * 86_400_000);
  const myRequests = () => request(server).get(`${employeeRequests}/my`).set(bearer(cashier));
  assert.equal((await myRequests()).body.balance.annual, 19);
  const cancelLeave = await request(server).post(`${employeeRequests}/my/${annual.body.id}/respond`).set(bearer(cashier))
    .send({ action: "REQUEST_CANCELLATION", text: "Leave plans changed" });
  assert.equal(cancelLeave.status, 201, JSON.stringify(cancelLeave.body));
  assert.equal((await myRequests()).body.balance.annual, 19);
  assert.equal((await decide(annual.body.id, "CANCELLED")).status, 201);
  assert.equal(await prisma.staffTimeOff.count({ where: { id: blockedTime.id } }), 0);
  assert.equal((await myRequests()).body.balance.annual, 21);
  const sick = await leaveRequest("SICK", 7, 9);
  assert.equal(sick.status, 201);
  assert.equal((await decide(sick.body.id, "APPROVED")).status, 400);
  const existingTimeOff = await prisma.staffTimeOff.create({ data: {
    organizationId: org.id,
    staffProfileId: retailStaff.id,
    startAt: new Date(`${leaveDate(8)}T08:00:00+03:00`),
    endAt: new Date(`${leaveDate(8)}T09:00:00+03:00`),
    reason: "Existing schedule block",
    createdBy: ownerUser.id,
  } });
  assert.equal((await decide(sick.body.id, "APPROVED", true)).status, 409);
  assert.equal((await myRequests()).body.balance.sickFull, 1);
  await prisma.staffTimeOff.delete({ where: { id: existingTimeOff.id } });
  assert.equal((await decide(sick.body.id, "APPROVED", true)).status, 201);
  const balances = (await myRequests()).body.balance;
  assert.equal(balances.sickFull, 0);
  assert.equal(balances.sickHalf, 5);
  const requestLetter = await request(server).post(`${employeeRequests}/my`).set(bearer(cashier)).send({
    branchId: org.branchId, kind: "EMPLOYMENT_LETTER", subject: "Employment verification letter",
  });
  assert.equal(requestLetter.status, 201);
  const letterId: string = requestLetter.body.id;
  assert.equal((await decide(letterId, "NEEDS_INFO")).status, 201);
  assert.equal((await request(server).post(`${employeeRequests}/my/${letterId}/respond`).set(bearer(cashier))
    .send({ action: "REPLY", text: "Please address it to the housing office." })).status, 201);
  assert.equal((await decide(letterId, "FULFILLED")).status, 201);
  assert.equal((await getThread(letterId)).body.messages.length, 3);
  const discipline = `/api/v1/organizations/${org.id}/discipline`;
  const supervisorRole = roles.body.find((role: { code: string }) => role.code === "POS_SUPERVISOR").id;
  const supervisorEmail = `phase4-supervisor-${suffix}@example.com`;
  const supervisor = await invite(org.id, owner, supervisorEmail, supervisorRole, org.branchId);
  const disciplineInput = {
    branchId: org.branchId, employeeId: cashierUser.id, kind: "PIP", title: "Improve stock count accuracy",
    text: "Review cycle count discrepancies with the team lead.", responseBy: new Date(Date.now() + 86_400_000).toISOString(),
    goals: "Complete three counts with no unexplained differences.", support: "Provide refresher training and weekly coaching.",
    reviewAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  };
  assert.equal((await request(server).post(`${discipline}/desk`).set(bearer(cashier)).send(disciplineInput)).status, 403);
  assert.equal((await request(server).post(`${discipline}/desk`).set(bearer(supervisor))
    .send({ ...disciplineInput, employeeId: ownerUser.id })).status, 403);
  const disciplinary = await request(server).post(`${discipline}/desk`).set(bearer(supervisor)).send(disciplineInput);
  assert.equal(disciplinary.status, 201, JSON.stringify(disciplinary.body));
  const casePath = disciplinary.body.id as string;
  const myCase = `${discipline}/my/${casePath}`;
  const deskCase = `${discipline}/desk/${casePath}`;
  const readCase = (token: string, path = deskCase) => request(server).get(path).set(bearer(token));
  assert.equal((await readCase(supervisor, myCase)).status, 404);
  const employeeCase = await readCase(cashier, myCase);
  assert.equal(employeeCase.status, 200);
  assert.match(employeeCase.body.entries[0].text, /Measurable goals/);
  const entryPath = `entries/${employeeCase.body.entries[0].id}`;
  assert.equal((await readCase(supervisor, `${myCase}/${entryPath}/notice.pdf`)).status, 404);
  const pdf = await readCase(cashier, `${myCase}/${entryPath}/notice.pdf`);
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers["content-type"] ?? "", /application\/pdf/);
  const noticeMail = app.get(MailService);
  const sendNotice = noticeMail.sendPrivateEmployeeNotice;
  let noticeSent = 0;
  noticeMail.sendPrivateEmployeeNotice = async (recipient, tenantId, id) => {
    assert.equal(recipient, cashierUser.email);
    assert.equal(tenantId, org.id);
    assert.equal(id, casePath);
    noticeSent++;
  };
  try {
    const emailNotice = () => request(server).post(`${deskCase}/${entryPath}/email`).set(bearer(supervisor));
    assert.equal((await emailNotice()).status, 201);
    assert.equal((await emailNotice()).status, 409);
    assert.equal(noticeSent, 1);
  } finally { noticeMail.sendPrivateEmployeeNotice = sendNotice; }
  const acknowledge = () => request(server).post(`${myCase}/respond`).set(bearer(cashier)).send({ action: "ACKNOWLEDGED" });
  assert.equal((await acknowledge()).status, 201);
  assert.equal((await acknowledge()).status, 409);
  assert.equal((await request(server).post(`${myCase}/respond`).set(bearer(cashier)).field("action", "RESPONSE")
    .attach("file", Buffer.from("plain text"), { filename: "not-pdf.pdf" })).status, 400);
  const responsePdf = Buffer.from("%PDF-1.4\n%%EOF");
  const disciplinaryReply = await request(server).post(`${myCase}/respond`).set(bearer(cashier)).field("action", "RESPONSE")
    .field("text", "I have reviewed the plan.").attach("file", responsePdf, { filename: "response.pdf" });
  assert.equal(disciplinaryReply.status, 201, JSON.stringify(disciplinaryReply.body));
  const downloadableReply = await readCase(cashier, `${myCase}/entries/${disciplinaryReply.body.id}/attachment.pdf`);
  assert.equal(downloadableReply.status, 200);
  assert.match(downloadableReply.headers["content-disposition"] ?? "", /attachment/);
  const caseAction = async (token: string, action: string, payload: Record<string, string> = {}) => {
    const current = await readCase(token);
    return request(server).post(`${deskCase}/action`).set(bearer(token)).send({
      action, version: current.body.version, text: "Documented follow-up on the case.", ...payload,
    });
  };
  assert.equal((await caseAction(supervisor, "OUTCOME", { outcome: "PIP_COMPLETE" })).status, 403);
  assert.equal((await caseAction(supervisor, "REVIEW")).status, 201);
  assert.equal((await caseAction(supervisor, "ESCALATE", { custodianId: ownerUser.id })).status, 201);
  assert.equal((await readCase(supervisor)).status, 404);
  assert.equal((await caseAction(owner, "PRIVATE_NOTE")).status, 201);
  assert.equal((await caseAction(owner, "OUTCOME", { outcome: "PIP_COMPLETE" })).status, 201);
  const closedCase = await readCase(cashier, myCase);
  assert.equal(closedCase.body.status, "CLOSED");
  assert.ok(closedCase.body.entries.every((entry: { shared: boolean }) => entry.shared));
  assert.equal((await request(server).post(`${myCase}/respond`).set(bearer(cashier))
    .send({ action: "APPEAL", text: "Request independent review of evidence." })).status, 201);
  assert.equal((await caseAction(owner, "OUTCOME", { outcome: "NO_ACTION" })).status, 403);
  assert.equal((await readCase(cashier, myCase)).body.status, "APPEALED");
  const mySlips = `/api/v1/organizations/${org.id}/my-payslips`;
  assert.deepEqual((await request(server).get(mySlips).set(bearer(cashier))).body, []);
  assert.equal((await request(server).post(`${retailEntry}/share-payslip`).set(bearer(owner))).status, 201);
  const secondDraft = await request(server).patch(`${universalPay}/staff/${retailStaff.id}`).set(bearer(owner)).send({
    period: "2026-11", input: { basicMinor: 5_000_000 }, expectedUpdatedAt: null,
  });
  assert.equal(secondDraft.status, 200, JSON.stringify(secondDraft.body));
  const secondEntry = `${universalPay}/entries/${secondDraft.body.id}`;
  assert.equal((await request(server).post(`${secondEntry}/approve`).set(bearer(owner)).send({ expectedUpdatedAt: secondDraft.body.updatedAt })).status, 201);
  const owned = (await request(server).get(mySlips).set(bearer(cashier))).body;
  assert.deepEqual(owned.map((row: { period: string }) => row.period), ["2026-12", "2026-11"]);
  const pack = (token: string, months = "2026-12,2026-11") => request(server).get(`${mySlips}/print.pdf`).query({ months }).set(bearer(token));
  const packed = await pack(cashier);
  assert.equal(packed.status, 200);
  assert.match(packed.headers["content-type"] ?? "", /application\/pdf/);
  assert.equal((await pack(owner)).status, 404);
  assert.equal((await pack(cashier, "2026-10")).status, 404);
  await prisma.staffProfile.update({ where: { id: retailStaff.id }, data: { userId: ownerUser.id } });
  assert.equal((await pack(owner)).status, 404);
  assert.equal((await pack(cashier)).status, 200);

  const trainingPath = `/api/v1/organizations/${org.id}/learning`;
  const lesson = {
    title: "Register training", description: "Opening and closing a register", passPercent: 80,
    materials: [{ title: "Opening shift", text: "Count the opening float before taking a payment." }],
    questions: [{ prompt: "What comes first?", options: ["Count the float", "Take payment"], correct: 0 }],
  };
  const createCourse = (token: string) => request(server).post(`${trainingPath}/admin/courses`).set(bearer(token)).send(lesson);
  assert.equal((await createCourse(cashier)).status, 403);
  const course = await createCourse(owner);
  assert.equal(course.status, 201, JSON.stringify(course.body));
  const coursePath = `${trainingPath}/admin/courses/${course.body.id}`;
  const savedCourse = await request(server).get(coursePath).set(bearer(owner));
  assert.equal((await request(server).patch(coursePath).set(bearer(owner)).send({ ...lesson, publish: true, expectedUpdatedAt: savedCourse.body.updatedAt })).status, 200);
  assert.equal((await request(server).post(`${coursePath}/assign`).set(bearer(owner)).send({ userIds: [cashierUser.id], dueDate: null })).status, 201);
  const myTraining = await request(server).get(`${trainingPath}/my`).set(bearer(cashier));
  assert.equal(myTraining.status, 200);
  const assignedTraining = `${trainingPath}/my/${myTraining.body[0].id}`;
  const material = await request(server).get(assignedTraining).set(bearer(cashier));
  assert.equal(material.status, 200);
  assert.equal("correct" in material.body.questions[0], false);
  assert.equal((await request(server).get(assignedTraining).set(bearer(owner))).status, 404);
  const submitTraining = (answers: number[], attemptKey = key()) => request(server).post(`${assignedTraining}/attempts`).set(bearer(cashier)).send({ answers, attemptKey });
  assert.equal((await submitTraining([0])).status, 400);
  assert.equal((await request(server).post(`${assignedTraining}/read`).set(bearer(cashier)).send({ lesson: 0 })).status, 201);
  assert.equal((await submitTraining([1])).body.passed, false);
  const retryToken = key();
  const passed = await submitTraining([0], retryToken);
  assert.equal(passed.body.score, 100);
  assert.equal((await submitTraining([0], retryToken)).body.completedAt, passed.body.completedAt);
  assert.equal((await request(server).get(coursePath).set(bearer(owner))).body.assignments[0].completedAt, passed.body.completedAt);

  const priorGateway = process.env.PAYROLL_PAYSTACK_ACCOUNTS;
  process.env.PAYROLL_PAYSTACK_ACCOUNTS = JSON.stringify({ [org.id]: "sk_test_localtest" });
  const originalFetch = globalThis.fetch;
  let initiatedTransfers = 0;
  let status = "otp";
  let payoutDomain = "test";
  let reference = "";
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith("https://api.paystack.co/transfer")) return originalFetch(input, init);
    const data = init?.body ? JSON.parse(String(init.body)) : {};
    const reply = (output: object) => Response.json({ status: true, data: output });
    if (url.endsWith("/transferrecipient")) {
      assert.equal(data.account_number, "0712345678");
      return reply({ recipient_code: "RCP_test1", domain: payoutDomain });
    }
    if (url.endsWith("/transfer")) {
      initiatedTransfers++;
      reference = data.reference;
      assert.equal(data.amount, checked.body.netMinor);
    }
    if (url.endsWith("/finalize_transfer")) {
      assert.equal(data.otp, "123456");
      status = "success";
    }
    return reply({ reference, currency: "KES", amount: checked.body.netMinor, domain: payoutDomain, status,
      transfer_code: "TRF_test1", recipient: { recipient_code: "RCP_test1" } });
  };
  try {
    assert.equal((await request(server).patch(`${universalPay}/profiles/${retailStaff.id}/payout`).set(bearer(owner)).send({ phone: "0712345678" })).status, 200);
    const payPath = `${secondEntry}/payout`;
    const currentSecond = () => prisma.restaurantPayrollEntry.findUniqueOrThrow({ where: { id: secondDraft.body.id } });
    const startPayout = async (digits: string) => request(server).post(payPath).set(bearer(owner)).send({
      confirmLastFour: digits, expectedUpdatedAt: (await currentSecond()).updatedAt.toISOString(),
    });
    assert.equal((await startPayout("1234")).status, 400);
    const payout = await startPayout("5678");
    assert.equal(payout.status, 201, JSON.stringify(payout.body));
    assert.equal(payout.body.status, "OTP");
    assert.equal((await startPayout("5678")).body.reference, payout.body.reference);
    assert.equal(initiatedTransfers, 1);
    const manualDuringTransfer = await request(server).post(`${secondEntry}/payment`).set(bearer(owner)).send({
      paidDate: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
      method: "MPESA", reference: "Cannot pay twice", expectedUpdatedAt: (await currentSecond()).updatedAt.toISOString(),
    });
    assert.equal(manualDuringTransfer.status, 409);
    const verified = await request(server).post(`${payPath}/${payout.body.id}/verify`).set(bearer(owner)).send({ otp: "123456" });
    assert.equal(verified.body.status, "TEST_SUCCESS");
    assert.equal((await currentSecond()).paidAt, null);
    payoutDomain = "live";
    status = "success";
    process.env.PAYROLL_PAYSTACK_ACCOUNTS = JSON.stringify({ [org.id]: "sk_live_localtest" });
    const live = await startPayout("5678");
    assert.equal(live.status, 201, JSON.stringify(live.body));
    assert.equal(live.body.status, "PAID");
    assert.equal((await currentSecond()).paymentReference, live.body.reference);
    status = "reversed";
    const reversed = await request(server).post(`${payPath}/${live.body.id}/verify`).set(bearer(owner)).send({});
    assert.equal(reversed.body.status, "REVERSED");
    assert.equal((await currentSecond()).paidAt, null);
  } finally {
    globalThis.fetch = originalFetch;
    if (priorGateway === undefined) delete process.env.PAYROLL_PAYSTACK_ACCOUNTS;
    else process.env.PAYROLL_PAYSTACK_ACCOUNTS = priorGateway;
  }

  const setup = await request(server).patch(`/api/v1/organizations/${org.id}`).set(bearer(owner)).send({ businessType: "RESTAURANT_CAFE" });
  assert.equal(setup.status, 200);
  const profile = await request(server).get(`/api/v1/organizations/${org.id}/pos/configuration`).set(bearer(cashier));
  assert.equal(profile.status, 200);
  assert.equal(profile.body.businessType, "RESTAURANT_CAFE");
  assert.ok(profile.body.profiles.WATER_VENDING.workflow.channels.includes("Bring own container"));
  const orders = `/api/v1/organizations/${org.id}/pos/orders`;
  const orderProduct = await product("Kitchen test meal", 1_000, "NON_STOCK_ITEM");
  const sideProduct = await product("Kitchen test side", 500, "NON_STOCK_ITEM");
  const restaurant = `/api/v1/organizations/${org.id}/restaurant/${org.branchId}`;
  const publication = (outlets: string[] | null, token = owner) => request(server)
    .patch(`${restaurant}/menu-publications/${orderProduct}`).set(bearer(token)).send({ outlets });
  assert.equal((await publication([], cashier)).status, 403);
  assert.equal((await publication([foreign.branchId])).status, 400);
  assert.equal((await publication([])).status, 200);
  const tablelessOrder = () => request(server).post(orders).set(bearer(cashier)).set("Idempotency-Key", key()).send({
    branchId: org.branchId, channel: "Dine-in", reference: "Publication", items: [{ productId: orderProduct, quantity: "1" }],
  });
  const hidden = await tablelessOrder();
  assert.equal(hidden.status, 409, JSON.stringify(hidden.body));
  assert.match(hidden.body.message, /unavailable/);
  assert.equal((await publication([org.branchId])).status, 200);
  assert.equal((await publication(null)).status, 200);
  const banquetBody = {
    title: "Test banquet", organizer: "QA Events", room: "Test Garden", guests: 60,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    endsAt: new Date(Date.now() + 95_500_000).toISOString(),
    seating: "Banquet rounds", packageName: "Lunch buffet", rateUnit: "HOUR", rateMinor: 500_000,
  };
  const quote = (token: string) => request(server).post(`${restaurant}/banquets`).set(bearer(token)).send(banquetBody);
  assert.equal((await quote(cashier)).status, 403);
  const firstQuote = await quote(owner);
  const secondQuote = await quote(owner);
  assert.equal(firstQuote.status, 201, JSON.stringify(firstQuote.body));
  assert.equal(firstQuote.body.totalMinor, 1_500_000);
  const confirmBanquet = (eventId: string) => request(server).patch(`${restaurant}/banquets/${eventId}`)
    .set(bearer(owner)).send({ status: "CONFIRMED" });
  const confirmedQuotes = await Promise.all([confirmBanquet(firstQuote.body.id), confirmBanquet(secondQuote.body.id)]);
  assert.deepEqual(confirmedQuotes.map((response) => response.status).sort(), [200, 409]);
  const banquetPdf = await request(server).get(`${restaurant}/banquets/${firstQuote.body.id}/quote.pdf`).set(bearer(owner));
  assert.equal(banquetPdf.status, 200);
  assert.match(banquetPdf.headers["content-type"] ?? "", /^application\/pdf/);
  const employee = await prisma.$transaction(async (tx) => tx.staffProfile.create({
    data: {
      organizationId: org.id, displayName: "Banquet shift employee", createdBy: ownerUser.id,
      employeeNumber: await allocateEmployeeNumber(tx, org.id),
      branches: { create: { organizationId: org.id, branchId: org.branchId, isPrimary: true } },
    },
  }));
  const pay = {
    period: "2026-12", basicMinor: 3_000_000, extraMinor: 200_000, taxMinor: 250_000,
    statutoryMinor: 150_000, advanceMinor: 50_000, expectedUpdatedAt: null,
  };
  const payroll = `${restaurant}/payroll`;
  const writePay = (body: object, token = owner) => request(server).patch(`${payroll}/${employee.id}`).set(bearer(token)).send(body);
  assert.equal((await writePay(pay, cashier)).status, 403);
  assert.equal((await writePay({ ...pay, taxMinor: 4_000_000 })).status, 400);
  const draft = await writePay(pay);
  assert.equal(draft.status, 200, JSON.stringify(draft.body));
  assert.equal(draft.body.netMinor, 2_750_000);
  assert.equal((await writePay(pay)).status, 409);
  const saveAttendance = () => request(server).patch(`${restaurant}/attendance/${employee.id}`).set(bearer(owner)).send({
    startedAt: "2026-11-30T21:30:00.000Z", endedAt: "2026-12-01T05:30:00.000Z", breakMinutes: 30,
  });
  const attendance = await saveAttendance();
  assert.equal(attendance.status, 200, JSON.stringify(attendance.body));
  assert.equal(attendance.body.workDate, "2026-12-01");
  const approval = await request(server).post(`${payroll}/${draft.body.id}/approve`).set(bearer(owner))
    .send({ expectedUpdatedAt: draft.body.updatedAt });
  assert.equal(approval.status, 201, JSON.stringify(approval.body));
  assert.equal((await writePay({ ...pay, expectedUpdatedAt: draft.body.updatedAt })).status, 409);
  assert.equal((await saveAttendance()).status, 409);
  const menuCategory = await prisma.category.create({
    data: { organizationId: org.id, name: "Test grill menu", normalizedName: "test grill menu" },
  });
  await prisma.product.update({ where: { id: orderProduct }, data: { categoryId: menuCategory.id } });
  const route = (token: string, station: string) => request(server).patch(`${restaurant}/kitchen-routes/${menuCategory.id}`)
    .set(bearer(token)).send({ station });
  assert.equal((await route(cashier, "Grill")).status, 403);
  const routed = await route(owner, "Grill");
  assert.equal(routed.status, 200, JSON.stringify(routed.body));
  const tableBody = { area: "Terrace", name: "T4", seats: 4, column: 2, row: 1 };
  assert.equal((await request(server).post(`${restaurant}/tables`).set(bearer(cashier)).send(tableBody)).status, 403);
  const table = await request(server).post(`${restaurant}/tables`).set(bearer(owner)).send(tableBody);
  assert.equal(table.status, 201, JSON.stringify(table.body));
  assert.equal((await request(server).post(`${restaurant}/tables`).set(bearer(owner)).send({ ...tableBody, name: "T5" })).status, 409);
  const booking = { tableId: table.body.id, guest: "Restaurant test guest", partySize: 3,
    startsAt: new Date(Date.now() + 3_600_000).toISOString(), endsAt: new Date(Date.now() + 7_200_000).toISOString() };
  const booked = await request(server).post(`${restaurant}/bookings`).set(bearer(cashier)).send({
    ...booking, confirmationEmail: "guest@example.test",
  });
  assert.equal(booked.status, 201, JSON.stringify(booked.body));
  const mail = app.get(MailService);
  const originalSend = mail.sendReservation;
  let sent = 0;
  mail.sendReservation = async ({ bookingId, recipient }) => {
    assert.equal(bookingId, booked.body.id);
    assert.equal(recipient, "guest@example.test");
    sent++;
  };
  try {
    await prisma.restaurantReservationMail.update({
      where: { bookingId: booked.body.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    const notifications = app.get(RestaurantMailService);
    await Promise.all([notifications.processNext(), notifications.processNext()]);
  } finally {
    mail.sendReservation = originalSend;
  }
  assert.equal(sent, 1);
  const confirmation = await prisma.restaurantReservationMail.findUniqueOrThrow({ where: { bookingId: booked.body.id } });
  assert.equal(confirmation.status, "SENT");
  const sms = app.get(RestaurantSmsService);
  const originalConfigured = sms.configured;
  const originalSms = sms.send;
  let sentSms = 0;
  sms.configured = () => true;
  sms.send = async (phone, message) => {
    assert.equal(phone, "+254712345678");
    assert.match(message, /confirmed/);
    sentSms++;
    return { status: "SUBMITTED", providerId: "test-at-message" };
  };
  try {
    const smsBooking = await request(server).post(`${restaurant}/bookings`).set(bearer(cashier)).send({
      ...booking, startsAt: new Date(Date.now() + 18_000_000).toISOString(),
      endsAt: new Date(Date.now() + 21_600_000).toISOString(), confirmationPhone: "0712 345 678",
    });
    assert.equal(smsBooking.status, 201, JSON.stringify(smsBooking.body));
    // Make this fixture due before racing workers, even if database and application clocks differ.
    await prisma.restaurantReservationSms.update({
      where: { bookingId: smsBooking.body.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    await Promise.all([sms.processNext(), sms.processNext()]);
    const status = await prisma.restaurantReservationSms.findUniqueOrThrow({ where: { bookingId: smsBooking.body.id } });
    assert.equal(status.status, "SUBMITTED");
    assert.equal(status.providerId, "test-at-message");
    assert.equal(sentSms, 1);
    const deliveryStates = await request(server).get(`${restaurant}/floor`).set(bearer(cashier));
    const row = deliveryStates.body.bookings.find((record: { id: string }) => record.id === smsBooking.body.id);
    assert.deepEqual(row.smsConfirmation, { status: "SUBMITTED" });
  } finally {
    sms.configured = originalConfigured;
    sms.send = originalSms;
  }
  const laterBooking = await request(server).post(`${restaurant}/bookings`).set(bearer(cashier)).send({
    ...booking, startsAt: new Date(Date.now() + 10_800_000).toISOString(),
    endsAt: new Date(Date.now() + 14_400_000).toISOString(), confirmationEmail: "retry@example.test",
  });
  assert.equal(laterBooking.status, 201);
  const laterId: string = laterBooking.body.id;
  const notificationService = app.get(RestaurantMailService);
  mail.sendReservation = async () => { throw new Error("Test mail failure"); };
  try {
    await notificationService.processNext();
    const firstFailure = await prisma.restaurantReservationMail.findUniqueOrThrow({ where: { bookingId: laterId } });
    assert.equal(firstFailure.status, "PENDING");
    assert.equal(firstFailure.attempts, 1);
    assert.ok(firstFailure.nextAttemptAt.getTime() > Date.now());
    await prisma.restaurantReservationMail.update({
      where: { bookingId: laterId }, data: { nextAttemptAt: new Date(), attempts: 5 },
    });
    await notificationService.processNext();
    const failed = await prisma.restaurantReservationMail.findUniqueOrThrow({ where: { bookingId: laterId } });
    assert.equal(failed.status, "FAILED");
    const endpoint = `${restaurant}/bookings/${laterId}/retry-confirmation`;
    assert.equal((await request(server).post(endpoint).set(bearer(cashier))).status, 201);
    assert.equal((await request(server).post(endpoint).set(bearer(cashier))).status, 409);
    mail.sendReservation = async () => {};
    await notificationService.processNext();
    const alert = await prisma.operationalAlert.findFirstOrThrow({ where: { organizationId: org.id, dedupeKey: `RESERVATION_MAIL:${laterId}` } });
    assert.equal(alert.status, "RESOLVED");
  } finally {
    mail.sendReservation = originalSend;
  }
  assert.equal((await request(server).post(`${restaurant}/bookings`).set(bearer(cashier)).send(booking)).status, 409);
  assert.equal((await request(server).get(`/api/v1/organizations/${org.id}/restaurant/${foreign.branchId}/floor`).set(bearer(cashier))).status, 403);
  const orderBody = { branchId: org.branchId, channel: "Dine-in", reference: "Table 4", notes: "Serve together", items: [{ productId: orderProduct, quantity: "2" }] };
  const place = (body: typeof orderBody & { restaurantTableId?: string; customerPhone?: string; customerName?: string }, token = cashier, attempt = key()) => request(server).post(orders).set(bearer(token)).set("Idempotency-Key", attempt).send(body);
  assert.equal((await place({ ...orderBody, channel: "Invalid type" })).status, 400);
  const attempt = key();
  const linked = { ...orderBody, restaurantTableId: table.body.id, items: [...orderBody.items, { productId: sideProduct, quantity: "1" }] };
  const placed = await place(linked, cashier, attempt);
  assert.equal(placed.status, 201, JSON.stringify(placed.body));
  assert.equal(placed.body.orderStage, "PLACED");
  assert.equal(placed.body.invoiceNumber, null);
  assert.equal((await place(linked, cashier, attempt)).body.id, placed.body.id);
  assert.equal((await place(linked)).status, 409);
  const orderId = placed.body.id as string;
  const kitchenBoard = (station: string) => request(server).get(`${restaurant}/kitchen`).set(bearer(cashier)).query({ stage: "PLACED", station });
  const grill = await kitchenBoard("Grill");
  assert.equal(grill.status, 200, JSON.stringify(grill.body));
  assert.deepEqual(grill.body.items.find((row: { id: string }) => row.id === orderId).items.map((item: { productNameSnapshot: string }) => item.productNameSnapshot), ["Kitchen test meal"]);
  const general = await kitchenBoard("General");
  assert.deepEqual(general.body.items.find((row: { id: string }) => row.id === orderId).items.map((item: { productNameSnapshot: string }) => item.productNameSnapshot), ["Kitchen test side"]);
  assert.equal((await route(owner, "Hot kitchen")).status, 200);
  assert.equal((await kitchenBoard("Grill")).body.items.some((row: { id: string }) => row.id === orderId), true);
  const stationMove = (previousStation: string) => request(server).patch(`${restaurant}/kitchen/${orderId}/items/${placed.body.items[0].id}`)
    .set(bearer(cashier)).send({ station: "Hot kitchen", previousStation });
  assert.equal((await stationMove("Grill")).status, 200);
  assert.equal((await stationMove("Grill")).status, 409);
  assert.equal((await kitchenBoard("Hot kitchen")).body.items.some((row: { id: string }) => row.id === orderId), true);
  const tableFloor = await request(server).get(`${restaurant}/floor`).set(bearer(cashier));
  const occupied = tableFloor.body.tables[0];
  assert.equal(occupied.status, "OCCUPIED");
  assert.equal(occupied.sales[0].id, orderId);
  assert.equal((await request(server).patch(`${restaurant}/tables/${table.body.id}`).set(bearer(cashier))
    .send({ status: "VACANT", expectedUpdatedAt: occupied.updatedAt })).status, 409);
  const side = placed.body.items.find((item: { productId: string }) => item.productId === sideProduct);
  const voided = await request(server).post(`${orders}/${orderId}/items/${side.id}/void`).set(bearer(owner)).send({ reason: "Guest changed their order" });
  assert.equal(voided.status, 201);
  assert.equal(voided.body.totalMinor, 2_000);
  const salesPath = `/api/v1/organizations/${org.id}/sales`;
  const settle = (id: string, amountMinor: number, attempt = key()) => request(server).post(`${salesPath}/${id}/complete`).set(bearer(owner)).set("Idempotency-Key", attempt).send({ payments: [{ method: "OTHER", amountMinor, reference: "M-PESA MANUAL:QA12M6R90X" }] });
  const advance = (id: string, from: string) => request(server).post(`${orders}/${id}/advance`).set(bearer(cashier)).send({ from });
  assert.equal((await settle(orderId, 2_000)).status, 409);
  assert.equal((await request(server).get(`${salesPath}/${orderId}/receipt`).set(bearer(cashier))).status, 409);
  assert.equal((await advance(orderId, "READY")).status, 409);
  const open = await request(server).get(`${orders}?branchId=${org.branchId}`).set(bearer(cashier));
  assert.equal(open.status, 200);
  assert.equal(open.body.items.some((row: { id: string }) => row.id === orderId), true);
  assert.equal((await request(server).get(`${orders}?branchId=${foreign.branchId}`).set(bearer(cashier))).status, 403);
  const held = await request(server).get(`${salesPath}/held`).set(bearer(cashier));
  assert.equal(held.body.items.some((row: { id: string }) => row.id === orderId), false);
  for (const from of ["PLACED", "IN_PROGRESS", "READY"]) assert.equal((await advance(orderId, from)).status, 201);
  await prisma.product.update({ where: { id: orderProduct }, data: { priceMinor: 1_500 } });
  assert.equal((await settle(orderId, 1_000)).status, 409);
  const orderPaymentKey = key();
  const paid = await settle(orderId, 2_000, orderPaymentKey);
  assert.equal(paid.status, 201, JSON.stringify(paid.body));
  assert.equal(paid.body.id, orderId);
  assert.equal(paid.body.totalMinor, 2_000);
  assert.equal(paid.body.paymentStatus, "PAID");
  assert.equal(paid.body.creator.id, ownerUser.id);
  assert.equal((await prisma.restaurantTable.findUniqueOrThrow({ where: { id: table.body.id } })).status, "UNCLEAN");
  assert.equal((await settle(orderId, 2_000, orderPaymentKey)).body.invoiceNumber, paid.body.invoiceNumber);
  assert.equal((await request(server).get(`${salesPath}/${orderId}/receipt`).set(bearer(owner))).status, 200);
  const otherOrder = await place({ ...orderBody, reference: "Table 5" });
  assert.equal(otherOrder.status, 201);
  for (const from of ["PLACED", "IN_PROGRESS", "READY"]) assert.equal((await advance(otherOrder.body.id, from)).status, 201);
  assert.equal((await settle(otherOrder.body.id, 3_000)).status, 409);
  assert.equal((await prisma.sale.findUniqueOrThrow({ where: { id: otherOrder.body.id } })).status, "HELD");
  const guestCheck = await place({ ...orderBody, reference: "Split billing", items: [{ productId: orderProduct, quantity: "3" }] });
  assert.equal(guestCheck.status, 201, JSON.stringify(guestCheck.body));
  const checkId: string = guestCheck.body.id;
  for (const from of ["PLACED", "IN_PROGRESS", "READY"]) assert.equal((await advance(checkId, from)).status, 201);
  const splitAttempt = key();
  const splitCheck = () => request(server).post(`${orders}/${checkId}/split`).set(bearer(cashier)).set("Idempotency-Key", splitAttempt)
    .send({ lines: [{ itemId: guestCheck.body.items[0].id, quantity: "1" }] });
  const split = await splitCheck();
  assert.equal(split.status, 201, JSON.stringify(split.body));
  assert.equal(split.body.original.totalMinor, 3_000);
  assert.equal(split.body.split.totalMinor, 1_500);
  assert.equal((await splitCheck()).body.split.id, split.body.split.id);
  assert.equal((await settle(checkId, 3_000)).status, 409);
  const merged = await request(server).post(`${orders}/${checkId}/merge`).set(bearer(cashier)).set("Idempotency-Key", key())
    .send({ sourceId: split.body.split.id });
  assert.equal(merged.status, 201, JSON.stringify(merged.body));
  assert.equal(merged.body.totalMinor, 4_500);
  assert.equal(merged.body.items.length, 1);
  assert.equal((await prisma.sale.findUniqueOrThrow({ where: { id: split.body.split.id } })).status, "CANCELLED");

  const cashPayment = (id: string, amountMinor: number) => request(server).post(`${salesPath}/${id}/complete`).set(bearer(owner))
    .set("Idempotency-Key", key()).send({ payments: [{ method: "CASH", amountMinor }] });
  const separate = await request(server).post(`${orders}/${checkId}/split`).set(bearer(cashier)).set("Idempotency-Key", key())
    .send({ lines: [{ itemId: merged.body.items[0].id, quantity: "1" }] });
  assert.equal(separate.status, 201);
  assert.equal((await cashPayment(checkId, 3_000)).status, 409);
  const childReceipt = await cashPayment(separate.body.split.id, 1_500);
  assert.equal(childReceipt.status, 201, JSON.stringify(childReceipt.body));
  const originalReceipt = await cashPayment(checkId, 3_000);
  assert.equal(originalReceipt.status, 201, JSON.stringify(originalReceipt.body));
  assert.notEqual(originalReceipt.body.invoiceNumber, childReceipt.body.invoiceNumber);
  const rate = { loyaltyEnabled: true, loyaltyStepMinor: 1_000, loyaltyPointsPerStep: 2, loyaltyExpiryDays: 30 };
  const changeRewards = (token: string, body: object) => request(server).patch(`${restaurant}/loyalty-policy`).set(bearer(token)).send(body);
  assert.equal((await changeRewards(cashier, rate)).status, 403);
  assert.equal((await changeRewards(owner, rate)).status, 200);
  assert.equal((await request(server).post(customerEndpoint).set(bearer(owner)).send({
    name: "Rewards test guest", phone: "0798765432",
  })).status, 201);
  const awardPoints = () => request(server).post(`${salesPath}/${checkId}/loyalty-award`).set(bearer(cashier)).send({ phone: "0798765432" });
  const awarded = await awardPoints();
  assert.equal(awarded.status, 201, JSON.stringify(awarded.body));
  assert.equal(awarded.body.points, 6);
  assert.ok(Date.parse(awarded.body.expiresAt) > Date.now() + 29 * 86_400_000);
  assert.equal((await changeRewards(owner, { ...rate, loyaltyEnabled: false })).status, 200);
  assert.deepEqual((await awardPoints()).body, awarded.body);
  const briefDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const publishBrief = (token: string) => request(server).post(`${restaurant}/management-brief`).set(bearer(token)).send({ date: briefDate });
  assert.equal((await publishBrief(cashier)).status, 403);
  const brief = await publishBrief(owner);
  assert.equal(brief.status, 201, JSON.stringify(brief.body));
  assert.equal((await publishBrief(owner)).body.id, brief.body.id);

  const delivery = await place({ ...orderBody, channel: "Delivery", reference: "Dispatch test", customerPhone: "0712345678", customerName: "Delivery Guest" });
  assert.equal(delivery.status, 201, JSON.stringify(delivery.body));
  const dispatch = (send: boolean) => request(server).patch(`${restaurant}/delivery/${delivery.body.id}`).set(bearer(cashier))
    .send({ address: "Market Street, Nairobi", driverId: ownerUser.id, dispatch: send });
  assert.equal((await dispatch(true)).status, 409);
  const assigned = await dispatch(false);
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  for (const from of ["PLACED", "IN_PROGRESS"]) assert.equal((await advance(delivery.body.id, from)).status, 201);
  assert.equal((await advance(delivery.body.id, "READY")).status, 409);
  assert.equal((await dispatch(true)).status, 200);
  assert.equal((await advance(delivery.body.id, "READY")).status, 201);
  const deliveryQueue = await request(server).get(`${restaurant}/delivery`).set(bearer(cashier));
  assert.equal(deliveryQueue.status, 200);
  assert.ok(deliveryQueue.body.find((record: { id: string }) => record.id === delivery.body.id)?.restaurantDelivery.deliveredAt);
  assert.equal((await cashPayment(delivery.body.id, 3_000)).status, 201);
  const history = await request(server).post(`${restaurant}/delivery/customer-lookup`).set(bearer(owner)).send({ phone: "+254 712 345 678" });
  assert.equal(history.status, 201, JSON.stringify(history.body));
  assert.equal(history.body.orders[0].customerName, "Delivery Guest");
  assert.equal(history.body.orders[0].restaurantDelivery.address, "Market Street, Nairobi");
  const returned = await place({ ...orderBody, channel: "Delivery", reference: "Returned test" });
  assert.equal(returned.status, 201);
  for (const from of ["PLACED", "IN_PROGRESS"]) assert.equal((await advance(returned.body.id, from)).status, 201);
  assert.equal((await request(server).patch(`${restaurant}/delivery/${returned.body.id}`).set(bearer(cashier))
    .send({ address: "Market Street, Nairobi", driverId: ownerUser.id, dispatch: true })).status, 200);
  const cancelDelivery = (body: object) => request(server).post(`${salesPath}/${returned.body.id}/cancel`).set(bearer(owner)).send(body);
  assert.equal((await cancelDelivery({})).status, 409);
  const closed = await cancelDelivery({ deliveryReturned: true, reason: "Customer unavailable" });
  assert.equal(closed.status, 201, JSON.stringify(closed.body));
  assert.equal(closed.body.status, "CANCELLED");
  const stockOrder = await place({ ...orderBody, reference: "Pickup", items: [{ productId: stockId, quantity: "99999" }] });
  assert.equal(stockOrder.status, 409);
  const reservationProduct = await product("Reserved pastries", 800);
  assert.equal((await request(server).post(`/api/v1/organizations/${org.id}/inventory/opening-stock`)
    .set(bearer(owner)).set("Idempotency-Key", key()).send({ branchId: org.branchId, locationId: org.locationId, productId: reservationProduct, quantity: "3" })).status, 201);
  const reserve = await place({ ...orderBody, reference: "Pickup", items: [{ productId: reservationProduct, quantity: "2" }] });
  assert.equal(reserve.status, 201);
  const counterSale = () => request(server).post(`${salesPath}/checkout`).set(bearer(cashier)).set("Idempotency-Key", key()).send({
    branchId: org.branchId, items: [{ productId: reservationProduct, quantity: "2" }], payments: [{ method: "CASH", amountMinor: 1_600 }],
  });
  assert.equal((await counterSale()).status, 409);
  assert.equal((await request(server).post(`${salesPath}/${reserve.body.id}/cancel`).set(bearer(owner))).status, 201);
  assert.equal((await counterSale()).status, 201);
  const ingredientId = await product("Test kitchen flour", 75);
  const menuId = await product("Test kitchen chapati", 700, "NON_STOCK_ITEM");
  assert.equal((await request(server).post(`/api/v1/organizations/${org.id}/inventory/opening-stock`)
    .set(bearer(owner)).set("Idempotency-Key", key()).send({
      branchId: org.branchId, locationId: org.locationId, productId: ingredientId, quantity: "10",
    })).status, 201);
  const saveRecipe = (quantity: string, token = owner) => request(server).patch(`${restaurant}/recipes/${menuId}`)
    .set(bearer(token)).send({ ingredients: [{ productId: ingredientId, quantity }] });
  assert.equal((await saveRecipe("0.5", cashier)).status, 403);
  assert.equal((await saveRecipe("0")).status, 400);
  assert.equal((await saveRecipe("0.5")).status, 200);
  const recipeOrder = await place({ ...orderBody, reference: "Chapati", items: [{ productId: menuId, quantity: "2" }] });
  assert.equal(recipeOrder.status, 201, JSON.stringify(recipeOrder.body));
  assert.equal((await saveRecipe("0.75")).status, 200);
  const started = await advance(recipeOrder.body.id, "PLACED");
  assert.equal(started.status, 201, JSON.stringify(started.body));
  assert.equal((await advance(recipeOrder.body.id, "PLACED")).status, 409);
  const kitchenMovements = await prisma.stockMovement.findMany({
    where: { productId: ingredientId, movementType: "KITCHEN_CONSUMPTION", referenceId: recipeOrder.body.id },
  });
  assert.equal(kitchenMovements.length, 1);
  assert.equal(kitchenMovements[0]!.quantity.toString(), "-1");
  for (const from of ["IN_PROGRESS", "READY"]) assert.equal((await advance(recipeOrder.body.id, from)).status, 201);
  assert.equal((await cashPayment(recipeOrder.body.id, 1_400)).status, 201);
  const wasteKey = key();
  const waste = () => request(server).post(`${restaurant}/kitchen-waste`).set(bearer(owner)).set("Idempotency-Key", wasteKey)
    .send({ locationId: org.locationId, productId: ingredientId, quantity: "0.5", reason: "Spill at prep station" });
  const postedWaste = await waste();
  assert.equal(postedWaste.status, 201, JSON.stringify(postedWaste.body));
  assert.equal((await waste()).body.id, postedWaste.body.id);
  const ingredientBalance = await prisma.inventoryBalance.findFirstOrThrow({ where: { productId: ingredientId, locationId: org.locationId } });
  assert.equal(ingredientBalance.quantity.toString(), "8.5");
  const fleet = `/api/v1/organizations/${org.id}/fleet`;
  const vehicleInput = {plate:"KDA 001A",model:"Toyota Hiace",branchId:org.branchId,km:100,
    status:"ACTIVE",ownership:"OWNED",fuel:"DIESEL",driver:"Jane",budgetMinor:10000};
  const registerCar = (token:string, branchId:string) => request(server).post(fleet).set(bearer(token)).send({...vehicleInput,branchId});
  assert.equal((await registerCar(cashier,org.branchId)).status,403);
  assert.equal((await registerCar(owner,foreign.branchId)).status,404);
  const car=await registerCar(owner,org.branchId);
  assert.equal(car.status,201,JSON.stringify(car.body));
  const date=new Date().toISOString().slice(0,10);
  const fuel={date,kind:"FUEL",quantityMilli:10000,amountMinor:10000,km:120,fullTank:true,paymentMethod:"MPESA",reference:"INV001"};
  const postLog=(payload:object,attempt=key(),path=fleet,token=owner)=>request(server).post(`${path}/${car.body.id}/entries`).set(bearer(token)).set("Idempotency-Key",attempt).send(payload);
  assert.equal((await postLog(fuel,key(),`/api/v1/organizations/${foreign.id}/fleet`,foreignOwner)).status,404);
  const attemptFuel=key();
  const results=await Promise.all([postLog(fuel,attemptFuel),postLog(fuel,attemptFuel)]);
  assert.equal(results[0].status,201,JSON.stringify(results[0].body));
  assert.equal(results[1].body.id,results[0].body.id);
  assert.equal((await postLog(fuel)).status,409);
  assert.equal(await prisma.expense.count({where:{organizationId:org.id,reference:"INV001"}}),1);
  assert.equal((await postLog({...fuel,km:30,reference:"INV002"})).status,400);
  assert.equal((await postLog({...fuel,km:220,reference:"INV002"})).status,201);
  assert.equal((await postLog({date,kind:"SERVICE",amountMinor:3000,km:230,serviceKm:5000,reference:"GARAGE1",paymentMethod:"CASH"})).status,201);
  const dashboard=await request(server).get(fleet).query({month:date.slice(0,7)}).set(bearer(owner));
  const van=dashboard.body.vehicles[0];
  assert.equal(van.spend,23000);
  assert.equal(van.distance,130);
  assert.equal(van.kmPerLitre,10);
  assert.equal(van.serviceKm,5000);
  assert.ok(van.alerts.includes("Monthly budget reached"));
  const {branchId:unusedBranch,km:unusedKm,...vanProfile}=vehicleInput;
  assert.equal(unusedBranch,org.branchId);
  assert.equal(unusedKm,100);
  const ground=(revision:number)=>request(server).patch(`${fleet}/${van.id}`).set(bearer(owner)).send({...vanProfile,status:"GROUNDED",revision});
  assert.equal((await ground(0)).status,409);
  assert.equal((await ground(van.revision)).status,200);
  assert.equal((await postLog({date,kind:"TRIP",km:300,notes:"Delivery"})).status,400);
  console.log("Fleet register, permissions, payment replay, mileage, service, budget and grounding passed.");
  console.log("POS order checks passed for scoped queues, tracked handover, held prices, stock and duplicate payment prevention.");

  console.log(
    "Phase 4 e2e passed: procurement, receiving, supplier payments, expenses, credit, repayments, concurrency, idempotency, tenancy, and regressions.",
  );
} finally {
  for (const organizationId of organizations.reverse())
    await prisma.organization
      .delete({ where: { id: organizationId } })
      .catch(() => undefined);
  await app.close();
}
