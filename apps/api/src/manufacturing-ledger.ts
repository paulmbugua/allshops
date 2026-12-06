import { ConflictException } from "@nestjs/common";
import { Prisma } from "@allshops/database";

type Tx = Prisma.TransactionClient;
type Movement = Prisma.StockMovementGetPayload<object>;
const blocked = (message: string) =>
  new ConflictException({ code: "LOT_CONTROL", message });

export async function releasedLotQuantities(
  tx: Tx,
  organizationId: string,
  locationId: string,
  productIds: string[],
) {
  const result = new Map<string, Prisma.Decimal>();
  if (!productIds.length) return result;
  const stocks = await tx.manufacturingLotStock.findMany({
    where: {
      locationId,
      quantity: { gt: 0 },
      lot: {
        organizationId,
        productId: { in: productIds },
        status: "RELEASED",
        OR: [{ expiry: null }, { expiry: { gt: new Date() } }],
      },
    },
    select: { quantity: true, lot: { select: { productId: true } } },
  });
  for (const {
    quantity,
    lot: { productId },
  } of stocks) {
    result.set(
      productId,
      (result.get(productId) ?? new Prisma.Decimal(0)).add(quantity),
    );
  }
  return result;
}

export async function allocateManufacturingStock(
  tx: Tx,
  movement: Movement,
  stage: string,
  requestedLotId?: string,
) {
  const {
    organizationId,
    locationId,
    branchId,
    productId,
    referenceId,
    movementType,
  } = movement;
  if (movement.variantId)
    throw blocked("Use a separate stock SKU for each controlled pack size.");
  const load = async (lotId: string, quantity: Prisma.Decimal) => {
    await tx.manufacturingLotStock.upsert({
      where: { lotId_locationId: { lotId, locationId } },
      update: { quantity: { increment: quantity } },
      create: { lotId, locationId, branchId, quantity },
    });
    await tx.manufacturingAllocation.create({
      data: { lotId, movementId: movement.id, quantity },
    });
  };
  if (movement.quantity.isPositive()) {
    if (movementType === "TRANSFER_IN") {
      const allocations = await tx.manufacturingAllocation.findMany({
        where: {
          movement: {
            organizationId,
            productId,
            movementType: "TRANSFER_OUT",
            referenceId,
            referenceType: "StockTransfer",
          },
        },
      });
      if (
        !allocations
          .reduce((sum, row) => sum.sub(row.quantity), new Prisma.Decimal(0))
          .equals(movement.quantity)
      ) {
        throw blocked("The transfer is missing its original lot allocations.");
      }
      for (const row of allocations) await load(row.lotId, row.quantity.neg());
      return;
    }
    if (movementType === "PRODUCTION_OUTPUT" && requestedLotId) {
      const lot = await tx.manufacturingLot.findFirst({
        where: {
          id: requestedLotId,
          organizationId,
          productId,
          batchId: referenceId,
          status: "RELEASED",
        },
      });
      if (!lot)
        throw blocked(
          "Quality must release this batch before stock can be posted.",
        );
      await load(lot.id, movement.quantity);
      return;
    }
    if (stage !== "INPUT" || movement.referenceType === "SALE_REFUND") {
      throw blocked(
        "Use manufacturing quality release for this SKU. For a refund, leave Restock off and quarantine the physical goods.",
      );
    }
    const lot = await tx.manufacturingLot.create({
      data: {
        organizationId,
        productId,
        code: `IN-${movement.id.toUpperCase()}`,
        sourceReceiptId: movement.id,
        unitCostMinor: movement.unitCostMinor ?? 0,
      },
    });
    await load(lot.id, movement.quantity);
    return;
  }
  if (movementType === "SALE" && stage !== "FINISHED") {
    throw blocked(
      "Raw material and bulk work in progress are unavailable for POS sale.",
    );
  }
  if (movementType === "ADJUSTMENT_OUT") {
    throw blocked(
      "Record controlled stock disposal against the specific lot in Manufacturing.",
    );
  }
  const writeOff = movementType === "PRODUCTION_WRITE_OFF";
  const rows = await tx.manufacturingLotStock.findMany({
    where: {
      locationId,
      quantity: { gt: 0 },
      ...(requestedLotId && { lotId: requestedLotId }),
      lot: {
        organizationId,
        productId,
        ...(!writeOff && {
          status: "RELEASED",
          OR: [{ expiry: null }, { expiry: { gt: new Date() } }],
        }),
      },
    },
    include: { lot: true },
    orderBy: [
      { lot: { expiry: { sort: "asc", nulls: "last" } } },
      { lot: { createdAt: "asc" } },
      { lotId: "asc" },
    ],
  });
  let left = movement.quantity.abs();
  let allocatedCost = new Prisma.Decimal(0);
  for (const row of rows) {
    if (!writeOff && stage === "INPUT" && !row.lot.supplierLot) {
      throw blocked(
        "Record the supplier lot or opening-stock reference before issuing or transferring this material.",
      );
    }
    const used = Prisma.Decimal.min(left, row.quantity);
    const changed = await tx.manufacturingLotStock.updateMany({
      where: { lotId: row.lotId, locationId, quantity: { gte: used } },
      data: { quantity: { decrement: used } },
    });
    if (changed.count !== 1)
      throw blocked("Lot quantity changed. Reload and retry.");
    await tx.manufacturingAllocation.create({
      data: { movementId: movement.id, lotId: row.lotId, quantity: used.neg() },
    });
    allocatedCost = allocatedCost.add(used.mul(row.lot.unitCostMinor));
    left = left.sub(used);
    if (left.isZero()) break;
  }
  if (!left.isZero())
    throw blocked(
      "Insufficient released lot stock. Held, expired and recalled lots cannot be used.",
    );
  return allocatedCost
    .div(movement.quantity.abs())
    .toDecimalPlaces(0)
    .toNumber();
}
