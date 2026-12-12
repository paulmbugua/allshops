import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { Prisma, prisma } from "@allshops/database";
import { z } from "zod";
import { InventoryService } from "./inventory.service.js";
import {
  RequireAnyPermission,
  RequirePermission,
} from "./permissions.decorator.js";
import { printPdfFile, printDate } from "./print-pdf.js";
import type { RequestContext } from "./security.types.js";
import { assertUuid, parseInput } from "./validation.js";

const read = "manufacturing.read";
const run = "manufacturing.run";
const configure = "manufacturing.configure";
const editRecipe = "manufacturing.recipe.edit";
const quality = "manufacturing.quality";
const uuid = z.string().uuid();
const qty = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,4})?$/)
  .refine((value) => Number(value) > 0, "Enter a positive quantity");
const code = z.string().trim().min(2).max(80);
const batchCode = z
  .string()
  .trim()
  .min(2)
  .max(48)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]+$/)
  .transform((value) => value.toUpperCase());
const notes = z.string().trim().min(2).max(2000);
const count = z.number().int().min(0).max(99_999_999);
const abv = z.number().int().min(0).max(10_000);
const stage = z.enum(["INPUT", "BULK", "FINISHED"]);
const recipe = z.array(z.object({ productId: uuid, perUnit: qty })).max(60);
const specSchema = z.object({
  stage,
  recipe,
  packMl: z.number().int().min(1).max(50_000).optional(),
  minAbvBps: abv.optional(),
  maxAbvBps: abv.optional(),
  stampRequired: z.boolean().default(false),
  permitRef: code.optional(),
  revision: z.number().int().min(0),
});
const statuses = [
  "DRAFT",
  "RUNNING",
  "QC_HOLD",
  "RELEASED",
  "REJECTED",
  "CANCELLED",
  "RECALLED",
] as const;
type Tx = Prisma.TransactionClient;
const json = <T>(raw: T): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(raw));
const cleanCsv = (value: unknown) => {
  const raw = value == null ? "" : String(value);
  return (
    '"' +
    (/^[\s]*[=+@-]|^[\t\r\n]/.test(raw) ? "'" : "") +
    raw.replaceAll('"', '""') +
    '"'
  );
};

@Controller("organizations/:organizationId/manufacturing")
export class ManufacturingController {
  constructor(private readonly inventory: InventoryService) {}

