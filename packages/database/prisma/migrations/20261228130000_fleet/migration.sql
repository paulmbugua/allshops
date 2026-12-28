-- CreateTable
CREATE TABLE "fleet_vehicles" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "plate" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "vin" TEXT,
    "ownership" TEXT NOT NULL,
    "driver" TEXT,
    "fuel" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "acquisitionMinor" INTEGER,
    "budgetMinor" INTEGER,
    "openingKm" INTEGER NOT NULL,
    "km" INTEGER NOT NULL,
    "serviceKm" INTEGER,
    "serviceDate" TEXT,
    "insuranceDate" TEXT,
    "inspectionDate" TEXT,
    "permitDate" TEXT,
    "notes" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fleet_vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fleet_entries" (
    "id" UUID NOT NULL,
    "vehicleId" UUID NOT NULL,
    "expenseId" UUID,
    "requestId" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "method" TEXT,
    "kind" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "km" INTEGER,
    "previousKm" INTEGER NOT NULL,
    "driver" TEXT,
    "vendor" TEXT,
    "reference" TEXT,
    "quantityMilli" INTEGER,
    "fullTank" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fleet_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fleet_vehicles_organizationId_branchId_idx" ON "fleet_vehicles"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "fleet_vehicles_organizationId_plate_key" ON "fleet_vehicles"("organizationId", "plate");

-- CreateIndex
CREATE UNIQUE INDEX "fleet_vehicles_organizationId_vin_key" ON "fleet_vehicles"("organizationId", "vin");

-- CreateIndex
CREATE UNIQUE INDEX "fleet_entries_expenseId_key" ON "fleet_entries"("expenseId");

-- CreateIndex
CREATE UNIQUE INDEX "fleet_entries_requestId_key" ON "fleet_entries"("requestId");

-- CreateIndex
CREATE INDEX "fleet_entries_vehicleId_date_idx" ON "fleet_entries"("vehicleId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "fleet_entries_vehicleId_reference_key" ON "fleet_entries"("vehicleId", "reference");

-- AddForeignKey
ALTER TABLE "fleet_vehicles" ADD CONSTRAINT "fleet_vehicles_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fleet_vehicles" ADD CONSTRAINT "fleet_vehicles_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "fleet_entries" ADD CONSTRAINT "fleet_entries_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "fleet_vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fleet_entries" ADD CONSTRAINT "fleet_entries_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "expenses"("id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;
