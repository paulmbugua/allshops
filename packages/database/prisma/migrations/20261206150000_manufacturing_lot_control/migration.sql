-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "StockMovementType" ADD VALUE 'PRODUCTION_ISSUE';
ALTER TYPE "StockMovementType" ADD VALUE 'PRODUCTION_OUTPUT';
ALTER TYPE "StockMovementType" ADD VALUE 'PRODUCTION_WRITE_OFF';

-- CreateTable
CREATE TABLE "manufacturing_specs" (
    "productId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "packMl" INTEGER,
    "minAbvBps" INTEGER,
    "maxAbvBps" INTEGER,
    "stampRequired" BOOLEAN NOT NULL DEFAULT false,
    "permitRef" TEXT,
    "recipe" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "manufacturing_specs_pkey" PRIMARY KEY ("productId")
);

-- CreateTable
CREATE TABLE "manufacturing_batches" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "productName" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "planned" DECIMAL(18,4) NOT NULL,
    "actual" DECIMAL(18,4),
    "abvBps" INTEGER,
    "netLitres" DECIMAL(18,4),
    "alcoholLitres" DECIMAL(18,4),
    "materialCostMinor" INTEGER,
    "equipmentRef" TEXT,
    "operatorNotes" TEXT,
    "qualityRef" TEXT,
    "disposition" TEXT,
    "stampStockId" UUID,
    "stampsApplied" INTEGER,
    "stampsDamaged" INTEGER,
    "activationRef" TEXT,
    "snapshot" JSONB NOT NULL,
    "createdBy" UUID NOT NULL,
    "processedBy" UUID,
    "reviewedBy" UUID,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "manufacturing_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "manufacturing_batch_events" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "details" TEXT,
    "authorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "manufacturing_batch_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "manufacturing_lots" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "batchId" UUID,
    "sourceReceiptId" UUID,
    "supplierLot" TEXT,
    "intakeRef" TEXT,
    "expiry" TIMESTAMP(3),
    "unitCostMinor" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RELEASED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "manufacturing_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "manufacturing_lot_stock" (
    "lotId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "manufacturing_lot_stock_pkey" PRIMARY KEY ("lotId","locationId")
);

-- CreateTable
CREATE TABLE "manufacturing_allocations" (
    "movementId" UUID NOT NULL,
    "lotId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "manufacturing_allocations_pkey" PRIMARY KEY ("movementId","lotId")
);

-- CreateTable
CREATE TABLE "manufacturing_stamp_stock" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "egmsPack" TEXT NOT NULL,
    "serialFirst" TEXT,
    "serialLast" TEXT,
    "received" INTEGER NOT NULL,
    "applied" INTEGER NOT NULL DEFAULT 0,
    "damaged" INTEGER NOT NULL DEFAULT 0,
    "returned" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "manufacturing_stamp_stock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "manufacturing_stamp_events" (
    "id" UUID NOT NULL,
    "stampStockId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reference" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "manufacturing_stamp_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "manufacturing_specs_organizationId_idx" ON "manufacturing_specs"("organizationId");

