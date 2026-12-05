CREATE TABLE "restaurant_tables" (
  "id" UUID PRIMARY KEY,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "area" TEXT NOT NULL,
  "seats" INTEGER NOT NULL CHECK ("seats" > 0),
  "column" INTEGER NOT NULL CHECK ("column" BETWEEN 1 AND 8),
  "row" INTEGER NOT NULL CHECK ("row" BETWEEN 1 AND 30),
  "status" TEXT NOT NULL DEFAULT 'VACANT',
  "waiterId" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "restaurant_tables_branchId_area_name_key" ON "restaurant_tables"("branchId","area","name");
CREATE UNIQUE INDEX "restaurant_tables_branchId_area_column_row_key" ON "restaurant_tables"("branchId","area","column","row");
CREATE INDEX "restaurant_tables_organizationId_branchId_idx" ON "restaurant_tables"("organizationId","branchId");

CREATE TABLE "restaurant_bookings" (
  "id" UUID PRIMARY KEY,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  "tableId" UUID REFERENCES "restaurant_tables"("id") ON DELETE RESTRICT,
  "guest" TEXT NOT NULL,
  "partySize" INTEGER NOT NULL CHECK ("partySize" > 0),
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL CHECK ("endsAt" > "startsAt"),
  "status" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "restaurant_bookings_organizationId_branchId_status_startsAt_idx" ON "restaurant_bookings"("organizationId","branchId","status","startsAt");
ALTER TABLE "sales" ADD COLUMN "restaurantTableId" UUID REFERENCES "restaurant_tables"("id") ON DELETE RESTRICT;
CREATE UNIQUE INDEX "restaurant_one_open_order_per_table" ON "sales"("restaurantTableId") WHERE "status" = 'HELD' AND "restaurantTableId" IS NOT NULL;
