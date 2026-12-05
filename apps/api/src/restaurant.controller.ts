import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { Prisma, prisma } from "@allshops/database";
import {
  idempotencyKeySchema,
  paginationSchema,
  quantitySchema,
} from "@allshops/contracts";
import { z } from "zod";
import { RequirePermission } from "./permissions.decorator.js";
import { InventoryService } from "./inventory.service.js";
import { printMoney, printPdfFile } from "./print-pdf.js";
import {
  kenyanMobile,
  RestaurantSmsService,
} from "./restaurant-sms.service.js";
import type { RequestContext } from "./security.types.js";
import { assertUuid, parseInput } from "./validation.js";

const id = z.string().uuid();
const positiveQuantity = quantitySchema.refine(
  (value) => new Prisma.Decimal(value).gt(0),
  "Enter a quantity greater than zero.",
);
const payPeriod = z
  .string()
  .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Choose a valid payroll month.");
const amount = z.number().int().min(0).max(2_147_483_647);
const loyaltyPolicy = z.object({
  loyaltyEnabled: z.boolean(),
  loyaltyStepMinor: z.number().int().min(100).max(2_147_483_647),
  loyaltyPointsPerStep: z.number().int().min(1).max(100),
  loyaltyExpiryDays: z.number().int().min(1).max(3650).nullable(),
});
const loyaltyFields = {
  loyaltyEnabled: true,
  loyaltyStepMinor: true,
  loyaltyPointsPerStep: true,
  loyaltyExpiryDays: true,
} as const;

