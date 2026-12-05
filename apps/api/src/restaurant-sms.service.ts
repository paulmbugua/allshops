import { Injectable } from "@nestjs/common";
import { prisma } from "@allshops/database";
import { z } from "zod";

export const kenyanMobile = z
  .string()
  .trim()
  .max(25)
  .transform((phone) => phone.replace(/[ ().-]/g, ""))
  .pipe(
    z
      .string()
      .regex(/^(?:0|\+?254)[17]\d{8}$/, "Enter a valid Kenyan mobile number."),
  )
  .transform((phone) => `+254${phone.slice(-9)}`);

type Submission =
  | { status: "SUBMITTED"; providerId: string }
  | { status: "FAILED" | "REVIEW" | "RETRY" };

const providerReply = z.object({
  SMSMessageData: z.object({
    Recipients: z
      .array(
        z.object({
          statusCode: z.number(),
          messageId: z.string().min(1).optional(),
        }),
      )
      .length(1),
  }),
});

@Injectable()
export class RestaurantSmsService {
  configured() {
    return Boolean(
      process.env.AT_USERNAME?.trim() && process.env.AT_API_KEY?.trim(),
    );
  }

  async send(phone: string, message: string): Promise<Submission> {
    const username = process.env.AT_USERNAME?.trim();
    const apiKey = process.env.AT_API_KEY?.trim();
    const sender = process.env.AT_SENDER_ID?.trim();
    if (!username || !apiKey) return { status: "RETRY" };
    const domain =
      username === "sandbox"
        ? "api.sandbox.africastalking.com"
        : "api.africastalking.com";
    const body = new URLSearchParams({ username, to: phone, message });
    if (sender) body.set("from", sender);
    try {
      const response = await fetch(`https://${domain}/version1/messaging`, {
        method: "POST",
        headers: { apikey: apiKey, accept: "application/json" },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 429) return { status: "RETRY" };
      if (response.status >= 500) return { status: "REVIEW" };
      if (!response.ok) return { status: "FAILED" };
      const result = providerReply.safeParse(await response.json());
      if (!result.success) return { status: "REVIEW" };
      const [recipient] = result.data.SMSMessageData.Recipients;
      if (recipient && [100, 101].includes(recipient.statusCode)) {
        return recipient.messageId
          ? { status: "SUBMITTED", providerId: recipient.messageId }
          : { status: "REVIEW" };
      }
      return { status: "FAILED" };
    } catch {
      return { status: "REVIEW" };
    }
  }

  async processNext() {
    const now = new Date();
    const liveBooking = { status: "RESERVED", startsAt: { gt: now } };
    await prisma.restaurantReservationSms.updateMany({
      where: { status: "PENDING", booking: { NOT: liveBooking } },
      data: { status: "SKIPPED" },
    });
    const pending = await prisma.restaurantReservationSms.findFirst({
      where: {
        status: { in: ["PENDING", "SENDING"] },
        nextAttemptAt: { lte: now },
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
    const prior = {
      bookingId: pending.bookingId,
      status: pending.status,
      attempts: pending.attempts,
    };
    if (pending.status === "SENDING") {
      await this.finish(prior, pending.booking, { status: "REVIEW" });
      return;
    }
    const claimed = await prisma.restaurantReservationSms.updateMany({
      where: { ...prior, booking: liveBooking },
      data: {
        status: "SENDING",
        attempts: { increment: 1 },
        nextAttemptAt: new Date(Date.now() + 90_000),
      },
    });
    if (!claimed.count) return;
    const booking = pending.booking;
    const date = new Intl.DateTimeFormat("en-KE", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Africa/Nairobi",
    }).format(booking.startsAt);
    const outlet = booking.branch.name.slice(0, 60);
    const business = booking.branch.organization.name.slice(0, 60);
    const result = await this.send(
      pending.phone,
      `Booking ${booking.id.slice(0, 8).toUpperCase()} confirmed at ${business}, ${outlet}, on ${date} EAT for ${booking.partySize} guests.`,
    );
    await this.finish(
      { ...prior, status: "SENDING", attempts: prior.attempts + 1 },
      booking,
      result,
    );
  }

  private async finish(
    lease: { bookingId: string; status: string; attempts: number },
    booking: { organizationId: string; branchId: string },
    submission: Submission,
  ) {
    const retry = submission.status === "RETRY" && lease.attempts < 5;
    const status = retry
      ? "PENDING"
      : submission.status === "RETRY"
        ? "FAILED"
        : submission.status;
    await prisma.$transaction(async (tx) => {
      const result = await tx.restaurantReservationSms.updateMany({
        where: lease,
        data: {
          status,
          ...(retry && {
            nextAttemptAt: new Date(Date.now() + 60_000 * 2 ** lease.attempts),
          }),
          ...(submission.status === "SUBMITTED" && {
            providerId: submission.providerId,
            submittedAt: new Date(),
          }),
        },
      });
      if (!result.count || (status !== "FAILED" && status !== "REVIEW")) return;
      const dedupeKey = `RESERVATION_SMS:${lease.bookingId}`;
      await tx.operationalAlert.upsert({
        where: {
          organizationId_dedupeKey: {
            organizationId: booking.organizationId,
            dedupeKey,
          },
        },
        update: { status: "OPEN", resolvedAt: null },
        create: {
          organizationId: booking.organizationId,
          branchId: booking.branchId,
          dedupeKey,
          type: "RESERVATION_SMS",
          severity: "WARNING",
          title: "Reservation SMS needs attention",
          message:
            status === "REVIEW"
              ? "Check the SMS provider before contacting the guest again."
              : "The provider did not accept the reservation SMS.",
          entityType: "RestaurantBooking",
          entityId: lease.bookingId,
        },
      });
    });
  }
}
