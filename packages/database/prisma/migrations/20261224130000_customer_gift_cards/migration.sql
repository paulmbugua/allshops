CREATE TABLE "gift_cards" (
  "id" UUID PRIMARY KEY,
  "organizationId" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "customerId" UUID NOT NULL REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "issuedBy" UUID NOT NULL,
  "fundingRef" TEXT NOT NULL,
  "issuedMinor" INTEGER NOT NULL CHECK ("issuedMinor" > 0),
  "balanceMinor" INTEGER NOT NULL CHECK ("balanceMinor" BETWEEN 0 AND "issuedMinor"),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("organizationId", "fundingRef")
);
CREATE INDEX "gift_cards_organizationId_customerId_idx" ON "gift_cards"("organizationId","customerId");
