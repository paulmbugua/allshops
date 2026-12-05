import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma, prisma } from "@allshops/database";
import { z } from "zod";

export const blockingPayout = ["PREPARING", "PENDING", "OTP", "REVIEW", "PAID"];
const recipient = z.object({
  recipient_code: z.string().regex(/^RCP_\w+$/),
  domain: z.enum(["test", "live"]),
});
const transfer = z.object({
  reference: z.string(),
  currency: z.string(),
  amount: z.number().int(),
  domain: z.enum(["test", "live"]),
  status: z.string(),
  transfer_code: z.string().regex(/^TRF_\w+$/),
  recipient: z.object({ recipient_code: z.string() }).nullish(),
});
const envelope = z.object({ status: z.literal(true), data: z.unknown() });
const visible = {
  id: true,
  reference: true,
  amountMinor: true,
  status: true,
  mode: true,
  updatedAt: true,
} as const;
export const payoutSummary = {
  select: visible,
  take: 1,
  orderBy: { createdAt: "desc" },
} as const;

@Injectable()
export class PayrollPayoutService {
  private account(organizationId: string) {
    try {
      const accounts = JSON.parse(
        process.env.PAYROLL_PAYSTACK_ACCOUNTS || "{}",
      );
      const key =
        Object.hasOwn(accounts, organizationId) && accounts[organizationId];
      if (
        typeof key === "string" &&
        /^sk_(live|test)_[a-zA-Z0-9]+$/.test(key)
      ) {
        return {
          key,
          mode: key.startsWith("sk_live_")
            ? ("live" as const)
            : ("test" as const),
        };
      }
    } catch {
      /* Invalid configuration leaves payouts unavailable. */
    }
    return null;
  }

  mode(organizationId: string) {
    return this.account(organizationId)?.mode ?? null;
  }

  private async request(key: string, path: string, data?: object) {
    const response = await fetch(`https://api.paystack.co${path}`, {
      method: data ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      ...(data && { body: JSON.stringify(data) }),
      signal: AbortSignal.timeout(12_000),
      redirect: "error",
    });
    if (!response.ok)
      throw new ServiceUnavailableException(
        "Paystack could not confirm the request.",
      );
    return envelope.parse(await response.json()).data;
  }

