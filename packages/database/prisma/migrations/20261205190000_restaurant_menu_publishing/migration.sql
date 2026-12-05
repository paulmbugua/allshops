ALTER TABLE "products" ADD COLUMN "limitToPublishedOutlets" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "restaurant_menu_outlets" (
  "productId" UUID NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "branchId" UUID NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  PRIMARY KEY ("productId", "branchId")
);
CREATE INDEX "restaurant_menu_outlets_branchId_idx" ON "restaurant_menu_outlets" ("branchId");
