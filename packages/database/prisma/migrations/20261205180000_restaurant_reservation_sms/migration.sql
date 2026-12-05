CREATE TABLE "restaurant_reservation_sms" (
  "bookingId" UUID PRIMARY KEY REFERENCES "restaurant_bookings"("id") ON DELETE CASCADE,
  "phone" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "providerId" TEXT,
  "submittedAt" TIMESTAMP(3)
);
CREATE INDEX "restaurant_reservation_sms_status_nextAttemptAt_idx"
  ON "restaurant_reservation_sms" ("status", "nextAttemptAt");
