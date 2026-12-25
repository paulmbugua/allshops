import { createHash, randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma, prisma } from "@allshops/database";
import { businessProfiles, orderStages } from "@allshops/contracts";
import { z } from "zod";
import type {
  AppointmentCheckoutInput,
  CheckoutInput,
  CompleteHeldSaleInput,
  DiscountInput,
  HoldSaleInput,
  PaymentInput,
  PlacePosOrderInput,
  RefundInput,
  PosBarcodeLookupInput,
  PosProductListInput,
  SaleItemInput,
  SalesListInput,
} from "@allshops/contracts";
import { InventoryService } from "./inventory.service.js";
import { releasedLotQuantities } from "./manufacturing-ledger.js";
import { EntitlementService } from "./entitlement.service.js";
import { darajaConfig, darajaStk, darajaToken } from "./daraja.js";
import type { TenantContext } from "./security.types.js";
import { publishedAt, requirePublishedProducts } from "./menu-publication.js";

type Transaction = Prisma.TransactionClient;
type MpesaCheckoutInput = Omit<CheckoutInput, "payments">;
type MpesaSnapshot = {
  input: MpesaCheckoutInput;
  prices: Array<{ key: string; unitPriceMinor: number }>;
  host: string;
  shortcode: string;
  payer?: { maskedPhone: string; enrolledName: string | null };
};
const activeMpesaStatuses = ["SENDING", "PENDING", "REVIEW"];
const mpesaSummary = { id: true, amountMinor: true, status: true } as const;
const recipeSnapshot = z.array(z.object({ productId: z.string().uuid(), quantity: z.string() }));
type RecipeSnapshot = z.infer<typeof recipeSnapshot>;
type ResolvedLine = {
  id: string;
  productId: string;
  variantId: string | null;
  productType: "STOCK_ITEM" | "NON_STOCK_ITEM" | "SERVICE";
  staffProfileId: string | null;
  productNameSnapshot: string;
  variantNameSnapshot: string | null;
  skuSnapshot: string | null;
  barcodeSnapshot: string | null;
  quantity: Prisma.Decimal;
  unitPriceMinor: number;
  unitCostMinor: number;
  grossMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  tracked: boolean;
  allowNegativeStock: boolean;
  lotControlled: boolean;
  etimsItemCode: string | null;
  etimsItemClassCode: string | null;
  etimsTaxTypeCode: string | null;
  etimsTaxRateBps: number;
  etimsPackageUnitCode: string | null;
  etimsQuantityUnitCode: string | null;
};
type FinalizeOptions = {
  failAfterSale?: boolean;
  appointmentId?: string;
  priceOverrides?: Map<string, number>;
  allowNegativeStockOverride?: boolean;
  queuedOrderTotalMinor?: number;
  queuedRestaurantOrder?: Prisma.SaleGetPayload<{ include: { items: true } }>;
  offline?: {
    transactionUuid: string;
    localReference: string;
    clientCreatedAt: Date;
    syncedAt: Date;
  };
};
export type SaleTotals = {
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  discountType: "FIXED" | "PERCENTAGE" | null;
  discountValue: number | null;
};
type NormalizedPayment = PaymentInput & {
  appliedMinor: number;
  tenderedMinor: number | null;
};
type FiscalContext = {
  integrationId: string;
  environment: "SANDBOX" | "PRODUCTION";
  kraPin: string;
  traderSystemName: string;
  kraBranchId: string;
};

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const jsonValue = <T>(value: T): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const moneyProduct = (minor: number, quantity: Prisma.Decimal) =>
  Number(new Prisma.Decimal(minor).mul(quantity).toFixed(0));
const major = (minor: number) => Number((minor / 100).toFixed(2));
const etimsDate = (value: Date, includeTime = true) => {
  const iso = value.toISOString().replace(/[-:T.Z]/g, "");
  return includeTime ? iso.slice(0, 14) : iso.slice(0, 8);
};
const hasPermission = (tenant: TenantContext, permission: string) =>
  tenant.permissions.includes(permission);
const inventoryKey = (productId: string, variantId: string | null) => `${productId}:${variantId ?? "BASE"}`;

export function calculateSaleTotals(
  lines: Array<{ grossMinor: number }>,
  discount: DiscountInput | null,
): SaleTotals {
  const subtotalMinor = lines.reduce((sum, line) => sum + line.grossMinor, 0);
  if (subtotalMinor > 2_147_483_647)
    throw new BadRequestException({
      code: "SALE_TOTAL_TOO_LARGE",
      message: "Sale total is too large.",
    });
  let discountMinor = 0;
  if (discount?.type === "FIXED") discountMinor = discount.valueMinor;
  if (discount?.type === "PERCENTAGE") {
    discountMinor = Number(
      new Prisma.Decimal(subtotalMinor)
        .mul(discount.basisPoints)
        .div(10_000)
        .toFixed(0),
    );
  }
  if (discountMinor > subtotalMinor)
    throw new BadRequestException({
      code: "INVALID_DISCOUNT",
      message: "Discount cannot exceed subtotal.",
    });
  return {
    subtotalMinor,
    discountMinor,
    taxMinor: 0,
    totalMinor: subtotalMinor - discountMinor,
    discountType: discount?.type ?? null,
    discountValue:
      discount?.type === "FIXED"
        ? discount.valueMinor
        : (discount?.basisPoints ?? null),
  };
}

export function calculateInclusiveTaxMinor(
  totalMinor: number,
  rateBasisPoints: number,
) {
  if (totalMinor < 0 || rateBasisPoints < 0 || rateBasisPoints > 10_000)
    throw new BadRequestException({
      code: "INVALID_TAX_CALCULATION",
      message: "Tax inputs are outside the supported range.",
    });
  if (rateBasisPoints === 0) return 0;
  return Number(
    new Prisma.Decimal(totalMinor)
      .mul(rateBasisPoints)
      .div(10_000 + rateBasisPoints)
      .toFixed(0),
  );
}

@Injectable()
export class SalesService {
  constructor(
    private readonly inventory: InventoryService,
    private readonly entitlements: EntitlementService,
  ) {}