function nairobiDate(value: Date) {
  return new Date(value.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
}
const tableInput = z.object({
  area: z.string().trim().min(1).max(50),
  name: z.string().trim().min(1).max(40),
  seats: z.number().int().min(1).max(100),
  column: z.number().int().min(1).max(8),
  row: z.number().int().min(1).max(30),
});
const tableUpdate = z.object({
  status: z.enum([
    "VACANT",
    "RESERVED",
    "OCCUPIED",
    "UNCLEAN",
    "OUT_OF_SERVICE",
  ]),
  waiterId: id.nullable().optional(),
  expectedUpdatedAt: z.string().datetime(),
});
const bookingInput = z.object({
  guest: z.string().trim().min(1).max(120),
  confirmationEmail: z.string().trim().email().max(254).optional(),
  confirmationPhone: kenyanMobile.optional(),
  partySize: z.number().int().min(1).max(100),
  tableId: id.optional(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
});

@Controller("organizations/:organizationId/restaurant")
export class RestaurantController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly sms: RestaurantSmsService,
  ) {}

  private async scope(req: RequestContext, branchId: string) {
    const { organizationId, branchId: assigned } = req.tenant!;
    assertUuid(branchId, "branchId");
    if (assigned && assigned !== branchId)
      throw new ForbiddenException(
        "This outlet is outside your branch access.",
      );
    const branch = await prisma.branch.findFirst({
      where: {
        id: branchId,
        organizationId,
        isActive: true,
        organization: { businessType: "RESTAURANT_CAFE" },
      },
      select: { id: true, name: true },
    });
    if (!branch) throw new NotFoundException("Restaurant outlet not found.");
    return { organizationId, branchId };
  }

  private audit(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    action: string,
    entityType: string,
    entityId: string,
  ) {
    return tx.auditLog.create({
      data: {
        organizationId: req.tenant!.organizationId,
        userId: req.user!.id,
        action,
        entityType,
        entityId,
      },
    });
  }

  @RequirePermission("sale.read")
  @Get("outlets")
  outlets(@Req() req: RequestContext) {
    return prisma.branch.findMany({
      where: {
        id: req.tenant!.branchId ?? undefined,
        organizationId: req.tenant!.organizationId,
        isActive: true,
        organization: { businessType: "RESTAURANT_CAFE" },
      },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
  }

  @RequirePermission("sale.read")
  @Get(":branchId/floor")
  @Header("Cache-Control", "private, no-store")
  async floor(@Req() req: RequestContext, @Param("branchId") branchId: string) {
    const scope = await this.scope(req, branchId);
    const [tables, bookings, waiters] = await prisma.$transaction([
      prisma.restaurantTable.findMany({
        where: scope,
        orderBy: [{ area: "asc" }, { row: "asc" }, { column: "asc" }],
        include: {
          sales: {
            where: { status: "HELD" },
            select: { id: true, orderStage: true, totalMinor: true },
          },
        },
      }),
      prisma.restaurantBooking.findMany({
        where: {
          ...scope,
          endsAt: { gt: new Date() },
          status: { in: ["WAITING", "RESERVED"] },
        },
        orderBy: { startsAt: "asc" },
        take: 100,
        include: {
          confirmation: { select: { status: true } },
          smsConfirmation: { select: { status: true } },
        },
      }),
      prisma.organizationUser.findMany({
        where: {
          organizationId: scope.organizationId,
          status: "ACTIVE",
          OR: [{ branchId }, { branchId: null }],
          user: { status: "ACTIVE" },
        },
        select: { userId: true, user: { select: { name: true } } },
      }),
    ]);
    return {
      tables,
      bookings,
      smsAvailable: this.sms.configured(),
      waiters: waiters.map(({ userId, user }) => ({
        id: userId,
        name: user.name,
      })),
    };
  }

  @RequirePermission("organization.update")
  @Post(":branchId/tables")
  async create(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    const input = parseInput(tableInput, body);
    return prisma
      .$transaction(async (tx) => {
        const table = await tx.restaurantTable.create({
          data: { ...scope, ...input },
        });
        await this.audit(
          tx,
          req,
          "RESTAURANT_TABLE_CREATED",
          "RestaurantTable",
          table.id,
        );
        return table;
      })
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ) {
          throw new ConflictException(
            "That table name or floor position is already in use in this area.",
          );
        }
        throw error;
      });
  }

  @RequirePermission("sale.hold")
  @Patch(":branchId/tables/:tableId")
  async update(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("tableId") tableId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    assertUuid(tableId, "tableId");
    const { expectedUpdatedAt, waiterId, status } = parseInput(
      tableUpdate,
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          if (
            waiterId &&
            !(await tx.organizationUser.findFirst({
              where: {
                organizationId: scope.organizationId,
                userId: waiterId,
                status: "ACTIVE",
                OR: [{ branchId }, { branchId: null }],
                user: { status: "ACTIVE" },
              },
            }))
          )
            throw new BadRequestException(
              "Select an active staff member assigned to this outlet.",
            );
          const result = await tx.restaurantTable.updateMany({
            where: {
              ...scope,
              id: tableId,
              updatedAt: new Date(expectedUpdatedAt),
              ...(status === "OCCUPIED"
                ? {}
                : { sales: { none: { status: "HELD" } } }),
            },
            data: { status, waiterId },
          });
          if (!result.count)
            throw new ConflictException(
              "The table changed or has an open bill. Refresh the floor.",
            );
          await this.audit(
            tx,
            req,
            "RESTAURANT_TABLE_UPDATED",
            "RestaurantTable",
            tableId,
          );
          return { updated: true };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("sale.hold")
  @Post(":branchId/bookings")
  async book(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    const { confirmationEmail, confirmationPhone, ...input } = parseInput(
      bookingInput,
      body,
    );
    if ((confirmationEmail || confirmationPhone) && !input.tableId)
      throw new BadRequestException(
        "Choose a table before requesting a reservation confirmation.",
      );
    if (confirmationPhone && !this.sms.configured())
      throw new BadRequestException("SMS is unavailable at the moment.");
    const startsAt = new Date(input.startsAt),
      endsAt = new Date(input.endsAt);
    if (endsAt <= startsAt || endsAt <= new Date())
      throw new BadRequestException("Choose a valid booking period.");
    return prisma
      .$transaction(
        async (tx) => {
          if (input.tableId) {
            const table = await tx.restaurantTable.findFirst({
              where: { ...scope, id: input.tableId },
            });
            if (
              !table ||
              table.status === "OUT_OF_SERVICE" ||
              table.seats < input.partySize
            )
              throw new BadRequestException(
                "Choose an available table with enough seats.",
              );
            if (
              await tx.restaurantBooking.findFirst({
                where: {
                  ...scope,
                  tableId: table.id,
                  status: "RESERVED",
                  startsAt: { lt: endsAt },
                  endsAt: { gt: startsAt },
                },
              })
            )
              throw new ConflictException(
                "This table already has a reservation during that period.",
              );
          }
          const booking = await tx.restaurantBooking.create({
            data: {
              ...scope,
              ...input,
              startsAt,
              endsAt,
              status: input.tableId ? "RESERVED" : "WAITING",
              ...(confirmationEmail && {
                confirmation: { create: { recipient: confirmationEmail } },
              }),
              ...(confirmationPhone && {
                smsConfirmation: { create: { phone: confirmationPhone } },
              }),
            },
          });
          await this.audit(
            tx,
            req,
            "RESTAURANT_BOOKING_CREATED",
            "RestaurantBooking",
            booking.id,
          );
          return booking;
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("sale.hold")
  @Patch(":branchId/bookings/:bookingId")
  async updateBooking(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("bookingId") bookingId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    assertUuid(bookingId, "bookingId");
    const { status, tableId } = parseInput(
      z.object({
        status: z.enum(["SEATED", "CANCELLED"]),
        tableId: id.optional(),
      }),
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          const booking = await tx.restaurantBooking.findFirst({
            where: {
              ...scope,
              id: bookingId,
              status: { in: ["WAITING", "RESERVED"] },
            },
          });
          if (!booking) throw new NotFoundException("Open booking not found.");
          const seatAt =
            status === "SEATED" ? (booking.tableId ?? tableId) : undefined;
          if (status === "SEATED") {
            if (!seatAt)
              throw new BadRequestException(
                "Choose a table before seating the guest.",
              );
            const now = new Date();
            const reserved = await tx.restaurantBooking.findFirst({
              where: {
                ...scope,
                id: { not: booking.id },
                tableId: seatAt,
                status: "RESERVED",
                startsAt: { lte: now },
                endsAt: { gt: now },
              },
            });
            if (reserved)
              throw new ConflictException(
                "The table has another active reservation.",
              );
            const claim = await tx.restaurantTable.updateMany({
              where: {
                ...scope,
                id: seatAt,
                seats: { gte: booking.partySize },
                status: { in: ["VACANT", "RESERVED"] },
                sales: { none: { status: "HELD" } },
              },
              data: { status: "OCCUPIED" },
            });
            if (!claim.count)
              throw new ConflictException(
                "Choose a clean table with enough seats and no open order.",
              );
          }
          await tx.restaurantBooking.update({
            where: { id: bookingId },
            data: { status, tableId: seatAt },
          });
          if (status === "CANCELLED") {
            await tx.restaurantReservationSms.updateMany({
              where: { bookingId, status: "PENDING" },
              data: { status: "SKIPPED" },
            });
            await tx.restaurantReservationMail.updateMany({
              where: { bookingId, status: "PENDING" },
              data: { status: "SKIPPED" },
            });
          }
          await this.audit(
            tx,
            req,
            `RESTAURANT_BOOKING_${status}`,
            "RestaurantBooking",
            bookingId,
          );
          return { updated: true };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  private concurrent(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2034"
    )
      throw new ConflictException("The floor changed. Refresh and try again.");
    throw error;
  }

  @RequirePermission("sale.hold")
  @Post(":branchId/bookings/:bookingId/retry-confirmation")
  async retryConfirmation(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("bookingId") bookingId: string,
  ) {
    const scope = await this.scope(req, branchId);
    assertUuid(bookingId, "bookingId");
    return prisma
      .$transaction(
        async (tx) => {
          const update = await tx.restaurantReservationMail.updateMany({
            where: {
              bookingId,
              status: "FAILED",
              booking: {
                ...scope,
                status: "RESERVED",
                startsAt: { gt: new Date() },
              },
            },
            data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date() },
          });
          if (!update.count)
            throw new ConflictException(
              "Only failed emails for upcoming reservations can be retried.",
            );
          await this.audit(
            tx,
            req,
            "RESTAURANT_CONFIRMATION_REQUEUED",
            "RestaurantBooking",
            bookingId,
          );
          return { queued: true };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("inventory.read")
  @Get(":branchId/kitchen-stock-options")
  async kitchenStockOptions(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    const { search, kind } = parseInput(
      z.object({
        search: z.string().trim().max(100).optional(),
        kind: z.enum(["menu", "ingredients"]),
      }),
      query,
    );
    const products = await prisma.product.findMany({
      where: {
        organizationId,
        isActive: true,
        type: kind === "menu" ? "NON_STOCK_ITEM" : "STOCK_ITEM",
        ...(kind === "ingredients" && { trackInventory: true }),
        ...(search && { name: { contains: search, mode: "insensitive" } }),
      },
      select: { id: true, name: true, unit: { select: { symbol: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: 50,
    });
    const locations = await prisma.stockLocation.findMany({
      where: { branchId, organizationId, isActive: true },
      select: { id: true, name: true, isDefault: true },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    });
    return { products, locations };
  }

  @RequirePermission("organization.update", "product.update")
  @Get(":branchId/menu-publications")
  async menuPublications(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    if (req.tenant!.branchId)
      throw new ForbiddenException(
        "Menu publishing requires head-office access.",
      );
    const { search } = parseInput(
      z.object({ search: z.string().trim().max(100).optional() }),
      query,
    );
    const [outlets, products] = await prisma.$transaction([
      prisma.branch.findMany({
        where: { organizationId, isActive: true },
        orderBy: { name: "asc" },
        select: { id: true, name: true },
      }),
      prisma.product.findMany({
        where: {
          organizationId,
          isActive: true,
          ...(search && { name: { contains: search, mode: "insensitive" } }),
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: 50,
        select: {
          id: true,
          name: true,
          sku: true,
          limitToPublishedOutlets: true,
          publishedOutlets: { select: { branchId: true } },
        },
      }),
    ]);
    return { outlets, products };
  }

  @RequirePermission("organization.update")
  @Get(":branchId/banquets")
  async banquets(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    const { page, pageSize } = parseInput(paginationSchema, query);
    const [items, total] = await prisma.$transaction([
      prisma.restaurantBanquet.findMany({
        where: scope,
        orderBy: [{ startsAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.restaurantBanquet.count({ where: scope }),
    ]);
    return { items, total, page, pageSize };
  }

  @RequirePermission("organization.update", "report.sales", "alert.manage")
  @Post(":branchId/management-brief")
  async publishBrief(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    const { date } = parseInput(z.object({ date: z.string().date() }), body);
    const start = new Date(`${date}T00:00:00+03:00`);
    const end = new Date(start.getTime() + 86_400_000);
    if (end > new Date())
      throw new BadRequestException("Choose a completed day in Nairobi time.");
    const bucket = { gte: start, lt: end };
    return prisma
      .$transaction(
        async (tx) => {
          const [sales, events, waste] = await Promise.all([
            tx.sale.count({
              where: {
                ...scope,
                status: "COMPLETED",
                orderCategory: "RESTAURANT_CAFE",
                completedAt: bucket,
              },
            }),
            tx.restaurantBanquet.count({
              where: {
                ...scope,
                status: { in: ["CONFIRMED", "COMPLETED"] },
                startsAt: bucket,
              },
            }),
            tx.stockMovement.count({
              where: {
                ...scope,
                movementType: "KITCHEN_WASTE",
                occurredAt: bucket,
              },
            }),
          ]);
          const key = {
            organizationId_dedupeKey: {
              organizationId: scope.organizationId,
              dedupeKey: `RESTAURANT_BRIEF:${branchId}:${date}`,
            },
          };
          const message = `${sales} restaurant sales, ${events} confirmed or completed events and ${waste} kitchen waste entries. Open outlet reports for details.`;
          const alert = await tx.operationalAlert.upsert({
            where: key,
            create: {
              ...scope,
              dedupeKey: key.organizationId_dedupeKey.dedupeKey,
              type: "RESTAURANT_BRIEF",
              title: `Restaurant summary for ${date}`,
              message,
            },
            update: {
              message,
              status: "OPEN",
              resolvedAt: null,
              acknowledgedAt: null,
              acknowledgedBy: null,
            },
          });
          await this.audit(
            tx,
            req,
            "RESTAURANT_MANAGEMENT_BRIEF_PUBLISHED",
            "OperationalAlert",
            alert.id,
          );
          return { id: alert.id, message };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("organization.update")
  @Get(":branchId/loyalty-policy")
  async readLoyaltyPolicy(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    if (req.tenant!.branchId)
      throw new ForbiddenException(
        "Loyalty policy requires head-office access.",
      );
    return prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: loyaltyFields,
    });
  }

  @RequirePermission("organization.update")
  @Patch(":branchId/loyalty-policy")
  async saveLoyaltyPolicy(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Body() body: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    if (req.tenant!.branchId)
      throw new ForbiddenException(
        "Loyalty policy requires head-office access.",
      );
    const input = parseInput(loyaltyPolicy, body);
    return prisma.$transaction(async (tx) => {
      const policy = await tx.organization.update({
        where: { id: organizationId },
        data: input,
        select: loyaltyFields,
      });
      await this.audit(
        tx,
        req,
        "RESTAURANT_LOYALTY_POLICY_UPDATED",
        "Organization",
        organizationId,
      );
      return policy;
    });
  }

  @RequirePermission("organization.update", "staff.update")
  @Get(":branchId/payroll")
  @Header("Cache-Control", "private, no-store")
  async payroll(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    const { period } = parseInput(z.object({ period: payPeriod }), query);
    const [staff, entries, attendance] = await prisma.$transaction([
      prisma.staffProfile.findMany({
        where: {
          organizationId,
          isActive: true,
          branches: { some: { branchId, isActive: true } },
        },
        orderBy: { displayName: "asc" },
        select: { id: true, displayName: true, employeeNumber: true },
      }),
      prisma.restaurantPayrollEntry.findMany({
        where: { branchId, period },
        include: { staff: { select: { displayName: true } } },
        orderBy: { staff: { displayName: "asc" } },
      }),
      prisma.restaurantAttendance.findMany({
        where: { branchId, workDate: { startsWith: period } },
        include: { staff: { select: { displayName: true } } },
        orderBy: [{ workDate: "desc" }, { staff: { displayName: "asc" } }],
      }),
    ]);
    return { staff, entries, attendance };
  }

  @RequirePermission("organization.update", "staff.update")
  @Patch(":branchId/payroll/:staffId")
  async savePay(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
    @Body() body: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    assertUuid(staffId, "staffId");
    const { expectedUpdatedAt, ...input } = parseInput(
      z.object({
        period: payPeriod,
        basicMinor: amount,
        extraMinor: amount,
        taxMinor: amount,
        statutoryMinor: amount,
        advanceMinor: amount,
        expectedUpdatedAt: z.string().datetime().nullable(),
      }),
      body,
    );
    const gross = input.basicMinor + input.extraMinor;
    const netMinor =
      gross - input.taxMinor - input.statutoryMinor - input.advanceMinor;
    if (gross > 2_147_483_647 || netMinor < 0)
      throw new BadRequestException(
        "Check the gross pay and deduction amounts.",
      );
    return prisma
      .$transaction(
        async (tx) => {
          await this.requireOutletStaff(tx, organizationId, branchId, staffId);
          const key = { staffId_period: { staffId, period: input.period } };
          const existing = await tx.restaurantPayrollEntry.findUnique({
            where: key,
          });
          if (existing && existing.branchId !== branchId)
            throw new ConflictException(
              "This staff member has payroll at another outlet for this month.",
            );
          if (existing?.approvedAt)
            throw new ConflictException(
              "Approved payroll entries cannot be edited.",
            );
          if ((existing?.updatedAt.toISOString() ?? null) !== expectedUpdatedAt)
            throw new ConflictException(
              "Payroll has changed. Reload this month before saving.",
            );
          const entry = await tx.restaurantPayrollEntry.upsert({
            where: key,
            create: { ...input, staffId, branchId, netMinor },
            update: { ...input, netMinor },
          });
          await this.audit(
            tx,
            req,
            "RESTAURANT_PAYROLL_DRAFT_SAVED",
            "RestaurantPayrollEntry",
            entry.id,
          );
          return entry;
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("organization.update", "staff.update")
  @Post(":branchId/payroll/:entryId/approve")
  async approvePay(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("entryId") entryId: string,
    @Body() body: unknown,
  ) {
    await this.scope(req, branchId);
    assertUuid(entryId, "entryId");
    const { expectedUpdatedAt } = parseInput(
      z.object({ expectedUpdatedAt: z.string().datetime() }),
      body,
    );
    return prisma.$transaction(async (tx) => {
      const approved = await tx.restaurantPayrollEntry.updateMany({
        where: {
          id: entryId,
          branchId,
          approvedAt: null,
          updatedAt: new Date(expectedUpdatedAt),
        },
        data: { approvedAt: new Date() },
      });
      if (!approved.count)
        throw new ConflictException(
          "The entry has changed or is already approved. Reload payroll.",
        );
      await this.audit(
        tx,
        req,
        "RESTAURANT_PAYROLL_APPROVED",
        "RestaurantPayrollEntry",
        entryId,
      );
      return { approved: true };
    });
  }

  @RequirePermission("organization.update", "staff.update")
  @Patch(":branchId/attendance/:staffId")
  async attendance(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
    @Body() body: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    assertUuid(staffId, "staffId");
    const input = parseInput(
      z.object({
        startedAt: z.string().datetime(),
        endedAt: z.string().datetime(),
        breakMinutes: z.number().int().min(0).max(1439),
      }),
      body,
    );
    const startedAt = new Date(input.startedAt);
    const endedAt = new Date(input.endedAt);
    const minutes = (endedAt.getTime() - startedAt.getTime()) / 60_000;
    if (
      minutes <= input.breakMinutes ||
      minutes > 24 * 60 ||
      endedAt > new Date()
    )
      throw new BadRequestException(
        "Enter a completed shift of up to 24 hours with a break shorter than the shift.",
      );
    const workDate = nairobiDate(startedAt);
    return prisma
      .$transaction(
        async (tx) => {
          await this.requireOutletStaff(tx, organizationId, branchId, staffId);
          const key = { staffId_workDate: { staffId, workDate } };
          const existing = await tx.restaurantAttendance.findUnique({
            where: key,
          });
          if (existing && existing.branchId !== branchId)
            throw new ConflictException(
              "Attendance for this date exists at another outlet.",
            );
          const entry = await tx.restaurantAttendance.upsert({
            where: key,
            create: {
              branchId,
              staffId,
              workDate,
              startedAt,
              endedAt,
              breakMinutes: input.breakMinutes,
            },
            update: { startedAt, endedAt, breakMinutes: input.breakMinutes },
          });
          await this.audit(
            tx,
            req,
            "RESTAURANT_ATTENDANCE_SAVED",
            "RestaurantAttendance",
            entry.id,
          );
          return entry;
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  private async requireOutletStaff(
    tx: Prisma.TransactionClient,
    organizationId: string,
    branchId: string,
    staffId: string,
  ) {
    if (
      !(await tx.staffBranch.findFirst({
        where: {
          branchId,
          organizationId,
          staffProfileId: staffId,
          isActive: true,
          staffProfile: { isActive: true },
        },
      }))
    )
      throw new NotFoundException(
        "Choose a staff member assigned to this outlet.",
      );
  }

  @RequirePermission("organization.update")
  @Post(":branchId/banquets")
  async quoteBanquet(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    const text = z.string().trim().min(2).max(120);
    const input = parseInput(
      z.object({
        title: text,
        organizer: text,
        room: text,
        guests: z.number().int().min(1).max(50_000),
        startsAt: z.string().datetime(),
        endsAt: z.string().datetime(),
        seating: z.enum([
          "Theatre",
          "Classroom",
          "Banquet rounds",
          "Boardroom",
          "Reception",
          "Custom",
        ]),
        packageName: text,
        catering: z.string().trim().min(2).max(2000).optional(),
        rateUnit: z.enum(["HOUR", "DAY", "GUEST", "EVENT"]),
        rateMinor: z.number().int().min(0).max(2_147_483_647),
      }),
      body,
    );
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    const duration = endsAt.getTime() - startsAt.getTime();
    if (duration <= 0 || duration > 31 * 86_400_000 || startsAt <= new Date())
      throw new BadRequestException(
        "Choose a future event period of up to 31 days.",
      );
    const units =
      input.rateUnit === "HOUR"
        ? Math.ceil(duration / 3_600_000)
        : input.rateUnit === "DAY"
          ? Math.ceil(duration / 86_400_000)
          : input.rateUnit === "GUEST"
            ? input.guests
            : 1;
    const totalMinor = units * input.rateMinor;
    if (totalMinor > 2_147_483_647)
      throw new BadRequestException("The quote exceeds the supported amount.");
    return prisma.$transaction(async (tx) => {
      const quote = await tx.restaurantBanquet.create({
        data: {
          ...scope,
          ...input,
          startsAt,
          endsAt,
          units,
          totalMinor,
          roomKey: input.room.toLowerCase().replace(/\s+/g, " "),
        },
      });
      await this.audit(
        tx,
        req,
        "RESTAURANT_BANQUET_QUOTED",
        "RestaurantBanquet",
        quote.id,
      );
      return quote;
    });
  }

  @RequirePermission("organization.update")
  @Get(":branchId/banquets/:eventId/quote.pdf")
  async banquetPdf(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("eventId") eventId: string,
  ) {
    const scope = await this.scope(req, branchId);
    assertUuid(eventId, "eventId");
    const event = await prisma.restaurantBanquet.findFirst({
      where: { ...scope, id: eventId },
      include: {
        branch: {
          select: { name: true, organization: { select: { name: true } } },
        },
      },
    });
    if (!event) throw new NotFoundException("Banquet event not found.");
    const time = new Intl.DateTimeFormat("en-KE", {
      timeZone: "Africa/Nairobi",
      dateStyle: "medium",
      timeStyle: "short",
    });
    const reference = event.id.slice(0, 8).toUpperCase();
    return printPdfFile(`banquet-${reference}`, {
      title: "Banquet quotation",
      organization: event.branch.organization.name,
      context: `${event.branch.name} / ${reference} / ${event.status}`,
      summary: [
        ["Event", event.title],
        ["Prepared for", event.organizer],
        ["Room", event.room],
        ["From (Nairobi)", time.format(event.startsAt)],
        ["Until (Nairobi)", time.format(event.endsAt)],
        ["Guests", event.guests],
        ["Seating", event.seating],
      ],
      headers: ["Package", "Rate per", "Units", "Rate", "Total"],
      rows: [
        [
          event.packageName,
          event.rateUnit.toLowerCase(),
          event.units,
          printMoney(event.rateMinor),
          printMoney(event.totalMinor),
        ],
      ],
      closingNote: event.catering
        ? `Catering: ${event.catering.slice(0, 175)}. Quotation for planning purposes.`
        : "Quotation for planning purposes.",
    });
  }

  @RequirePermission("organization.update")
  @Patch(":branchId/banquets/:eventId")
  async updateBanquet(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("eventId") eventId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    assertUuid(eventId, "eventId");
    const { status } = parseInput(
      z.object({ status: z.enum(["CONFIRMED", "COMPLETED", "CANCELLED"]) }),
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          const event = await tx.restaurantBanquet.findFirst({
            where: { ...scope, id: eventId },
          });
          if (!event) throw new NotFoundException("Banquet event not found.");
          if (event.status === status) return event;
          const now = new Date();
          const valid =
            status === "CONFIRMED"
              ? event.status === "QUOTED" && event.startsAt > now
              : status === "COMPLETED"
                ? event.status === "CONFIRMED" && event.startsAt <= now
                : ["QUOTED", "CONFIRMED"].includes(event.status);
          if (!valid)
            throw new ConflictException(
              "The event cannot move to this status.",
            );
          if (
            status === "CONFIRMED" &&
            (await tx.restaurantBanquet.count({
              where: {
                ...scope,
                id: { not: eventId },
                roomKey: event.roomKey,
                status: "CONFIRMED",
                startsAt: { lt: event.endsAt },
                endsAt: { gt: event.startsAt },
              },
            }))
          )
            throw new ConflictException(
              "This room already has a confirmed event during that period.",
            );
          const updated = await tx.restaurantBanquet.update({
            where: { id: eventId },
            data: { status },
          });
          await this.audit(
            tx,
            req,
            `RESTAURANT_BANQUET_${status}`,
            "RestaurantBanquet",
            eventId,
          );
          return updated;
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("organization.update", "product.update")
  @Patch(":branchId/menu-publications/:productId")
  async publishProduct(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("productId") productId: string,
    @Body() body: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    if (req.tenant!.branchId)
      throw new ForbiddenException(
        "Menu publishing requires head-office access.",
      );
    assertUuid(productId, "productId");
    const { outlets } = parseInput(
      z.object({ outlets: z.array(id).max(100).nullable() }),
      body,
    );
    if (outlets && new Set(outlets).size !== outlets.length)
      throw new BadRequestException("Choose each outlet only once.");
    return prisma
      .$transaction(
        async (tx) => {
          if (
            outlets &&
            (await tx.branch.count({
              where: { organizationId, id: { in: outlets }, isActive: true },
            })) !== outlets.length
          ) {
            throw new BadRequestException(
              "Choose active outlets from this business.",
            );
          }
          const product = await tx.product.updateMany({
            where: { id: productId, organizationId, isActive: true },
            data: { limitToPublishedOutlets: outlets !== null },
          });
          if (!product.count)
            throw new NotFoundException("Active product not found.");
          await tx.restaurantMenuOutlet.deleteMany({ where: { productId } });
          if (outlets?.length)
            await tx.restaurantMenuOutlet.createMany({
              data: outlets.map((outlet) => ({ productId, branchId: outlet })),
            });
          await this.audit(
            tx,
            req,
            "RESTAURANT_MENU_PUBLISHED",
            "Product",
            productId,
          );
          return { productId, outlets };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("inventory.read", "product.update")
  @Get(":branchId/recipes/:productId")
  async recipe(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("productId") productId: string,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    assertUuid(productId, "productId");
    const menuItem = await prisma.product.findFirst({
      where: {
        id: productId,
        organizationId,
        isActive: true,
        type: "NON_STOCK_ITEM",
      },
      select: {
        restaurantRecipe: {
          select: {
            quantity: true,
            ingredient: {
              select: {
                id: true,
                name: true,
                unit: { select: { symbol: true } },
              },
            },
          },
        },
      },
    });
    if (!menuItem)
      throw new NotFoundException("Choose an active non-stock menu item.");
    return menuItem.restaurantRecipe;
  }

  @RequirePermission("inventory.read", "product.update", "organization.update")
  @Patch(":branchId/recipes/:productId")
  async saveRecipe(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("productId") productId: string,
    @Body() body: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    if (req.tenant!.branchId)
      throw new ForbiddenException(
        "Recipes are shared across outlets and require head-office access.",
      );
    assertUuid(productId, "productId");
    const { ingredients } = parseInput(
      z.object({
        ingredients: z
          .array(z.object({ productId: id, quantity: positiveQuantity }))
          .max(60),
      }),
      body,
    );
    const ids = ingredients.map((ingredient) => ingredient.productId);
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException(
        "Combine duplicate ingredients into one line.",
      );
    return prisma
      .$transaction(
        async (tx) => {
          const menuItem = await tx.product.findFirst({
            where: {
              id: productId,
              organizationId,
              isActive: true,
              type: "NON_STOCK_ITEM",
            },
            select: { id: true },
          });
          if (!menuItem)
            throw new NotFoundException(
              "Choose an active non-stock menu item.",
            );
          const valid = await tx.product.count({
            where: {
              id: { in: ids },
              organizationId,
              isActive: true,
              trackInventory: true,
              type: "STOCK_ITEM",
            },
          });
          if (valid !== ids.length)
            throw new BadRequestException(
              "Each ingredient must be an active tracked stock item.",
            );
          await tx.restaurantRecipeIngredient.deleteMany({
            where: { menuProductId: productId },
          });
          if (ingredients.length)
            await tx.restaurantRecipeIngredient.createMany({
              data: ingredients.map((ingredient) => ({
                menuProductId: productId,
                ingredientId: ingredient.productId,
                quantity: ingredient.quantity,
              })),
            });
          await this.audit(
            tx,
            req,
            "RESTAURANT_RECIPE_UPDATED",
            "Product",
            productId,
          );
          return { productId, count: ingredients.length };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("inventory.adjust")
  @Post(":branchId/kitchen-waste")
  async recordWaste(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: unknown,
  ) {
    await this.scope(req, branchId);
    const input = parseInput(
      z.object({
        locationId: id,
        productId: id,
        quantity: positiveQuantity,
        reason: z.string().trim().min(3).max(250),
      }),
      body,
    );
    return this.inventory.kitchenWaste(
      req.tenant!,
      req.user!.id,
      { ...input, branchId },
      parseInput(idempotencyKeySchema, key),
    );
  }

  @RequirePermission("sale.read")
  @Get(":branchId/kitchen")
  @Header("Cache-Control", "private, no-store")
  async kitchen(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    const { stage, station, page, pageSize } = parseInput(
      paginationSchema.extend({
        stage: z.enum(["PLACED", "IN_PROGRESS", "READY", "FULFILLED"]),
        station: z.string().trim().min(1).max(40).optional(),
      }),
      query,
    );
    const active: Prisma.SaleWhereInput = {
      ...scope,
      status: "HELD",
      orderCategory: "RESTAURANT_CAFE",
    };
    const lineFilter = station
      ? { kitchenStation: station === "General" ? null : station }
      : {};
    const where: Prisma.SaleWhereInput = {
      ...active,
      orderStage: stage,
      items: { some: lineFilter },
    };
    const [items, total, inUse, configured] = await prisma.$transaction([
      prisma.sale.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          orderReference: true,
          orderChannel: true,
          notes: true,
          items: {
            where: lineFilter,
            select: {
              id: true,
              productNameSnapshot: true,
              variantNameSnapshot: true,
              quantity: true,
              kitchenStation: true,
            },
          },
        },
      }),
      prisma.sale.count({ where }),
      prisma.saleItem.findMany({
        where: { sale: active },
        distinct: ["kitchenStation"],
        select: { kitchenStation: true },
      }),
      prisma.restaurantKitchenRoute.findMany({
        where: { branchId },
        distinct: ["station"],
        select: { station: true },
      }),
    ]);
    const configuredStations = configured.map((route) => route.station).sort();
    const stations = [
      ...new Set([
        "General",
        ...inUse.map((item) => item.kitchenStation ?? "General"),
        ...configuredStations,
      ]),
    ];
    return {
      items,
      total,
      page,
      pageSize,
      stations: stations.sort(),
      configuredStations,
    };
  }

  @RequirePermission("organization.update")
  @Get(":branchId/kitchen-routes")
  async kitchenRoutes(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    const [categories, routes] = await prisma.$transaction([
      prisma.category.findMany({
        where: { organizationId, isActive: true },
        select: { id: true, name: true, parent: { select: { name: true } } },
        orderBy: { name: "asc" },
      }),
      prisma.restaurantKitchenRoute.findMany({
        where: { branchId },
        select: { categoryId: true, station: true },
      }),
    ]);
    return { categories, routes };
  }

  @RequirePermission("sale.hold")
  @Patch(":branchId/kitchen/:saleId/items/:itemId")
  async rerouteKitchenItem(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("saleId") saleId: string,
    @Param("itemId") itemId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    assertUuid(saleId, "saleId");
    assertUuid(itemId, "itemId");
    const stationName = z.string().trim().min(1).max(40).nullable();
    const { station, previousStation } = parseInput(
      z.object({ station: stationName, previousStation: stationName }),
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          if (
            station &&
            !(await tx.restaurantKitchenRoute.count({
              where: { branchId, station },
            }))
          ) {
            throw new BadRequestException(
              "Choose a configured kitchen station.",
            );
          }
          const updated = await tx.saleItem.updateMany({
            where: {
              id: itemId,
              saleId,
              organizationId: scope.organizationId,
              kitchenStation: previousStation,
              sale: {
                ...scope,
                status: "HELD",
                orderCategory: "RESTAURANT_CAFE",
                orderStage: { in: ["PLACED", "IN_PROGRESS"] },
              },
            },
            data: { kitchenStation: station },
          });
          if (!updated.count)
            throw new ConflictException(
              "The ticket or station has changed. Refresh the kitchen queue.",
            );
          await this.audit(
            tx,
            req,
            "RESTAURANT_KITCHEN_ITEM_REROUTED",
            "SaleItem",
            itemId,
          );
          return { itemId, station };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("organization.update")
  @Patch(":branchId/kitchen-routes/:categoryId")
  async setKitchenRoute(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("categoryId") categoryId: string,
    @Body() body: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    assertUuid(categoryId, "categoryId");
    const { station } = parseInput(
      z.object({
        station: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .refine(
            (value) => value.toLowerCase() !== "general",
            "Choose General to clear the station.",
          )
          .nullable(),
      }),
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          const category = await tx.category.findFirst({
            where: { id: categoryId, organizationId, isActive: true },
            select: { id: true },
          });
          if (!category)
            throw new NotFoundException("Active menu category not found.");
          if (station) {
            await tx.restaurantKitchenRoute.upsert({
              where: { branchId_categoryId: { branchId, categoryId } },
              create: { branchId, categoryId, station },
              update: { station },
            });
          } else {
            await tx.restaurantKitchenRoute.deleteMany({
              where: { branchId, categoryId },
            });
          }
          await this.audit(
            tx,
            req,
            "RESTAURANT_KITCHEN_ROUTE_UPDATED",
            "Branch",
            branchId,
          );
          return { categoryId, station };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("sale.read")
  @Get(":branchId/delivery")
  @Header("Cache-Control", "private, no-store")
  async deliveries(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
  ) {
    const scope = await this.scope(req, branchId);
    return prisma.sale.findMany({
      where: {
        ...scope,
        orderCategory: "RESTAURANT_CAFE",
        orderChannel: "Delivery",
        status: "HELD",
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 100,
      select: {
        id: true,
        orderReference: true,
        orderStage: true,
        customerName: true,
        restaurantDelivery: true,
      },
    });
  }

  @RequirePermission("sale.read", "customer.read")
  @Post(":branchId/delivery/customer-lookup")
  @Header("Cache-Control", "private, no-store")
  async deliveryCustomer(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    const { phone } = parseInput(
      z.object({
        phone: z
          .string()
          .trim()
          .min(9)
          .max(25)
          .regex(/^[+\d ().-]+$/),
      }),
      body,
    );
    const match = phone
      .replace(/[ ().-]/g, "")
      .match(/^(?:\+?254|0)([1-9]\d{8})$/);
    if (!match)
      throw new BadRequestException(
        "Enter a Kenyan phone number, such as 0712 345 678.",
      );
    const number = match[1];
    const numbers = [
      ...new Set([phone, `0${number}`, `254${number}`, `+254${number}`]),
    ];
    const customers = await prisma.customer.findMany({
      where: {
        organizationId: scope.organizationId,
        isActive: true,
        phone: { in: numbers },
      },
      orderBy: { name: "asc" },
      take: 11,
      select: { id: true, name: true },
    });
    if (customers.length > 10)
      throw new ConflictException(
        "Multiple customer records share this number. Review the customer profiles.",
      );
    const orders = await prisma.sale.findMany({
      where: {
        ...scope,
        orderCategory: "RESTAURANT_CAFE",
        orderChannel: "Delivery",
        status: "COMPLETED",
        OR: [
          { customerPhone: { in: numbers } },
          { customerId: { in: customers.map((customer) => customer.id) } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: {
        id: true,
        customerName: true,
        orderReference: true,
        invoiceNumber: true,
        totalMinor: true,
        createdAt: true,
        restaurantDelivery: { select: { address: true } },
      },
    });
    return { customers, orders };
  }

  @RequirePermission("sale.hold")
  @Patch(":branchId/delivery/:saleId")
  async dispatch(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("saleId") saleId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    assertUuid(saleId, "saleId");
    const input = parseInput(
      z.object({
        address: z.string().trim().min(4).max(400),
        driverId: id,
        dispatch: z.boolean().default(false),
      }),
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          const sale = await tx.sale.findFirst({
            where: {
              ...scope,
              id: saleId,
              orderCategory: "RESTAURANT_CAFE",
              orderChannel: "Delivery",
              status: "HELD",
            },
            include: { restaurantDelivery: true },
          });
          if (!sale)
            throw new NotFoundException("Open delivery order not found.");
          if (
            sale.orderStage === "FULFILLED" ||
            sale.restaurantDelivery?.dispatchedAt
          )
            throw new ConflictException(
              "This delivery has already left the outlet.",
            );
          if (input.dispatch && sale.orderStage !== "READY")
            throw new ConflictException(
              "The kitchen must mark the order ready before dispatch.",
            );
          const driver = await tx.organizationUser.findFirst({
            where: {
              organizationId: scope.organizationId,
              userId: input.driverId,
              status: "ACTIVE",
              OR: [{ branchId }, { branchId: null }],
              user: { status: "ACTIVE" },
            },
          });
          if (!driver)
            throw new BadRequestException(
              "Select an active staff member assigned to this outlet.",
            );
          const details = {
            driverId: input.driverId,
            address: input.address,
            dispatchedAt: input.dispatch ? new Date() : null,
          };
          const delivery = await tx.restaurantDelivery.upsert({
            where: { saleId },
            create: { saleId, ...details },
            update: details,
          });
          await this.audit(
            tx,
            req,
            input.dispatch
              ? "RESTAURANT_DELIVERY_DISPATCHED"
              : "RESTAURANT_DRIVER_ASSIGNED",
            "Sale",
            saleId,
          );
          return delivery;
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }
}
