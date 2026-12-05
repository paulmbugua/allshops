CREATE TABLE "restaurant_reservation_mail" (
  "bookingId" UUID PRIMARY KEY REFERENCES "restaurant_bookings"("id") ON DELETE CASCADE,
  "recipient" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sentAt" TIMESTAMP(3)
);
CREATE INDEX "restaurant_reservation_mail_status_nextAttemptAt_idx"
  ON "restaurant_reservation_mail"("status", "nextAttemptAt");