  async start(
    scope: { organizationId: string; branchId: string },
    entryId: string,
    userId: string,
    expectedUpdatedAt: Date,
    confirmLastFour: string,
  ) {
    const account = this.account(scope.organizationId);
    if (!account)
      throw new ServiceUnavailableException(
        "This business has no Paystack payout account configured.",
      );
    const prepared = await prisma
      .$transaction(
        async (tx) => {
          const entry = await tx.restaurantPayrollEntry.findFirst({
            where: {
              id: entryId,
              branchId: scope.branchId,
              approvedAt: { not: null },
              paidAt: null,
              netMinor: { gt: 0 },
              updatedAt: expectedUpdatedAt,
            },
            include: {
              staff: {
                select: {
                  displayName: true,
                  payrollProfile: { select: { payoutPhone: true } },
                },
              },
            },
          });
          if (!entry)
            throw new ConflictException(
              "Reload the approved, unpaid payroll entry before paying.",
            );
          const previous = await tx.payrollPayout.findFirst({
            where: { entryId, status: { in: blockingPayout } },
            select: visible,
          });
          if (previous) return { previous };
          const phone = entry.staff.payrollProfile?.payoutPhone;
          if (!phone || phone.slice(-4) !== confirmLastFour)
            throw new BadRequestException(
              "Confirm the last four digits of the employee’s saved M-Pesa number.",
            );
          const current = await tx.restaurantPayrollEntry.updateMany({
            where: {
              id: entryId,
              updatedAt: expectedUpdatedAt,
              paidAt: null,
              approvedAt: { not: null },
            },
            data: { updatedAt: new Date() },
          });
          if (!current.count)
            throw new ConflictException(
              "Payroll changed. Reload before sending a payout.",
            );
          const payout = await tx.payrollPayout.create({
            data: {
              entryId,
              amountMinor: entry.netMinor,
              reference: `salary-${randomUUID()}`,
              status: "PREPARING",
              mode: account.mode,
              initiatedBy: userId,
            },
          });
          await this.audit(
            tx,
            scope.organizationId,
            userId,
            payout.id,
            "PAYROLL_PAYOUT_REQUESTED",
          );
          return {
            payout,
            phone,
            name: entry.employeeName ?? entry.staff.displayName,
          };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          ["P2002", "P2034"].includes(error.code)
        )
          throw new ConflictException(
            "Payroll changed. Reload and check the payout status.",
          );
        throw error;
      });
    if ("previous" in prepared) return prepared.previous;
    const { payout, phone, name } = prepared;
    let recipientCode: string;
    try {
      const result = recipient.parse(
        await this.request(account.key, "/transferrecipient", {
          type: "mobile_money",
          name,
          account_number: `0${phone.slice(-9)}`,
          bank_code: "MPESA",
          currency: "KES",
        }),
      );
      if (result.domain !== account.mode)
        throw new Error("Account mode mismatch");
      recipientCode = result.recipient_code;
    } catch {
      // No money can move before the transfer request is made.
      await prisma.payrollPayout.updateMany({
        where: { id: payout.id, status: "PREPARING" },
        data: { status: "FAILED" },
      });
      return prisma.payrollPayout.findUniqueOrThrow({
        where: { id: payout.id },
        select: visible,
      });
    }
    const submitting = await prisma.payrollPayout.updateMany({
      where: { id: payout.id, status: "PREPARING" },
      data: { recipientCode, status: "PENDING" },
    });
    if (!submitting.count)
      return prisma.payrollPayout.findUniqueOrThrow({
        where: { id: payout.id },
        select: visible,
      });
    try {
      await this.request(account.key, "/transfer", {
        source: "balance",
        amount: payout.amountMinor,
        currency: "KES",
        recipient: recipientCode,
        reference: payout.reference,
        reason: "Salary payment",
      }).then(async (body) => {
        const result = transfer.partial({ recipient: true }).safeParse(body);
        if (
          result.success &&
          result.data.reference === payout.reference &&
          result.data.domain === account.mode &&
          result.data.currency === "KES" &&
          result.data.amount === payout.amountMinor &&
          result.data.status === "otp"
        ) {
          await prisma.payrollPayout.updateMany({
            where: { id: payout.id, status: "PENDING" },
            data: { status: "OTP", providerCode: result.data.transfer_code },
          });
        }
      });
    } catch {
      await prisma.payrollPayout.updateMany({
        where: { id: payout.id, status: "PENDING" },
        data: { status: "REVIEW" },
      });
    }
    return this.refresh(scope, entryId, payout.id, userId);
  }

  async refresh(
    scope: { organizationId: string; branchId: string },
    entryId: string,
    payoutId: string,
    userId: string,
    otp?: string,
  ) {
    const row = await prisma.payrollPayout.findFirst({
      where: { id: payoutId, entryId, entry: { branchId: scope.branchId } },
    });
    if (!row) throw new NotFoundException("Salary payout not found.");
    const account = this.account(scope.organizationId);
    if (!account || account.mode !== row.mode)
      throw new ServiceUnavailableException(
        "The original Paystack payout environment is unavailable.",
      );
    if (otp) {
      if (row.status !== "OTP" || !row.providerCode)
        throw new ConflictException("This payout is not waiting for an OTP.");
      await this.request(account.key, "/transfer/finalize_transfer", {
        transfer_code: row.providerCode,
        otp,
      });
    }
    if (
      row.status === "FAILED" ||
      row.status === "TEST_SUCCESS" ||
      row.status === "REVERSED"
    ) {
      return prisma.payrollPayout.findUniqueOrThrow({
        where: { id: row.id },
        select: visible,
      });
    }
    if (
      row.status === "PREPARING" &&
      Date.now() - row.updatedAt.getTime() > 5 * 60_000
    ) {
      // Preparation had no recipient recorded and could not have issued a transfer.
      await prisma.payrollPayout.updateMany({
        where: { id: row.id, status: "PREPARING" },
        data: { status: "FAILED" },
      });
      return prisma.payrollPayout.findUniqueOrThrow({
        where: { id: row.id },
        select: visible,
      });
    }
    const found = await this.request(
      account.key,
      `/transfer/verify/${row.reference}`,
    )
      .then((value) => transfer.safeParse(value))
      .catch(() => null);
    if (!found?.success)
      return prisma.payrollPayout.findUniqueOrThrow({
        where: { id: row.id },
        select: visible,
      });
    const result = found.data;
    if (
      result.reference !== row.reference ||
      result.currency !== "KES" ||
      result.amount !== row.amountMinor ||
      result.domain !== row.mode ||
      !row.recipientCode ||
      result.recipient?.recipient_code !== row.recipientCode
    ) {
      throw new ConflictException(
        "Paystack returned details that do not match this payroll payout. Review the transfer before taking action.",
      );
    }
    const status =
      result.status === "success"
        ? row.mode === "live"
          ? "PAID"
          : "TEST_SUCCESS"
        : result.status === "otp"
          ? "OTP"
          : ["failed", "abandoned", "rejected", "blocked"].includes(
                result.status,
              )
            ? "FAILED"
            : result.status === "reversed"
              ? "REVERSED"
              : "PENDING";
    return prisma.$transaction(async (tx) => {
      if (
        row.status === status ||
        (row.status === "PAID" && status !== "REVERSED")
      )
        return tx.payrollPayout.findUniqueOrThrow({
          where: { id: row.id },
          select: visible,
        });
      const updated = await tx.payrollPayout.updateMany({
        where: { id: row.id, status: row.status, updatedAt: row.updatedAt },
        data: { status, providerCode: result.transfer_code },
      });
      if (updated.count) {
        if (status === "PAID") {
          const saved = await tx.restaurantPayrollEntry.updateMany({
            where: {
              id: entryId,
              paidAt: null,
              approvedAt: { not: null },
              netMinor: row.amountMinor,
            },
            data: {
              paidAt: new Date(),
              paymentMethod: "MPESA",
              paymentReference: row.reference,
              paymentUserId: row.initiatedBy,
            },
          });
          if (!saved.count)
            throw new ConflictException(
              "The paid transfer needs reconciliation with its payroll entry.",
            );
        } else if (status === "REVERSED" && row.status === "PAID") {
          await tx.restaurantPayrollEntry.updateMany({
            where: { id: entryId, paymentReference: row.reference },
            data: {
              paidAt: null,
              paymentMethod: null,
              paymentReference: null,
              paymentUserId: null,
            },
          });
        }
        await this.audit(
          tx,
          scope.organizationId,
          userId,
          row.id,
          `PAYROLL_PAYOUT_${status}`,
        );
      }
      return tx.payrollPayout.findUniqueOrThrow({
        where: { id: row.id },
        select: visible,
      });
    });
  }

  private audit(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
    entityId: string,
    action: string,
  ) {
    return tx.auditLog.create({
      data: {
        organizationId,
        userId,
        entityId,
        action,
        entityType: "PayrollPayout",
      },
    });
  }
}
