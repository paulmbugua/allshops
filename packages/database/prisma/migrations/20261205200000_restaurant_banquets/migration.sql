CREATE TABLE "restaurant_banquets" (
  "id" UUID PRIMARY KEY,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  "title" TEXT NOT NULL,
  "organizer" TEXT NOT NULL,
  "room" TEXT NOT NULL,
  "roomKey" TEXT NOT NULL,
  "guests" INTEGER NOT NULL CHECK ("guests" > 0),
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "seating" TEXT NOT NULL,
  "packageName" TEXT NOT NULL,
  "catering" TEXT,
  "rateUnit" TEXT NOT NULL,
  "units" INTEGER NOT NULL CHECK ("units" > 0),
  "rateMinor" INTEGER NOT NULL CHECK ("rateMinor" >= 0),
  "totalMinor" INTEGER NOT NULL CHECK ("totalMinor" >= 0),
  "status" TEXT NOT NULL DEFAULT 'QUOTED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CHECK ("startsAt" < "endsAt")
);
CREATE INDEX "restaurant_banquets_branchId_roomKey_status_startsAt_idx"
  ON "restaurant_banquets" ("branchId", "roomKey", "status", "startsAt");
