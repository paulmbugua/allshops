CREATE TABLE "restaurant_deliveries" (
  "saleId" UUID PRIMARY KEY REFERENCES "sales"("id") ON DELETE CASCADE,
  "address" TEXT NOT NULL,
  "driverId" UUID NOT NULL,
  "dispatchedAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL
);
