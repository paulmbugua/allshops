ALTER TABLE "sales" ADD COLUMN "splitFromSaleId" UUID REFERENCES "sales"("id") ON DELETE SET NULL;
CREATE INDEX "sales_splitFromSaleId_status_idx" ON "sales"("splitFromSaleId", "status");