-- CreateIndex
CREATE INDEX "manufacturing_batches_organizationId_branchId_status_create_idx" ON "manufacturing_batches"("organizationId", "branchId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "manufacturing_batches_organizationId_code_key" ON "manufacturing_batches"("organizationId", "code");

-- CreateIndex
CREATE INDEX "manufacturing_batch_events_batchId_createdAt_idx" ON "manufacturing_batch_events"("batchId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "manufacturing_lots_batchId_key" ON "manufacturing_lots"("batchId");

-- CreateIndex
CREATE INDEX "manufacturing_lots_organizationId_productId_status_idx" ON "manufacturing_lots"("organizationId", "productId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "manufacturing_lots_organizationId_code_key" ON "manufacturing_lots"("organizationId", "code");

-- CreateIndex
CREATE INDEX "manufacturing_lot_stock_locationId_quantity_idx" ON "manufacturing_lot_stock"("locationId", "quantity");

-- CreateIndex
CREATE INDEX "manufacturing_allocations_lotId_idx" ON "manufacturing_allocations"("lotId");

-- CreateIndex
CREATE INDEX "manufacturing_stamp_stock_organizationId_branchId_productId_idx" ON "manufacturing_stamp_stock"("organizationId", "branchId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "manufacturing_stamp_stock_organizationId_egmsPack_key" ON "manufacturing_stamp_stock"("organizationId", "egmsPack");

-- CreateIndex
CREATE INDEX "manufacturing_stamp_events_stampStockId_createdAt_idx" ON "manufacturing_stamp_events"("stampStockId", "createdAt");

-- AddForeignKey
ALTER TABLE "manufacturing_specs" ADD CONSTRAINT "manufacturing_specs_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_specs" ADD CONSTRAINT "manufacturing_specs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_batches" ADD CONSTRAINT "manufacturing_batches_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_batch_events" ADD CONSTRAINT "manufacturing_batch_events_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "manufacturing_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_lots" ADD CONSTRAINT "manufacturing_lots_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_lots" ADD CONSTRAINT "manufacturing_lots_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "manufacturing_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_lot_stock" ADD CONSTRAINT "manufacturing_lot_stock_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "manufacturing_lots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_allocations" ADD CONSTRAINT "manufacturing_allocations_movementId_fkey" FOREIGN KEY ("movementId") REFERENCES "stock_movements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_allocations" ADD CONSTRAINT "manufacturing_allocations_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "manufacturing_lots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_stamp_stock" ADD CONSTRAINT "manufacturing_stamp_stock_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_stamp_events" ADD CONSTRAINT "manufacturing_stamp_events_stampStockId_fkey" FOREIGN KEY ("stampStockId") REFERENCES "manufacturing_stamp_stock"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "manufacturing_specs" ADD CHECK ("stage" IN ('INPUT','BULK','FINISHED'));
ALTER TABLE "manufacturing_batches" ADD CHECK ("status" IN ('DRAFT','RUNNING','QC_HOLD','RELEASED','REJECTED','CANCELLED','RECALLED'));
ALTER TABLE "manufacturing_lots" ADD CHECK ("status" IN ('RELEASED','RECALLED'));
ALTER TABLE "manufacturing_lot_stock" ADD CHECK ("quantity" >= 0);
ALTER TABLE "manufacturing_stamp_stock" ADD CHECK ("received" > 0 AND "applied" >= 0 AND "damaged" >= 0 AND "returned" >= 0 AND "applied" + "damaged" + "returned" <= "received");

CREATE FUNCTION allshops_protect_manufacturing_product() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."type" IS DISTINCT FROM OLD."type" OR NEW."trackInventory" IS DISTINCT FROM OLD."trackInventory"
    OR NEW."allowNegativeStock" IS DISTINCT FROM OLD."allowNegativeStock" OR NEW."unitId" IS DISTINCT FROM OLD."unitId")
    AND EXISTS (SELECT 1 FROM "manufacturing_specs" WHERE "productId" = OLD.id) THEN
    RAISE EXCEPTION 'A lot-controlled product must retain its stock type, stock settings and unit';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER allshops_protect_manufacturing_product BEFORE UPDATE ON "products"
FOR EACH ROW EXECUTE FUNCTION allshops_protect_manufacturing_product();

INSERT INTO "permissions" ("id","code","description") VALUES
  (gen_random_uuid(), 'manufacturing.read', 'View manufacturing batches and lot traceability'),
  (gen_random_uuid(), 'manufacturing.configure', 'Configure stock specifications and production recipes'),
  (gen_random_uuid(), 'manufacturing.run', 'Record material issuance, intake and production'),
  (gen_random_uuid(), 'manufacturing.quality', 'Approve quality release, manage excise stamps and recall lots')
ON CONFLICT ("code") DO NOTHING;
INSERT INTO "role_permissions" ("roleId","permissionId")
SELECT r."id",p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."isSystemRole" AND p."code" LIKE 'manufacturing.%'
  AND (r."code" IN ('OWNER','ADMIN','ORGANIZATION_ADMIN')
    OR (r."code" = 'INVENTORY_MANAGER' AND p."code" IN ('manufacturing.read','manufacturing.run')))
ON CONFLICT DO NOTHING;