  posBranches(tenant: TenantContext) {
    return prisma.branch.findMany({
      where: {
        organizationId: tenant.organizationId,
        isActive: true,
        ...(tenant.branchId ? { id: tenant.branchId } : {}),
      },
      select: { id: true, name: true, code: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  }

  async posProducts(tenant: TenantContext, input: PosProductListInput) {
    return this.posProductsQuery(tenant, input);
  }

  async posProductByBarcode(
    tenant: TenantContext,
    input: PosBarcodeLookupInput,
  ) {
    this.assertBranchScope(tenant, input.branchId);
    const [product, variant] = await Promise.all([
      prisma.product.findFirst({
        where: {
          organizationId: tenant.organizationId,
          barcode: input.barcode,
          isActive: true,
        },
        select: { id: true },
      }),
      prisma.productVariant.findFirst({
        where: {
          organizationId: tenant.organizationId,
          barcode: input.barcode,
          isActive: true,
          product: { isActive: true },
        },
        select: { id: true, productId: true },
      }),
    ]);
    const productId = product?.id ?? variant?.productId;
    if (!productId) return null;
    const result = await this.posProductsQuery(
      tenant,
      { branchId: input.branchId, page: 1, pageSize: 1 },
      productId,
    );
    const variantId = variant?.id ?? null;
    return (
      result.items.find(
        (row) =>
          row["variantId"] === variantId && row["barcode"] === input.barcode,
      ) ?? null
    );
  }

  private async posProductsQuery(
    tenant: TenantContext,
    input: PosProductListInput,
    exactProductId?: string,
  ) {
    this.assertBranchScope(tenant, input.branchId);
    const location = await this.activeBranchLocation(
      prisma,
      tenant.organizationId,
      input.branchId,
    );
    const where: Prisma.ProductWhereInput = {
      organizationId: tenant.organizationId,
      isActive: true,
      AND: [publishedAt(input.branchId), { NOT: { manufacturingSpec: { is: { stage: { in: ["INPUT", "BULK"] } } } } }],
      ...(exactProductId
        ? { id: exactProductId }
        : input.search
          ? {
              OR: [
                { name: { contains: input.search, mode: "insensitive" } },
                { arabicName: { contains: input.search, mode: "insensitive" } },
                { category: { name: { contains: input.search, mode: "insensitive" } } },
                { brand: { name: { contains: input.search, mode: "insensitive" } } },
                { sku: { contains: input.search, mode: "insensitive" } },
                { barcode: { contains: input.search, mode: "insensitive" } },
                {
                  variants: {
                    some: {
                      isActive: true,
                      OR: [
                        {
                          name: { contains: input.search, mode: "insensitive" },
                        },
                        {
                          sku: { contains: input.search, mode: "insensitive" },
                        },
                        {
                          barcode: {
                            contains: input.search,
                            mode: "insensitive",
                          },
                        },
                      ],
                    },
                  },
                },
              ],
            }
          : {}),
    };
    const [products, total] = await prisma.$transaction([
      prisma.product.findMany({
        where,
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
        orderBy: { name: "asc" },
        include: {
          unit: { select: { symbol: true } },
          category: { select: { name: true } },
          brand: { select: { name: true } },
          variants: { where: { isActive: true }, orderBy: { name: "asc" } },
          inventoryBalances: { where: { locationId: location.id } },
          manufacturingSpec: { select: { stage: true } },
          staffServices: {
            where: {
              isActive: true,
              staffProfile: {
                isActive: true,
                isBookable: true,
                branches: {
                  some: { branchId: input.branchId, isActive: true },
                },
              },
            },
            include: {
              staffProfile: { select: { id: true, displayName: true } },
            },
          },
        },
      }),
      prisma.product.count({ where }),
    ]);
    const mayReadCost = hasPermission(tenant, "product.cost.read");
    const reservations = await this.orderReservations(prisma, tenant.organizationId, location.id, products.filter((product) => product.trackInventory).map((product) => product.id));
    const manufactured = products.filter((product) => product.manufacturingSpec).map((product) => product.id);
    const released = await releasedLotQuantities(prisma, tenant.organizationId, location.id, manufactured);
    const items = products.flatMap((product) => {
      const availableQuantity = (variantId: string | null) => product.trackInventory
        ? ((product.manufacturingSpec ? released.get(product.id) : product.inventoryBalances.find((balance) => balance.variantId === variantId)?.quantity) ?? new Prisma.Decimal(0))
          .minus(reservations.get(inventoryKey(product.id, variantId)) ?? 0).toString()
        : null;
      const rows: Array<Record<string, unknown>> = [
        {
          productId: product.id,
          variantId: null,
          name: product.name,
          categoryName: product.category?.name ?? null,
          brandName: product.brand?.name ?? null,
          variantName: null,
          sku: product.sku,
          barcode: product.barcode,
          imageUrl: product.imageUrl,
          type: product.type,
          priceMinor: product.priceMinor,
          ...(mayReadCost ? { costMinor: product.costMinor } : {}),
          trackInventory: product.trackInventory,
          allowNegativeStock: product.allowNegativeStock,
          lotControlled: Boolean(product.manufacturingSpec),
          availableQuantity: availableQuantity(null),
          unitSymbol: product.unit.symbol,
          availableStaff: product.staffServices.map((row) => ({
            id: row.staffProfile.id,
            displayName: row.staffProfile.displayName,
            priceMinor: row.customPriceMinor ?? product.priceMinor,
          })),
        },
      ];
      for (const variant of product.variants)
        rows.push({
          productId: product.id,
          variantId: variant.id,
          name: product.name,
          categoryName: product.category?.name ?? null,
          brandName: product.brand?.name ?? null,
          variantName: variant.name,
          sku: variant.sku ?? product.sku,
          barcode: variant.barcode ?? product.barcode,
          imageUrl: product.imageUrl,
          type: product.type,
          priceMinor: variant.priceMinor ?? product.priceMinor,
          ...(mayReadCost
            ? { costMinor: variant.costMinor ?? product.costMinor }
            : {}),
          trackInventory: product.trackInventory,
          allowNegativeStock: product.allowNegativeStock,
          availableQuantity: availableQuantity(variant.id),
          unitSymbol: product.unit.symbol,
          availableStaff: product.staffServices.map((row) => ({
            id: row.staffProfile.id,
            displayName: row.staffProfile.displayName,
            priceMinor:
              row.customPriceMinor ?? variant.priceMinor ?? product.priceMinor,
          })),
        });
      return rows;
    });
    return {
      items,
      page: input.page,
      pageSize: input.pageSize,
      total,
      locationId: location.id,
    };
  }

  checkout(
    tenant: TenantContext,
    userId: string,
    input: CheckoutInput,
    key: string,
    options?: FinalizeOptions,
  ) {
    this.assertDiscount(tenant, input.discount);
    return this.idempotent(
      tenant.organizationId,
      "sales.checkout",
      key,
      input,
      (tx) => this.finalize(tx, tenant, userId, input, undefined, options),
    );
  }

  quoteCardPayment(
    tenant: TenantContext,
    input: Omit<CheckoutInput, "payments">,
    options?: FinalizeOptions & { heldSaleId?: string },
  ) {
    this.assertDiscount(tenant, input.discount);
    return prisma.$transaction(async (tx) => {
      this.assertBranchScope(tenant, input.branchId);
      await requirePublishedProducts(tx, tenant.organizationId, input.branchId, input.items.map((item) => item.productId));
      const location = await this.activeBranchLocation(
        tx,
        tenant.organizationId,
        input.branchId,
      );
      await this.assertDevice(
        tx,
        tenant.organizationId,
        input.branchId,
        input.deviceId,
      );
      const lines = await this.resolveLines(
        tx,
        tenant.organizationId,
        input.items,
        options?.priceOverrides,
      );
      await this.assertOrderStock(
        tx, tenant.organizationId, location.id, lines.filter((line) => line.lotControlled), false, options?.heldSaleId,
      );
      await this.assertFiscalReadiness(
        tx,
        tenant.organizationId,
        input.branchId,
        lines,
      );
      await this.validateStaffAssignments(
        tx,
        tenant.organizationId,
        input.branchId,
        lines,
      );
      if (input.customerId) {
        const customer = await tx.customer.count({
          where: {
            id: input.customerId,
            organizationId: tenant.organizationId,
            isActive: true,
          },
        });
        if (!customer)
          throw new NotFoundException({
            code: "CUSTOMER_NOT_FOUND",
            message: "Active customer not found.",
          });
      }
      return {
        totals: this.calculate(lines, input.discount ?? null),
        priceSnapshots: lines.map((line) => ({
          key: `${line.productId}:${line.variantId ?? "BASE"}:${line.staffProfileId ?? "NONE"}`,
          unitPriceMinor: line.unitPriceMinor,
        })),
      };
    });
  }

  async quoteAppointmentCardPayment(
    tenant: TenantContext,
    appointmentId: string,
    input: Omit<AppointmentCheckoutInput, "payments">,
  ) {
    const appointment = await prisma.appointment.findFirst({
      where: { id: appointmentId, organizationId: tenant.organizationId },
      include: { services: { orderBy: { sequence: "asc" } } },
    });
    if (!appointment)
      throw new NotFoundException({
        code: "APPOINTMENT_NOT_FOUND",
        message: "Appointment not found.",
      });
    this.assertBranchScope(tenant, appointment.branchId);
    if (appointment.status !== "COMPLETED" || appointment.saleId)
      throw new ConflictException({
        code: "APPOINTMENT_NOT_READY_FOR_CHECKOUT",
        message: "Only an unchecked completed appointment can be paid.",
      });
    const checkout: Omit<CheckoutInput, "payments"> = {
      branchId: appointment.branchId,
      customerId: appointment.customerId,
      customerName: appointment.customerNameSnapshot,
      customerPhone: appointment.customerPhoneSnapshot,
      notes: appointment.notes,
      deviceId: input.deviceId,
      discount: input.discount,
      items: [
        ...appointment.services.map((service) => ({
          productId: service.serviceProductId,
          staffProfileId: service.staffProfileId,
          quantity: "1",
        })),
        ...input.additionalItems,
      ],
    };
    const prices = new Map(
      appointment.services.map((service) => [
        `${service.serviceProductId}:${service.staffProfileId}`,
        service.priceMinorSnapshot,
      ]),
    );
    return {
      ...(await this.quoteCardPayment(tenant, checkout, {
        priceOverrides: prices,
      })),
      branchId: appointment.branchId,
    };
  }

  async quoteHeldCardPayment(
    tenant: TenantContext,
    saleId: string,
    input: Omit<CompleteHeldSaleInput, "payments">,
  ) {
    const held = await prisma.sale.findFirst({
      where: { id: saleId, organizationId: tenant.organizationId },
      include: { items: true },
    });
    if (!held)
      throw new NotFoundException({
        code: "SALE_NOT_FOUND",
        message: "Sale not found.",
      });
    this.assertBranchScope(tenant, held.branchId);
    if (!["HELD", "DRAFT"].includes(held.status))
      throw new ConflictException({
        code: "INVALID_SALE_TRANSITION",
        message: "Only a draft or held sale can be paid.",
      });
    const checkout: Omit<CheckoutInput, "payments"> = {
      branchId: held.branchId,
      items: held.items.map((item) => ({
        productId: item.productId,
        variantId: item.variantId,
        staffProfileId: item.staffProfileId,
        quantity: item.quantity.toString(),
      })),
      discount: input.discount,
      customerId: held.customerId,
      customerName: held.customerName,
      customerPhone: held.customerPhone,
      notes: held.notes,
      deviceId: held.deviceId,
    };
    return {
      ...(await this.quoteCardPayment(tenant, checkout, { heldSaleId: held.id })),
      branchId: held.branchId,
    };
  }

  checkoutOffline(
    tenant: TenantContext,
    userId: string,
    input: CheckoutInput,
    transactionUuid: string,
    options: NonNullable<FinalizeOptions>,
  ) {
    this.assertDiscount(tenant, input.discount);
    return this.idempotent(
      tenant.organizationId,
      "offline.sales.sync",
      transactionUuid,
      input,
      (tx) => this.finalize(tx, tenant, userId, input, undefined, options),
    );
  }

  checkoutAppointment(
    tenant: TenantContext,
    userId: string,
    appointmentId: string,
    input: AppointmentCheckoutInput,
    key: string,
    options?: FinalizeOptions,
  ) {
    this.assertDiscount(tenant, input.discount);
    return this.idempotent(
      tenant.organizationId,
      `appointments.checkout:${appointmentId}`,
      key,
      input,
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appointment-checkout:${appointmentId}`}))`;
        const appointment = await tx.appointment.findFirst({
          where: { id: appointmentId, organizationId: tenant.organizationId },
          include: { services: { orderBy: { sequence: "asc" } } },
        });
        if (!appointment)
          throw new NotFoundException({
            code: "APPOINTMENT_NOT_FOUND",
            message: "Appointment not found.",
          });
        this.assertBranchScope(tenant, appointment.branchId);
        if (appointment.status !== "COMPLETED")
          throw new ConflictException({
            code: "APPOINTMENT_NOT_COMPLETED",
            message: "Only a completed appointment can be checked out.",
          });
        if (appointment.saleId)
          throw new ConflictException({
            code: "APPOINTMENT_ALREADY_CHECKED_OUT",
            message: "This appointment has already been checked out.",
          });
        const checkout: CheckoutInput = {
          branchId: appointment.branchId,
          customerId: appointment.customerId,
          customerName: appointment.customerNameSnapshot,
          customerPhone: appointment.customerPhoneSnapshot,
          notes: appointment.notes,
          deviceId: input.deviceId,
          discount: input.discount,
          payments: input.payments,
          items: [
            ...appointment.services.map((service) => ({
              productId: service.serviceProductId,
              staffProfileId: service.staffProfileId,
              quantity: "1",
            })),
            ...input.additionalItems,
          ],
        };
        const prices = new Map(options?.priceOverrides);
        for (const service of appointment.services)
          prices.set(
            `${service.serviceProductId}:${service.staffProfileId}`,
            service.priceMinorSnapshot,
          );
        const result = await this.finalize(
          tx,
          tenant,
          userId,
          checkout,
          undefined,
          {
            appointmentId: appointment.id,
            priceOverrides: prices,
          },
        );
        await tx.appointment.update({
          where: { id: appointment.id },
          data: { saleId: result.id },
        });
        await tx.auditLog.create({
          data: {
            organizationId: tenant.organizationId,
            userId,
            action: "APPOINTMENT_CHECKED_OUT",
            entityType: "Appointment",
            entityId: appointment.id,
            afterJson: {
              saleId: result.id,
              invoiceNumber: result.invoiceNumber,
            },
          },
        });
        return result;
      },
    );
  }

  createHeld(tenant: TenantContext, userId: string, input: HoldSaleInput) {
    return this.serializable((tx) => this.saveHeld(tx, tenant, userId, input));
  }

  placeOrder(tenant: TenantContext, userId: string, input: PlacePosOrderInput, key: string) {
    this.assertBranchScope(tenant, input.branchId);
    this.assertDiscount(tenant, input.discount);
    return this.idempotent(tenant.organizationId, "pos.orders.place", key, input, async (tx) => {
      const { businessType } = await tx.organization.findUniqueOrThrow({
        where: { id: tenant.organizationId }, select: { businessType: true },
      });
      if (!businessProfiles[businessType]?.workflow?.channels.includes(input.channel)) {
        throw new BadRequestException("Choose an order type available for this business category.");
      }
      let tableName: string | undefined;
      if (input.restaurantTableId) {
        if (businessType !== "RESTAURANT_CAFE" || input.channel !== "Dine-in") {
          throw new BadRequestException("Tables are available for restaurant dine-in orders.");
        }
        const table = await tx.restaurantTable.findFirst({
          where: { id: input.restaurantTableId, organizationId: tenant.organizationId, branchId: input.branchId },
        });
        if (!table) throw new NotFoundException("Table not found at this outlet.");
        const claimed = await tx.restaurantTable.updateMany({
          where: { id: table.id, status: { in: ["VACANT", "RESERVED", "OCCUPIED"] }, sales: { none: { status: "HELD" } } },
          data: { status: "OCCUPIED" },
        });
        if (!claimed.count) throw new ConflictException("This table is unavailable or already has an open bill.");
        tableName = `${table.area} · ${table.name}`;
      }
      return this.saveHeld(tx, tenant, userId, input, {
        category: businessType, channel: input.channel, reference: tableName ?? input.reference,
        discount: input.discount, restaurantTableId: input.restaurantTableId,
      });
    });
  }

  async posConfiguration(tenant: TenantContext) {
    const { businessType } = await prisma.organization.findUniqueOrThrow({
      where: { id: tenant.organizationId }, select: { businessType: true },
    });
    return { businessType, profiles: businessProfiles };
  }

  splitRestaurantBill(
    tenant: TenantContext, userId: string, saleId: string,
    lines: { itemId: string; quantity: string }[], key: string,
  ) {
    return this.idempotent(tenant.organizationId, `restaurant.split:${saleId}`, key, lines, async (tx) => {
      const sale = await this.editableRestaurantBill(tx, tenant, saleId);
      if (sale.splitFromSaleId) throw new ConflictException("Use the original table bill to create another split.");
      const quantities = new Map(lines.map((line) => [line.itemId, new Prisma.Decimal(line.quantity)]));
      if (quantities.size !== lines.length || lines.some((line) => !sale.items.some((item) => item.id === line.itemId))) {
        throw new BadRequestException("Select distinct items from this bill.");
      }
      const retained: Prisma.SaleItemUncheckedCreateWithoutSaleInput[] = [];
      const separated: Prisma.SaleItemUncheckedCreateWithoutSaleInput[] = [];
      for (const item of sale.items) {
        const snapshot = this.restaurantSnapshot(item);
        const quantity = quantities.get(item.id);
        if (!quantity) {
          retained.push(snapshot);
          continue;
        }
        if (quantity.lte(0) || quantity.gt(item.quantity)) throw new BadRequestException("The split quantity must be within the item quantity.");
        const left = item.quantity.minus(quantity);
        const portion = left.isZero() ? snapshot : this.restaurantLinePortion(snapshot, quantity);
        separated.push(portion);
        if (!left.isZero()) {
          const remainder = this.restaurantLinePortion(snapshot, left);
          if (remainder.totalMinor + portion.totalMinor !== item.totalMinor || remainder.taxMinor + (portion.taxMinor ?? 0) !== item.taxMinor) {
            throw new ConflictException("This quantity would change the bill through rounding. Move the whole line.");
          }
          retained.push(remainder);
        }
      }
      if (!retained.length) throw new BadRequestException("Keep at least one line on the original bill.");
      const sourceTotals = this.restaurantBillTotals(retained);
      const root = await tx.sale.update({
        where: { id: saleId }, data: { ...sourceTotals, orderUpdatedAt: new Date(), items: { deleteMany: {}, create: retained } },
      });
      const part = await tx.sale.create({ data: {
        organizationId: tenant.organizationId, branchId: sale.branchId, locationId: sale.locationId,
        createdBy: userId, status: "HELD", orderCategory: "RESTAURANT_CAFE", orderChannel: sale.orderChannel,
        orderStage: "FULFILLED", orderUpdatedAt: new Date(), splitFromSaleId: sale.id,
        orderReference: `${sale.orderReference ?? "Guest"} · Split`, currency: sale.currency, customerId: sale.customerId,
        customerName: sale.customerName, customerPhone: sale.customerPhone, deviceId: sale.deviceId,
        ...this.restaurantBillTotals(separated), items: { create: separated },
      } });
      await this.audit(tx, tenant.organizationId, userId, "RESTAURANT_BILL_SPLIT", root.id, { splitId: part.id, lines });
      return { original: await this.saleDetail(tx, tenant, root.id), split: await this.saleDetail(tx, tenant, part.id) };
    });
  }

  mergeRestaurantBill(tenant: TenantContext, userId: string, targetId: string, sourceId: string, key: string) {
    if (targetId === sourceId) throw new BadRequestException("Choose a different bill to merge.");
    return this.idempotent(tenant.organizationId, `restaurant.merge:${targetId}`, key, { sourceId }, async (tx) => {
      const target = await this.editableRestaurantBill(tx, tenant, targetId);
      const source = await this.editableRestaurantBill(tx, tenant, sourceId);
      if (source.branchId !== target.branchId || source.locationId !== target.locationId ||
          source.orderChannel !== target.orderChannel || source.currency !== target.currency ||
          source.customerId !== target.customerId || source.customerName !== target.customerName || source.customerPhone !== target.customerPhone) {
        throw new ConflictException("The bills must have the same outlet, channel, stock location, currency and customer.");
      }
      const siblings = source.splitFromSaleId === target.id;
      if (source.orderChannel === "Delivery" && !siblings) {
        throw new ConflictException("Settle separate delivery orders individually to preserve their dispatch records.");
      }
      if (target.splitFromSaleId || (source.splitFromSaleId && !siblings) ||
          (!siblings && await tx.sale.count({ where: { splitFromSaleId: { in: [source.id, target.id] }, status: "HELD" } }))) {
        throw new ConflictException("Merge split bills back into their original bill before merging with another check.");
      }
      const combined = new Map<string, Prisma.SaleItemUncheckedCreateWithoutSaleInput>();
      for (const item of [...target.items, ...source.items]) {
        const snapshot = this.restaurantSnapshot(item);
        const lineKey = `${item.productId}:${item.variantId ?? "BASE"}:${item.staffProfileId ?? "NONE"}`;
        const prior = combined.get(lineKey);
        if (!prior) {
          combined.set(lineKey, snapshot);
          continue;
        }
        if (prior.unitPriceMinor !== item.unitPriceMinor || prior.unitCostMinor !== item.unitCostMinor ||
            prior.productNameSnapshot !== item.productNameSnapshot || prior.variantNameSnapshot !== item.variantNameSnapshot ||
            prior.skuSnapshot !== item.skuSnapshot || prior.barcodeSnapshot !== item.barcodeSnapshot ||
            prior.etimsTaxRateBps !== item.etimsTaxRateBps || prior.etimsTaxTypeCode !== item.etimsTaxTypeCode ||
            prior.etimsItemCode !== item.etimsItemCode || prior.etimsItemClassCode !== item.etimsItemClassCode ||
            prior.etimsPackageUnitCode !== item.etimsPackageUnitCode || prior.etimsQuantityUnitCode !== item.etimsQuantityUnitCode) {
          throw new ConflictException("An overlapping line has a different price, cost or tax snapshot.");
        }
        const previousQuantity = typeof prior.quantity === "object" ? prior.quantity.toFixed() : prior.quantity;
        const mergedLine = this.restaurantLinePortion(snapshot, new Prisma.Decimal(previousQuantity).plus(item.quantity));
        if (mergedLine.totalMinor !== (prior.totalMinor ?? 0) + item.totalMinor || mergedLine.taxMinor !== (prior.taxMinor ?? 0) + item.taxMinor) {
          throw new ConflictException("Combining these quantities would change the bill through rounding.");
        }
        combined.set(lineKey, mergedLine);
      }
      const items = [...combined.values()];
      if (items.length > 100) throw new ConflictException("The merged check exceeds the register line limit.");
      await tx.sale.update({ where: { id: sourceId }, data: { status: "CANCELLED", cancelledAt: new Date(), orderUpdatedAt: new Date() } });
      if (source.restaurantTableId) await tx.restaurantTable.update({ where: { id: source.restaurantTableId }, data: { status: "UNCLEAN" } });
      await tx.sale.update({ where: { id: targetId }, data: {
        ...this.restaurantBillTotals(items), orderUpdatedAt: new Date(), items: { deleteMany: {}, create: items },
      } });
      await this.audit(tx, tenant.organizationId, userId, "RESTAURANT_BILL_MERGED", targetId, { sourceId });
      return this.saleDetail(tx, tenant, targetId);
    });
  }

  private async editableRestaurantBill(tx: Prisma.TransactionClient, tenant: TenantContext, id: string) {
    const sale = await tx.sale.findFirst({ where: {
      id, organizationId: tenant.organizationId, branchId: tenant.branchId ?? undefined,
      status: "HELD", orderStage: "FULFILLED", orderCategory: "RESTAURANT_CAFE",
    }, include: { items: true } });
    if (!sale) throw new NotFoundException("Handed-over, unpaid restaurant bill not found.");
    if (sale.discountMinor || sale.paidMinor) {
      throw new ConflictException("Settle discounted or part-paid bills separately to preserve their totals.");
    }
    return sale;
  }

  // Copy financial and kitchen snapshots, never the original bill or line identity.
  private restaurantSnapshot(item: Prisma.SaleItemGetPayload<true>) {
    return {
      organizationId: item.organizationId,
      productId: item.productId,
      variantId: item.variantId,
      staffProfileId: item.staffProfileId,
      productNameSnapshot: item.productNameSnapshot,
      variantNameSnapshot: item.variantNameSnapshot,
      skuSnapshot: item.skuSnapshot,
      barcodeSnapshot: item.barcodeSnapshot,
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      unitCostMinor: item.unitCostMinor,
      grossMinor: item.grossMinor,
      discountMinor: item.discountMinor,
      taxMinor: item.taxMinor,
      totalMinor: item.totalMinor,
      kitchenStation: item.kitchenStation,
      kitchenIngredients: item.kitchenIngredients ?? Prisma.DbNull,
      etimsItemCode: item.etimsItemCode,
      etimsItemClassCode: item.etimsItemClassCode,
      etimsTaxTypeCode: item.etimsTaxTypeCode,
      etimsTaxRateBps: item.etimsTaxRateBps,
      etimsPackageUnitCode: item.etimsPackageUnitCode,
      etimsQuantityUnitCode: item.etimsQuantityUnitCode,
    } satisfies Prisma.SaleItemUncheckedCreateWithoutSaleInput;
  }

  private restaurantLinePortion(item: Prisma.SaleItemUncheckedCreateWithoutSaleInput, quantity: Prisma.Decimal) {
    const totalMinor = quantity.mul(item.unitPriceMinor).toDecimalPlaces(0).toNumber();
    return { ...item, quantity, totalMinor, grossMinor: totalMinor, taxMinor: calculateInclusiveTaxMinor(totalMinor, item.etimsTaxRateBps ?? 0) };
  }

  private restaurantBillTotals(items: Prisma.SaleItemUncheckedCreateWithoutSaleInput[]) {
    const totalMinor = items.reduce((sum, item) => sum + item.totalMinor, 0);
    if (totalMinor > 2_147_483_647) throw new ConflictException("The bill exceeds the supported total.");
    return { subtotalMinor: totalMinor, totalMinor, balanceMinor: totalMinor, taxMinor: items.reduce((sum, item) => sum + (item.taxMinor ?? 0), 0) };
  }

  voidRestaurantItem(tenant: TenantContext, userId: string, saleId: string, itemId: string, reason: string) {
    return this.serializable(async (tx) => {
      const sale = await tx.sale.findFirst({
        where: { id: saleId, organizationId: tenant.organizationId, branchId: tenant.branchId ?? undefined,
          orderCategory: "RESTAURANT_CAFE", status: "HELD", orderStage: { in: ["PLACED", "IN_PROGRESS", "READY"] } },
        include: { items: true },
      });
      if (!sale) throw new ConflictException("Only an open kitchen ticket can be changed before handover.");
      if (await tx.restaurantDelivery.count({ where: { saleId, dispatchedAt: { not: null } } })) {
        throw new ConflictException("Items cannot be removed after the order has left the outlet.");
      }
      const removed = sale.items.find((item) => item.id === itemId);
      if (!removed) throw new NotFoundException("Kitchen ticket item not found.");
      const remaining = sale.items.filter((item) => item.id !== itemId);
      if (!remaining.length) throw new ConflictException("Cancel the entire ticket to remove its last item.");
      const discount = sale.discountType === "FIXED" ? { type: "FIXED" as const, valueMinor: sale.discountValue! }
        : sale.discountType === "PERCENTAGE" ? { type: "PERCENTAGE" as const, basisPoints: sale.discountValue! } : null;
      const totals = calculateSaleTotals(remaining, discount);
      const allocations = this.allocateDiscount(remaining, totals.discountMinor);
      let taxMinor = 0;
      for (const item of remaining) {
        const discountMinor = allocations.get(item.id) ?? 0;
        const totalMinor = item.grossMinor - discountMinor;
        const tax = calculateInclusiveTaxMinor(totalMinor, item.etimsTaxRateBps ?? 0);
        taxMinor += tax;
        await tx.saleItem.update({ where: { id: item.id }, data: { discountMinor, totalMinor, taxMinor: tax } });
      }
      await tx.saleItem.delete({ where: { id: itemId } });
      await tx.sale.update({ where: { id: sale.id }, data: {
        ...totals, taxMinor, balanceMinor: totals.totalMinor, orderUpdatedAt: new Date(),
      } });
      await this.audit(tx, tenant.organizationId, userId, "RESTAURANT_KOT_ITEM_VOIDED", sale.id, {
        itemId, productId: removed.productId, productName: removed.productNameSnapshot, quantity: removed.quantity.toString(), reason,
      });
      return this.saleDetail(tx, tenant, sale.id);
    });
  }

  private async saveHeld(
    tx: Transaction, tenant: TenantContext, userId: string, input: HoldSaleInput,
    order?: { category: Prisma.SaleUncheckedCreateInput["orderCategory"]; channel: string; reference: string; discount?: DiscountInput | null; restaurantTableId?: string },
  ) {
      this.assertBranchScope(tenant, input.branchId);
      await requirePublishedProducts(tx, tenant.organizationId, input.branchId, input.items.map((item) => item.productId));
      const location = await this.activeBranchLocation(
        tx,
        tenant.organizationId,
        input.branchId,
      );
      await this.assertDevice(
        tx,
        tenant.organizationId,
        input.branchId,
        input.deviceId,
      );
      const lines = await this.resolveLines(
        tx,
        tenant.organizationId,
        input.items,
      );
      if (order) {
        await this.validateStaffAssignments(tx, tenant.organizationId, input.branchId, lines);
        await this.assertOrderStock(tx, tenant.organizationId, location.id, lines, true);
      }
      const customer = input.customerId
        ? await tx.customer.findFirst({
            where: {
              id: input.customerId,
              organizationId: tenant.organizationId,
              isActive: true,
            },
          })
        : null;
      if (input.customerId && !customer)
        throw new NotFoundException({
          code: "CUSTOMER_NOT_FOUND",
          message: "Active customer not found.",
        });
      const totals = this.calculate(lines, order?.discount ?? null);
      const sale = await tx.sale.create({
        data: {
          organizationId: tenant.organizationId,
          branchId: input.branchId,
          locationId: location.id,
          status: "HELD",
          paymentStatus: "UNPAID",
          currency: "KES",
          createdBy: userId,
          customerId: customer?.id,
          customerName: customer?.name ?? input.customerName,
          customerPhone: customer?.phone ?? input.customerPhone,
          notes: input.notes,
          deviceId: input.deviceId,
          ...totals,
          ...(order && {
            orderStage: "PLACED", orderCategory: order.category, orderChannel: order.channel,
            orderReference: order.reference, orderUpdatedAt: new Date(), balanceMinor: totals.totalMinor,
            restaurantTableId: order.restaurantTableId,
          }),
        },
      });
      const kitchenStations = new Map<string, string>();
      const recipes = new Map<string, RecipeSnapshot>();
      if (order?.category === "RESTAURANT_CAFE") {
        const routes = await tx.restaurantKitchenRoute.findMany({ where: { branchId: sale.branchId } });
        if (routes.length) {
          const stationByCategory = new Map(routes.map((route) => [route.categoryId, route.station]));
          const products = await tx.product.findMany({
            where: { organizationId: tenant.organizationId, id: { in: lines.map((line) => line.productId) } },
            select: { id: true, categoryId: true },
          });
          for (const product of products) {
            const station = stationByCategory.get(product.categoryId ?? "");
            if (station) kitchenStations.set(product.id, station);
          }
        }
        const ingredients = await tx.restaurantRecipeIngredient.findMany({
          where: { menuProduct: { organizationId: tenant.organizationId, id: { in: lines.map((line) => line.productId) } } },
          orderBy: { ingredientId: "asc" },
        });
        for (const ingredient of ingredients) {
          const previous = recipes.get(ingredient.menuProductId) ?? [];
          recipes.set(ingredient.menuProductId, [...previous, { productId: ingredient.ingredientId, quantity: ingredient.quantity.toString() }]);
        }
        for (const line of lines) {
          const recipe = recipes.get(line.productId) ?? [];
          if (recipe.some((ingredient) => line.quantity.mul(ingredient.quantity).decimalPlaces() > 4)) {
            throw new BadRequestException("The order quantity would require ingredients below the stock unit precision.");
          }
        }
      }
      await this.replaceItems(tx, tenant.organizationId, sale.id, lines, kitchenStations, recipes);
      await this.audit(
        tx,
        tenant.organizationId,
        userId,
        order ? "POS_ORDER_PLACED" : "SALE_HELD",
        sale.id,
        {
          branchId: sale.branchId,
          totalMinor: sale.totalMinor,
          ...(order && { channel: order.channel }),
        },
      );
      return this.saleDetail(tx, tenant, sale.id);
  }

  advanceOrder(tenant: TenantContext, userId: string, saleId: string, from: (typeof orderStages)[number]) {
    const next = orderStages[orderStages.indexOf(from) + 1];
    if (!next) throw new ConflictException("This order has already been handed over.");
    return this.serializable(async (tx) => {
      const changed = await tx.sale.updateMany({
        where: { id: saleId, organizationId: tenant.organizationId, branchId: tenant.branchId ?? undefined, status: "HELD", orderStage: from },
        data: { orderStage: next, orderUpdatedAt: new Date() },
      });
      if (changed.count !== 1) {
        const order = await tx.sale.findFirst({
          where: { id: saleId, organizationId: tenant.organizationId, branchId: tenant.branchId ?? undefined, orderStage: { not: null } },
          select: { id: true },
        });
        if (!order) throw new NotFoundException("Order not found in this register’s scope.");
        throw new ConflictException("The order has changed. Refresh the queue and check its current status.");
      }
      if (next === "IN_PROGRESS") {
        const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { items: true } });
        if (sale.orderCategory === "RESTAURANT_CAFE") await this.issueRecipeStock(tx, tenant, userId, sale);
      }
      if (next === "FULFILLED") {
        const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { items: true, restaurantDelivery: true } });
        if (sale.restaurantDelivery) {
          if (!sale.restaurantDelivery.dispatchedAt) throw new ConflictException("Dispatch this assigned delivery before confirming handover.");
          await tx.restaurantDelivery.update({ where: { saleId }, data: { deliveredAt: new Date() } });
        }
        const lines = await this.resolveLines(tx, tenant.organizationId, sale.items.map((item) => ({
          productId: item.productId, variantId: item.variantId, staffProfileId: item.staffProfileId, quantity: item.quantity.toString(),
        })));
        await this.assertOrderStock(tx, tenant.organizationId, sale.locationId, lines, true, sale.id);
      }
      await this.audit(tx, tenant.organizationId, userId, "POS_ORDER_ADVANCED", saleId, { from, to: next });
      return this.saleDetail(tx, tenant, saleId);
    });
  }

  private async issueRecipeStock(
    tx: Transaction, tenant: TenantContext, userId: string, sale: Prisma.SaleGetPayload<{ include: { items: true } }>,
  ) {
    const quantities = new Map<string, Prisma.Decimal>();
    for (const item of sale.items) {
      if (!item.kitchenIngredients) continue;
      for (const ingredient of recipeSnapshot.parse(item.kitchenIngredients)) {
        const total = (quantities.get(ingredient.productId) ?? new Prisma.Decimal(0)).plus(item.quantity.mul(ingredient.quantity));
        if (total.gte("100000000000000")) throw new ConflictException("The recipe exceeds the supported stock quantity.");
        quantities.set(ingredient.productId, total);
      }
    }
    if (!quantities.size) return;
    const lines = await this.resolveLines(tx, tenant.organizationId, [...quantities.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([productId, quantity]) => ({ productId, quantity: quantity.toString() })));
    await this.assertOrderStock(tx, tenant.organizationId, sale.locationId, lines, true);
    for (const line of lines) {
      if (!line.tracked) throw new ConflictException(`${line.productNameSnapshot} must be a tracked stock item to use it in a recipe.`);
      await this.inventory.postKitchenConsumption(tx, tenant, {
        branchId: sale.branchId, locationId: sale.locationId, productId: line.productId,
        quantity: line.quantity, unitCostMinor: line.unitCostMinor, userId, saleId: sale.id,
      });
    }
  }

  completeHeld(
    tenant: TenantContext,
    userId: string,
    saleId: string,
    input: CompleteHeldSaleInput,
    key: string,
    options?: FinalizeOptions,
  ) {
    this.assertDiscount(tenant, input.discount);
    return this.idempotent(
      tenant.organizationId,
      `sales.complete:${saleId}`,
      key,
      input,
      async (tx) => {
        const held = await tx.sale.findFirst({
          where: { id: saleId, organizationId: tenant.organizationId },
          include: { items: true },
        });
        if (!held)
          throw new NotFoundException({
            code: "SALE_NOT_FOUND",
            message: "Sale not found.",
          });
        this.assertBranchScope(tenant, held.branchId);
        if (held.status !== "HELD" && held.status !== "DRAFT") {
          throw new ConflictException({
            code: "INVALID_SALE_TRANSITION",
            message: "Only a draft or held sale can be completed.",
          });
        }
        if (held.orderStage && held.orderStage !== "FULFILLED") {
          throw new ConflictException("Hand over the order or finish the service before taking payment.");
        }
        if (held.orderStage && input.discount) {
          throw new BadRequestException("The discount was fixed when the order was placed.");
        }
        if (await tx.sale.count({ where: { splitFromSaleId: held.id, status: "HELD" } })) {
          throw new ConflictException("Settle the split bills before closing the original check.");
        }
        const orderDiscount = held.discountType === "FIXED" ? { type: "FIXED" as const, valueMinor: held.discountValue! }
          : held.discountType === "PERCENTAGE" ? { type: "PERCENTAGE" as const, basisPoints: held.discountValue! } : null;
        const checkout: CheckoutInput = {
          branchId: held.branchId,
          items: held.items.map((item) => ({
            productId: item.productId,
            variantId: item.variantId,
            staffProfileId: item.staffProfileId,
            quantity: item.quantity.toString(),
          })),
          discount: held.orderStage ? orderDiscount : input.discount,
          payments: input.payments,
          customerId: held.customerId,
          customerName: held.customerName,
          customerPhone: held.customerPhone,
          notes: held.notes,
          deviceId: held.deviceId,
        };
        const orderOptions = held.orderStage ? {
          ...options,
          queuedOrderTotalMinor: held.totalMinor,
          queuedRestaurantOrder: held.orderCategory === "RESTAURANT_CAFE" ? held : undefined,
          priceOverrides: new Map(held.items.map((item) => [
            `${item.productId}:${item.variantId ?? "BASE"}:${item.staffProfileId ?? "NONE"}`, item.unitPriceMinor,
          ])),
        } : options;
        return this.finalize(tx, tenant, userId, checkout, held.id, orderOptions);
      },
    );
  }

  async refund(
    tenant: TenantContext,
    userId: string,
    saleId: string,
    input: RefundInput,
    idempotencyKey: string,
  ) {
    return prisma.$transaction(
      async (tx) => {
        const existing = await tx.saleRefund.findUnique({
          where: {
            organizationId_idempotencyKey: {
              organizationId: tenant.organizationId,
              idempotencyKey,
            },
          },
          include: { items: true },
        });
        if (existing && (existing.saleId !== saleId || existing.amountMinor !== input.amountMinor ||
            (tenant.branchId && existing.branchId !== tenant.branchId)))
          throw new ConflictException("This refund key belongs to another request.");
        if (existing) return existing;
        const sale = await tx.sale.findFirst({
          where: {
            id: saleId,
            organizationId: tenant.organizationId,
            status: "COMPLETED",
            ...(tenant.branchId ? { branchId: tenant.branchId } : {}),
          },
          include: {
            items: {
              include: { product: { select: { trackInventory: true } } },
            },
            fiscalDocument: true,
            refunds: {
              where: { status: "COMPLETED" },
              include: { items: true },
            },
          },
        });
        if (!sale)
          throw new NotFoundException({
            code: "SALE_NOT_FOUND",
            message: "Completed sale not found.",
          });
        if (input.kind === "EXCHANGE") {
          if (!input.replacementSaleId)
            throw new BadRequestException({
              code: "EXCHANGE_REPLACEMENT_REQUIRED",
              message: "An exchange must reference the replacement sale.",
            });
          const replacement = await tx.sale.findFirst({
            where: {
              id: input.replacementSaleId,
              organizationId: tenant.organizationId,
              branchId: sale.branchId,
              status: "COMPLETED",
            },
            select: { id: true },
          });
          if (!replacement)
            throw new BadRequestException({
              code: "REPLACEMENT_SALE_NOT_FOUND",
              message: "Replacement sale was not found in this branch.",
            });
        }
        const refundedTotal = sale.refunds.reduce(
          (sum, row) => sum + row.amountMinor,
          0,
        );
        if (refundedTotal + input.amountMinor > sale.totalMinor)
          throw new ConflictException({
            code: "REFUND_EXCEEDS_SALE",
            message: "Refund exceeds the remaining refundable amount.",
          });
        const requested = new Map(
          input.items.map((item) => [item.saleItemId, item]),
        );
        let itemTotal = 0;
        for (const item of sale.items) {
          const request = requested.get(item.id);
          if (!request) continue;
          const already = sale.refunds.reduce((sum, refund) => {
            const prior = refund.items.find(
              (row) => row.saleItemId === item.id,
            );
            return sum + (prior ? Number(prior.quantity) : 0);
          }, 0);
          if (already + Number(request.quantity) > Number(item.quantity))
            throw new ConflictException({
              code: "REFUND_QUANTITY_EXCEEDS_SALE",
              message: `Refund quantity exceeds ${item.productNameSnapshot}.`,
            });
          itemTotal += request.amountMinor;
        }
        if (
          requested.size !== input.items.length ||
          itemTotal !== input.amountMinor
        )
          throw new BadRequestException({
            code: "REFUND_TOTAL_MISMATCH",
            message: "Refund lines must equal the refund amount.",
          });
        const gift = await tx.payment.findFirst({ where: { organizationId: tenant.organizationId,
          saleId, method: "OTHER", status: "RECORDED", reference: { startsWith: "GIFT:" } } });
        if (gift?.reference) {
          const cardId = gift.reference.slice(5);
          await tx.giftCard.update({ where: { id: cardId, organizationId: tenant.organizationId, customerId: sale.customerId! },
            data: { balanceMinor: { increment: input.amountMinor } } });
          await this.audit(tx, tenant.organizationId, userId, "GIFT_CARD_REFUNDED", sale.id,
            { cardId, amountMinor: input.amountMinor });
        }
        const refund = await tx.saleRefund.create({
          data: {
            organizationId: tenant.organizationId,
            branchId: sale.branchId,
            saleId: sale.id,
            kind: input.kind,
            amountMinor: input.amountMinor,
            method: gift ? "OTHER" : input.method,
            reason: input.reason,
            reference: gift?.reference ?? input.reference,
            replacementSaleId: input.replacementSaleId,
            idempotencyKey,
            createdBy: userId,
            items: {
              create: input.items.map((item) => {
                const sold = sale.items.find(
                  (row) => row.id === item.saleItemId,
                )!;
                return {
                  saleItemId: sold.id,
                  productId: sold.productId,
                  variantId: sold.variantId,
                  quantity: new Prisma.Decimal(item.quantity),
                  amountMinor: item.amountMinor,
                };
              }),
            },
          },
          include: { items: true },
        });
        for (const item of input.items) {
          const sold = sale.items.find((row) => row.id === item.saleItemId)!;
          if (sold.product.trackInventory)
            await this.inventory.postRefundMovement(tx, tenant, {
              branchId: sale.branchId,
              locationId: sale.locationId,
              productId: sold.productId,
              variantId: sold.variantId,
              quantity: new Prisma.Decimal(item.quantity),
              unitCostMinor: sold.unitCostMinor,
              refundId: refund.id,
              userId,
            });
        }
        await tx.auditLog.create({
          data: {
            organizationId: tenant.organizationId,
            userId,
            action:
              input.kind === "EXCHANGE" ? "SALE_EXCHANGED" : "SALE_REFUNDED",
            entityType: "SaleRefund",
            entityId: refund.id,
            afterJson: jsonValue({
              saleId,
              amountMinor: input.amountMinor,
              reason: input.reason,
            }),
          },
        });
        if (sale.fiscalDocument) {
          await this.queueFiscalCreditNote(
            tx,
            tenant.organizationId,
            userId,
            sale,
            refund,
            input,
          );
        }
        return refund;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async cancel(tenant: TenantContext, userId: string, saleId: string, reason?: string, deliveryReturned = false) {
    return this.serializable(async (tx) => {
      const sale = await tx.sale.findFirst({
        where: { id: saleId, organizationId: tenant.organizationId },
      });
      if (!sale)
        throw new NotFoundException({
          code: "SALE_NOT_FOUND",
          message: "Sale not found.",
        });
      this.assertBranchScope(tenant, sale.branchId);
      if (sale.orderStage === "FULFILLED") throw new ConflictException("A handed-over order must be settled before a reversal can be recorded.");
      const inTransit = await tx.restaurantDelivery.findFirst({
        where: { saleId, dispatchedAt: { not: null }, deliveredAt: null },
        select: { saleId: true },
      });
      if (inTransit && !deliveryReturned) {
        throw new ConflictException("This delivery has left the outlet. Record its outcome before reversing it.");
      }
      if (deliveryReturned && (!inTransit || !reason)) {
        throw new ConflictException("A dispatched order and a return reason are required.");
      }
      const claimed = await tx.sale.updateMany({
        where: { id: sale.id, status: { in: ["DRAFT", "HELD"] }, orderStage: sale.orderStage },
        data: { status: "CANCELLED", cancelledAt: new Date() },
      });
      if (claimed.count !== 1)
        throw new ConflictException({
          code: "INVALID_SALE_TRANSITION",
          message: "Completed or cancelled sales cannot be cancelled here.",
        });
      if (sale.restaurantTableId) await tx.restaurantTable.update({
        where: { id: sale.restaurantTableId }, data: { status: "UNCLEAN" },
      });
      await this.audit(
        tx,
        tenant.organizationId,
        userId,
        deliveryReturned ? "RESTAURANT_DELIVERY_RETURNED" : sale.orderStage ? "POS_ORDER_CANCELLED" : "SALE_DRAFT_CANCELLED",
        sale.id,
        { branchId: sale.branchId, ...(reason && { reason }) },
      );
      return this.saleDetail(tx, tenant, sale.id);
    });
  }

  async held(tenant: TenantContext, input: SalesListInput) {
    return this.list(tenant, { ...input, status: "HELD" }, false);
  }

  async list(tenant: TenantContext, input: SalesListInput & { restaurant?: "true"; orderStage?: (typeof orderStages)[number] }, orders?: boolean) {
    this.assertBranchScope(tenant, input.branchId);
    const where: Prisma.SaleWhereInput = {
      organizationId: tenant.organizationId,
      ...(tenant.branchId
        ? { branchId: tenant.branchId }
        : input.branchId
          ? { branchId: input.branchId }
          : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(orders === undefined ? {} : { orderStage: orders ? { not: null } : null }),
      ...(input.restaurant ? { orderCategory: "RESTAURANT_CAFE" } : {}),
      ...(input.orderStage ? { orderStage: input.orderStage } : {}),
      ...(input.paymentMethod
        ? {
            payments: {
              some: { method: input.paymentMethod, status: "RECORDED" },
            },
          }
        : {}),
      ...(input.invoiceNumber
        ? {
            invoiceNumber: {
              contains: input.invoiceNumber,
              mode: "insensitive",
            },
          }
        : {}),
      ...(input.createdBy ? { createdBy: input.createdBy } : {}),
      ...(input.customerId ? { customerId: input.customerId } : {}),
      ...(input.paymentStatus ? { paymentStatus: input.paymentStatus } : {}),
      ...(input.dateFrom || input.dateTo
        ? {
            createdAt: {
              ...(input.dateFrom ? { gte: input.dateFrom } : {}),
              ...(input.dateTo ? { lte: input.dateTo } : {}),
            },
          }
        : {}),
    };
    const [items, total] = await prisma.$transaction([
      prisma.sale.findMany({
        where,
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
        orderBy: [{ createdAt: orders ? "asc" : "desc" }, { id: "asc" }],
        include: {
          branch: { select: { id: true, name: true, code: true } },
          creator: { select: { id: true, name: true } },
          payments: {
            where: { status: "RECORDED" },
            select: { method: true, amountMinor: true },
          },
          _count: { select: { items: true } },
        },
      }),
      prisma.sale.count({ where }),
    ]);
    return { items, page: input.page, pageSize: input.pageSize, total };
  }

  detail(tenant: TenantContext, saleId: string) {
    return this.saleDetail(prisma, tenant, saleId);
  }

  giftCards(tenant: TenantContext, customerId: string) {
    return prisma.giftCard.findMany({
      where: { organizationId: tenant.organizationId, customerId },
      select: { id: true, issuedMinor: true, balanceMinor: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
  }

  async issueGiftCard(tenant: TenantContext, userId: string, customerId: string,
    input: { amountMinor: number; fundingRef: string }) {
    if (!["OWNER", "ADMIN"].includes(tenant.roleCode))
      throw new ForbiddenException("Only an owner or administrator can issue gift cards.");
    const { organizationId } = tenant;
    return prisma.$transaction(async tx => {
      const customer = await tx.customer.findFirst({ where: { id: customerId, organizationId, isActive: true } });
      if (!customer) throw new NotFoundException("Choose an active customer.");
      const inserted = await tx.giftCard.createMany({
        data: [{ organizationId, customerId, issuedBy: userId, fundingRef: input.fundingRef,
          issuedMinor: input.amountMinor, balanceMinor: input.amountMinor }],
        skipDuplicates: true,
      });
      if (!inserted.count) throw new ConflictException("This funding reference has already been used. Check the existing card.");
      const card = await tx.giftCard.findUniqueOrThrow({
        where: { organizationId_fundingRef: { organizationId, fundingRef: input.fundingRef } },
      });
      await tx.auditLog.create({ data: { organizationId, userId, action: "GIFT_CARD_ISSUED",
        entityType: "GiftCard", entityId: card.id, afterJson: { customerId, amountMinor: input.amountMinor } } });
      return card;
    });
  }

  activeMpesa(tenant: TenantContext, userId: string) {
    return prisma.mpesaCheckout.findFirst({
      where: {
        organizationId: tenant.organizationId,
        createdBy: userId,
        ...(tenant.branchId ? { branchId: tenant.branchId } : {}),
        status: { in: activeMpesaStatuses },
      },
      select: mpesaSummary,
    });
  }

  async startMpesa(
    tenant: TenantContext,
    userId: string,
    phone: string,
    input: MpesaCheckoutInput,
    expectedMinor: number,
  ) {
    const config = darajaConfig(tenant.organizationId);
    if (!config)
      throw new ServiceUnavailableException(
        "M-Pesa is unavailable for this business.",
      );
    const previous = await this.activeMpesa(tenant, userId);
    if (previous) return previous;
    const organization = await prisma.organization.findUniqueOrThrow({
      where: { id: tenant.organizationId },
      select: { currency: true },
    });
    const quote = await this.quoteCardPayment(tenant, input);
    const amountMinor = quote.totals.totalMinor;
    if (amountMinor !== expectedMinor)
      throw new ConflictException(
        "The total changed. Review the current prices before sending a prompt.",
      );
    if (
      organization.currency !== "KES" ||
      amountMinor <= 0 ||
      amountMinor % 100 !== 0
    )
      throw new BadRequestException(
        "M-Pesa Express PayBill requires a positive whole-shilling KES total.",
      );
    const token = await darajaToken(config);
    const members = await this.loyaltyMembers(
      prisma,
      tenant.organizationId,
      phone,
    );
    const payer = {
      maskedPhone: `${phone.slice(0, 2)}•••${phone.slice(-4)}`,
      enrolledName: members.length === 1 ? members[0]!.name : null,
    };
    const id = randomUUID();
    const started = await prisma.mpesaCheckout.createMany({
      data: {
        id,
        branchId: input.branchId,
        organizationId: tenant.organizationId,
        createdBy: userId,
        amountMinor,
        status: "SENDING",
        checkout: jsonValue({
          input,
          prices: quote.priceSnapshots,
          host: config.host,
          shortcode: config.shortcode,
          payer,
        }),
      },
      skipDuplicates: true,
    });
    if (!started.count) {
      const active = await this.activeMpesa(tenant, userId);
      if (active) return active;
      throw new ConflictException(
        "An M-Pesa request is already open. Reopen the register to check it.",
      );
    }
    let providerRequestId: string | undefined;
    try {
      const result = await darajaStk<{
        ResponseCode?: string;
        CheckoutRequestID?: string;
        errorCode?: string;
      }>(config, token, "/mpesa/stkpush/v1/processrequest", {
        TransactionType: "CustomerPayBillOnline",
        Amount: amountMinor / 100,
        PartyA: `254${phone.slice(1)}`,
        PartyB: config.shortcode,
        PhoneNumber: `254${phone.slice(1)}`,
        CallBackURL: config.callback,
        AccountReference: `POS${id.replace(/-/g, "").slice(0, 9)}`,
        TransactionDesc: "POS sale",
      });
      if (String(result.ResponseCode) === "0" && result.CheckoutRequestID)
        providerRequestId = result.CheckoutRequestID;
      else if (
        result.errorCode ||
        (result.ResponseCode !== undefined &&
          String(result.ResponseCode) !== "0")
      ) {
        return prisma.mpesaCheckout.update({
          where: { id },
          data: { status: "FAILED" },
          select: mpesaSummary,
        });
      }
    } catch {
      /* The prompt may have reached Safaricom despite a timeout. */
    }
    return prisma.mpesaCheckout.update({
      where: { id },
      data: {
        status: providerRequestId ? "PENDING" : "REVIEW",
        providerRequestId,
      },
      select: mpesaSummary,
    });
  }

  async checkMpesa(tenant: TenantContext, userId: string, id: string) {
    const intent = await prisma.mpesaCheckout.findFirst({
      where: {
        id,
        organizationId: tenant.organizationId,
        createdBy: userId,
        ...(tenant.branchId ? { branchId: tenant.branchId } : {}),
      },
    });
    if (!intent) throw new NotFoundException("M-Pesa request not found.");
    const snapshot = intent.checkout as unknown as MpesaSnapshot;
    const summary = {
      id,
      status: intent.status,
      amountMinor: intent.amountMinor,
    };
    if (intent.status === "COMPLETED" && intent.saleId)
      return {
        ...summary,
        payer: snapshot.payer,
        sale: await this.detail(tenant, intent.saleId),
      };
    if (intent.status === "FAILED" || !intent.providerRequestId) {
      return intent.status === "SENDING" &&
        Date.now() - intent.updatedAt.getTime() > 60_000
        ? { ...summary, status: "REVIEW" }
        : summary;
    }
    const config = darajaConfig(tenant.organizationId);
    if (
      !config ||
      config.host !== snapshot.host ||
      config.shortcode !== snapshot.shortcode
    ) {
      throw new ServiceUnavailableException(
        "Restore the PayBill configuration used to send this prompt before checking it.",
      );
    }
    const token = await darajaToken(config);
    let result: { ResultCode?: string | number; CheckoutRequestID?: string };
    try {
      result = await darajaStk(config, token, "/mpesa/stkpushquery/v1/query", {
        CheckoutRequestID: intent.providerRequestId,
      });
    } catch {
      throw new ServiceUnavailableException(
        "Could not verify the payment yet. Check again before retrying.",
      );
    }
    if (result.CheckoutRequestID !== intent.providerRequestId) return summary;
    const code = String(result.ResultCode);
    if (code === "1032" || code === "1") {
      await prisma.mpesaCheckout.updateMany({
        where: { id, status: "PENDING" },
        data: { status: "FAILED" },
      });
      return prisma.mpesaCheckout.findUniqueOrThrow({
        where: { id },
        select: mpesaSummary,
      });
    }
    if (code !== "0") return summary;
    try {
      const sale = await this.checkout(
        tenant,
        userId,
        {
          ...snapshot.input,
          payments: [
            {
              method: "OTHER",
              amountMinor: intent.amountMinor,
              reference: `M-PESA${config.host.includes("sandbox") ? " SANDBOX" : ""}:${intent.providerRequestId}`,
            },
          ],
        },
        id,
        {
          priceOverrides: new Map(
            snapshot.prices.map(({ key, unitPriceMinor }) => [
              key,
              unitPriceMinor,
            ]),
          ),
        },
      );
      const completed = await prisma.mpesaCheckout.update({
        where: { id },
        data: { saleId: sale.id, status: "COMPLETED" },
        select: mpesaSummary,
      });
      return { ...completed, payer: snapshot.payer, sale };
    } catch {
      await prisma.mpesaCheckout.updateMany({
        where: { id, status: "PENDING" },
        data: { status: "REVIEW" },
      });
      return { ...summary, status: "REVIEW" };
    }
  }

  private loyaltyMembers(
    tx: Transaction,
    organizationId: string,
    memberPhone: string,
  ) {
    return tx.$queryRaw<Array<{ name: string }>>`
      SELECT "name" FROM "customers"
      WHERE "organizationId" = ${organizationId}::uuid AND "isActive"
        AND regexp_replace(regexp_replace("phone", '[[:space:]()-]', '', 'g'), '^([+])?254', '0') = ${memberPhone}
      LIMIT 2
    `;
  }

  async awardLoyalty(
    tenant: TenantContext,
    userId: string,
    saleId: string,
    memberPhone: string,
  ) {
    return prisma.$transaction(async (tx) => {
      const sale = await tx.sale.findFirst({
        where: {
          id: saleId,
          organizationId: tenant.organizationId,
          ...(tenant.branchId ? { branchId: tenant.branchId } : {}),
        },
        select: {
          status: true,
          paymentStatus: true,
          totalMinor: true,
          currency: true,
        },
      });
      if (!sale) throw new NotFoundException("Sale not found.");
      const existing = await tx.saleLoyaltyAward.findUnique({
        where: { saleId },
      });
      if (existing) {
        if (existing.memberPhone !== memberPhone) {
          throw new ConflictException(
            "Loyalty points have already been awarded for this sale.",
          );
        }
        return { memberName: existing.memberName, points: existing.points, expiresAt: existing.expiresAt };
      }
      const policy = await tx.organization.findUniqueOrThrow({
        where: { id: tenant.organizationId },
        select: { loyaltyEnabled: true, loyaltyStepMinor: true, loyaltyPointsPerStep: true, loyaltyExpiryDays: true },
      });
      if (!policy.loyaltyEnabled) throw new ConflictException("This business has paused new loyalty points.");
      const points = Math.floor(sale.totalMinor / policy.loyaltyStepMinor) * policy.loyaltyPointsPerStep;
      if (
        sale.status !== "COMPLETED" ||
        sale.paymentStatus !== "PAID" ||
        sale.currency !== "KES" ||
        points < 1
      ) {
        throw new ConflictException(
          `Loyalty points apply to completed, paid sales of Ksh ${(policy.loyaltyStepMinor / 100).toFixed(2)} or more.`,
        );
      }
      const members = await this.loyaltyMembers(
        tx,
        tenant.organizationId,
        memberPhone,
      );
      const member = members[0];
      if (!member)
        throw new NotFoundException(
          "No active customer has this phone number. Check the number or enroll the customer first.",
        );
      if (members.length > 1)
        throw new ConflictException(
          "More than one customer uses this phone number. Update the duplicate customer records before awarding points.",
        );
      const created = await tx.saleLoyaltyAward.createMany({
        data: {
          saleId,
          organizationId: tenant.organizationId,
          memberPhone,
          memberName: member.name,
          points,
          expiresAt: policy.loyaltyExpiryDays ? new Date(Date.now() + policy.loyaltyExpiryDays * 86_400_000) : null,
        },
        skipDuplicates: true,
      });
      const award = await tx.saleLoyaltyAward.findUniqueOrThrow({
        where: { saleId },
      });
      if (award.memberPhone !== memberPhone) {
        throw new ConflictException(
          "Loyalty points have already been awarded for this sale.",
        );
      }
      if (created.count) {
        await tx.auditLog.create({
          data: {
            organizationId: tenant.organizationId,
            userId,
            action: "SALE_LOYALTY_AWARDED",
            entityType: "Sale",
            entityId: saleId,
            afterJson: { points },
          },
        });
      }
      return { memberName: award.memberName, points: award.points, expiresAt: award.expiresAt };
    });
  }

  async receipt(
    tenant: TenantContext,
    userId: string,
    saleId: string,
    initialPrint = false,
  ) {
    const detail = await this.saleDetail(prisma, tenant, saleId);
    if (detail.status !== "COMPLETED")
      throw new ConflictException({
        code: "RECEIPT_NOT_AVAILABLE",
        message: "A receipt is available only for a completed sale.",
      });
    // Reprints keep the issuer PIN used on the original fiscal document.
    const fiscalSnapshot = detail.fiscalDocument
      ? await prisma.fiscalDocument.findFirst({
          where: { saleId: detail.id, organizationId: tenant.organizationId },
          select: { requestJson: true },
        })
      : null;
    const request = fiscalSnapshot?.requestJson;
    const originalPin =
      request &&
      typeof request === "object" &&
      !Array.isArray(request) &&
      typeof request.tin === "string"
        ? request.tin.trim()
        : null;
    const kraPin =
      originalPin ||
      (
        await prisma.etimsIntegration.findUnique({
          where: { organizationId: tenant.organizationId },
          select: { kraPin: true },
        })
      )?.kraPin ||
      null;
    await prisma.auditLog.create({
      data: {
        organizationId: tenant.organizationId,
        userId,
        action: initialPrint ? "RECEIPT_PRINTED" : "RECEIPT_REPRINTED",
        entityType: "Sale",
        entityId: detail.id,
        afterJson: { invoiceNumber: detail.invoiceNumber },
      },
    });
    return { ...detail, customerPhone: null, kraPin };
  }

  private async finalize(
    tx: Transaction,
    tenant: TenantContext,
    userId: string,
    input: CheckoutInput,
    existingSaleId?: string,
    options?: FinalizeOptions,
  ) {
    this.assertBranchScope(tenant, input.branchId);
    const queuedRestaurant = options?.queuedRestaurantOrder;
    if (!existingSaleId && !options?.offline && !options?.priceOverrides)
      await requirePublishedProducts(tx, tenant.organizationId, input.branchId, input.items.map((item) => item.productId));
    const location = queuedRestaurant
      ? await tx.stockLocation.findFirst({
          where: { id: queuedRestaurant.locationId, organizationId: tenant.organizationId, branchId: input.branchId, isActive: true },
          select: { id: true },
        })
      : await this.activeBranchLocation(tx, tenant.organizationId, input.branchId);
    if (!location) throw new ConflictException("Reactivate this order’s original stock location before settlement.");
    await this.assertDevice(
      tx,
      tenant.organizationId,
      input.branchId,
      input.deviceId,
    );
    const lines = await this.resolveLines(
      tx,
      tenant.organizationId,
      input.items,
      options?.priceOverrides,
    );
    if (options?.offline && lines.some((line) => line.lotControlled)) {
      throw new ConflictException({ code: "LOT_REQUIRES_ONLINE", message: "Lot-controlled products require live checkout." });
    }
    if (queuedRestaurant) {
      for (const [index, line] of lines.entries()) {
        const snapshot = queuedRestaurant.items[index]!;
        Object.assign(line, snapshot, { etimsTaxRateBps: snapshot.etimsTaxRateBps ?? 0 });
      }
    }
    await this.assertOrderStock(tx, tenant.organizationId, location.id, lines, options?.queuedOrderTotalMinor != null, existingSaleId);
    const fiscal = await this.assertFiscalReadiness(
      tx,
      tenant.organizationId,
      input.branchId,
      lines,
    );
    await this.validateStaffAssignments(
      tx,
      tenant.organizationId,
      input.branchId,
      lines,
    );
    const totals = queuedRestaurant ? {
      subtotalMinor: queuedRestaurant.subtotalMinor,
      discountMinor: queuedRestaurant.discountMinor,
      discountType: queuedRestaurant.discountType,
      discountValue: queuedRestaurant.discountValue,
      taxMinor: queuedRestaurant.taxMinor,
      totalMinor: queuedRestaurant.totalMinor,
    } : this.calculate(lines, input.discount ?? null);
    if (options?.queuedOrderTotalMinor != null && totals.totalMinor !== options.queuedOrderTotalMinor) {
      throw new ConflictException("The order amount no longer matches its saved ticket. Review the order before taking payment.");
    }
    if (input.customerId)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer:${input.customerId}`}))`;
    const customer = input.customerId
      ? await tx.customer.findFirst({
          where: {
            id: input.customerId,
            organizationId: tenant.organizationId,
            isActive: true,
          },
        })
      : null;
    if (input.customerId && !customer)
      throw new NotFoundException({
        code: "CUSTOMER_NOT_FOUND",
        message: "Active customer not found.",
      });
    const mayCredit = hasPermission(tenant, "sale.credit");
    const submittedMinor = input.payments.reduce(
      (sum, row) => sum + row.amountMinor,
      0,
    );
    if (options?.queuedOrderTotalMinor != null && submittedMinor < totals.totalMinor) {
      throw new ConflictException("Collect the full order amount before completing payment.");
    }
    if (submittedMinor < totals.totalMinor)
      await this.entitlements.assertFeature(
        tenant.organizationId,
        "customer_credit",
      );
    if (submittedMinor < totals.totalMinor && !customer)
      throw new ConflictException({
        code: "PAYMENT_UNDERPAID",
        message:
          "Payment does not cover the sale total; a customer is required for credit.",
      });
    if (submittedMinor < totals.totalMinor && !mayCredit)
      throw new ForbiddenException({
        code: "CREDIT_FORBIDDEN",
        message: "You do not have permission to create a credit sale.",
      });
    const payment = this.normalizePayments(
      input.payments,
      totals.totalMinor,
      mayCredit && customer !== null,
    );
    const balanceMinor = totals.totalMinor - payment.appliedMinor;
    if (
      customer?.creditLimitMinor !== null &&
      customer?.creditLimitMinor !== undefined &&
      customer.balanceMinor + balanceMinor > customer.creditLimitMinor
    )
      throw new ConflictException({
        code: "CREDIT_LIMIT_EXCEEDED",
        message: `Credit limit exceeded. Available credit is ${Math.max(0, customer.creditLimitMinor - customer.balanceMinor)} minor units.`,
      });
    const invoiceNumber = await this.nextInvoice(tx, tenant.organizationId);
    const now = options?.offline?.clientCreatedAt ?? new Date();
    const paymentStatus =
      balanceMinor === 0
        ? "PAID"
        : payment.appliedMinor === 0
          ? "UNPAID"
          : "PARTIALLY_PAID";
    const sale = existingSaleId
      ? await tx.sale.update({
          where: { id: existingSaleId },
          data: {
            invoiceNumber,
            status: "COMPLETED",
            paymentStatus,
            completedAt: now,
            ...(options?.queuedOrderTotalMinor != null && { createdBy: userId }),
            locationId: location.id,
            paidMinor: payment.paidMinor,
            changeMinor: payment.changeMinor,
            balanceMinor,
            customerId: customer?.id,
            customerName: customer?.name ?? input.customerName,
            customerPhone: customer?.phone ?? input.customerPhone,
            ...totals,
          },
        })
      : await tx.sale.create({
          data: {
            organizationId: tenant.organizationId,
            branchId: input.branchId,
            locationId: location.id,
            invoiceNumber,
            status: "COMPLETED",
            paymentStatus,
            currency: "KES",
            createdBy: userId,
            customerId: customer?.id,
            customerName: customer?.name ?? input.customerName,
            customerPhone: customer?.phone ?? input.customerPhone,
            notes: input.notes,
            deviceId: input.deviceId,
            source: options?.offline ? "OFFLINE_SYNC" : "ONLINE",
            transactionUuid: options?.offline?.transactionUuid,
            localReference: options?.offline?.localReference,
            clientCreatedAt: options?.offline?.clientCreatedAt,
            syncedAt: options?.offline?.syncedAt,
            completedAt: now,
            paidMinor: payment.paidMinor,
            changeMinor: payment.changeMinor,
            balanceMinor,
            ...totals,
          },
        });
    if (!queuedRestaurant) await this.replaceItems(tx, tenant.organizationId, sale.id, lines);
    if (options?.failAfterSale) throw new Error("PHASE3_TEST_ROLLBACK");
    for (const line of lines) {
      if (line.tracked) {
        const recorded = await this.inventory.postSaleMovement(tx, tenant, {
          branchId: input.branchId,
          locationId: location.id,
          productId: line.productId,
          variantId: line.variantId,
          quantity: line.quantity,
          unitCostMinor: line.unitCostMinor,
          saleId: sale.id,
          saleItemId: line.id,
          userId,
          allowNegativeOverride: options?.allowNegativeStockOverride,
        });
        if (recorded.unitCostMinor !== null && recorded.unitCostMinor !== line.unitCostMinor) {
          await tx.saleItem.update({ where: { id: line.id }, data: { unitCostMinor: recorded.unitCostMinor } });
        }
      }
    }
    if (payment.rows.length > 0) {
      const gifts = payment.rows.filter(row => row.reference?.startsWith("GIFT:"));
      if (gifts.length) {
        const gift = gifts[0]!;
        const id = z.string().uuid().safeParse(gift.reference!.slice(5));
        if (!customer || !id.success || options?.offline || gift.method !== "OTHER" ||
            gifts.length !== 1 || payment.rows.length !== 1 || gift.appliedMinor !== totals.totalMinor)
          throw new BadRequestException("Select the enrolled customer and one gift card covering the full online sale.");
        const debit = await tx.giftCard.updateMany({
          where: { id: id.data, organizationId: tenant.organizationId, customerId: customer.id,
            balanceMinor: { gte: gift.appliedMinor } },
          data: { balanceMinor: { decrement: gift.appliedMinor } },
        });
        if (!debit.count) throw new ConflictException({code: "GIFT_CARD_DECLINED", message: "Check the customer and available gift card balance."});
        await this.audit(tx, tenant.organizationId, userId, "GIFT_CARD_REDEEMED", sale.id,
          { cardId: id.data, amountMinor: gift.appliedMinor });
      }
      const manualMpesa = payment.rows.filter((row) => row.method === "OTHER" && row.reference?.startsWith("M-PESA MANUAL:"));
      if (manualMpesa.some((row) => !/^M-PESA MANUAL:[A-Z0-9]{8,16}$/.test(row.reference!))) {
        throw new BadRequestException("Enter a valid M-Pesa transaction code.");
      }
      const recorded = await tx.payment.createMany({
        skipDuplicates: manualMpesa.length > 0,
        data: payment.rows.map((row) => ({
          organizationId: tenant.organizationId,
          saleId: sale.id,
          method: row.method,
          amountMinor: row.appliedMinor,
          tenderedMinor: row.tenderedMinor,
          reference: row.reference,
          recordedBy: userId,
        })),
      });
      if (recorded.count !== payment.rows.length) throw new ConflictException("This M-Pesa transaction code has already been recorded for this business.");
    }
    for (const row of payment.rows)
      await this.audit(
        tx,
        tenant.organizationId,
        userId,
        "PAYMENT_RECORDED",
        sale.id,
        {
          method: row.method,
          amountMinor: row.appliedMinor,
        },
      );
    if (customer && balanceMinor > 0) {
      const resultingBalance = customer.balanceMinor + balanceMinor;
      await tx.customer.update({
        where: { id: customer.id },
        data: { balanceMinor: resultingBalance },
      });
      await tx.customerLedgerEntry.create({
        data: {
          organizationId: tenant.organizationId,
          customerId: customer.id,
          entryType: "CREDIT_SALE",
          referenceType: "SALE",
          referenceId: sale.id,
          debitMinor: balanceMinor,
          balanceAfterMinor: resultingBalance,
          description: `Credit sale ${invoiceNumber}`,
          occurredAt: now,
          createdBy: userId,
        },
      });
      await this.audit(
        tx,
        tenant.organizationId,
        userId,
        "CREDIT_SALE_CREATED",
        sale.id,
        {
          customerId: customer.id,
          balanceMinor,
          resultingBalanceMinor: resultingBalance,
        },
      );
    }
    if (totals.discountMinor > 0)
      await this.audit(
        tx,
        tenant.organizationId,
        userId,
        "DISCOUNT_APPLIED",
        sale.id,
        {
          discountType: totals.discountType,
          discountValue: totals.discountValue,
          discountMinor: totals.discountMinor,
        },
      );
    await this.createCommissions(
      tx,
      tenant.organizationId,
      input.branchId,
      userId,
      sale.id,
      lines,
      totals.discountMinor,
      options?.appointmentId,
    );
    await this.audit(
      tx,
      tenant.organizationId,
      userId,
      "SALE_COMPLETED",
      sale.id,
      {
        saleId: sale.id,
        invoiceNumber,
        organizationId: tenant.organizationId,
        branchId: input.branchId,
        userId,
        totalMinor: totals.totalMinor,
      },
    );
    if (fiscal) {
      await this.queueFiscalSale(
        tx,
        tenant.organizationId,
        userId,
        sale,
        lines,
        payment.rows,
        fiscal,
      );
    }
    if (sale.restaurantTableId) await tx.restaurantTable.update({
      where: { id: sale.restaurantTableId }, data: { status: "UNCLEAN" },
    });
    return this.saleDetail(tx, tenant, sale.id);
  }

  private async resolveLines(
    tx: Transaction,
    organizationId: string,
    items: SaleItemInput[],
    priceOverrides?: Map<string, number>,
  ): Promise<ResolvedLine[]> {
    const seen = new Set<string>();
    for (const item of items) {
      const key = `${item.productId}:${item.variantId ?? "BASE"}:${item.staffProfileId ?? "NONE"}`;
      if (seen.has(key))
        throw new ConflictException({
          code: "DUPLICATE_SALE_ITEM",
          message: "Duplicate cart lines must be merged before checkout.",
        });
      seen.add(key);
    }
    const products = await tx.product.findMany({
      where: {
        organizationId,
        id: { in: [...new Set(items.map((item) => item.productId))] },
      },
      include: { variants: true, staffServices: true, etimsMapping: true, manufacturingSpec: { select: { stage: true, packMl: true } } },
    });
    const byId = new Map(products.map((product) => [product.id, product]));
    return items.map((item) => {
      const product = byId.get(item.productId);
      if (!product)
        throw new NotFoundException({
          code: "PRODUCT_NOT_FOUND",
          message: "Product not found in this organization.",
        });
      if (!product.isActive)
        throw new ConflictException({
          code: "PRODUCT_INACTIVE",
          message: `${product.name} is no longer active.`,
        });
      const variant = item.variantId
        ? product.variants.find((row) => row.id === item.variantId)
        : null;
      if (item.variantId && !variant)
        throw new NotFoundException({
          code: "VARIANT_NOT_FOUND",
          message: "The selected variant does not belong to this product.",
        });
      if (variant && !variant.isActive)
        throw new ConflictException({
          code: "VARIANT_INACTIVE",
          message: `${variant.name} is no longer active.`,
        });
      const quantity = new Prisma.Decimal(item.quantity);
      if (product.manufacturingSpec?.stage === "INPUT" || product.manufacturingSpec?.stage === "BULK") {
        throw new ConflictException("Raw material and bulk work in progress are unavailable for POS sale.");
      }
      if (product.manufacturingSpec?.packMl && !quantity.isInteger()) {
        throw new BadRequestException("Sell bottled products in whole packages.");
      }
      const overrideKey = `${product.id}:${item.variantId ?? "BASE"}:${item.staffProfileId ?? "NONE"}`;
      const legacyOverrideKey = `${product.id}:${item.staffProfileId ?? "NONE"}`;
      const staffPrice = item.staffProfileId
        ? product.staffServices.find(
            (row) => row.staffProfileId === item.staffProfileId && row.isActive,
          )?.customPriceMinor
        : null;
      const unitPriceMinor =
        priceOverrides?.get(overrideKey) ??
        priceOverrides?.get(legacyOverrideKey) ??
        staffPrice ??
        variant?.priceMinor ??
        product.priceMinor;
      const unitCostMinor = variant?.costMinor ?? product.costMinor;
      const grossMinor = moneyProduct(unitPriceMinor, quantity);
      return {
        id: randomUUID(),
        productId: product.id,
        variantId: variant?.id ?? null,
        productType: product.type,
        staffProfileId: item.staffProfileId ?? null,
        productNameSnapshot: product.name,
        variantNameSnapshot: variant?.name ?? null,
        skuSnapshot: variant?.sku ?? product.sku,
        barcodeSnapshot: variant?.barcode ?? product.barcode,
        quantity,
        unitPriceMinor,
        unitCostMinor,
        grossMinor,
        discountMinor: 0,
        taxMinor: 0,
        totalMinor: grossMinor,
        tracked: product.type === "STOCK_ITEM" && product.trackInventory,
        allowNegativeStock: product.allowNegativeStock,
        lotControlled: Boolean(product.manufacturingSpec),
        etimsItemCode: product.etimsMapping?.isActive
          ? product.etimsMapping.itemCode
          : null,
        etimsItemClassCode: product.etimsMapping?.isActive
          ? product.etimsMapping.itemClassCode
          : null,
        etimsTaxTypeCode: product.etimsMapping?.isActive
          ? product.etimsMapping.taxTypeCode
          : null,
        etimsTaxRateBps: product.etimsMapping?.isActive
          ? product.etimsMapping.taxRateBps
          : 0,
        etimsPackageUnitCode: product.etimsMapping?.isActive
          ? product.etimsMapping.packageUnitCode
          : null,
        etimsQuantityUnitCode: product.etimsMapping?.isActive
          ? product.etimsMapping.quantityUnitCode
          : null,
      };
    });
  }

  private calculate(
    lines: ResolvedLine[],
    discount: DiscountInput | null,
  ): SaleTotals {
    const totals = calculateSaleTotals(lines, discount);
    const allocations = this.allocateDiscount(lines, totals.discountMinor);
    let taxMinor = 0;
    for (const line of lines) {
      line.discountMinor = allocations.get(line.id) ?? 0;
      line.totalMinor = line.grossMinor - line.discountMinor;
      line.taxMinor = calculateInclusiveTaxMinor(
        line.totalMinor,
        line.etimsTaxRateBps,
      );
      taxMinor += line.taxMinor;
    }
    return { ...totals, taxMinor };
  }

  private async assertOrderStock(
    tx: Transaction, organizationId: string, locationId: string, lines: ResolvedLine[],
    queueOrder: boolean, excludedSaleId?: string,
  ) {
    const tracked = lines.filter((line) => line.tracked && !line.allowNegativeStock);
    if (!tracked.length) return;
    const productIds = [...new Set(tracked.map((line) => line.productId))];
    const reserved = await this.orderReservations(tx, organizationId, locationId, productIds, excludedSaleId);
    const controlled = [...new Set(tracked.filter((line) => line.lotControlled).map((line) => line.productId))];
    if (!queueOrder && !reserved.size && !controlled.length) return;
    const balances = await tx.inventoryBalance.findMany({
      where: { organizationId, locationId, productId: { in: productIds } },
      select: { productId: true, variantId: true, quantity: true },
    });
    const quantities = new Map(balances.map((row) => [inventoryKey(row.productId, row.variantId), row.quantity]));
    const released = await releasedLotQuantities(tx, organizationId, locationId, controlled);
    for (const id of controlled) quantities.set(inventoryKey(id, null), released.get(id) ?? new Prisma.Decimal(0));
    for (const line of tracked) {
      const key = inventoryKey(line.productId, line.variantId);
      const reservedQuantity = reserved.get(key);
      if (!queueOrder && !reservedQuantity && !line.lotControlled) continue;
      const remaining = (quantities.get(key) ?? new Prisma.Decimal(0)).minus(line.quantity);
      if (remaining.lt(reservedQuantity ?? 0)) throw new ConflictException({
        code: "INSUFFICIENT_STOCK", message: `There is not enough unreserved stock for ${line.variantNameSnapshot ?? line.productNameSnapshot}.`,
      });
      quantities.set(key, remaining);
    }
  }

  private async orderReservations(tx: Transaction, organizationId: string, locationId: string, productIds: string[], excludedSaleId?: string) {
    if (!productIds.length) return new Map<string, Prisma.Decimal>();
    const rows = await tx.saleItem.groupBy({
      by: ["productId", "variantId"],
      where: { organizationId, productId: { in: productIds }, sale: {
        locationId, status: "HELD", orderStage: { not: null }, id: excludedSaleId ? { not: excludedSaleId } : undefined,
      } },
      _sum: { quantity: true },
    });
    return new Map(rows.map((row) => [inventoryKey(row.productId, row.variantId), row._sum.quantity ?? new Prisma.Decimal(0)]));
  }

  private async validateStaffAssignments(
    tx: Transaction,
    organizationId: string,
    branchId: string,
    lines: ResolvedLine[],
  ) {
    for (const line of lines) {
      if (!line.staffProfileId) {
        if (line.productType === "SERVICE") {
          const now = new Date();
          const commissionable = await tx.commissionRule.count({
            where: {
              organizationId,
              serviceProductId: line.productId,
              isActive: true,
              AND: [
                {
                  OR: [
                    { effectiveFrom: null },
                    { effectiveFrom: { lte: now } },
                  ],
                },
                { OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
              ],
            },
          });
          if (commissionable > 0)
            throw new BadRequestException({
              code: "SERVICE_STAFF_REQUIRED",
              message: "Select capable staff for this commissionable service.",
            });
        }
        continue;
      }
      if (line.productType !== "SERVICE")
        throw new BadRequestException({
          code: "STAFF_ONLY_FOR_SERVICE",
          message: "Staff can only be assigned to service sale lines.",
        });
      const assignment = await tx.staffService.findFirst({
        where: {
          organizationId,
          staffProfileId: line.staffProfileId,
          serviceProductId: line.productId,
          isActive: true,
          staffProfile: {
            isActive: true,
            isBookable: true,
            branches: { some: { branchId, isActive: true } },
          },
        },
        select: { id: true },
      });
      if (!assignment)
        throw new NotFoundException({
          code: "STAFF_SERVICE_NOT_FOUND",
          message:
            "Active staff capability was not found for this branch and service.",
        });
    }
  }

  private allocateDiscount(lines: Pick<ResolvedLine, "id" | "grossMinor">[], discountMinor: number) {
    const allocations = new Map<string, number>();
    const subtotal = lines.reduce((sum, line) => sum + line.grossMinor, 0);
    let allocated = 0;
    lines.forEach((line, index) => {
      const amount =
        index === lines.length - 1
          ? discountMinor - allocated
          : subtotal === 0
            ? 0
            : Math.floor((discountMinor * line.grossMinor) / subtotal);
      allocations.set(line.id, amount);
      allocated += amount;
    });
    return allocations;
  }

  private async createCommissions(
    tx: Transaction,
    organizationId: string,
    branchId: string,
    userId: string,
    saleId: string,
    lines: ResolvedLine[],
    discountMinor: number,
    appointmentId?: string,
  ) {
    const allocations = this.allocateDiscount(lines, discountMinor);
    const earnedAt = new Date();
    for (const line of lines) {
      if (line.productType !== "SERVICE" || !line.staffProfileId) continue;
      const rules = await tx.commissionRule.findMany({
        where: {
          organizationId,
          staffProfileId: line.staffProfileId,
          isActive: true,
          OR: [
            { serviceProductId: line.productId },
            { serviceProductId: null },
          ],
          AND: [
            {
              OR: [
                { effectiveFrom: null },
                { effectiveFrom: { lte: earnedAt } },
              ],
            },
            { OR: [{ effectiveTo: null }, { effectiveTo: { gt: earnedAt } }] },
          ],
        },
        orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
      });
      const rule =
        rules.find((row) => row.serviceProductId === line.productId) ??
        rules.find((row) => row.serviceProductId === null);
      if (!rule) continue;
      const baseAmountMinor = line.grossMinor - (allocations.get(line.id) ?? 0);
      const commissionAmountMinor =
        rule.type === "PERCENTAGE"
          ? Number(
              new Prisma.Decimal(baseAmountMinor)
                .mul(rule.basisPoints!)
                .div(10_000)
                .toFixed(0),
            )
          : Math.min(rule.valueMinor!, baseAmountMinor);
      if (commissionAmountMinor <= 0) continue;
      const commission = await tx.commission.create({
        data: {
          organizationId,
          branchId,
          staffProfileId: line.staffProfileId,
          saleId,
          saleItemId: line.id,
          appointmentId,
          ruleId: rule.id,
          baseAmountMinor,
          commissionAmountMinor,
          earnedAt,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          userId,
          action: "COMMISSION_EARNED",
          entityType: "Commission",
          entityId: commission.id,
          afterJson: {
            saleId,
            saleItemId: line.id,
            staffProfileId: line.staffProfileId,
            baseAmountMinor,
            commissionAmountMinor,
          },
        },
      });
    }
  }

  private normalizePayments(
    payments: PaymentInput[],
    totalMinor: number,
    allowCredit = false,
  ) {
    const paidMinor = payments.reduce(
      (sum, payment) => sum + payment.amountMinor,
      0,
    );
    if (paidMinor < totalMinor && !allowCredit)
      throw new ConflictException({
        code: "PAYMENT_UNDERPAID",
        message: "Payment amount does not cover the sale total.",
      });
    const nonCash = payments
      .filter((payment) => payment.method !== "CASH")
      .reduce((sum, payment) => sum + payment.amountMinor, 0);
    if (nonCash > totalMinor)
      throw new ConflictException({
        code: "PAYMENT_EXCEEDS_TOTAL",
        message: "Only cash tender may exceed the amount due.",
      });
    let changeMinor = Math.max(0, paidMinor - totalMinor);
    const rows: NormalizedPayment[] = payments.map((payment) => ({
      ...payment,
      appliedMinor: payment.amountMinor,
      tenderedMinor: payment.method === "CASH" ? payment.amountMinor : null,
    }));
    for (
      let index = rows.length - 1;
      index >= 0 && changeMinor > 0;
      index -= 1
    ) {
      const row = rows[index]!;
      if (row.method !== "CASH") continue;
      const deduction = Math.min(row.appliedMinor, changeMinor);
      row.appliedMinor -= deduction;
      changeMinor -= deduction;
    }
    if (changeMinor > 0)
      throw new ConflictException({
        code: "PAYMENT_EXCEEDS_TOTAL",
        message: "Excess payment must be cash tender returned as change.",
      });
    const applied = rows.reduce((sum, row) => sum + row.appliedMinor, 0);
    if (applied > totalMinor || (!allowCredit && applied !== totalMinor))
      throw new ConflictException({
        code: "PAYMENT_MISMATCH",
        message: "Applied payments must equal the sale total.",
      });
    return {
      rows,
      paidMinor,
      appliedMinor: applied,
      changeMinor: Math.max(0, paidMinor - totalMinor),
    };
  }

  private async replaceItems(
    tx: Transaction,
    organizationId: string,
    saleId: string,
    lines: ResolvedLine[],
    kitchenStations?: ReadonlyMap<string, string>,
    recipes?: ReadonlyMap<string, RecipeSnapshot>,
  ) {
    await tx.saleItem.deleteMany({ where: { saleId } });
    await tx.saleItem.createMany({
      data: lines.map((line) => ({
        id: line.id,
        organizationId,
        saleId,
        productId: line.productId,
        variantId: line.variantId,
        staffProfileId: line.staffProfileId,
        productNameSnapshot: line.productNameSnapshot,
        variantNameSnapshot: line.variantNameSnapshot,
        skuSnapshot: line.skuSnapshot,
        barcodeSnapshot: line.barcodeSnapshot,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceMinor,
        unitCostMinor: line.unitCostMinor,
        grossMinor: line.grossMinor,
        discountMinor: line.discountMinor,
        taxMinor: line.taxMinor,
        totalMinor: line.totalMinor,
        kitchenStation: kitchenStations?.get(line.productId),
        kitchenIngredients: recipes?.get(line.productId),
        etimsItemCode: line.etimsItemCode,
        etimsItemClassCode: line.etimsItemClassCode,
        etimsTaxTypeCode: line.etimsTaxTypeCode,
        etimsTaxRateBps: line.etimsTaxRateBps || null,
        etimsPackageUnitCode: line.etimsPackageUnitCode,
        etimsQuantityUnitCode: line.etimsQuantityUnitCode,
      })),
    });
  }

  private async activeBranchLocation(
    tx: Transaction | typeof prisma,
    organizationId: string,
    branchId: string,
  ) {
    const branch = await tx.branch.findFirst({
      where: { id: branchId, organizationId, isActive: true },
      select: { id: true },
    });
    if (!branch)
      throw new NotFoundException({
        code: "BRANCH_NOT_FOUND",
        message: "Active branch not found.",
      });
    const location = await tx.stockLocation.findFirst({
      where: { organizationId, branchId, isActive: true },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: { id: true, name: true },
    });
    if (!location)
      throw new NotFoundException({
        code: "STOCK_LOCATION_NOT_FOUND",
        message: "The branch has no active selling location.",
      });
    return location;
  }

  private async assertFiscalReadiness(
    tx: Transaction,
    organizationId: string,
    branchId: string,
    lines: ResolvedLine[],
  ): Promise<FiscalContext | null> {
    const integration = await tx.etimsIntegration.findUnique({
      where: { organizationId },
      include: { branches: { where: { branchId } } },
    });
    if (!integration || !["SANDBOX", "CERTIFIED"].includes(integration.status))
      return null;
    const branch = integration.branches[0];
    if (!branch?.isActive || !branch.initializedAt)
      throw new ConflictException({
        code: "ETIMS_BRANCH_NOT_READY",
        message:
          "This branch has not completed KRA eTIMS device initialization.",
      });
    if (
      !integration.communicationKeyCiphertext ||
      !integration.communicationKeyIv ||
      !integration.communicationKeyTag
    )
      throw new ConflictException({
        code: "ETIMS_CREDENTIALS_MISSING",
        message:
          "KRA eTIMS credentials are incomplete. Ask an administrator to reconnect eTIMS.",
      });
    const unmapped = lines.filter(
      (line) =>
        !line.etimsItemCode ||
        !line.etimsItemClassCode ||
        !line.etimsTaxTypeCode ||
        !line.etimsPackageUnitCode ||
        !line.etimsQuantityUnitCode,
    );
    if (unmapped.length > 0)
      throw new ConflictException({
        code: "ETIMS_PRODUCT_MAPPING_REQUIRED",
        message: `Complete the KRA mapping for: ${unmapped
          .map((line) => line.productNameSnapshot)
          .slice(0, 5)
          .join(", ")}.`,
      });
    return {
      integrationId: integration.id,
      environment: integration.environment,
      kraPin: integration.kraPin,
      traderSystemName: integration.traderSystemName,
      kraBranchId: branch.kraBranchId,
    };
  }

  private async queueFiscalSale(
    tx: Transaction,
    organizationId: string,
    userId: string,
    sale: {
      id: string;
      branchId: string;
      invoiceNumber: string | null;
      customerName: string | null;
      customerPhone: string | null;
      completedAt: Date | null;
      totalMinor: number;
      taxMinor: number;
    },
    lines: ResolvedLine[],
    payments: NormalizedPayment[],
    fiscal: FiscalContext,
  ) {
    const now = sale.completedAt ?? new Date();
    const invoiceNumber = sale.invoiceNumber!;
    const taxTypes = ["A", "B", "C", "D", "E"] as const;
    const byTax = new Map(
      taxTypes.map((code) => [
        code,
        lines.filter((line) => line.etimsTaxTypeCode === code),
      ]),
    );
    const amountFor = (code: (typeof taxTypes)[number]) =>
      major(
        (byTax.get(code) ?? []).reduce((sum, line) => sum + line.totalMinor, 0),
      );
    const taxFor = (code: (typeof taxTypes)[number]) =>
      major(
        (byTax.get(code) ?? []).reduce((sum, line) => sum + line.taxMinor, 0),
      );
    const rateFor = (code: (typeof taxTypes)[number]) =>
      ((byTax.get(code) ?? []).find((line) => line.etimsTaxRateBps)
        ?.etimsTaxRateBps ?? 0) / 100;
    const paymentCode: Record<PaymentInput["method"], string> = {
      CASH: "01",
      CARD: "02",
      BANK_TRANSFER: "03",
      QR: "05",
      OTHER: "07",
    };
    const primaryPayment =
      payments.find((row) => row.appliedMinor > 0)?.method ?? "OTHER";
    const numericInvoice = Number(
      invoiceNumber.match(/(\d+)$/)?.[1] ?? Date.now(),
    );
    const request = {
      tin: fiscal.kraPin,
      bhfId: fiscal.kraBranchId,
      trdInvcNo: invoiceNumber,
      invcNo: numericInvoice,
      orgInvcNo: 0,
      custTin: null,
      custNm: sale.customerName,
      salesTyCd: "N",
      rcptTyCd: "S",
      pmtTyCd: paymentCode[primaryPayment],
      salesSttsCd: "02",
      cfmDt: etimsDate(now),
      salesDt: etimsDate(now, false),
      stockRlsDt: etimsDate(now),
      cnclReqDt: null,
      cnclDt: null,
      rfdDt: null,
      rfdRsnCd: null,
      totItemCnt: lines.length,
      ...Object.fromEntries(
        taxTypes.map((code) => [`taxblAmt${code}`, amountFor(code)]),
      ),
      ...Object.fromEntries(
        taxTypes.map((code) => [`taxRt${code}`, rateFor(code)]),
      ),
      ...Object.fromEntries(
        taxTypes.map((code) => [`taxAmt${code}`, taxFor(code)]),
      ),
      totTaxblAmt: major(sale.totalMinor),
      totTaxAmt: major(sale.taxMinor),
      totAmt: major(sale.totalMinor),
      prchrAcptcYn: "N",
      remark: null,
      regrId: userId.slice(0, 20),
      regrNm: fiscal.traderSystemName.slice(0, 60),
      modrId: userId.slice(0, 20),
      modrNm: fiscal.traderSystemName.slice(0, 60),
      receipt: {
        custTin: null,
        custMblNo: sale.customerPhone,
        rcptPbctDt: etimsDate(now),
        trdeNm: null,
        adrs: null,
        topMsg: null,
        btmMsg: null,
        prchrAcptcYn: "N",
      },
      itemList: lines.map((line, index) => ({
        itemSeq: index + 1,
        itemCd: line.etimsItemCode,
        itemClsCd: line.etimsItemClassCode,
        itemNm: [line.productNameSnapshot, line.variantNameSnapshot]
          .filter(Boolean)
          .join(" - "),
        bcd: line.barcodeSnapshot,
        pkgUnitCd: line.etimsPackageUnitCode,
        pkg: Number(line.quantity),
        qtyUnitCd: line.etimsQuantityUnitCode,
        qty: Number(line.quantity),
        prc: major(line.unitPriceMinor),
        splyAmt: major(line.grossMinor),
        dcRt: line.grossMinor
          ? Number(((line.discountMinor / line.grossMinor) * 100).toFixed(2))
          : 0,
        dcAmt: major(line.discountMinor),
        isrccCd: null,
        isrccNm: null,
        isrcRt: null,
        isrcAmt: null,
        taxTyCd: line.etimsTaxTypeCode,
        taxblAmt: major(line.totalMinor),
        taxAmt: major(line.taxMinor),
        totAmt: major(line.totalMinor),
      })),
    };
    const document = await tx.fiscalDocument.create({
      data: {
        organizationId,
        branchId: sale.branchId,
        saleId: sale.id,
        type: "SALE",
        status: "PENDING",
        environment: fiscal.environment,
        traderInvoiceNumber: invoiceNumber,
        requestJson: request,
      },
    });
    await tx.fiscalOutbox.create({
      data: { organizationId, documentId: document.id },
    });
    await tx.sale.update({
      where: { id: sale.id },
      data: { fiscalStatus: "PENDING" },
    });
    await this.audit(tx, organizationId, userId, "ETIMS_SALE_QUEUED", sale.id, {
      documentId: document.id,
      environment: fiscal.environment,
      traderInvoiceNumber: invoiceNumber,
    });
  }

  private async queueFiscalCreditNote(
    tx: Transaction,
    organizationId: string,
    userId: string,
    sale: {
      id: string;
      branchId: string;
      invoiceNumber: string | null;
      customerName: string | null;
      customerPhone: string | null;
      fiscalDocument: {
        currentReceiptNumber: string | null;
        environment: "SANDBOX" | "PRODUCTION";
      } | null;
      items: Array<{
        id: string;
        productNameSnapshot: string;
        variantNameSnapshot: string | null;
        barcodeSnapshot: string | null;
        unitPriceMinor: number;
        grossMinor: number;
        taxMinor: number;
        etimsItemCode: string | null;
        etimsItemClassCode: string | null;
        etimsTaxTypeCode: string | null;
        etimsTaxRateBps: number | null;
        etimsPackageUnitCode: string | null;
        etimsQuantityUnitCode: string | null;
      }>;
    },
    refund: { id: string; amountMinor: number; createdAt: Date },
    input: RefundInput,
  ) {
    const integration = await tx.etimsIntegration.findUnique({
      where: { organizationId },
      include: { branches: { where: { branchId: sale.branchId } } },
    });
    const branch = integration?.branches[0];
    if (!integration || !branch || !sale.fiscalDocument) return;
    const requested = new Map(
      input.items.map((item) => [item.saleItemId, item]),
    );
    const lines = sale.items
      .filter((item) => requested.has(item.id))
      .map((item) => ({ item, requested: requested.get(item.id)! }));
    if (lines.some(({ item }) => !item.etimsItemCode || !item.etimsTaxTypeCode))
      throw new ConflictException({
        code: "ETIMS_CREDIT_NOTE_MAPPING_MISSING",
        message:
          "The original fiscal sale is missing KRA item snapshots. Contact support before refunding it.",
      });
    const taxTypes = ["A", "B", "C", "D", "E"] as const;
    const lineTax = (
      item: (typeof lines)[number]["item"],
      amountMinor: number,
    ) => calculateInclusiveTaxMinor(amountMinor, item.etimsTaxRateBps ?? 0);
    const amountFor = (code: string) =>
      major(
        lines
          .filter(({ item }) => item.etimsTaxTypeCode === code)
          .reduce((sum, { requested }) => sum + requested.amountMinor, 0),
      );
    const taxFor = (code: string) =>
      major(
        lines
          .filter(({ item }) => item.etimsTaxTypeCode === code)
          .reduce(
            (sum, { item, requested }) =>
              sum + lineTax(item, requested.amountMinor),
            0,
          ),
      );
    const now = refund.createdAt;
    const traderInvoiceNumber = `CN-${sale.invoiceNumber}-${refund.id.slice(0, 8)}`;
    const request = {
      tin: integration.kraPin,
      bhfId: branch.kraBranchId,
      trdInvcNo: traderInvoiceNumber,
      invcNo: Number(Date.now().toString().slice(-12)),
      orgInvcNo: Number(sale.fiscalDocument.currentReceiptNumber ?? 0),
      custTin: null,
      custNm: sale.customerName,
      salesTyCd: "N",
      rcptTyCd: "R",
      pmtTyCd: "07",
      salesSttsCd: "02",
      cfmDt: etimsDate(now),
      salesDt: etimsDate(now, false),
      stockRlsDt: etimsDate(now),
      cnclReqDt: null,
      cnclDt: null,
      rfdDt: etimsDate(now),
      rfdRsnCd: "06",
      totItemCnt: lines.length,
      ...Object.fromEntries(
        taxTypes.map((code) => [`taxblAmt${code}`, amountFor(code)]),
      ),
      ...Object.fromEntries(
        taxTypes.map((code) => [
          `taxRt${code}`,
          (lines.find(({ item }) => item.etimsTaxTypeCode === code)?.item
            .etimsTaxRateBps ?? 0) / 100,
        ]),
      ),
      ...Object.fromEntries(
        taxTypes.map((code) => [`taxAmt${code}`, taxFor(code)]),
      ),
      totTaxblAmt: major(refund.amountMinor),
      totTaxAmt: major(
        lines.reduce(
          (sum, { item, requested }) =>
            sum + lineTax(item, requested.amountMinor),
          0,
        ),
      ),
      totAmt: major(refund.amountMinor),
      prchrAcptcYn: "N",
      remark: input.reason,
      regrId: userId.slice(0, 20),
      regrNm: integration.traderSystemName.slice(0, 60),
      modrId: userId.slice(0, 20),
      modrNm: integration.traderSystemName.slice(0, 60),
      receipt: {
        custTin: null,
        custMblNo: sale.customerPhone,
        rcptPbctDt: etimsDate(now),
        trdeNm: null,
        adrs: null,
        topMsg: null,
        btmMsg: null,
        prchrAcptcYn: "N",
      },
      itemList: lines.map(({ item, requested }, index) => ({
        itemSeq: index + 1,
        itemCd: item.etimsItemCode,
        itemClsCd: item.etimsItemClassCode,
        itemNm: [item.productNameSnapshot, item.variantNameSnapshot]
          .filter(Boolean)
          .join(" - "),
        bcd: item.barcodeSnapshot,
        pkgUnitCd: item.etimsPackageUnitCode,
        pkg: Number(requested.quantity),
        qtyUnitCd: item.etimsQuantityUnitCode,
        qty: Number(requested.quantity),
        prc: major(item.unitPriceMinor),
        splyAmt: major(requested.amountMinor),
        dcRt: 0,
        dcAmt: 0,
        taxTyCd: item.etimsTaxTypeCode,
        taxblAmt: major(requested.amountMinor),
        taxAmt: major(lineTax(item, requested.amountMinor)),
        totAmt: major(requested.amountMinor),
      })),
    };
    const document = await tx.fiscalDocument.create({
      data: {
        organizationId,
        branchId: sale.branchId,
        refundId: refund.id,
        type: "CREDIT_NOTE",
        status: "PENDING",
        environment: sale.fiscalDocument.environment,
        traderInvoiceNumber,
        originalInvoiceNumber: sale.invoiceNumber,
        requestJson: request,
      },
    });
    await tx.fiscalOutbox.create({
      data: { organizationId, documentId: document.id },
    });
    await tx.saleRefund.update({
      where: { id: refund.id },
      data: { fiscalStatus: "PENDING" },
    });
    await this.audit(
      tx,
      organizationId,
      userId,
      "ETIMS_CREDIT_NOTE_QUEUED",
      refund.id,
      {
        documentId: document.id,
        originalSaleId: sale.id,
        traderInvoiceNumber,
      },
    );
  }

  private async assertDevice(
    tx: Transaction,
    organizationId: string,
    branchId: string,
    deviceId?: string | null,
  ) {
    if (!deviceId) return;
    const device = await tx.device.findFirst({
      where: {
        id: deviceId,
        organizationId,
        status: "ACTIVE",
        OR: [{ branchId }, { branchId: null }],
      },
      select: { id: true },
    });
    if (!device) {
      throw new NotFoundException({
        code: "DEVICE_NOT_FOUND",
        message: "Active device not found for this branch.",
      });
    }
  }

  private async nextInvoice(tx: Transaction, organizationId: string) {
    const year = new Date().getUTCFullYear();
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${organizationId}:INV:${year}`}))`;
    const sequence = await tx.invoiceSequence.upsert({
      where: {
        organizationId_year_documentType: {
          organizationId,
          year,
          documentType: "INVOICE",
        },
      },
      create: {
        organizationId,
        year,
        documentType: "INVOICE",
        currentValue: 1,
      },
      update: { currentValue: { increment: 1 } },
    });
    return `INV-${year}-${String(sequence.currentValue).padStart(6, "0")}`;
  }

  private async saleDetail(
    tx: Transaction | typeof prisma,
    tenant: TenantContext,
    saleId: string,
  ) {
    const sale = await tx.sale.findFirst({
      where: {
        id: saleId,
        organizationId: tenant.organizationId,
        ...(tenant.branchId ? { branchId: tenant.branchId } : {}),
      },
      include: {
        loyaltyAward: { select: { memberName: true, points: true, expiresAt: true } },
        items: {
          orderBy: { createdAt: "asc" },
          include: {
            staffProfile: { select: { id: true, displayName: true } },
          },
        },
        payments: {
          where: { status: "RECORDED" },
          orderBy: { recordedAt: "asc" },
        },
        creator: { select: { id: true, name: true } },
        branch: {
          select: {
            id: true,
            name: true,
            code: true,
            phone: true,
            address: true,
          },
        },
        organization: {
          select: {
            id: true,
            name: true,
            arabicName: true,
            phone: true,
            currency: true,
          },
        },
        refunds: {
          where: { status: "COMPLETED" },
          include: { items: true },
          orderBy: { createdAt: "desc" },
        },
        fiscalDocument: {
          select: {
            id: true,
            status: true,
            environment: true,
            currentReceiptNumber: true,
            totalReceiptNumber: true,
            internalData: true,
            receiptSignature: true,
            controlUnitDateTime: true,
            errorCode: true,
            errorMessage: true,
            acceptedAt: true,
          },
        },
      },
    });
    if (!sale)
      throw new NotFoundException({
        code: "SALE_NOT_FOUND",
        message: "Sale not found.",
      });
    if (hasPermission(tenant, "product.cost.read")) return sale;
    return {
      ...sale,
      items: sale.items.map((item) => ({ ...item, unitCostMinor: undefined })),
    };
  }

  private assertDiscount(
    tenant: TenantContext,
    discount?: DiscountInput | null,
  ) {
    if (
      discount &&
      ((discount.type === "FIXED" && discount.valueMinor > 0) ||
        (discount.type === "PERCENTAGE" && discount.basisPoints > 0)) &&
      !hasPermission(tenant, "sale.discount")
    ) {
      throw new ForbiddenException({
        code: "DISCOUNT_FORBIDDEN",
        message: "You do not have permission to apply discounts.",
      });
    }
  }

  private assertBranchScope(tenant: TenantContext, branchId?: string) {
    if (tenant.branchId && branchId && tenant.branchId !== branchId)
      throw new ForbiddenException({
        code: "BRANCH_SCOPE_VIOLATION",
        message: "The selected branch is outside your membership scope.",
      });
  }

  private async idempotent<T>(
    organizationId: string,
    operation: string,
    key: string,
    payload: unknown,
    work: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    const requestHash = hash(payload);
    const existing = await prisma.idempotencyRecord.findUnique({
      where: {
        organizationId_operation_key: { organizationId, operation, key },
      },
    });
    if (existing) {
      if (existing.requestHash !== requestHash)
        throw new ConflictException({
          code: "IDEMPOTENCY_KEY_REUSED",
          message: "The idempotency key was used with a different request.",
        });
      if (existing.responseBody !== null) return existing.responseBody as T;
      throw new ConflictException({
        code: "REQUEST_IN_PROGRESS",
        message: "This checkout is still processing.",
      });
    }
    try {
      return await this.serializable(async (tx) => {
        const record = await tx.idempotencyRecord.create({
          data: {
            organizationId,
            operation,
            key,
            requestHash,
            expiresAt: new Date(Date.now() + 86_400_000),
          },
        });
        const result = await work(tx);
        await tx.idempotencyRecord.update({
          where: { id: record.id },
          data: {
            responseCode: 201,
            responseBody: jsonValue(result),
          },
        });
        return result;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return this.idempotent(organizationId, operation, key, payload, work);
      }
      throw error;
    }
  }

  private async serializable<T>(
    work: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        return await prisma.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== "P2034" ||
          attempt === 4
        )
          throw error;
      }
    }
    throw new ConflictException({
      code: "CONCURRENT_SALE_UPDATE",
      message: "Sale data changed concurrently; retry checkout.",
    });
  }

  private audit(
    tx: Transaction,
    organizationId: string,
    userId: string,
    action: string,
    saleId: string,
    afterJson: object,
  ) {
    return tx.auditLog.create({
      data: {
        organizationId,
        userId,
        action,
        entityType: "Sale",
        entityId: saleId,
        afterJson,
      },
    });
  }
}
