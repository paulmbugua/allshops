import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
} from "@nestjs/common";
import { Prisma, prisma } from "@allshops/database";
import { z } from "zod";
import {
  calculateKenyaPayroll,
  kenyaPayrollCoverage,
  kenyaPayrollInput,
  payPeriod,
  type KenyaPayrollCalculation,
} from "./kenya-payroll.js";
import { RequireAnyPermission, RequirePermission } from "./permissions.decorator.js";
import {
  printDate,
  printMoney,
  printPdfFile,
  type PrintDocument,
} from "./print-pdf.js";
import { csv } from "./reports.service.js";
import {
  PayrollPayoutService,
  blockingPayout,
  payoutSummary,
} from "./payroll-payout.service.js";
import { kenyanMobile } from "./restaurant-sms.service.js";
import type { RequestContext } from "./security.types.js";
import { assertUuid, parseInput } from "./validation.js";
import { assertOpenAttendanceMonth, workforceSnapshot } from "./hr-workforce.js";

const amount = z.number().int().min(0).max(2_147_483_647);
const version = z.string().datetime();
const nairobiDate = (value: Date) =>
  new Date(value.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
const payrollSnapshot = (calculation: Prisma.JsonValue | null) =>
  calculation as KenyaPayrollCalculation | null;
const taxDetailsSchema = z.object({
  kraPin: z.string().nullable(),
  nssfNumber: z.string().nullable(),
  shaNumber: z.string().nullable(),
});
const payslipDetails = {
  staff: { select: { displayName: true } },
  branch: { select: { name: true, organization: { select: { name: true } } } },
} as const;
const taxDetailFields = {
  kraPin: true,
  nssfNumber: true,
  shaNumber: true,
} as const;
const payrollProfileFields = {
  ...taxDetailFields,
  basicMinor: true,
  resident: true,
} as const;

@Controller("organizations/:organizationId")
export class PayrollController {
  constructor(private readonly payouts: PayrollPayoutService) {}

  private async scope(req: RequestContext, branchId: string) {
    assertUuid(branchId, "branchId");
    const { organizationId, branchId: assigned } = req.tenant!;
    if (assigned && assigned !== branchId)
      throw new ForbiddenException(
        "This branch is outside your payroll access.",
      );
    const branch = await prisma.branch.findFirst({
      where: { id: branchId, organizationId },
      select: {
        id: true,
        isActive: true,
        organization: { select: { currency: true } },
      },
    });
    if (!branch) throw new NotFoundException("Payroll branch not found.");
    return {
      organizationId,
      branchId,
      isActive: branch.isActive,
      currency: branch.organization.currency,
    };
  }

  private audit(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    action: string,
    entityType: string,
    entityId: string,
  ) {
    return tx.auditLog.create({
      data: {
        organizationId: req.tenant!.organizationId,
        userId: req.user!.id,
        action,
        entityType,
        entityId,
      },
    });
  }

  private concurrent(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ["P2034", "P2002"].includes(error.code)
    ) {
      throw new ConflictException(
        "Payroll changed. Reload the period and try again.",
      );
    }
    throw error;
  }

  @RequirePermission("payroll.read")
  @Get("payroll/branches")
  @Header("Cache-Control", "private, no-store")
  branches(@Req() req: RequestContext) {
    const { organizationId, branchId } = req.tenant!;
    return prisma.branch.findMany({
      where: { organizationId, id: branchId ?? undefined },
      select: { id: true, name: true, isActive: true },
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
    });
  }

  @RequirePermission("payroll.read")
  @Get(["payroll/:branchId", "restaurant/:branchId/payroll"])
  @Header("Cache-Control", "private, no-store")
  async payroll(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    const { period } = parseInput(z.object({ period: payPeriod }), query);
    const [staff, entries, attendance] = await prisma.$transaction([
      prisma.staffProfile.findMany({
        where: {
          organizationId,
          isActive: true,
          branches: { some: { branchId, isActive: true } },
        },
        orderBy: { displayName: "asc" },
        select: {
          id: true,
          displayName: true,
          employeeNumber: true,
          user: { select: { id: true, name: true } },
          payrollProfile: {
            select: { ...payrollProfileFields, payoutPhone: true },
          },
        },
      }),
      prisma.restaurantPayrollEntry.findMany({
        where: { branchId, period },
        include: {
          staff: { select: { displayName: true } },
          payouts: payoutSummary,
        },
        orderBy: { staff: { displayName: "asc" } },
      }),
      prisma.restaurantAttendance.findMany({
        where: { branchId, workDate: { startsWith: period } },
        include: { staff: { select: { displayName: true } } },
        orderBy: [{ workDate: "desc" }, { staff: { displayName: "asc" } }],
      }),
    ]);
    return {
      staff: staff.map(({ payrollProfile, ...person }) => {
        if (!payrollProfile) return { ...person, payrollProfile: null };
        const { payoutPhone, ...profile } = payrollProfile;
        return {
          ...person,
          payrollProfile: {
            ...profile,
            payoutLastFour: payoutPhone?.slice(-4) ?? null,
          },
        };
      }),
      entries,
      attendance,
      coverage: kenyaPayrollCoverage,
      payoutMode: this.payouts.mode(organizationId),
    };
  }

  @RequirePermission("payroll.read", "payroll.manage")
  @Patch("payroll/:branchId/profiles/:staffId")
  async saveProfile(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    this.assertCalculationScope(scope);
    assertUuid(staffId, "staffId");
    const memberNumber = z
      .string()
      .trim()
      .min(3)
      .max(40)
      .regex(/^[A-Za-z0-9 -]+$/)
      .nullable();
    const input = parseInput(
      z.object({
        basicMinor: amount,
        resident: z.boolean(),
        kraPin: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z]\d{9}[A-Z]$/, "Enter an 11-character KRA PIN.")
          .nullable(),
        nssfNumber: memberNumber,
        shaNumber: memberNumber,
      }),
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          await this.requireOutletStaff(
            tx,
            scope.organizationId,
            branchId,
            staffId,
          );
          const profile = await tx.kenyaPayrollProfile.upsert({
            where: { staffId },
            create: { ...input, staffId },
            update: input,
            select: payrollProfileFields,
          });
          await this.audit(
            tx,
            req,
            "PAYROLL_PROFILE_SAVED",
            "StaffProfile",
            staffId,
          );
          return profile;
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("payroll.read", "payroll.manage")
  @Post("payroll/:branchId/preview")
  async preview(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    this.assertCalculationScope(scope);
    const { period, input, staffId } = parseInput(
      z.object({ period: payPeriod, input: kenyaPayrollInput, staffId: z.string().uuid().optional() }),
      body,
    );
    if (!staffId) return calculateKenyaPayroll(period, input);
    await this.requireOutletStaff(prisma, scope.organizationId, branchId, staffId);
    return calculateKenyaPayroll(period, input, await workforceSnapshot(prisma, scope.organizationId, staffId, period));
  }

  @RequirePermission("payroll.read", "payroll.manage")
  @Patch("payroll/:branchId/staff/:staffId")
  async saveCalculatedPay(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    this.assertCalculationScope(scope);
    assertUuid(staffId, "staffId");
    const { period, input, expectedUpdatedAt } = parseInput(
      z.object({
        period: payPeriod,
        input: kenyaPayrollInput,
        expectedUpdatedAt: version.nullable(),
      }),
      body,
    );
    return this.saveDraft(
      req,
      scope,
      staffId,
      expectedUpdatedAt,
      {
        period,
        basicMinor: input.basicMinor,
        extraMinor: input.regularAllowancesMinor + input.irregularPayMinor,
        taxMinor: 0,
        statutoryMinor: 0,
        advanceMinor: input.advanceMinor,
        netMinor: 0,
      },
      input,
    );
  }

  @RequirePermission("payroll.read", "payroll.manage")
  @Patch("restaurant/:branchId/payroll/:staffId")
  async savePay(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    if (!scope.isActive)
      throw new ConflictException("This branch is inactive.");
    assertUuid(staffId, "staffId");
    const { expectedUpdatedAt, ...input } = parseInput(
      z.object({
        period: payPeriod,
        basicMinor: amount,
        extraMinor: amount,
        taxMinor: amount,
        statutoryMinor: amount,
        advanceMinor: amount,
        expectedUpdatedAt: z.string().datetime().nullable(),
      }),
      body,
    );
    const gross = input.basicMinor + input.extraMinor;
    const netMinor =
      gross - input.taxMinor - input.statutoryMinor - input.advanceMinor;
    if (gross > 2_147_483_647 || netMinor < 0)
      throw new BadRequestException(
        "Check the gross pay and deduction amounts.",
      );
    return this.saveDraft(req, scope, staffId, expectedUpdatedAt, {
      ...input,
      netMinor,
    });
  }

  private saveDraft(
    req: RequestContext,
    { organizationId, branchId }: { organizationId: string; branchId: string },
    staffId: string,
    expectedUpdatedAt: string | null,
    input: Pick<
      Prisma.RestaurantPayrollEntryUncheckedCreateInput,
      | "period"
      | "basicMinor"
      | "extraMinor"
      | "taxMinor"
      | "statutoryMinor"
      | "advanceMinor"
      | "netMinor"
    >,
    calculatedInput?: z.output<typeof kenyaPayrollInput>,
  ) {
    return prisma
      .$transaction(
        async (tx) => {
          const staff = await this.requireOutletStaff(
            tx,
            organizationId,
            branchId,
            staffId,
          );
          const key = { staffId_period: { staffId, period: input.period } };
          const existing = await tx.restaurantPayrollEntry.findUnique({
            where: key,
          });
          if (existing && existing.branchId !== branchId)
            throw new ConflictException(
              "This staff member has payroll at another outlet for this month.",
            );
          if (existing?.approvedAt)
            throw new ConflictException(
              "Approved payroll entries cannot be edited.",
            );
          if (existing?.calculation && !calculatedInput)
            throw new ConflictException(
              "Use the payroll workspace to change a calculated entry.",
            );
          if ((existing?.updatedAt.toISOString() ?? null) !== expectedUpdatedAt)
            throw new ConflictException(
              "Payroll has changed. Reload this month before saving.",
            );
          const workforce = await workforceSnapshot(tx, organizationId, staffId, input.period);
          if (!calculatedInput && workforce.overtimeMinor > 0) {
            throw new ConflictException("Use calculated payroll to include approved overtime.");
          }
          const calculation = calculatedInput && calculateKenyaPayroll(input.period, calculatedInput, workforce);
          const snapshot = {
            ...input,
            ...(calculation && {
              extraMinor: input.extraMinor + workforce.overtimeMinor,
              taxMinor: calculation.payeMinor, statutoryMinor: calculation.statutoryMinor, netMinor: calculation.netMinor,
            }),
            employeeName: staff.displayName,
            employeeNumber: staff.employeeNumber,
            payslipUserId: existing?.payslipUserId ?? staff.userId,
            employeeTaxDetails: staff.payrollProfile ?? Prisma.DbNull,
            ...(calculation && { calculation }),
          };
          const entry = await tx.restaurantPayrollEntry.upsert({
            where: key,
            create: { ...snapshot, staffId, branchId },
            update: snapshot,
          });
          await this.audit(
            tx,
            req,
            calculation
              ? "PAYROLL_CALCULATED_DRAFT_SAVED"
              : "PAYROLL_MANUAL_DRAFT_SAVED",
            "RestaurantPayrollEntry",
            entry.id,
          );
          return entry;
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  private assertCalculationScope(scope: {
    isActive: boolean;
    currency: string;
  }) {
    if (!scope.isActive)
      throw new ConflictException("This branch is inactive.");
    if (scope.currency !== "KES")
      throw new ConflictException(
        "Kenyan payroll requires a business currency of KES.",
      );
  }

  @RequirePermission("payroll.read", "payroll.approve")
  @Post([
    "payroll/:branchId/entries/:entryId/approve",
    "restaurant/:branchId/payroll/:entryId/approve",
  ])
  async approvePay(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("entryId") entryId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    assertUuid(entryId, "entryId");
    const { expectedUpdatedAt } = parseInput(
      z.object({ expectedUpdatedAt: z.string().datetime() }),
      body,
    );
    return prisma.$transaction(async (tx) => {
      const entry = await tx.restaurantPayrollEntry.findFirst({ where: { id: entryId, branchId } });
      if (!entry) throw new NotFoundException("Payroll entry not found.");
      const live = await workforceSnapshot(tx, scope.organizationId, entry.staffId, entry.period);
      const saved = payrollSnapshot(entry.calculation)?.workforce;
      if (saved ? JSON.stringify(saved) !== JSON.stringify(live) : live.overtimeMinor > 0) {
        // PostgreSQL JSONB may reorder object keys, so compare normalized snapshots.
        const ordered = ({ attendedMinutes, fingerprintDays, overtimeIds, overtimeMinutes, overtimeMinor, protectedSickLeave }: typeof live) =>
          [attendedMinutes, fingerprintDays, overtimeIds, overtimeMinutes, overtimeMinor,
            protectedSickLeave.map(({ id, startsOn, endsOn }) => [id, startsOn, endsOn])];
        if (!saved || JSON.stringify(ordered(saved)) !== JSON.stringify(ordered(live))) {
          throw new ConflictException("Attendance, overtime or sick leave changed. Resave this payroll draft before approval.");
        }
      }
      const approved = await tx.restaurantPayrollEntry.updateMany({
        where: {
          id: entryId,
          branchId,
          approvedAt: null,
          updatedAt: new Date(expectedUpdatedAt),
        },
        data: { approvedAt: new Date(), approvalUserId: req.user!.id },
      });
      if (!approved.count)
        throw new ConflictException(
          "The entry has changed or is already approved. Reload payroll.",
        );
      await this.audit(
        tx,
        req,
        "PAYROLL_APPROVED",
        "RestaurantPayrollEntry",
        entryId,
      );
      return { approved: true };
    }, { isolationLevel: "Serializable" }).catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("payroll.read", "payroll.approve")
  @Post("payroll/:branchId/entries/:entryId/payment")
  async recordPayment(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("entryId") entryId: string,
    @Body() body: unknown,
  ) {
    await this.scope(req, branchId);
    assertUuid(entryId, "entryId");
    const input = parseInput(
      z.object({
        paidDate: z.string().date(),
        method: z.enum(["BANK_TRANSFER", "MPESA", "CASH", "CHEQUE"]),
        reference: z.string().trim().min(2).max(100),
        expectedUpdatedAt: version,
      }),
      body,
    );
    if (input.paidDate > nairobiDate(new Date()))
      throw new BadRequestException("Enter the date the salary was paid.");
    return prisma
      .$transaction(
        async (tx) => {
          const paidAt = new Date(`${input.paidDate}T00:00:00+03:00`);
          const entry = await tx.restaurantPayrollEntry.findFirst({
            where: { id: entryId, branchId },
          });
          if (!entry) throw new NotFoundException("Payroll entry not found.");
          if (
            entry.paidAt?.getTime() === paidAt.getTime() &&
            entry.paymentMethod === input.method &&
            entry.paymentReference === input.reference
          ) {
            return { recorded: true };
          }
          const updated = await tx.restaurantPayrollEntry.updateMany({
            where: {
              id: entryId,
              branchId,
              approvedAt: { not: null },
              paidAt: null,
              payouts: { none: { status: { in: blockingPayout } } },
              updatedAt: new Date(input.expectedUpdatedAt),
            },
            data: {
              paidAt,
              paymentMethod: input.method,
              paymentReference: input.reference,
              paymentUserId: req.user!.id,
            },
          });
          if (!updated.count)
            throw new ConflictException(
              "Approve the payroll entry and check its current payment status.",
            );
          await this.audit(
            tx,
            req,
            "PAYROLL_PAYMENT_RECORDED",
            "RestaurantPayrollEntry",
            entryId,
          );
          return { recorded: true };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("payroll.read", "payroll.approve")
  @Post("payroll/:branchId/entries/:entryId/reopen")
  async reopen(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("entryId") entryId: string,
    @Body() body: unknown,
  ) {
    this.assertCalculationScope(await this.scope(req, branchId));
    assertUuid(entryId, "entryId");
    const { reason, expectedUpdatedAt } = parseInput(
      z.object({
        reason: z.string().trim().min(5).max(250),
        expectedUpdatedAt: version,
      }),
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          const where = {
            id: entryId,
            branchId,
            approvedAt: { not: null },
            paidAt: null,
            payouts: { none: { status: { in: blockingPayout } } },
            updatedAt: new Date(expectedUpdatedAt),
          };
          const previous = await tx.restaurantPayrollEntry.findFirst({
            where,
            select: { approvedAt: true, approvalUserId: true },
          });
          const reopened = await tx.restaurantPayrollEntry.updateMany({
            where,
            data: { approvedAt: null, approvalUserId: null },
          });
          if (!reopened.count)
            throw new ConflictException(
              "Only current, unpaid approved entries can be reopened.",
            );
          await tx.auditLog.create({
            data: {
              organizationId: req.tenant!.organizationId,
              userId: req.user!.id,
              action: "PAYROLL_REOPENED",
              entityType: "RestaurantPayrollEntry",
              entityId: entryId,
              beforeJson: {
                approvedAt: previous?.approvedAt?.toISOString(),
                approvalUserId: previous?.approvalUserId,
              },
              afterJson: { reason },
            },
          });
          return { reopened: true };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("payroll.read", "payroll.approve", "organization.update")
  @Get("payroll/:branchId/accounts")
  @Header("Cache-Control", "private, no-store")
  async payslipAccounts(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    const { search } = parseInput(
      z.object({ search: z.string().trim().max(100).default("") }),
      query,
    );
    const members = await prisma.organizationUser.findMany({
      where: {
        organizationId,
        status: "ACTIVE",
        OR: [{ branchId }, { branchId: null }],
        user: {
          status: "ACTIVE",
          ...(search && {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
            ],
          }),
        },
      },
      orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
      take: 50,
      select: { user: { select: { id: true, name: true, email: true } } },
    });
    const linked = await prisma.staffProfile.findMany({
      where: {
        organizationId,
        userId: { in: members.map((row) => row.user.id) },
      },
      select: { userId: true },
    });
    const linkedIds = new Set(linked.map((row) => row.userId));
    return members
      .map((row) => row.user)
      .filter((user) => !linkedIds.has(user.id));
  }

  @RequirePermission("payroll.read", "payroll.approve", "organization.update")
  @Patch("payroll/:branchId/profiles/:staffId/account")
  async linkPayslipAccount(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    if (!scope.isActive)
      throw new ConflictException("This branch is inactive.");
    assertUuid(staffId, "staffId");
    const { userId } = parseInput(
      z.object({ userId: z.string().uuid() }),
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          const staff = await this.requireOutletStaff(
            tx,
            scope.organizationId,
            branchId,
            staffId,
          );
          const membership = await tx.organizationUser.findFirst({
              where: {
                organizationId: scope.organizationId,
                userId,
                status: "ACTIVE",
                OR: [{ branchId }, { branchId: null }],
                user: { status: "ACTIVE" },
              },
              select: { id: true, employeeNumber: true, legacyEmployeeNumber: true },
            });
          if (!membership)
            throw new BadRequestException(
              "Choose an active user from this branch or head office.",
            );
          const changed = await tx.staffProfile.updateMany({
            where: {
              id: staffId,
              organizationId: scope.organizationId,
              userId: null,
            },
            data: { userId },
          });
          if (!changed.count)
            throw new ConflictException(
              "This profile already has a user account.",
            );
          if (staff.employeeNumber !== membership.employeeNumber) {
            await tx.organizationUser.update({
              where: { id: membership.id },
              data: {
                employeeNumber: staff.employeeNumber,
                legacyEmployeeNumber: membership.legacyEmployeeNumber ?? membership.employeeNumber,
              },
            });
          }
          await this.audit(
            tx,
            req,
            "PAYROLL_STAFF_ACCOUNT_LINKED",
            "StaffProfile",
            staffId,
          );
          return { linked: true };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("payroll.read", "payroll.approve")
  @Patch("payroll/:branchId/profiles/:staffId/payout")
  async payoutDestination(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    this.assertCalculationScope(scope);
    assertUuid(staffId, "staffId");
    const { phone } = parseInput(
      z.object({ phone: kenyanMobile.nullable() }),
      body,
    );
    return prisma
      .$transaction(
        async (tx) => {
          await this.requireOutletStaff(
            tx,
            scope.organizationId,
            branchId,
            staffId,
          );
          await tx.kenyaPayrollProfile.upsert({
            where: { staffId },
            create: { staffId, payoutPhone: phone },
            update: { payoutPhone: phone },
          });
          await this.audit(
            tx,
            req,
            "PAYROLL_PAYOUT_DESTINATION_UPDATED",
            "StaffProfile",
            staffId,
          );
          return { lastFour: phone?.slice(-4) ?? null };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  @RequirePermission("payroll.read", "payroll.approve")
  @Post("payroll/:branchId/entries/:entryId/payout")
  async startPayout(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("entryId") entryId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    this.assertCalculationScope(scope);
    assertUuid(entryId, "entryId");
    const input = parseInput(
      z.object({
        expectedUpdatedAt: version,
        confirmLastFour: z.string().regex(/^\d{4}$/),
      }),
      body,
    );
    return this.payouts.start(
      scope,
      entryId,
      req.user!.id,
      new Date(input.expectedUpdatedAt),
      input.confirmLastFour,
    );
  }

  @RequirePermission("payroll.read", "payroll.approve")
  @Post("payroll/:branchId/entries/:entryId/payout/:payoutId/verify")
  async verifyPayout(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("entryId") entryId: string,
    @Param("payoutId") payoutId: string,
    @Body() body: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    assertUuid(entryId, "entryId");
    assertUuid(payoutId, "payoutId");
    const { otp } = parseInput(
      z.object({
        otp: z
          .string()
          .regex(/^\d{4,8}$/)
          .optional(),
      }),
      body ?? {},
    );
    return this.payouts.refresh(scope, entryId, payoutId, req.user!.id, otp);
  }

  @RequirePermission("payroll.read")
  @Get("payroll/:branchId/entries/:entryId/payslip.pdf")
  @Header("Cache-Control", "private, no-store")
  async payslip(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("entryId") entryId: string,
  ) {
    await this.scope(req, branchId);
    assertUuid(entryId, "entryId");
    const entry = await prisma.restaurantPayrollEntry.findFirst({
      where: { id: entryId, branchId, approvedAt: { not: null } },
      include: payslipDetails,
    });
    if (!entry) throw new NotFoundException("Approved payslip not found.");
    return printPdfFile(
      `payslip-${entry.period}-${entry.id.slice(0, 8)}`,
      this.payslipDocument(entry),
    );
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Get("my-payslips")
  @Header("Cache-Control", "private, no-store")
  async myPayslips(@Req() req: RequestContext) {
    return prisma.restaurantPayrollEntry.findMany({
      where: this.ownPayslips(req),
      orderBy: { period: "desc" },
      take: 120,
      select: {
        id: true,
        period: true,
        paidAt: true,
        branch: { select: { name: true } },
      },
    });
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Get("my-payslips/print.pdf")
  @Header("Cache-Control", "private, no-store")
  async myPayslipsPdf(@Req() req: RequestContext, @Query() query: unknown) {
    const { months } = parseInput(
      z.object({
        months: z
          .string()
          .max(287)
          .transform((value) => [...new Set(value.split(","))])
          .pipe(z.array(payPeriod).min(1).max(24)),
      }),
      query,
    );
    const entries = await prisma.restaurantPayrollEntry.findMany({
      where: { ...this.ownPayslips(req), period: { in: months } },
      orderBy: { period: "asc" },
      include: payslipDetails,
    });
    const [first, ...other] = entries;
    if (!first || entries.length !== months.length)
      throw new NotFoundException(
        "At least one selected payslip is unavailable.",
      );
    return printPdfFile(
      months.length === 1 ? `payslip-${first.period}` : "monthly-payslips",
      [
        this.payslipDocument(first),
        ...other.map((entry) => this.payslipDocument(entry)),
      ],
    );
  }

  private ownPayslips(
    req: RequestContext,
  ): Prisma.RestaurantPayrollEntryWhereInput {
    return {
      approvedAt: { not: null },
      payslipUserId: req.user!.id,
      staff: { organizationId: req.tenant!.organizationId },
    };
  }

  @RequirePermission("payroll.read", "payroll.approve")
  @Post("payroll/:branchId/entries/:entryId/share-payslip")
  async sharePayslip(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("entryId") entryId: string,
  ) {
    const { organizationId } = await this.scope(req, branchId);
    assertUuid(entryId, "entryId");
    return prisma
      .$transaction(
        async (tx) => {
          const existing = await tx.restaurantPayrollEntry.findFirst({
            where: {
              id: entryId,
              branchId,
              approvedAt: { not: null },
              payslipUserId: null,
            },
            select: { staff: { select: { userId: true } } },
          });
          const userId = existing?.staff.userId;
          if (
            !userId ||
            !(await tx.organizationUser.findFirst({
              where: {
                organizationId,
                userId,
                status: "ACTIVE",
                user: { status: "ACTIVE" },
              },
              select: { id: true },
            }))
          )
            throw new ConflictException(
              "Only an unshared payslip with an active linked staff account can be shared.",
            );
          const result = await tx.restaurantPayrollEntry.updateMany({
            where: {
              id: entryId,
              branchId,
              approvedAt: { not: null },
              payslipUserId: null,
              staff: { userId },
            },
            data: { payslipUserId: userId },
          });
          if (!result.count)
            throw new ConflictException(
              "The payslip or staff account changed. Reload before sharing.",
            );
          await this.audit(
            tx,
            req,
            "PAYSLIP_SHARED",
            "RestaurantPayrollEntry",
            entryId,
          );
          return { shared: true };
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  private payslipDocument(
    entry: Prisma.RestaurantPayrollEntryGetPayload<{
      include: typeof payslipDetails;
    }>,
  ): PrintDocument {
    const calc = payrollSnapshot(entry.calculation);
    const earnings = [["Basic pay", printMoney(entry.basicMinor)]];
    const deductions = [
      ["PAYE", printMoney(entry.taxMinor)],
      ["Advance deductions", printMoney(entry.advanceMinor)],
    ];
    if (calc) {
      earnings.push(
        ["Regular allowances", printMoney(calc.input.regularAllowancesMinor)],
        ["Irregular pay", printMoney(calc.input.irregularPayMinor)],
      );
      if (calc.workforce?.overtimeMinor) earnings.push(["Approved overtime", printMoney(calc.workforce.overtimeMinor)]);
      deductions.splice(
        1,
        0,
        ["NSSF Tier I", printMoney(calc.nssfTierIMinor)],
        ["NSSF Tier II", printMoney(calc.nssfTierIIMinor)],
        ["SHIF", printMoney(calc.shifMinor)],
        ["Affordable Housing Levy", printMoney(calc.housingMinor)],
      );
      deductions.push(
        ["Other deductions", printMoney(calc.input.otherDeductionsMinor)],
        ["Additional pension", printMoney(calc.input.additionalPensionMinor)],
        [
          "Post-retirement medical contribution",
          printMoney(calc.input.retirementMedicalMinor),
        ],
      );
    } else {
      earnings.push(["Additional pay", printMoney(entry.extraMinor)]);
      deductions.push([
        "Other statutory deductions",
        printMoney(entry.statutoryMinor),
      ]);
    }
    return {
      title: "Employee payslip",
      organization: entry.branch.organization.name,
      context: `${entry.branch.name} / ${entry.period}`,
      summary: [
        ["Employee", entry.employeeName ?? entry.staff.displayName],
        ["Employee number", entry.employeeNumber],
        ["Gross cash pay", printMoney(entry.basicMinor + entry.extraMinor)],
        ...(calc
          ? [
              ["Taxable pay", printMoney(calc.taxableMinor)] as [
                string,
                string | null,
              ],
            ]
          : []),
        ["Net pay", printMoney(entry.netMinor)],
        [
          "Payment status",
          entry.paidAt ? `Paid ${printDate(entry.paidAt)}` : "Approved",
        ],
      ],
      headers: ["Description", "Earnings (KES)", "Deductions (KES)"],
      rows: [
        ...earnings.map(([label, value]) => [label, value, null]),
        ...deductions.map(([label, value]) => [label, null, value]),
      ],
      closingNote: calc
        ? undefined
        : "Historical payroll with manually entered deductions.",
    };
  }

  @RequirePermission("payroll.read")
  @Get("payroll/:branchId/register.csv")
  @Header("Cache-Control", "private, no-store")
  async registerCsv(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    await this.scope(req, branchId);
    const { period } = parseInput(z.object({ period: payPeriod }), query);
    const entries = await prisma.restaurantPayrollEntry.findMany({
      where: { branchId, period, approvedAt: { not: null } },
      include: { staff: { select: { displayName: true } } },
      orderBy: { staff: { displayName: "asc" } },
    });
    return this.csvFile(
      `payroll-register-${period}`,
      entries.map((entry) => {
        const calc = payrollSnapshot(entry.calculation);
        const parsed = taxDetailsSchema.safeParse(entry.employeeTaxDetails);
        const ids = parsed.success ? parsed.data : null;
        return {
          "Payroll month": period,
          Employee: entry.employeeName ?? entry.staff.displayName,
          "Employee number": entry.employeeNumber,
          "KRA PIN": ids?.kraPin,
          "NSSF number": ids?.nssfNumber,
          "SHA number": ids?.shaNumber,
          "Gross cash (KES)": this.kes(entry.basicMinor + entry.extraMinor),
          "Taxable pay (KES)": this.kes(calc?.taxableMinor),
          "PAYE (KES)": this.kes(entry.taxMinor),
          "NSSF Tier I employee (KES)": this.kes(calc?.nssfTierIMinor),
          "NSSF Tier II employee (KES)": this.kes(calc?.nssfTierIIMinor),
          "NSSF employer (KES)": this.kes(calc?.employerNssfMinor),
          "SHIF (KES)": this.kes(calc?.shifMinor),
          "AHL employee (KES)": this.kes(calc?.housingMinor),
          "AHL employer (KES)": this.kes(calc?.employerHousingMinor),
          "Other statutory deductions (manual)": calc
            ? null
            : this.kes(entry.statutoryMinor),
          "Net pay (KES)": this.kes(entry.netMinor),
          "Employer cost (KES)": this.kes(calc?.employerCostMinor),
          "Paid date": entry.paidAt && nairobiDate(entry.paidAt),
          "Payment method": entry.paymentMethod,
          "Payment reference": entry.paymentReference,
        };
      }),
    );
  }

  @RequirePermission("payroll.read")
  @Get("payroll/:branchId/p9-worksheet.csv")
  @Header("Cache-Control", "private, no-store")
  async p9Worksheet(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    const scope = await this.scope(req, branchId);
    const { year, staffId } = parseInput(
      z.object({
        year: z.string().regex(/^20\d{2}$/),
        staffId: z.string().uuid(),
      }),
      query,
    );
    const entries = await prisma.restaurantPayrollEntry.findMany({
      where: {
        ...(req.tenant!.branchId && { branchId }),
        branch: { organizationId: scope.organizationId },
        staffId,
        period: { startsWith: `${year}-` },
        approvedAt: { not: null },
      },
      include: { staff: { select: { displayName: true } } },
      orderBy: { period: "asc" },
    });
    if (!entries.length)
      throw new NotFoundException(
        "No approved payroll available for this employee and year.",
      );
    return this.csvFile(
      `p9-worksheet-${year}-${staffId.slice(0, 8)}`,
      entries.map((entry) => {
        const calc = payrollSnapshot(entry.calculation);
        const parsed = taxDetailsSchema.safeParse(entry.employeeTaxDetails);
        return {
          Month: entry.period,
          Employee: entry.employeeName ?? entry.staff.displayName,
          "KRA PIN": parsed.success ? parsed.data.kraPin : null,
          "Basic pay (KES)": this.kes(entry.basicMinor),
          "Other cash pay (KES)": this.kes(entry.extraMinor),
          "Taxable benefits (KES)": this.kes(calc?.input.taxableBenefitsMinor),
          "Gross taxable earnings (KES)": this.kes(calc?.taxableGrossMinor),
          "Allowable pension (KES)": this.kes(calc?.allowablePensionMinor),
          "Housing levy (KES)": this.kes(calc?.housingMinor),
          "SHIF (KES)": this.kes(calc?.shifMinor),
          "Allowable mortgage interest (KES)": this.kes(
            calc?.allowableMortgageMinor,
          ),
          "Allowable retirement medical (KES)": this.kes(
            calc?.allowableRetirementMedicalMinor,
          ),
          "Exempt earnings (KES)": this.kes(calc?.input.exemptionMinor),
          "Taxable pay (KES)": this.kes(calc?.taxableMinor),
          "Gross tax (KES)": this.kes(calc?.grossTaxMinor),
          "Personal relief (KES)": this.kes(calc?.personalReliefMinor),
          "Insurance relief (KES)": this.kes(calc?.insuranceReliefMinor),
          "PAYE (KES)": this.kes(entry.taxMinor),
          Calculation: calc?.policy ?? "Manual",
        };
      }),
    );
  }

  private kes(value?: number) {
    return value == null ? null : (value / 100).toFixed(2);
  }

  private csvFile(filename: string, rows: Array<Record<string, unknown>>) {
    return new StreamableFile(Buffer.from(csv(rows)), {
      type: "text/csv; charset=utf-8",
      disposition: `attachment; filename="${filename}.csv"`,
    });
  }

  @RequirePermission("payroll.read", "payroll.manage")
  @Patch([
    "payroll/:branchId/attendance/:staffId",
    "restaurant/:branchId/attendance/:staffId",
  ])
  async attendance(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
    @Body() body: unknown,
  ) {
    const { organizationId, isActive } = await this.scope(req, branchId);
    if (!isActive) throw new ConflictException("This branch is inactive.");
    assertUuid(staffId, "staffId");
    const input = parseInput(
      z.object({
        startedAt: z.string().datetime(),
        endedAt: z.string().datetime(),
        breakMinutes: z.number().int().min(0).max(1439),
      }),
      body,
    );
    const startedAt = new Date(input.startedAt);
    const endedAt = new Date(input.endedAt);
    const minutes = (endedAt.getTime() - startedAt.getTime()) / 60_000;
    if (
      minutes <= input.breakMinutes ||
      minutes > 24 * 60 ||
      endedAt > new Date()
    )
      throw new BadRequestException(
        "Enter a completed shift of up to 24 hours with a break shorter than the shift.",
      );
    const workDate = nairobiDate(startedAt);
    return prisma
      .$transaction(
        async (tx) => {
          const staff = await this.requireOutletStaff(tx, organizationId, branchId, staffId);
          await assertOpenAttendanceMonth(tx, staffId, workDate);
          const key = { staffId_workDate: { staffId, workDate } };
          const existing = await tx.restaurantAttendance.findUnique({
            where: key,
          });
          if (await tx.hrOvertimeShift.findFirst({ where: { organizationId, staffId, status: "APPROVED",
            OR: [
              { startsAt: { lt: endedAt }, endsAt: { gt: startedAt } },
              ...(existing ? [{ startsAt: { lt: existing.endedAt }, endsAt: { gt: existing.startedAt } }] : []),
            ],
          }, select: { id: true } })) throw new ConflictException("Resolve approved overtime before editing its attendance evidence.");
          if (existing && existing.branchId !== branchId)
            throw new ConflictException(
              "Attendance for this date exists at another outlet.",
            );
          if (await tx.restaurantAttendance.findFirst({ where: {
            staffId, workDate: { not: workDate }, startedAt: { lt: endedAt }, endedAt: { gt: startedAt },
          }, select: { id: true } })) throw new ConflictException("This attendance overlaps another shift.");
          const entry = await tx.restaurantAttendance.upsert({
            where: key,
            create: {
              branchId,
              staffId,
              employeeUserId: staff.userId,
              workDate,
              startedAt,
              endedAt,
              breakMinutes: input.breakMinutes,
            },
            update: { startedAt, endedAt, breakMinutes: input.breakMinutes,
              ...(existing?.source === "FINGERPRINT" && { source: "MANUAL_CORRECTION" }),
            },
          });
          await this.audit(
            tx,
            req,
            "PAYROLL_ATTENDANCE_SAVED",
            "RestaurantAttendance",
            entry.id,
          );
          return entry;
        },
        { isolationLevel: "Serializable" },
      )
      .catch((error: unknown) => this.concurrent(error));
  }

  private async requireOutletStaff(
    tx: Prisma.TransactionClient,
    organizationId: string,
    branchId: string,
    staffId: string,
  ) {
    const assignment = await tx.staffBranch.findFirst({
      where: {
        branchId,
        organizationId,
        staffProfileId: staffId,
        isActive: true,
        staffProfile: { isActive: true },
      },
      select: {
        staffProfile: {
          select: {
            displayName: true,
            employeeNumber: true,
            userId: true,
            payrollProfile: { select: taxDetailFields },
          },
        },
      },
    });
    if (!assignment)
      throw new NotFoundException(
        "Choose a staff member assigned to this branch.",
      );
    return assignment.staffProfile;
  }
}
