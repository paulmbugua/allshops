ALTER TABLE "sale_items" ADD COLUMN "kitchenStation" TEXT;

CREATE TABLE "restaurant_kitchen_routes" (
  "branchId" UUID NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  "categoryId" UUID NOT NULL REFERENCES "categories"("id") ON DELETE CASCADE,
  "station" TEXT NOT NULL,
  PRIMARY KEY ("branchId", "categoryId")
);
