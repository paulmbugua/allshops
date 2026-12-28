import { createHash } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Body,
  Query,
  Req,
} from "@nestjs/common";
import { Prisma, prisma } from "@allshops/database";
import { z } from "zod";
import { RequirePermission } from "./permissions.decorator.js";
import type { RequestContext } from "./security.types.js";
import { parseInput, assertUuid } from "./validation.js";

const today = () => new Date(Date.now() + 10800000).toISOString().slice(0, 10);
const optional = z.string().trim().min(1).max(120).nullish();
const date = z.string().date();
const amount = z.number().int().positive().max(2147483647);
const reading = z.number().int().min(0).max(99999999);
const vehicle = z
  .object({
    plate: z
      .string()
      .trim()
      .toUpperCase()
      .transform((s) => s.replace(/[ -]/g, ""))
      .pipe(z.string().regex(/^[A-Z0-9]{3,18}$/)),
    model: z.string().trim().min(2).max(100),
    vin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9-]{4,32}$/)
      .nullish(),
    ownership: z.enum(["OWNED", "LEASED", "FINANCED", "HIRED"]),
    driver: optional,
    fuel: z.enum(["DIESEL", "PETROL", "HYBRID", "ELECTRIC", "OTHER"]),
    status: z.enum(["ACTIVE", "IN_SERVICE", "GROUNDED", "RETIRED"]),
    acquisitionMinor: amount.nullish(),
    budgetMinor: amount.nullish(),
    serviceKm: reading.nullish(),
    serviceDate: date.nullish(),
    insuranceDate: date.nullish(),
    inspectionDate: date.nullish(),
    permitDate: date.nullish(),
    notes: z.string().trim().max(600).nullish(),
  })
  .strict();
const kinds = [
  "FUEL",
  "CHARGING",
  "SERVICE",
  "REPAIR",
  "TYRES",
  "PARTS",
  "INSURANCE",
  "INSPECTION",
  "PERMIT",
  "PARKING",
  "TOLL",
  "WASH",
  "TRACKING",
  "LEASE",
  "FINANCE_INTEREST",
  "RECOVERY",
  "ACCIDENT",
  "DRIVER_ALLOWANCE",
  "OTHER",
  "TRIP",
  "ODOMETER",
  "INCIDENT",
  "CHECKLIST",
] as const;
const activity = ["TRIP", "ODOMETER", "INCIDENT", "CHECKLIST"];
const entry = z
  .object({
    kind: z.enum(kinds),
    date: date.refine((v) => v <= today()),
    km: reading.nullish(),
    amountMinor: amount.nullish(),
    paymentMethod: z
      .enum(["CASH", "CARD", "BANK_TRANSFER", "OTHER", "MPESA"])
      .nullish(),
    quantityMilli: amount.nullish(),
    fullTank: z.boolean().default(false),
    driver: optional,
    vendor: optional,
    reference: z.string().trim().min(2).max(80).toUpperCase().nullish(),
    notes: z.string().trim().max(600).nullish(),
    serviceKm: reading.nullish(),
    serviceDate: date.nullish(),
    renewalDate: date.nullish(),
    attachmentUrl: z.string().url().startsWith("https://").max(500).nullish(),
  })
  .strict();
