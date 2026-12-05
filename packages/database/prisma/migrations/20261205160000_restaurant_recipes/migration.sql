ALTER TYPE "StockMovementType" ADD VALUE 'KITCHEN_CONSUMPTION';
ALTER TYPE "StockMovementType" ADD VALUE 'KITCHEN_WASTE';
ALTER TABLE "sale_items" ADD COLUMN "kitchenIngredients" JSONB;

CREATE TABLE "restaurant_recipe_ingredients" (
  "menuProductId" UUID NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "ingredientId" UUID NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "quantity" DECIMAL(18,4) NOT NULL CHECK ("quantity" > 0),
  PRIMARY KEY ("menuProductId", "ingredientId"),
  CHECK ("menuProductId" <> "ingredientId")
);
CREATE INDEX "restaurant_recipe_ingredients_ingredientId_idx" ON "restaurant_recipe_ingredients"("ingredientId");