  private async tx<T>(callback: (tx: Tx) => Promise<T>) {
    try {
      return await prisma.$transaction(callback, {
        isolationLevel: "Serializable",
        timeout: 20_000,
      });
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2034", "P2002"].includes(error.code)
      ) {
        throw new ConflictException(
          "A record already exists or changed while you worked. Reload and check before retrying.",
        );
      }
      throw error;
    }
  }

  private async org(req: RequestContext, tx: Tx = prisma) {
    const org = await tx.organization.findFirst({
      where: {
        id: req.tenant!.organizationId,
        businessType: { in: ["FACTORY", "BAKERY"] },
      },
      select: { id: true, name: true },
    });
    if (!org)
      throw new ForbiddenException(
        "Manufacturing is available to Factory and Bakery businesses.",
      );
    return org.id;
  }

  private scope(req: RequestContext) {
    return {
      organizationId: req.tenant!.organizationId,
      branchId: req.tenant!.branchId ?? undefined,
    };
  }

  private async branchLocation(tx: Tx, req: RequestContext, id: string) {
    const location = await tx.stockLocation.findFirst({
      where: {
        ...this.scope(req),
        id,
        isActive: true,
        branch: { isActive: true },
      },
    });
    if (!location)
      throw new NotFoundException(
        "Choose an active stock location within your branch.",
      );
    return location;
  }

  private async audit(
    tx: Tx,
    req: RequestContext,
    action: string,
    entityType: string,
    entityId: string,
  ) {
    await tx.auditLog.create({
      data: {
        organizationId: req.tenant!.organizationId,
        userId: req.user!.id,
        action: `MANUFACTURING_${action}`,
        entityType,
        entityId,
      },
    });
  }

  private async event(
    tx: Tx,
    req: RequestContext,
    batchId: string,
    action: string,
    details?: string,
  ) {
    await tx.manufacturingBatchEvent.create({
      data: { batchId, action, authorId: req.user!.id, details },
    });
    await this.audit(tx, req, action, "ManufacturingBatch", batchId);
  }

  @RequirePermission(read)
  @Get("options")
  async options(@Req() req: RequestContext, @Query() query: unknown) {
    const organizationId = await this.org(req);
    const { search } = parseInput(
      z.object({ search: z.string().trim().max(100).optional() }),
      query,
    );
    const [locations, products, specs] = await Promise.all([
      prisma.stockLocation.findMany({
        where: {
          ...this.scope(req),
          isActive: true,
          branch: { isActive: true },
        },
        select: {
          id: true,
          branchId: true,
          name: true,
          branch: { select: { name: true } },
        },
        orderBy: { name: "asc" },
      }),
      prisma.product.findMany({
        where: {
          organizationId,
          isActive: true,
          type: "STOCK_ITEM",
          trackInventory: true,
          ...(search && {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { sku: { contains: search, mode: "insensitive" } },
            ],
          }),
        },
        select: {
          id: true,
          name: true,
          sku: true,
          unit: { select: { symbol: true } },
        },
        orderBy: { name: "asc" },
        take: 100,
      }),
      prisma.manufacturingSpec.findMany({
        where: { organizationId },
        include: {
          product: {
            select: {
              name: true,
              sku: true,
              isActive: true,
              unit: { select: { symbol: true } },
            },
          },
        },
        orderBy: { product: { name: "asc" } },
      }),
    ]);
    return { locations, products, specs };
  }

  @RequirePermission(read, configure)
  @Patch("specs/:productId")
  configureSpec(
    @Req() req: RequestContext,
    @Param("productId") productId: string,
    @Body() body: unknown,
  ) {
    assertUuid(productId, "productId");
    return this.saveSpecification(req, productId, parseInput(specSchema, body));
  }

  @RequirePermission(read)
  @RequireAnyPermission(configure, editRecipe)
  @Patch("specs/:productId/recipe")
  async updateRecipe(
    @Req() req: RequestContext,
    @Param("productId") productId: string,
    @Body() body: unknown,
  ) {
    assertUuid(productId, "productId");
    const input = parseInput(
      specSchema.pick({ recipe: true, revision: true }).strict(),
      body,
    );
    if (req.tenant!.branchId)
      throw new ForbiddenException(
        "Shared recipes require organization-wide manufacturing access.",
      );
    const prior = await prisma.manufacturingSpec.findFirst({
      where: {
        organizationId: req.tenant!.organizationId,
        productId,
        stage: { not: "INPUT" },
      },
    });
    if (!prior)
      throw new NotFoundException(
        "Set up a production SKU before editing its recipe.",
      );
    if (prior.revision !== input.revision)
      throw new ConflictException(
        "This specification changed. Reload before saving.",
      );
    return this.saveSpecification(
      req,
      productId,
      {
        ...input,
        stage: stage.parse(prior.stage),
        packMl: prior.packMl ?? undefined,
        minAbvBps: prior.minAbvBps ?? undefined,
        maxAbvBps: prior.maxAbvBps ?? undefined,
        stampRequired: prior.stampRequired,
        permitRef: prior.permitRef ?? undefined,
      },
      "RECIPE_SAVED",
    );
  }

  private saveSpecification(
    req: RequestContext,
    productId: string,
    { revision, ...input }: z.infer<typeof specSchema>,
    action = "SPEC_SAVED",
  ) {
    if (req.tenant!.branchId)
      throw new ForbiddenException(
        "Recipe and SKU setup requires organization-wide manufacturing access.",
      );
    const {
      recipe: ingredients,
      stage,
      minAbvBps,
      maxAbvBps,
      packMl,
      stampRequired,
      permitRef,
    } = input;
    if (
      ingredients.some((item) => item.productId === productId) ||
      new Set(ingredients.map((item) => item.productId)).size !==
        ingredients.length ||
      (stage === "INPUT" ? ingredients.length > 0 : ingredients.length === 0) ||
      (minAbvBps === undefined) !== (maxAbvBps === undefined) ||
      (minAbvBps !== undefined &&
        maxAbvBps !== undefined &&
        minAbvBps > maxAbvBps) ||
      (packMl !== undefined && stage !== "FINISHED") ||
      (stampRequired &&
        (!packMl ||
          minAbvBps === undefined ||
          !permitRef ||
          stage !== "FINISHED"))
    ) {
      throw new BadRequestException(
        "Check recipe ingredients, ABV range, pack volume and permit reference. Stamped products require all three controls.",
      );
    }
    return this.tx(async (tx) => {
      const organizationId = await this.org(req, tx);
      const product = await tx.product.findFirst({
        where: {
          id: productId,
          organizationId,
          type: "STOCK_ITEM",
          isActive: true,
          trackInventory: true,
          allowNegativeStock: false,
          variants: { none: {} },
        },
        include: {
          unit: { select: { name: true, symbol: true } },
          manufacturingSpec: true,
        },
      });
      if (!product)
        throw new BadRequestException(
          "Use an active, stock-tracked SKU without variants or negative stock.",
        );
      if (
        stage === "BULK" &&
        !/^l(it(re|er)s?)?$/i.test(product.unit.symbol.trim()) &&
        !/^lit(re|er)s?$/i.test(product.unit.name.trim())
      ) {
        throw new BadRequestException(
          "Bulk manufacturing SKUs must use litres as their stock unit.",
        );
      }
      const prior = product.manufacturingSpec;
      if ((prior?.revision ?? 0) !== revision)
        throw new ConflictException(
          "This specification changed. Reload before saving.",
        );
      if (
        prior &&
        (prior.stage !== stage ||
          prior.packMl !== (packMl ?? null) ||
          prior.stampRequired !== stampRequired)
      )
        throw new ConflictException(
          "Use a new SKU when changing manufacturing stage, pack size or stamp requirement.",
        );
      if (
        !prior &&
        (await tx.inventoryBalance.findFirst({
          where: { organizationId, productId, quantity: { not: 0 } },
        }))
      ) {
        throw new ConflictException(
          "Start with a new SKU or reconcile its existing stock to zero before enabling lot control.",
        );
      }
      if (
        !prior &&
        (await tx.stockTransferItem.findFirst({
          where: { productId, transfer: { organizationId, status: "SENT" } },
          select: { id: true },
        }))
      )
        throw new ConflictException(
          "Receive any transfers in transit before enabling lot control.",
        );
      const components = await tx.manufacturingSpec.findMany({
        where: {
          organizationId,
          productId: { in: ingredients.map(({ productId }) => productId) },
          stage: { in: ["INPUT", "BULK"] },
          product: { isActive: true },
        },
      });
      if (components.length !== ingredients.length)
        throw new BadRequestException(
          "Every ingredient must be a configured raw material or bulk SKU.",
        );
      const graph = new Map(
        (
          await tx.manufacturingSpec.findMany({
            where: { organizationId },
            select: { productId: true, recipe: true },
          })
        ).map((row) => [
          row.productId,
          recipe.parse(row.recipe).map((ingredient) => ingredient.productId),
        ]),
      );
      const visited = new Set<string>();
      const hasCycle = (id: string): boolean => {
        if (id === productId) return true;
        if (visited.has(id)) return false;
        visited.add(id);
        return (graph.get(id) ?? []).some(hasCycle);
      };
      if (ingredients.some((ingredient) => hasCycle(ingredient.productId)))
        throw new BadRequestException(
          "Recipes cannot contain a circular dependency.",
        );
      const data = {
        stage,
        recipe: json(ingredients),
        packMl: packMl ?? null,
        minAbvBps: minAbvBps ?? null,
        maxAbvBps: maxAbvBps ?? null,
        stampRequired,
        permitRef: permitRef ?? null,
      };
      const saved = await tx.manufacturingSpec.upsert({
        where: { productId },
        create: { ...data, productId, organizationId },
        update: { ...data, revision: { increment: 1 } },
      });
      await this.audit(tx, req, action, "Product", productId);
      return saved;
    });
  }

  @RequirePermission(read)
  @Get("batches")
  async batches(@Req() req: RequestContext, @Query() query: unknown) {
    await this.org(req);
    const input = parseInput(
      z.object({
        status: z.enum(statuses).optional(),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(1000).default(1),
      }),
      query,
    );
    const where = {
      ...this.scope(req),
      status: input.status,
      ...(input.search && {
        OR: [
          { code: { contains: input.search, mode: "insensitive" as const } },
          {
            productName: {
              contains: input.search,
              mode: "insensitive" as const,
            },
          },
        ],
      }),
    };
    const [items, total] = await prisma.$transaction([
      prisma.manufacturingBatch.findMany({
        where,
        take: 30,
        skip: (input.page - 1) * 30,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      }),
      prisma.manufacturingBatch.count({ where }),
    ]);
    return { items, total, page: input.page };
  }

  @RequirePermission(read, run)
  @Post("batches")
  createBatch(@Req() req: RequestContext, @Body() body: unknown) {
    const input = parseInput(
      z.object({
        code: batchCode,
        productId: uuid,
        locationId: uuid,
        planned: qty,
        equipmentRef: code.optional(),
        operatorNotes: notes.optional(),
      }),
      body,
    );
    return this.tx(async (tx) => {
      const organizationId = await this.org(req, tx);
      if (input.code.startsWith("IN-"))
        throw new BadRequestException(
          "Batch codes cannot use the intake prefix IN-.",
        );
      const location = await this.branchLocation(tx, req, input.locationId);
      const current = await tx.manufacturingSpec.findFirst({
        where: {
          organizationId,
          productId: input.productId,
          stage: { not: "INPUT" },
          product: { isActive: true },
        },
        include: { product: { select: { name: true } } },
      });
      if (!current)
        throw new NotFoundException(
          "Configure a production recipe for this SKU first.",
        );
      const {
        product,
        stage,
        packMl,
        minAbvBps,
        maxAbvBps,
        stampRequired,
        permitRef,
        recipe,
        revision,
      } = current;
      if (stage === "BULK" && !input.equipmentRef)
        throw new BadRequestException(
          "Record the tank, still or line for this bulk run.",
        );
      if (packMl && !new Prisma.Decimal(input.planned).isInteger())
        throw new BadRequestException("Enter a whole number of packages.");
      const row = await tx.manufacturingBatch.create({
        data: {
          ...input,
          organizationId,
          productName: product.name,
          branchId: location.branchId,
          createdBy: req.user!.id,
          snapshot: json({
            stage,
            packMl,
            minAbvBps,
            maxAbvBps,
            stampRequired,
            permitRef,
            recipe,
            revision,
          }),
        },
      });
      await this.event(tx, req, row.id, "BATCH_PLANNED");
      return row;
    });
  }

  private async batch(req: RequestContext, tx: Tx, id: string) {
    const row = await tx.manufacturingBatch.findFirst({
      where: { ...this.scope(req), id: assertUuid(id, "batchId") },
    });
    if (!row)
      throw new NotFoundException("Production batch not found in your branch.");
    return row;
  }

  private allocationWhere(
    organizationId: string,
    id: string,
  ): Prisma.ManufacturingAllocationWhereInput {
    return {
      movement: {
        organizationId,
        referenceId: id,
        referenceType: "ManufacturingBatch",
        movementType: "PRODUCTION_ISSUE",
      },
    };
  }

  @RequirePermission(read)
  @Get("batches/:id")
  async details(@Req() req: RequestContext, @Param("id") id: string) {
    const organizationId = await this.org(req);
    const batch = await this.batch(req, prisma, id);
    const [events, inputs, lot] = await Promise.all([
      prisma.manufacturingBatchEvent.findMany({
        where: { batchId: id },
        orderBy: { createdAt: "asc" },
      }),
      prisma.manufacturingAllocation.findMany({
        where: this.allocationWhere(organizationId, id),
        include: {
          lot: {
            select: {
              id: true,
              code: true,
              productId: true,
              supplierLot: true,
              intakeRef: true,
              batchId: true,
              status: true,
            },
          },
          movement: { select: { product: { select: { name: true } } } },
        },
      }),
      prisma.manufacturingLot.findUnique({
        where: { batchId: id },
        select: { id: true, code: true, status: true },
      }),
    ]);
    return { ...batch, events, inputs, lot };
  }

  @RequirePermission(read)
  @Get("batches/:id/record.pdf")
  async printBatch(@Req() req: RequestContext, @Param("id") id: string) {
    const batch = await this.details(req, id);
    const organization = await prisma.organization.findUniqueOrThrow({
      where: { id: batch.organizationId },
      select: { name: true },
    });
    return printPdfFile(`batch-${batch.code}`, {
      organization: organization.name,
      title: "Production batch record",
      context: `${batch.code} · ${batch.productName} · ${batch.status.replaceAll("_", " ")}`,
      summary: [
        [
          "Recipe revision",
          String((batch.snapshot as Prisma.JsonObject).revision),
        ],
        [
          "Planned and actual",
          `${batch.planned} / ${batch.actual ?? "Pending"}`,
        ],
        [
          "Net litres / pure alcohol",
          `${batch.netLitres ?? "—"} / ${batch.alcoholLitres ?? "—"}`,
        ],
        [
          "Measured ABV",
          batch.abvBps === null ? "—" : `${batch.abvBps / 100}%`,
        ],
        ["Equipment or tank", batch.equipmentRef],
        ["Quality reference", batch.qualityRef],
        ["Released", printDate(batch.releasedAt)],
        ["EGMS activation", batch.activationRef],
      ],
      headers: ["Input material", "Source lot", "Used"],
      rows: batch.inputs.map(({ lot, movement, quantity }) => [
        movement.product.name,
        lot.supplierLot ?? lot.code,
        quantity.abs().toString(),
      ]),
      closingNote:
        "Internal manufacturing record. EGMS declarations and tax filings are maintained with KRA.",
    });
  }

  @RequirePermission(read, run)
  @Post("batches/:id/start")
  start(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const { materials, note } = parseInput(
      z.object({
        materials: z
          .array(z.object({ lotId: uuid, quantity: qty }))
          .min(1)
          .max(120),
        note: notes.optional(),
      }),
      body,
    );
    if (new Set(materials.map((row) => row.lotId)).size !== materials.length) {
      throw new BadRequestException(
        "Combine repeated quantities for the same lot.",
      );
    }
    return this.tx(async (tx) => {
      const organizationId = await this.org(req, tx);
      const batch = await this.batch(req, tx, id);
      if (batch.status !== "DRAFT")
        throw new ConflictException("Only draft batches can issue materials.");
      const desired = recipe.parse(
        (batch.snapshot as Prisma.JsonObject).recipe,
      );
      const lots = await tx.manufacturingLot.findMany({
        where: {
          organizationId,
          id: { in: materials.map(({ lotId }) => lotId) },
          status: "RELEASED",
        },
      });
      const totals = new Map<string, Prisma.Decimal>();
      let materialCost = new Prisma.Decimal(0);
      for (const item of materials) {
        const lot = lots.find((row) => row.id === item.lotId);
        if (!lot || !desired.some((row) => row.productId === lot.productId)) {
          throw new BadRequestException(
            "Use released lots for the components in this batch’s recipe.",
          );
        }
        const quantity = new Prisma.Decimal(item.quantity);
        await this.inventory.postManufacturingMovement(tx, req.tenant!, {
          branchId: batch.branchId,
          locationId: batch.locationId,
          productId: lot.productId,
          lotId: lot.id,
          movementType: "PRODUCTION_ISSUE",
          quantity: quantity.neg(),
          unitCostMinor: lot.unitCostMinor,
          userId: req.user!.id,
          referenceType: "ManufacturingBatch",
          referenceId: id,
        });
        totals.set(
          lot.productId,
          (totals.get(lot.productId) ?? new Prisma.Decimal(0)).add(quantity),
        );
        materialCost = materialCost.add(quantity.mul(lot.unitCostMinor));
      }
      for (const part of desired) {
        const actual = totals.get(part.productId);
        if (!actual)
          throw new BadRequestException("Issue every component in the recipe.");
        if (
          !note &&
          !actual.equals(batch.planned.mul(part.perUnit).toDecimalPlaces(4))
        ) {
          throw new BadRequestException(
            "Explain differences between planned and actual material issues.",
          );
        }
      }
      if (materialCost.greaterThan(2_147_483_647))
        throw new BadRequestException(
          "This material cost is too large for a single batch.",
        );
      await this.event(tx, req, id, "MATERIALS_ISSUED", note);
      return tx.manufacturingBatch.update({
        where: { id },
        data: {
          status: "RUNNING",
          startedAt: new Date(),
          processedBy: req.user!.id,
          materialCostMinor: materialCost.toDecimalPlaces(0).toNumber(),
        },
      });
    });
  }

  @RequirePermission(read, run)
  @Post("batches/:id/complete")
  complete(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(
      z.object({ actual: qty, abvBps: abv.optional(), note: notes.optional() }),
      body,
    );
    return this.tx(async (tx) => {
      await this.org(req, tx);
      const batch = await this.batch(req, tx, id);
      if (batch.status !== "RUNNING")
        throw new ConflictException("Start the batch before recording output.");
      const spec = batch.snapshot as Prisma.JsonObject;
      const actual = new Prisma.Decimal(input.actual);
      const packMl = typeof spec.packMl === "number" ? spec.packMl : null;
      if (packMl && !actual.isInteger())
        throw new BadRequestException("Enter a whole number of packages.");
      if (!actual.equals(batch.planned) && !input.note)
        throw new BadRequestException(
          "Explain yield differences or production loss.",
        );
      if (typeof spec.minAbvBps === "number" && input.abvBps === undefined)
        throw new BadRequestException("Record the tested alcohol strength.");
      const netLitres = packMl
        ? actual.mul(packMl).div(1000)
        : spec.stage === "BULK"
          ? actual
          : null;
      const alcoholLitres =
        netLitres && input.abvBps !== undefined
          ? netLitres.mul(input.abvBps).div(10_000)
          : null;
      await this.event(tx, req, id, "OUTPUT_ON_QUALITY_HOLD", input.note);
      return tx.manufacturingBatch.update({
        where: { id },
        data: {
          status: "QC_HOLD",
          actual,
          netLitres,
          alcoholLitres,
          abvBps: input.abvBps,
          completedAt: new Date(),
          processedBy: req.user!.id,
        },
      });
    });
  }

  @RequirePermission(read, run)
  @Post("batches/:id/cancel")
  cancel(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const { note } = parseInput(z.object({ note: notes }), body);
    return this.tx(async (tx) => {
      await this.org(req, tx);
      const batch = await this.batch(req, tx, id);
      if (batch.status !== "DRAFT")
        throw new ConflictException(
          "Only a batch that has not issued materials can be cancelled.",
        );
      await this.event(tx, req, id, "BATCH_CANCELLED", note);
      return tx.manufacturingBatch.update({
        where: { id },
        data: { status: "CANCELLED" },
      });
    });
  }

  @RequirePermission(read, quality)
  @Post("batches/:id/review")
  review(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(
      z.object({
        decision: z.enum(["RELEASE", "REJECT"]),
        qualityRef: code,
        note: notes,
        stampStockId: uuid.optional(),
        stampsApplied: count.optional(),
        stampsDamaged: count.optional(),
        activationRef: code.optional(),
        expiry: z.string().date().optional(),
      }),
      body,
    );
    return this.tx(async (tx) => {
      const organizationId = await this.org(req, tx);
      const batch = await this.batch(req, tx, id);
      if (
        batch.status !== "QC_HOLD" &&
        !(batch.status === "RUNNING" && input.decision === "REJECT")
      ) {
        throw new ConflictException(
          "Only a batch awaiting quality review can be released.",
        );
      }
      if (
        batch.createdBy === req.user!.id ||
        batch.processedBy === req.user!.id ||
        (await tx.manufacturingBatchEvent.findFirst({
          where: {
            batchId: id,
            action: "MATERIALS_ISSUED",
            authorId: req.user!.id,
          },
        }))
      )
        throw new ForbiddenException(
          "A different quality reviewer must make this decision.",
        );
      const stampData = {
        qualityRef: input.qualityRef,
        reviewedBy: req.user!.id,
        disposition: input.note,
      };
      if (input.decision === "REJECT") {
        await this.event(tx, req, id, "BATCH_REJECTED", input.note);
        return tx.manufacturingBatch.update({
          where: { id },
          data: { ...stampData, status: "REJECTED" },
        });
      }
      if (!batch.actual)
        throw new ConflictException("Recorded output quantity is missing.");
      if (
        await tx.manufacturingAllocation.findFirst({
          where: {
            ...this.allocationWhere(organizationId, id),
            lot: { status: "RECALLED" },
          },
          select: { movementId: true },
        })
      )
        throw new ConflictException(
          "One of the inputs was recalled. Keep this batch on hold or reject it.",
        );
      const spec = batch.snapshot as Prisma.JsonObject;
      if (
        typeof spec.minAbvBps === "number" &&
        typeof spec.maxAbvBps === "number" &&
        (batch.abvBps === null ||
          batch.abvBps < spec.minAbvBps ||
          batch.abvBps > spec.maxAbvBps)
      ) {
        throw new ConflictException(
          "The recorded ABV is outside the approved specification. Reject or rework it as a separately recorded batch.",
        );
      }
      if (spec.stampRequired) {
        if (
          !input.stampStockId ||
          !input.activationRef ||
          !batch.actual.equals(input.stampsApplied ?? 0)
        ) {
          throw new BadRequestException(
            "Record the EGMS packet, activation reference, and one applied stamp per released package.",
          );
        }
        await this.useStamps(tx, req, {
          id: input.stampStockId,
          branchId: batch.branchId,
          productId: batch.productId,
          kind: "APPLIED",
          quantity: input.stampsApplied!,
          reference: `${batch.code} · ${input.activationRef}`,
        });
        if (input.stampsDamaged)
          await this.useStamps(tx, req, {
            id: input.stampStockId,
            branchId: batch.branchId,
            productId: batch.productId,
            kind: "DAMAGED",
            quantity: input.stampsDamaged,
            reference: `${batch.code} · ${input.activationRef}`,
          });
      } else if (
        input.stampStockId ||
        input.stampsApplied ||
        input.stampsDamaged ||
        input.activationRef
      ) {
        throw new BadRequestException(
          "This batch specification has no excise-stamp requirement.",
        );
      }
      const expiry = input.expiry
        ? new Date(`${input.expiry}T23:59:59+03:00`)
        : undefined;
      if (expiry && expiry <= new Date())
        throw new BadRequestException(
          "Released stock must have a future expiry date.",
        );
      const cost = new Prisma.Decimal(batch.materialCostMinor ?? 0)
        .div(batch.actual)
        .toDecimalPlaces(0);
      if (cost.gt(2_147_483_647))
        throw new BadRequestException(
          "Cost per stock unit is too large for posting.",
        );
      const lot = await tx.manufacturingLot.create({
        data: {
          organizationId,
          code: batch.code,
          productId: batch.productId,
          batchId: id,
          expiry,
          unitCostMinor: cost.toNumber(),
        },
      });
      await this.inventory.postManufacturingMovement(tx, req.tenant!, {
        branchId: batch.branchId,
        locationId: batch.locationId,
        productId: batch.productId,
        lotId: lot.id,
        movementType: "PRODUCTION_OUTPUT",
        quantity: batch.actual,
        unitCostMinor: lot.unitCostMinor,
        userId: req.user!.id,
        referenceType: "ManufacturingBatch",
        referenceId: id,
      });
      await this.event(tx, req, id, "BATCH_RELEASED", input.note);
      return tx.manufacturingBatch.update({
        where: { id },
        data: {
          ...stampData,
          status: "RELEASED",
          releasedAt: new Date(),
          stampStockId: input.stampStockId,
          stampsApplied: input.stampsApplied,
          stampsDamaged: input.stampsDamaged,
          activationRef: input.activationRef,
        },
      });
    });
  }

  @RequirePermission(read)
  @Get("lots")
  async lots(@Req() req: RequestContext, @Query() query: unknown) {
    const organizationId = await this.org(req);
    const input = parseInput(
      z.object({
        locationId: uuid.optional(),
        productId: uuid.optional(),
        search: z.string().trim().max(100).optional(),
        available: z.enum(["yes", "no"]).default("no"),
        page: z.coerce.number().int().min(1).max(1000).default(1),
      }),
      query,
    );
    const stock = {
      branchId: req.tenant!.branchId ?? undefined,
      locationId: input.locationId,
      ...(input.available === "yes" && { quantity: { gt: 0 } }),
    };
    const where: Prisma.ManufacturingLotWhereInput = {
      organizationId,
      stock: { some: stock },
      productId: input.productId,
      ...(input.available === "yes" && {
        status: "RELEASED",
        OR: [{ expiry: null }, { expiry: { gt: new Date() } }],
      }),
      ...(input.search && {
        AND: [
          {
            OR: [
              { code: { contains: input.search, mode: "insensitive" } },
              { supplierLot: { contains: input.search, mode: "insensitive" } },
            ],
          },
        ],
      }),
    };
    const [items, total] = await prisma.$transaction([
      prisma.manufacturingLot.findMany({
        where,
        include: { stock: { where: stock } },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: 60,
        skip: (input.page - 1) * 60,
      }),
      prisma.manufacturingLot.count({ where }),
    ]);
    return { items, total, page: input.page };
  }

  private async lot(req: RequestContext, tx: Tx, id: string) {
    const where = {
      organizationId: req.tenant!.organizationId,
      id: assertUuid(id, "lotId"),
      ...(req.tenant!.branchId && {
        stock: { some: { branchId: req.tenant!.branchId } },
      }),
    };
    const result = await tx.manufacturingLot.findFirst({ where });
    if (!result) throw new NotFoundException("Lot not found in your branch.");
    return result;
  }

  @RequirePermission(read, run)
  @Patch("lots/:id/intake")
  labelLot(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(
      z.object({
        supplierLot: code,
        intakeRef: code,
        expiry: z.string().date().optional(),
      }),
      body,
    );
    return this.tx(async (tx) => {
      await this.org(req, tx);
      const lot = await this.lot(req, tx, id);
      if (lot.batchId || !lot.sourceReceiptId || lot.status !== "RELEASED")
        throw new ConflictException(
          "Only active inbound lots can have their intake details recorded.",
        );
      if (
        await tx.manufacturingAllocation.findFirst({
          where: { lotId: id, quantity: { lt: 0 } },
          select: { movementId: true },
        })
      ) {
        throw new ConflictException(
          "Intake identification is locked after stock leaves this lot.",
        );
      }
      const expiry = input.expiry
        ? new Date(`${input.expiry}T23:59:59+03:00`)
        : null;
      await this.audit(tx, req, "INTAKE_LABELLED", "ManufacturingLot", id);
      return tx.manufacturingLot.update({
        where: { id },
        data: {
          supplierLot: input.supplierLot,
          intakeRef: input.intakeRef,
          expiry,
        },
      });
    });
  }

  @RequirePermission(read)
  @Get("lots/:id/trace")
  async trace(@Req() req: RequestContext, @Param("id") id: string) {
    const organizationId = await this.org(req);
    const selected = await this.lot(req, prisma, id);
    const scope = this.scope(req);
    const allocations = await prisma.manufacturingAllocation.findMany({
      where: { lotId: selected.id, movement: scope },
      select: {
        quantity: true,
        movement: {
          select: {
            movementType: true,
            referenceId: true,
            referenceType: true,
            occurredAt: true,
            location: { select: { name: true } },
          },
        },
      },
      orderBy: { movement: { occurredAt: "asc" } },
      take: 500,
    });
    const refs = (type: string) =>
      allocations.flatMap(({ movement }) =>
        movement.referenceType === type && movement.referenceId
          ? [movement.referenceId]
          : [],
      );
    const [sales, purchases, batches, transfers] = await Promise.all([
      prisma.sale.findMany({
        where: { ...scope, id: { in: refs("SALE") } },
        select: {
          id: true,
          invoiceNumber: true,
          customerName: true,
          completedAt: true,
        },
      }),
      prisma.purchase.findMany({
        where: { ...scope, id: { in: refs("PURCHASE") } },
        select: {
          id: true,
          purchaseNumber: true,
          supplierInvoiceNumber: true,
          supplier: { select: { name: true } },
        },
      }),
      prisma.manufacturingBatch.findMany({
        where: { ...scope, id: { in: refs("ManufacturingBatch") } },
        select: { id: true, code: true, productName: true, status: true },
      }),
      prisma.stockTransfer.findMany({
        where: {
          organizationId,
          id: { in: refs("StockTransfer") },
          ...(scope.branchId && {
            OR: [
              { fromBranchId: scope.branchId },
              { toBranchId: scope.branchId },
            ],
          }),
        },
        select: { id: true, transferNumber: true, status: true },
      }),
    ]);
    const stock = await prisma.manufacturingLotStock.findMany({
      where: { lotId: id, branchId: scope.branchId },
    });
    return {
      lot: selected,
      allocations,
      stock,
      sales,
      purchases,
      batches,
      transfers,
      historyLimit: 500,
    };
  }

  @RequirePermission(read, quality)
  @Post("lots/:id/recall")
  recall(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    if (req.tenant!.branchId)
      throw new ForbiddenException(
        "An organization-wide quality reviewer must coordinate recalls across branches.",
      );
    const { note } = parseInput(z.object({ note: notes }), body);
    return this.tx(async (tx) => {
      const organizationId = await this.org(req, tx);
      const root = await this.lot(req, tx, id);
      if (root.status !== "RELEASED")
        throw new ConflictException("This lot is already recalled.");
      const visited = new Set<string>([id]);
      let frontier = [id];
      const affected = new Set<string>();
      while (frontier.length) {
        const uses = await tx.manufacturingAllocation.findMany({
          where: {
            lotId: { in: frontier },
            movement: { organizationId, movementType: "PRODUCTION_ISSUE" },
          },
          select: { movement: { select: { referenceId: true } } },
        });
        const children = [
          ...new Set(
            uses.flatMap(({ movement }) =>
              movement.referenceId ? [movement.referenceId] : [],
            ),
          ),
        ].filter((key) => !affected.has(key));
        children.forEach((key) => affected.add(key));
        const downstream = await tx.manufacturingLot.findMany({
          where: { organizationId, batchId: { in: children } },
          select: { id: true },
        });
        frontier = downstream
          .map((row) => row.id)
          .filter((key) => !visited.has(key));
        frontier.forEach((key) => visited.add(key));
      }
      if (root.batchId) affected.add(root.batchId);
      await tx.manufacturingLot.updateMany({
        where: { organizationId, id: { in: [...visited] } },
        data: { status: "RECALLED" },
      });
      await tx.manufacturingBatch.updateMany({
        where: {
          organizationId,
          id: { in: [...affected] },
          status: "RELEASED",
        },
        data: { status: "RECALLED" },
      });
      for (const batchId of affected)
        await this.event(tx, req, batchId, "RECALL_AFFECTED_BATCH", note);
      await tx.operationalAlert.create({
        data: {
          organizationId,
          type: "MANUFACTURING_RECALL",
          severity: "CRITICAL",
          title: `Product recall · ${root.code}`,
          message: `${note} Affected lots: ${visited.size}. Review sales and transfers in Manufacturing.`,
          entityType: "ManufacturingLot",
          entityId: id,
        },
      });
      await this.audit(tx, req, "LOT_RECALLED", "ManufacturingLot", id);
      return { affectedLots: [...visited], affectedBatches: [...affected] };
    });
  }

  @RequirePermission(read, quality)
  @Post("lots/:id/write-off")
  writeOff(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(
      z.object({ locationId: uuid, quantity: qty, note: notes }),
      body,
    );
    return this.tx(async (tx) => {
      await this.org(req, tx);
      const lot = await this.lot(req, tx, id);
      const loc = await this.branchLocation(tx, req, input.locationId);
      const movement = await this.inventory.postManufacturingMovement(
        tx,
        req.tenant!,
        {
          branchId: loc.branchId,
          locationId: loc.id,
          productId: lot.productId,
          lotId: id,
          movementType: "PRODUCTION_WRITE_OFF",
          quantity: new Prisma.Decimal(input.quantity).neg(),
          unitCostMinor: lot.unitCostMinor,
          userId: req.user!.id,
          referenceType: "ManufacturingLot",
          referenceId: id,
          reason: input.note,
          allowInactiveProduct: true,
        },
      );
      await this.audit(
        tx,
        req,
        "LOT_WRITTEN_OFF",
        "StockMovement",
        movement.id,
      );
      return movement;
    });
  }

  @RequirePermission(read, quality)
  @Get("stamps")
  async stamps(@Req() req: RequestContext) {
    await this.org(req);
    return prisma.manufacturingStampStock.findMany({
      where: this.scope(req),
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: 200,
      include: { events: { orderBy: { createdAt: "desc" }, take: 10 } },
    });
  }

  @RequirePermission(read, quality)
  @Post("stamps")
  receiveStamps(@Req() req: RequestContext, @Body() body: unknown) {
    const input = parseInput(
      z.object({
        locationId: uuid,
        productId: uuid,
        egmsPack: code,
        serialFirst: code.optional(),
        serialLast: code.optional(),
        received: count.min(1),
      }),
      body,
    );
    if (Boolean(input.serialFirst) !== Boolean(input.serialLast))
      throw new BadRequestException(
        "Provide both ends of the stamp serial range.",
      );
    return this.tx(async (tx) => {
      const organizationId = await this.org(req, tx);
      const location = await this.branchLocation(tx, req, input.locationId);
      if (
        !(await tx.manufacturingSpec.findFirst({
          where: {
            organizationId,
            productId: input.productId,
            stampRequired: true,
            product: { isActive: true },
          },
        }))
      )
        throw new BadRequestException(
          "Select an active SKU configured for excise stamps.",
        );
      const stock = await tx.manufacturingStampStock.create({
        data: {
          productId: input.productId,
          received: input.received,
          serialFirst: input.serialFirst,
          serialLast: input.serialLast,
          egmsPack: input.egmsPack.toUpperCase(),
          organizationId,
          branchId: location.branchId,
          events: {
            create: {
              userId: req.user!.id,
              kind: "RECEIVED",
              quantity: input.received,
              reference: input.egmsPack,
            },
          },
        },
      });
      await this.audit(
        tx,
        req,
        "STAMPS_RECEIVED",
        "ManufacturingStampStock",
        stock.id,
      );
      return stock;
    });
  }

  @RequirePermission(read, quality)
  @Post("stamps/:id/reconcile")
  reconcile(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    assertUuid(id, "stampStockId");
    const input = parseInput(
      z.object({
        kind: z.enum(["DAMAGED", "RETURNED"]),
        quantity: count.min(1),
        reference: code,
      }),
      body,
    );
    return this.tx(async (tx) => {
      await this.org(req, tx);
      return this.useStamps(tx, req, { id, ...input });
    });
  }

  private async useStamps(
    tx: Tx,
    req: RequestContext,
    input: {
      id: string;
      branchId?: string;
      productId?: string;
      kind: "APPLIED" | "DAMAGED" | "RETURNED";
      quantity: number;
      reference: string;
    },
  ) {
    const row = await tx.manufacturingStampStock.findFirst({
      where: {
        ...this.scope(req),
        id: input.id,
        productId: input.productId,
        ...(input.branchId && { AND: { branchId: input.branchId } }),
      },
    });
    if (!row)
      throw new NotFoundException(
        "Choose a stamp packet for this exact SKU and branch.",
      );
    if (
      row.received - row.applied - row.damaged - row.returned <
      input.quantity
    )
      throw new ConflictException(
        "The packet has too few unused excise stamps.",
      );
    const field =
      input.kind === "APPLIED"
        ? "applied"
        : input.kind === "DAMAGED"
          ? "damaged"
          : "returned";
    const saved = await tx.manufacturingStampStock.update({
      where: { id: row.id },
      data: {
        [field]: { increment: input.quantity },
        events: {
          create: {
            userId: req.user!.id,
            kind: input.kind,
            quantity: input.quantity,
            reference: input.reference,
          },
        },
      },
    });
    await this.audit(
      tx,
      req,
      `STAMPS_${input.kind}`,
      "ManufacturingStampStock",
      row.id,
    );
    return saved;
  }

  @RequirePermission(read)
  @Get("register.csv")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header(
    "Content-Disposition",
    'attachment; filename="production-register.csv"',
  )
  async exportRegister(
    @Req() req: RequestContext,
    @Query("month") month: string,
    @Query("view") view?: string,
  ) {
    await this.org(req);
    const period = parseInput(
      z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/),
      month,
    );
    const next = new Date(`${period}-01T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const startAt = new Date(`${period}-01T00:00:00+03:00`);
    const endAt = new Date(next.getTime() - 3 * 3600_000);
    const range = { gte: startAt, lt: endAt };
    const report = parseInput(
      z.enum(["production", "dispatch", "stamps"]).default("production"),
      view,
    );
    if (report === "dispatch") return this.exportDispatch(req, range);
    if (report === "stamps") return this.exportStamps(req, range);
    const rows = await prisma.manufacturingBatch.findMany({
      where: {
        ...this.scope(req),
        OR: [
          { completedAt: range },
          { releasedAt: range },
          { status: "REJECTED", completedAt: null, updatedAt: range },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const packets = await prisma.manufacturingStampStock.findMany({
      where: {
        ...this.scope(req),
        id: {
          in: rows.flatMap((row) =>
            row.stampStockId ? [row.stampStockId] : [],
          ),
        },
      },
      select: { id: true, egmsPack: true },
    });
    const headings = [
      "Batch",
      "SKU",
      "Status",
      "Planned units",
      "Actual units",
      "ABV percent",
      "Net litres",
      "Litres of pure alcohol",
      "Material cost (KES)",
      "Equipment or tank",
      "Quality reference",
      "Permit reference",
      "EGMS pack",
      "Stamps applied",
      "Stamps damaged",
      "EGMS activation reference",
      "Completed (UTC)",
      "Released (UTC)",
    ];
    return this.csv([
      headings,
      ...rows.map((row) => [
        row.code,
        row.productName,
        row.status,
        row.planned,
        row.actual,
        row.abvBps === null ? null : row.abvBps / 100,
        row.netLitres,
        row.alcoholLitres,
        row.materialCostMinor === null ? null : row.materialCostMinor / 100,
        row.equipmentRef,
        row.qualityRef,
        (row.snapshot as Prisma.JsonObject).permitRef,
        packets.find(({ id }) => id === row.stampStockId)?.egmsPack,
        row.stampsApplied,
        row.stampsDamaged,
        row.activationRef,
        row.completedAt?.toISOString(),
        row.releasedAt?.toISOString(),
      ]),
    ]);
  }

  private csv(rows: unknown[][]) {
    return rows.map((row) => row.map(cleanCsv).join(",")).join("\r\n");
  }

  private async exportDispatch(
    req: RequestContext,
    range: { gte: Date; lt: Date },
  ) {
    const scope = this.scope(req);
    const rows = await prisma.manufacturingAllocation.findMany({
      where: {
        movement: {
          ...scope,
          occurredAt: range,
          movementType: {
            in: ["SALE", "TRANSFER_OUT", "TRANSFER_IN", "PRODUCTION_WRITE_OFF"],
          },
        },
      },
      select: {
        quantity: true,
        lot: {
          select: {
            code: true,
            status: true,
            batch: { select: { abvBps: true, snapshot: true } },
          },
        },
        movement: {
          select: {
            occurredAt: true,
            movementType: true,
            referenceId: true,
            reason: true,
            branch: { select: { name: true } },
            location: { select: { name: true } },
            product: {
              select: {
                name: true,
                sku: true,
                unit: { select: { symbol: true } },
              },
            },
          },
        },
      },
      orderBy: [
        { movement: { occurredAt: "asc" } },
        { movementId: "asc" },
        { lotId: "asc" },
      ],
    });
    const references = (type: string) => [
      ...new Set(
        rows.flatMap(({ movement }) =>
          movement.movementType === type && movement.referenceId
            ? [movement.referenceId]
            : [],
        ),
      ),
    ];
    const [sales, transfers] = await Promise.all([
      prisma.sale.findMany({
        where: { ...scope, id: { in: references("SALE") } },
        select: { id: true, invoiceNumber: true, customerName: true },
      }),
      prisma.stockTransfer.findMany({
        where: {
          organizationId: scope.organizationId,
          id: {
            in: [...references("TRANSFER_OUT"), ...references("TRANSFER_IN")],
          },
        },
        select: {
          id: true,
          transferNumber: true,
          toBranch: { select: { name: true } },
        },
      }),
    ]);
    const invoices = new Map(sales.map((sale) => [sale.id, sale]));
    const manifests = new Map(
      transfers.map((transfer) => [transfer.id, transfer]),
    );
    return this.csv([
      [
        "Date (UTC)",
        "Movement",
        "Lot",
        "Lot status",
        "SKU",
        "Product",
        "Branch",
        "Location",
        "Quantity",
        "Unit",
        "Net litres",
        "Litres of pure alcohol",
        "Document",
        "Customer or destination",
        "Note",
      ],
      ...rows.map(({ lot, movement, quantity }) => {
        const invoice = invoices.get(movement.referenceId ?? "");
        const transfer = manifests.get(movement.referenceId ?? "");
        const spec = lot.batch?.snapshot as Prisma.JsonObject | undefined;
        const absolute = quantity.abs();
        const volume =
          typeof spec?.packMl === "number"
            ? absolute.mul(spec.packMl).div(1000)
            : spec?.stage === "BULK"
              ? absolute
              : null;
        const pure =
          volume && lot.batch?.abvBps != null
            ? volume.mul(lot.batch.abvBps).div(10000)
            : null;
        return [
          movement.occurredAt.toISOString(),
          movement.movementType,
          lot.code,
          lot.status,
          movement.product.sku,
          movement.product.name,
          movement.branch.name,
          movement.location.name,
          absolute,
          movement.product.unit.symbol,
          volume?.toDecimalPlaces(4),
          pure?.toDecimalPlaces(4),
          invoice?.invoiceNumber ??
            transfer?.transferNumber ??
            movement.referenceId,
          invoice?.customerName ?? transfer?.toBranch.name,
          movement.movementType === "PRODUCTION_WRITE_OFF"
            ? movement.reason
            : "",
        ];
      }),
    ]);
  }

  private async exportStamps(
    req: RequestContext,
    range: { gte: Date; lt: Date },
  ) {
    if (!req.tenant!.permissions.includes(quality))
      throw new ForbiddenException(
        "The stamp register requires quality permission.",
      );
    const events = await prisma.manufacturingStampEvent.findMany({
      where: { stampStock: this.scope(req), createdAt: range },
      include: {
        stampStock: {
          select: {
            egmsPack: true,
            productId: true,
            branchId: true,
            serialFirst: true,
            serialLast: true,
          },
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const [products, branches] = await Promise.all([
      prisma.product.findMany({
        where: {
          organizationId: req.tenant!.organizationId,
          id: {
            in: [...new Set(events.map((event) => event.stampStock.productId))],
          },
        },
        select: { id: true, name: true },
      }),
      prisma.branch.findMany({
        where: this.scope(req).branchId
          ? { id: this.scope(req).branchId }
          : { organizationId: req.tenant!.organizationId },
        select: { id: true, name: true },
      }),
    ]);
    const names = new Map(products.map(({ id, name }) => [id, name]));
    const locations = new Map(branches.map(({ id, name }) => [id, name]));
    return this.csv([
      [
        "Date (UTC)",
        "Branch",
        "Product",
        "EGMS packet",
        "First serial",
        "Last serial",
        "Movement",
        "Quantity",
        "Reference",
      ],
      ...events.map(({ stampStock, createdAt, kind, quantity, reference }) => [
        createdAt.toISOString(),
        locations.get(stampStock.branchId),
        names.get(stampStock.productId),
        stampStock.egmsPack,
        stampStock.serialFirst,
        stampStock.serialLast,
        kind,
        quantity,
        reference,
      ]),
    ]);
  }
}