function scope(req: RequestContext) {
  const { organizationId, branchId } = req.tenant!;
  return { organizationId, ...(branchId ? { branchId } : {}) };
}
function audit(
  tx: Prisma.TransactionClient,
  req: RequestContext,
  id: string,
  action: string,
  afterJson: object,
) {
  return tx.auditLog.create({
    data: {
      organizationId: req.tenant!.organizationId,
      userId: req.user!.id,
      entityId: id,
      entityType: "FleetVehicle",
      action,
      afterJson,
    },
  });
}
function invalid(message: string): never {
  throw new BadRequestException(message);
}
function normalize(v: z.infer<typeof vehicle>) {
  return {
    ...v,
    vin: v.vin ?? null,
    driver: v.driver ?? null,
    budgetMinor: v.budgetMinor ?? null,
    acquisitionMinor: v.acquisitionMinor ?? null,
    serviceDate: v.serviceDate ?? null,
    serviceKm: v.serviceKm ?? null,
    insuranceDate: v.insuranceDate ?? null,
    inspectionDate: v.inspectionDate ?? null,
    permitDate: v.permitDate ?? null,
    notes: v.notes ?? null,
  };
}
@Controller("organizations/:organizationId/fleet")
export class FleetController {
  @RequirePermission("expense.read")
  @Get()
  async list(@Req() req: RequestContext, @Query("month") value?: string) {
    const month = parseInput(
      z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      value ?? today().slice(0, 7),
    );
    const where = scope(req);
    const vehicles = await prisma.fleetVehicle.findMany({
      where,
      orderBy: { plate: "asc" },
      include: {
        branch: { select: { name: true } },
        entries: {
          omit: { requestHash: true, requestId: true },
          where: { date: { startsWith: month } },
          orderBy: [{ date: "desc" }, { createdAt: "desc" }],
          include: {
            expense: {
              select: {
                amountMinor: true,
                status: true,
                paymentMethod: true,
                attachmentUrl: true,
              },
            },
          },
        },
      },
    });
    return {
      month,
      today: today(),
      kinds,
      activity,
      vehicles: vehicles.map((v) => {
        const entries = v.entries;
        const spend = entries.reduce(
          (n, e) =>
            n + (e.expense?.status === "RECORDED" ? e.expense.amountMinor : 0),
          0,
        );
        const distance = entries.reduce(
          (n, e) => n + (e.km == null ? 0 : e.km - e.previousKm),
          0,
        );
        const alerts: string[] = [];
        const now = today();
        for (const [key, d] of [
          ["Service", v.serviceDate],
          ["Insurance", v.insuranceDate],
          ["Inspection", v.inspectionDate],
          ["Permit", v.permitDate],
        ] as const) {
          if (!d) continue;
          const days = Math.round((Date.parse(d) - Date.parse(now)) / 86400000);
          if (days <= 30)
            alerts.push(
              key +
                (days < 0
                  ? " overdue"
                  : days === 0
                    ? " due today"
                    : " due in " + days + " days"),
            );
        }
        if (!v.insuranceDate) alerts.push("Insurance date missing");
        if (!v.serviceDate && v.serviceKm == null)
          alerts.push("Service schedule missing");
        if (v.serviceKm != null && v.serviceKm - v.km <= 500)
          alerts.push(
            v.km >= v.serviceKm
              ? "Service due by mileage"
              : "Service in " + (v.serviceKm - v.km) + " km",
          );
        if (v.budgetMinor && spend >= v.budgetMinor)
          alerts.push("Monthly budget reached");
        const fuel = entries.filter((e) => e.kind === "FUEL").reverse();
        const first = fuel.findIndex((e) => e.fullTank),
          last = fuel.map((e) => e.fullTank).lastIndexOf(true);
        const kmPerLitre =
          first >= 0 && last > first
            ? ((fuel[last]!.km! - fuel[first]!.km!) * 1000) /
              fuel
                .slice(first + 1, last + 1)
                .reduce((sum, e) => sum + e.quantityMilli!, 0)
            : null;
        return {
          ...v,
          alerts: v.status === "RETIRED" ? [] : alerts,
          spend,
          distance,
          kmPerLitre,
        };
      }),
    };
  }
  @RequirePermission("expense.read", "expense.create")
  @Post()
  create(@Req() req: RequestContext, @Body() body: unknown) {
    const { branchId, km, ...input } = parseInput(
      vehicle.extend({ branchId: z.string().uuid(), km: reading }),
      body,
    );
    const { organizationId } = scope(req);
    return prisma.$transaction(async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { id: branchId, organizationId, isActive: true },
      });
      if (
        !branch ||
        (req.tenant!.branchId && req.tenant!.branchId !== branchId)
      )
        throw new NotFoundException(
          "Choose an active branch in your business.",
        );
      const row = await tx.fleetVehicle.create({
        data: {
          ...normalize(input),
          organizationId,
          branchId,
          openingKm: km,
          km,
        },
      });
      await audit(tx, req, row.id, "FLEET_REGISTERED", {
        branchId,
        plate: row.plate,
        km,
      });
      return row;
    });
  }
  @RequirePermission("expense.read", "expense.create")
  @Patch(":id")
  update(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const { revision, ...input } = parseInput(
      vehicle.extend({ revision: z.number().int().nonnegative() }),
      body,
    );
    return prisma.$transaction(async (tx) => {
      const where = { ...scope(req), id: assertUuid(id, "vehicle"), revision };
      const old = await tx.fleetVehicle.findFirst({ where });
      if (!old)
        throw new ConflictException(
          "Vehicle unavailable or changed. Refresh the fleet.",
        );
      const row = await tx.fleetVehicle.update({
        where,
        data: { ...normalize(input), revision: { increment: 1 } },
      });
      await audit(tx, req, row.id, "FLEET_UPDATED", {
        from: { status: old.status, driver: old.driver, plate: old.plate },
        changes: input,
      });
      return row;
    });
  }
  @RequirePermission("expense.read", "expense.create")
  @Post(":id/entries")
  add(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("idempotency-key") key: string,
  ) {
    const data = parseInput(entry, body);
    const requestHash = createHash("sha256")
      .update(JSON.stringify(data))
      .digest("hex");
    const requestId = assertUuid(key, "request ID");
    const where = { ...scope(req), id: assertUuid(id, "vehicle") };
    const {
      kind,
      km,
      date,
      amountMinor,
      reference,
      paymentMethod,
      quantityMilli,
      fullTank,
      serviceDate,
      serviceKm,
      renewalDate,
    } = data;
    const paid = !activity.includes(kind);
    const energy = kind === "FUEL" || kind === "CHARGING";
    if (paid && (!amountMinor || !reference || !paymentMethod))
      invalid(
        "Enter the amount, payment method and a unique receipt or voucher number.",
      );
    if (!paid && (amountMinor || paymentMethod || data.attachmentUrl))
      invalid("Use a cost category to post an expense.");
    if (!paid && !data.notes) invalid("Describe this vehicle activity.");
    if (energy !== !!quantityMilli || (fullTank && kind !== "FUEL"))
      invalid("Record litres for fuel or kWh for charging.");
    if (
      (energy || ["SERVICE", "TRIP", "ODOMETER"].includes(kind)) &&
      km == null
    )
      invalid("Enter the odometer reading.");
    if ((serviceDate || serviceKm != null) && kind !== "SERVICE")
      invalid("Only service entries can reschedule maintenance.");
    if (
      renewalDate &&
      (!["INSURANCE", "INSPECTION", "PERMIT"].includes(kind) ||
        renewalDate <= date)
    )
      invalid("Check the new expiry date.");
    if (
      kind === "SERVICE" &&
      ((!serviceDate && serviceKm == null) ||
        (serviceDate && serviceDate <= date) ||
        (serviceKm != null && serviceKm <= km!))
    )
      invalid("Enter a future service date or higher mileage.");
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM fleet_vehicles WHERE id=${where.id}::uuid AND "organizationId"=${where.organizationId}::uuid FOR UPDATE`;
      const v = await tx.fleetVehicle.findFirst({
        where: { ...where, branch: { isActive: true } },
      });
      if (!v) throw new NotFoundException("Vehicle unavailable.");
      const previous = await tx.fleetEntry.findUnique({ where: { requestId } });
      if (previous) {
        if (
          previous.vehicleId !== v.id ||
          previous.createdBy !== req.user!.id ||
          previous.requestHash !== requestHash
        )
          throw new ConflictException("This request ID is already in use.");
        return previous;
      }
      if (v.status === "RETIRED" || (kind === "TRIP" && v.status !== "ACTIVE"))
        invalid("Check vehicle availability before recording this activity.");
      if (kind === "TRIP" && ((!data.driver && !v.driver) || km! <= v.km))
        invalid("Trips need a driver and a higher end reading.");
      if (
        km != null &&
        (km < v.km ||
          (await tx.fleetEntry.findFirst({
            where: { vehicleId: v.id, km: { not: null }, date: { gt: date } },
          })))
      )
        invalid(
          "Mileage cannot go backwards. Check the date and current reading.",
        );
      if (
        reference &&
        (await tx.fleetEntry.findUnique({
          where: { vehicleId_reference: { vehicleId: v.id, reference } },
        }))
      )
        throw new ConflictException(
          "This receipt is already recorded for this vehicle.",
        );
      let expenseId: string | undefined;
      const { organizationId, branchId } = v;
      if (paid) {
        const name = "Fleet · " + kind.replaceAll("_", " ").toLowerCase();
        const normalizedName = name.toLowerCase();
        const category = await tx.expenseCategory.upsert({
          where: {
            organizationId_normalizedName: { organizationId, normalizedName },
          },
          create: { organizationId, name, normalizedName },
          update: {},
        });
        if (!category.isActive)
          invalid("Reactivate the fleet expense category first.");
        const expense = await tx.expense.create({
          data: {
            organizationId,
            branchId,
            categoryId: category.id,
            amountMinor: amountMinor!,
            currency: "KES",
            paymentMethod: paymentMethod === "MPESA" ? "OTHER" : paymentMethod!,
            reference,
            expenseDate: new Date(date + "T00:00:00Z"),
            attachmentUrl: data.attachmentUrl,
            description: [v.plate, kind, paymentMethod, data.vendor, data.notes]
              .filter(Boolean)
              .join(" · "),
            createdBy: req.user!.id,
          },
        });
        expenseId = expense.id;
        await tx.auditLog.create({
          data: {
            organizationId,
            userId: req.user!.id,
            entityType: "Expense",
            entityId: expenseId,
            action: "EXPENSE_CREATED",
            afterJson: {
              branchId,
              vehicleId: v.id,
              amountMinor,
              kind,
              paymentMethod,
            },
          },
        });
      }
      const row = await tx.fleetEntry.create({
        data: {
          vehicleId: v.id,
          requestId,
          requestHash,
          method: paymentMethod,
          expenseId,
          kind,
          date,
          km,
          previousKm: v.km,
          driver: data.driver ?? v.driver,
          vendor: data.vendor,
          reference,
          quantityMilli,
          fullTank,
          notes: data.notes,
          createdBy: req.user!.id,
        },
      });
      await tx.fleetVehicle.update({
        where: { id: v.id },
        data: {
          km: km ?? v.km,
          revision: { increment: 1 },
          ...(kind === "SERVICE"
            ? { serviceKm: serviceKm ?? null, serviceDate: serviceDate ?? null }
            : {}),
          ...(renewalDate
            ? { [kind.toLowerCase() + "Date"]: renewalDate }
            : {}),
        },
      });
      await audit(tx, req, v.id, "FLEET_ENTRY", {
        entryId: row.id,
        kind,
        km,
        expenseId,
        amountMinor,
        driver: row.driver,
      });
      return row;
    });
  }
}
