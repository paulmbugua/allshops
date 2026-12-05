import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { prisma } from "@allshops/database";
import { MailService } from "./mail.service.js";
import { RestaurantSmsService } from "./restaurant-sms.service.js";

const maxAttempts = 6;
const intervalMs = 10_000;
const leaseMs = 180_000;

@Injectable()
export class RestaurantMailService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RestaurantMailService.name);
  private timer?: ReturnType<typeof setInterval>;
  private run?: Promise<void>;

  constructor(
    private readonly mail: MailService,
    private readonly sms: RestaurantSmsService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => {
      if (this.run) return;
      this.run = Promise.all([
        this.processNext().catch(() =>
          this.logger.warn("Reservation mail processing failed."),
        ),
        this.sms
          .processNext()
          .catch(() => this.logger.warn("Reservation SMS processing failed.")),
      ])
        .then(() => undefined)
        .finally(() => {
          this.run = undefined;
        });
    }, intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.run;
  }

  async processNext() {
    const now = new Date();
    await prisma.restaurantReservationMail.updateMany({
      where: {
        status: { in: ["PENDING", "SENDING"] },
        nextAttemptAt: { lte: now },
        booking: { OR: [{ status: "CANCELLED" }, { startsAt: { lte: now } }] },
      },
      data: { status: "SKIPPED" },
    });
    const pending = await prisma.restaurantReservationMail.findFirst({
      where: {
        status: { in: ["PENDING", "SENDING"] },
        nextAttemptAt: { lte: now },
        booking: { status: "RESERVED", startsAt: { gt: now } },
      },
      orderBy: [{ nextAttemptAt: "asc" }, { bookingId: "asc" }],
      include: {
        booking: {
          include: {
            branch: {
              select: { name: true, organization: { select: { name: true } } },
            },
          },
        },
      },
    });
    if (!pending) return;
    const claim = await prisma.restaurantReservationMail.updateMany({
      where: {
        bookingId: pending.bookingId,
        status: pending.status,
        attempts: pending.attempts,
        nextAttemptAt: { lte: now },
        booking: { status: "RESERVED", startsAt: { gt: now } },
      },
      data: {
        status: "SENDING",
        attempts: { increment: 1 },
        nextAttemptAt: new Date(Date.now() + leaseMs),
      },
    });
    if (!claim.count) return;
    const attempt = pending.attempts + 1;
    const lease = {
      bookingId: pending.bookingId,
      status: "SENDING",
      attempts: attempt,
    };
    try {
      if (attempt > maxAttempts)
        throw new Error("The reservation delivery lease expired.");
      await this.mail.sendReservation({
        recipient: pending.recipient,
        bookingId: pending.bookingId,
        guest: pending.booking.guest,
        outlet: pending.booking.branch.name,
        business: pending.booking.branch.organization.name,
        startsAt: pending.booking.startsAt,
        partySize: pending.booking.partySize,
      });
    } catch {
      const failed = attempt >= maxAttempts;
      await prisma.$transaction(async (tx) => {
        const changed = await tx.restaurantReservationMail.updateMany({
          where: lease,
          data: {
            status: failed ? "FAILED" : "PENDING",
            nextAttemptAt: new Date(
              Date.now() + 30_000 * 2 ** Math.min(attempt - 1, maxAttempts),
            ),
          },
        });
        if (failed && changed.count) {
          const dedupeKey = `RESERVATION_MAIL:${pending.bookingId}`;
          await tx.operationalAlert.upsert({
            where: {
              organizationId_dedupeKey: {
                organizationId: pending.booking.organizationId,
                dedupeKey,
              },
            },
            create: {
              organizationId: pending.booking.organizationId,
              branchId: pending.booking.branchId,
              dedupeKey,
              type: "RESERVATION_MAIL",
              severity: "WARNING",
              title: "Reservation email failed",
              message:
                "The reservation was saved, but confirmation could not be delivered.",
              entityType: "RestaurantBooking",
              entityId: pending.bookingId,
            },
            update: { status: "OPEN", resolvedAt: null },
          });
        }
      });
      return;
    }
    await prisma.$transaction(async (tx) => {
      const sentAt = new Date();
      const changed = await tx.restaurantReservationMail.updateMany({
        where: lease,
        data: { status: "SENT", sentAt },
      });
      if (changed.count) {
        await tx.operationalAlert.updateMany({
          where: {
            organizationId: pending.booking.organizationId,
            dedupeKey: `RESERVATION_MAIL:${pending.bookingId}`,
            status: { not: "RESOLVED" },
          },
          data: { status: "RESOLVED", resolvedAt: sentAt },
        });
      }
    });
  }
}
