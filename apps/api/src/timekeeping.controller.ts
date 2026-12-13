import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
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
  Post,
  Query,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import { Prisma, prisma } from "@allshops/database";
import { z } from "zod";
import {
  assertOpenAttendanceMonth,
  currentStaff,
  monthDays,
  nairobiDay,
  workforceSnapshot,
} from "./hr-workforce.js";
import { payPeriod } from "./kenya-payroll.js";
import { RequireAnyPermission, RequirePermission } from "./permissions.decorator.js";
import { Public } from "./public.decorator.js";
import { printPdfFile } from "./print-pdf.js";
import type { RequestContext } from "./security.types.js";
import { assertUuid, parseInput } from "./validation.js";

const uid = z.string().uuid();
const code = z.string().trim().min(1).max(100);
const note = z.string().trim().min(3).max(500);
const iso = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const clockRead = "hr.clock.read";
const devicesPermission = "hr.clock.manage";
const schedule = "hr.overtime.schedule";
const review = "hr.overtime.approve";
type Tx = Prisma.TransactionClient;

@Controller()
export class TimekeepingController {
  private tx<T>(action: (tx: Tx) => Promise<T>) {
    return prisma
      .$transaction(action, { isolationLevel: "Serializable", timeout: 12000 })
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          ["P2034", "P2002"].includes(error.code)
        ) {
          throw new ConflictException(
            "A timekeeping record already exists or changed. Reload and retry.",
          );
        }
        throw error;
      });
  }

  private async branch(req: RequestContext, id: string) {
    assertUuid(id, "branchId");
    const organizationId = req.tenant!.organizationId;
    if (req.tenant!.branchId && req.tenant!.branchId !== id)
      throw new ForbiddenException("This branch is outside your access.");
    const branch = await prisma.branch.findFirst({
      where: { id, organizationId, isActive: true },
      select: { name: true },
    });
    if (!branch) throw new NotFoundException("Active branch not found.");
    return { organizationId, branchId: id, branchName: branch.name };
  }

  private audit(
    tx: Tx,
    req: RequestContext,
    action: string,
    id: string,
    entityType: string,
  ) {
    return tx.auditLog.create({
      data: {
        organizationId: req.tenant!.organizationId,
        userId: req.user!.id,
        action,
        entityType,
        entityId: id,
      },
    });
  }

  @RequirePermission(clockRead)
  @Get("organizations/:organizationId/timekeeping/branches")
  branches(@Req() req: RequestContext) {
    return prisma.branch.findMany({
      where: {
        organizationId: req.tenant!.organizationId,
        id: req.tenant!.branchId ?? undefined,
        isActive: true,
      },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
  }

  @RequirePermission(clockRead)
  @Get("organizations/:organizationId/timekeeping/:branchId")
  @Header("Cache-Control", "private, no-store")
  async desk(
    @Req() req: RequestContext,
    @Param("branchId") id: string,
    @Query("month") month: string,
  ) {
    const { organizationId, branchId } = await this.branch(req, id);
    const { first, next } = monthDays(parseInput(payPeriod, month));
    const attendanceWhere = { branchId, workDate: { gte: first, lt: next } };
    const [staff, roles, devices, rates, shifts, attendance, exceptions] =
      await prisma.$transaction([
        prisma.staffProfile.findMany({
          where: {
            organizationId,
            isActive: true,
            branches: { some: { branchId, isActive: true } },
          },
          select: { id: true, displayName: true, employeeNumber: true },
          orderBy: { displayName: "asc" },
        }),
        prisma.role.findMany({
          where: {
            OR: [
              { organizationId },
              { organizationId: null, isSystemRole: true },
            ],
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        }),
        prisma.hrClockDevice.findMany({
          where: { organizationId, branchId },
          select: {
            id: true,
            name: true,
            active: true,
            lastEventAt: true,
            enrollments: { select: { employeeCode: true, staffId: true } },
          },
        }),
        prisma.hrOvertimeRate.findMany({
          where: { organizationId, branchId },
          orderBy: { effectiveOn: "desc" },
        }),
        prisma.hrOvertimeShift.findMany({
          where: { organizationId, ...attendanceWhere },
          orderBy: { startsAt: "asc" },
        }),
        prisma.restaurantAttendance.findMany({
          where: attendanceWhere,
          include: {
            staff: { select: { displayName: true, employeeNumber: true } },
          },
          orderBy: { startedAt: "desc" },
        }),
        prisma.hrClockPunch.findMany({
          where: {
            device: { organizationId, branchId },
            status: { not: "POSTED" },
            punchedAt: {
              gte: new Date(`${first}T00:00:00+03:00`),
              lt: new Date(`${next}T00:00:00+03:00`),
            },
          },
          orderBy: { punchedAt: "desc" },
          take: 300,
        }),
      ]);
    return { staff, roles, devices, rates, shifts, attendance, exceptions };
  }

  @RequirePermission(clockRead, devicesPermission)
  @Post("organizations/:organizationId/timekeeping/:branchId/devices")
  @Header("Cache-Control", "private, no-store")
  async createDevice(
    @Req() req: RequestContext,
    @Param("branchId") id: string,
    @Body() body: unknown,
  ) {
    const { organizationId, branchId } = await this.branch(req, id);
    const { name } = parseInput(z.object({ name: code }), body);
    const token = randomBytes(32).toString("base64url");
    return this.tx(async (tx) => {
      const device = await tx.hrClockDevice.create({
        data: { organizationId, branchId, name, tokenHash: digest(token) },
        select: { id: true, name: true },
      });
      await this.audit(
        tx,
        req,
        "HR_CLOCK_DEVICE_CREATED",
        device.id,
        "HrClockDevice",
      );
      return { ...device, token };
    });
  }

  @RequirePermission(clockRead, devicesPermission)
  @Post(
    "organizations/:organizationId/timekeeping/:branchId/devices/:deviceId/setup",
  )
  @Header("Cache-Control", "private, no-store")
  async setup(
    @Req() req: RequestContext,
    @Param("branchId") id: string,
    @Param("deviceId") deviceId: string,
    @Body() body: unknown,
  ) {
    const { organizationId, branchId } = await this.branch(req, id);
    assertUuid(deviceId, "deviceId");
    const input = parseInput(
      z.discriminatedUnion("action", [
        z.object({
          action: z.literal("LINK"),
          employeeCode: code,
          staffId: uid,
        }),
        z.object({ action: z.literal("REVOKE") }),
        z.object({ action: z.literal("ROTATE") }),
      ]),
      body,
    );
    return this.tx(async (tx) => {
      const device = await tx.hrClockDevice.findFirst({
        where: { id: deviceId, organizationId, branchId },
      });
      if (!device) throw new NotFoundException("Clock device not found.");
      await this.audit(
        tx,
        req,
        `HR_CLOCK_${input.action}`,
        deviceId,
        "HrClockDevice",
      );
      if (input.action === "LINK") {
        if (!device.active)
          throw new ConflictException(
            "Reactivate the device with a new token first.",
          );
        const staff = await currentStaff(
          tx,
          organizationId,
          branchId,
          input.staffId,
        );
        return tx.hrClockEnrollment.create({
          data: {
            deviceId,
            employeeCode: input.employeeCode,
            staffId: input.staffId,
            employeeUserId: staff.userId,
          },
        });
      }
      if (input.action === "REVOKE") {
        await tx.hrClockDevice.update({
          where: { id: deviceId },
          data: { active: false },
        });
        return { active: false };
      }
      const token = randomBytes(32).toString("base64url");
      await tx.hrClockDevice.update({
        where: { id: deviceId },
        data: { active: true, tokenHash: digest(token) },
      });
      return { id: deviceId, token };
    });
  }

  @Public()
  @Post("timekeeping/devices/:deviceId/punches")
  @Header("Cache-Control", "private, no-store")
  async punch(
    @Req() req: RequestContext,
    @Param("deviceId") id: string,
    @Body() body: unknown,
  ) {
    const bearer = req.headers.authorization;
    if (typeof bearer !== "string" || !/^Bearer [\w-]{43}$/.test(bearer))
      throw new UnauthorizedException("Clock credential is invalid.");
    assertUuid(id, "deviceId");
    const input = parseInput(
      z
        .object({
          eventRef: code,
          shiftRef: code,
          employeeCode: code,
          direction: z.enum(["IN", "OUT"]),
          punchedAt: iso,
          breakMinutes: z.number().int().min(0).max(1439).default(0),
        })
        .strict(),
      body,
    );
    if (input.direction === "IN" && input.breakMinutes)
      throw new BadRequestException(
        "Only the clock-out event may record unpaid break minutes.",
      );
    if (
      input.punchedAt.getTime() > Date.now() + 60_000 ||
      input.punchedAt.getTime() < Date.now() - 180 * 86_400_000
    ) {
      throw new BadRequestException(
        "The clock timestamp is outside the accepted range.",
      );
    }
    return this.tx(async (tx) => {
      const device = await tx.hrClockDevice.findUnique({ where: { id } });
      if (
        !device?.active ||
        !timingSafeEqual(
          Buffer.from(device.tokenHash, "hex"),
          Buffer.from(digest(bearer.slice(7)), "hex"),
        )
      ) {
        throw new UnauthorizedException("Clock credential is invalid.");
      }
      if (
        !(await tx.branch.findFirst({
          where: {
            id: device.branchId,
            organizationId: device.organizationId,
            isActive: true,
            organization: { status: { in: ["ACTIVE", "TRIAL"] } },
          },
          select: { id: true },
        }))
      ) {
        throw new ForbiddenException("The registered branch is unavailable.");
      }
      const enrollment = await tx.hrClockEnrollment.findUnique({
        where: {
          deviceId_employeeCode: {
            deviceId: id,
            employeeCode: input.employeeCode,
          },
        },
      });
      if (!enrollment)
        throw new NotFoundException(
          "This staff code has not been linked to the clock.",
        );
      const staffId = enrollment.staffId;
      const existing = await tx.hrClockPunch.findUnique({
        where: {
          deviceId_eventRef: { deviceId: id, eventRef: input.eventRef },
        },
      });
      if (existing) {
        if (
          existing.staffId !== staffId ||
          existing.shiftRef !== input.shiftRef ||
          existing.direction !== input.direction ||
          existing.punchedAt.getTime() !== input.punchedAt.getTime() ||
          existing.breakMinutes !== input.breakMinutes
        ) {
          throw new ConflictException(
            "This event reference was already used with different data.",
          );
        }
        return { status: existing.status, duplicate: true };
      }
      const staff = await currentStaff(
        tx,
        device.organizationId,
        device.branchId,
        staffId,
      );
      if (enrollment.employeeUserId !== staff.userId) {
        throw new ConflictException(
          "The staff account changed since enrollment. Review the clock mapping with HR.",
        );
      }
      await tx.hrClockPunch.create({
        data: {
          deviceId: id,
          staffId,
          eventRef: input.eventRef,
          shiftRef: input.shiftRef,
          direction: input.direction,
          punchedAt: input.punchedAt,
          breakMinutes: input.breakMinutes,
        },
      });
      const where = { deviceId: id, staffId, shiftRef: input.shiftRef };
      const punches = await tx.hrClockPunch.findMany({ where });
      await tx.hrClockDevice.update({
        where: { id },
        data: { lastEventAt: new Date() },
      });
      const start = punches.find((row) => row.direction === "IN")?.punchedAt;
      const clockOut = punches.find((row) => row.direction === "OUT");
      const end = clockOut?.punchedAt;
      if (!start || !end) return { status: "PENDING", duplicate: false };
      const workDate = nairobiDay(start);
      const approved = await tx.restaurantPayrollEntry.findFirst({
        where: {
          staffId,
          period: workDate.slice(0, 7),
          approvedAt: { not: null },
        },
        select: { id: true },
      });
      const attendance = await tx.restaurantAttendance.findFirst({
        where: {
          staffId,
          OR: [
            { workDate },
            { startedAt: { lt: end }, endedAt: { gt: start } },
          ],
        },
      });
      const duration = end.getTime() - start.getTime();
      const reviewReason = approved
        ? "Payroll is locked"
        : attendance
          ? "Attendance already exists for this date"
          : duration < 60_000 ||
              duration > 86_400_000 ||
              duration <= clockOut.breakMinutes * 60_000 ||
              end.getTime() > Date.now()
            ? "Invalid shift timestamps or break"
            : null;
      if (reviewReason) {
        await tx.hrClockPunch.updateMany({
          where,
          data: { status: "REVIEW", reviewReason },
        });
        return { status: "REVIEW", duplicate: false };
      }
      const posted = await tx.restaurantAttendance.create({
        data: {
          branchId: device.branchId,
          staffId,
          employeeUserId: staff.userId,
          workDate,
          startedAt: start,
          endedAt: end,
          breakMinutes: clockOut.breakMinutes,
          source: "FINGERPRINT",
          deviceShiftKey: `${id}:${staffId}:${input.shiftRef}`,
        },
      });
      await tx.hrClockPunch.updateMany({ where, data: { status: "POSTED" } });
      await tx.auditLog.create({
        data: {
          organizationId: device.organizationId,
          action: "HR_CLOCK_ATTENDANCE_POSTED",
          entityType: "RestaurantAttendance",
          entityId: posted.id,
        },
      });
      return { status: "POSTED", duplicate: false };
    });
  }

  @RequirePermission(clockRead, review)
  @Post("organizations/:organizationId/timekeeping/:branchId/rates")
  async createRate(
    @Req() req: RequestContext,
    @Param("branchId") id: string,
    @Body() body: unknown,
  ) {
    const { organizationId, branchId } = await this.branch(req, id);
    const input = parseInput(
      z.object({
        roleId: uid,
        effectiveOn: z.string().date(),
        hourlyMinor: z.number().int().min(1).max(10_000_000),
        ordinaryBps: z.number().int().min(15_000).max(100_000),
        restBps: z.number().int().min(20_000).max(100_000),
      }),
      body,
    );
    return this.tx(async (tx) => {
      const role = await tx.role.findFirst({
        where: {
          id: input.roleId,
          OR: [
            { organizationId },
            { organizationId: null, isSystemRole: true },
          ],
        },
        select: { name: true },
      });
      if (!role) throw new NotFoundException("Role not found.");
      const rate = await tx.hrOvertimeRate.create({
        data: { ...input, organizationId, branchId, roleName: role.name },
      });
      await this.audit(
        tx,
        req,
        "HR_OVERTIME_RATE_SAVED",
        rate.id,
        "HrOvertimeRate",
      );
      return rate;
    });
  }

  @RequirePermission(clockRead, schedule)
  @Post("organizations/:organizationId/timekeeping/:branchId/overtime")
  async plan(
    @Req() req: RequestContext,
    @Param("branchId") id: string,
    @Body() body: unknown,
  ) {
    const { organizationId, branchId } = await this.branch(req, id);
    const input = parseInput(
      z.object({
        staffId: uid,
        startsAt: iso,
        endsAt: iso,
        kind: z.enum(["ORDINARY", "REST_DAY", "PUBLIC_HOLIDAY"]),
        reason: note,
      }),
      body,
    );
    const workDate = nairobiDay(input.startsAt);
    if (
      input.endsAt.getTime() - input.startsAt.getTime() < 60_000 ||
      nairobiDay(new Date(input.endsAt.getTime() - 1)) !== workDate
    ) {
      throw new BadRequestException(
        "Enter an overtime window of at least one minute. Split any window across Nairobi midnight.",
      );
    }
    return this.tx(async (tx) => {
      const staff = await currentStaff(
        tx,
        organizationId,
        branchId,
        input.staffId,
      );
      await assertOpenAttendanceMonth(tx, staff.id, workDate);
      const member =
        staff.userId &&
        (await tx.organizationUser.findFirst({
          where: {
            organizationId,
            userId: staff.userId,
            status: "ACTIVE",
            OR: [{ branchId }, { branchId: null }],
          },
          select: { roleId: true },
        }));
      if (!member)
        throw new BadRequestException(
          "Link this staff profile to an account with an active branch role.",
        );
      const rate = await tx.hrOvertimeRate.findFirst({
        where: {
          organizationId,
          branchId,
          roleId: member.roleId,
          effectiveOn: { lte: workDate },
        },
        orderBy: { effectiveOn: "desc" },
      });
      if (!rate)
        throw new BadRequestException(
          "Configure an overtime rate for this role and date.",
        );
      if (
        await tx.hrOvertimeShift.findFirst({
          where: {
            organizationId,
            staffId: staff.id,
            status: { in: ["SCHEDULED", "APPROVED"] },
            startsAt: { lt: input.endsAt },
            endsAt: { gt: input.startsAt },
          },
        })
      )
        throw new ConflictException(
          "This overtime window overlaps another schedule.",
        );
      const calendar = await tx.leaveCalendar.findUnique({
        where: { branchId },
      });
      const dayOfWeek = new Date(`${workDate}T00:00:00Z`).getUTCDay();
      const kind = calendar?.holidays.includes(workDate)
        ? "PUBLIC_HOLIDAY"
        : calendar && !calendar.weekdays.includes(dayOfWeek)
          ? "REST_DAY"
          : input.kind;
      const row = await tx.hrOvertimeShift.create({
        data: {
          ...input,
          kind,
          organizationId,
          branchId,
          workDate,
          employeeName: staff.displayName,
          employeeUserId: staff.userId,
          roleName: rate.roleName,
          hourlyMinor: rate.hourlyMinor,
          multiplierBps: kind === "ORDINARY" ? rate.ordinaryBps : rate.restBps,
          createdBy: req.user!.id,
        },
      });
      await this.audit(
        tx,
        req,
        "HR_OVERTIME_SCHEDULED",
        row.id,
        "HrOvertimeShift",
      );
      return row;
    });
  }

  @RequirePermission(clockRead, review)
  @Post(
    "organizations/:organizationId/timekeeping/:branchId/overtime/:shiftId/review",
  )
  async reviewShift(
    @Req() req: RequestContext,
    @Param("branchId") id: string,
    @Param("shiftId") shiftId: string,
    @Body() body: unknown,
  ) {
    const { organizationId, branchId } = await this.branch(req, id);
    assertUuid(shiftId, "shiftId");
    const input = parseInput(
      z.discriminatedUnion("decision", [
        z.object({
          decision: z.literal("APPROVED"),
          minutes: z.number().int().min(1).max(1440),
          note,
        }),
        z.object({ decision: z.literal("REJECTED"), note }),
        z.object({ decision: z.literal("REOPEN"), note }),
      ]),
      body,
    );
    return this.tx(async (tx) => {
      const shift = await tx.hrOvertimeShift.findFirst({
        where: { id: shiftId, organizationId, branchId },
      });
      if (!shift) throw new NotFoundException("Overtime window not found.");
      const staff = await currentStaff(
        tx,
        organizationId,
        branchId,
        shift.staffId,
      );
      if (
        input.decision === "APPROVED" &&
        staff.userId !== shift.employeeUserId
      )
        throw new ConflictException(
          "The linked employee changed. Reject and recreate the schedule.",
        );
      if (staff.userId === req.user!.id)
        throw new ForbiddenException(
          "Another reviewer must approve your own overtime.",
        );
      await assertOpenAttendanceMonth(tx, shift.staffId, shift.workDate);
      if (input.decision === "REOPEN") {
        if (shift.status !== "APPROVED")
          throw new ConflictException(
            "Only approved overtime can be reopened.",
          );
        const row = await tx.hrOvertimeShift.update({
          where: { id: shiftId },
          data: {
            status: "SCHEDULED",
            minutes: null,
            amountMinor: null,
            reviewedBy: req.user!.id,
            reviewedAt: new Date(),
            reviewNote: input.note,
          },
        });
        await this.audit(
          tx,
          req,
          "HR_OVERTIME_REOPENED",
          row.id,
          "HrOvertimeShift",
        );
        return row;
      }
      if (shift.status !== "SCHEDULED")
        throw new ConflictException(
          "This overtime window has already been reviewed.",
        );
      let minutes: number | undefined;
      if (input.decision === "APPROVED") {
        if (shift.endsAt > new Date())
          throw new ConflictException(
            "Review overtime after the scheduled window.",
          );
        if (
          await tx.employeeRequest.findFirst({
            where: {
              organizationId,
              staffProfileId: shift.staffId,
              status: { in: ["APPROVED", "CANCELLATION_REQUESTED"] },
              startsOn: { lte: shift.workDate },
              endsOn: { gte: shift.workDate },
            },
            select: { id: true },
          })
        )
          throw new ConflictException(
            "Resolve approved leave covering this date before approving overtime.",
          );
        const attendance = await tx.restaurantAttendance.findMany({
          where: {
            branchId,
            staffId: shift.staffId,
            startedAt: { lt: shift.endsAt },
            endedAt: { gt: shift.startsAt },
          },
        });
        const overlap = attendance.reduce(
          (sum, entry) =>
            sum +
            Math.max(
              0,
              Math.floor(
                (Math.min(entry.endedAt.getTime(), shift.endsAt.getTime()) -
                  Math.max(
                    entry.startedAt.getTime(),
                    shift.startsAt.getTime(),
                  )) /
                  60_000,
              ) - entry.breakMinutes,
            ),
          0,
        );
        if (input.minutes > overlap)
          throw new BadRequestException(
            "Approved minutes exceed completed attendance within this window after recorded breaks.",
          );
        minutes = input.minutes;
      }
      const amountMinor =
        minutes === undefined
          ? undefined
          : Math.round(
              (minutes * shift.hourlyMinor * shift.multiplierBps) / 600_000,
            );
      if ((amountMinor ?? 0) > 2_147_483_647)
        throw new BadRequestException(
          "Overtime pay is above the supported amount.",
        );
      const row = await tx.hrOvertimeShift.update({
        where: { id: shiftId },
        data: {
          status: input.decision,
          reviewedBy: req.user!.id,
          reviewedAt: new Date(),
          reviewNote: input.note,
          minutes,
          amountMinor,
        },
      });
      await this.audit(
        tx,
        req,
        `HR_OVERTIME_${input.decision}`,
        row.id,
        "HrOvertimeShift",
      );
      return row;
    });
  }

  @RequirePermission(clockRead)
  @Get("organizations/:organizationId/timekeeping/:branchId/register.pdf")
  async register(
    @Req() req: RequestContext,
    @Param("branchId") id: string,
    @Query("month") value: string,
  ) {
    const month = parseInput(payPeriod, value);
    const { organizationId, branchName } = await this.branch(req, id);
    const [desk, org] = await Promise.all([
      this.desk(req, id, month),
      prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { name: true },
      }),
    ]);
    const approved = desk.shifts.filter((row) => row.status === "APPROVED");
    return printPdfFile(`attendance-${month}`, [
      {
        organization: org.name,
        title: "Attendance register",
        context: `${branchName} · ${month}`,
        headers: [
          "Employee",
          "Work date",
          "Start (UTC)",
          "End (UTC)",
          "Break min",
          "Source",
        ],
        rows: desk.attendance.map((row) => [
          row.staff.displayName,
          row.workDate,
          row.startedAt.toISOString(),
          row.endedAt.toISOString(),
          row.breakMinutes,
          row.source,
        ]),
      },
      {
        organization: org.name,
        title: "Approved overtime register",
        context: `${branchName} · ${month}`,
        headers: ["Employee", "Role", "Date", "Minutes", "KES"],
        rows: approved.map((row) => [
          row.employeeName,
          row.roleName,
          row.workDate,
          row.minutes,
          ((row.amountMinor ?? 0) / 100).toFixed(2),
        ]),
      },
    ]);
  }

  @RequirePermission(clockRead)
  @Get(
    "organizations/:organizationId/timekeeping/:branchId/staff/:staffId/summary",
  )
  async summary(
    @Req() req: RequestContext,
    @Param("branchId") id: string,
    @Param("staffId") staffId: string,
    @Query("month") value: string,
  ) {
    const { organizationId, branchId } = await this.branch(req, id);
    assertUuid(staffId, "staffId");
    await currentStaff(prisma, organizationId, branchId, staffId);
    return workforceSnapshot(
      prisma,
      organizationId,
      staffId,
      parseInput(payPeriod, value),
    );
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Get("organizations/:organizationId/my-timekeeping/register.pdf")
  @Header("Cache-Control", "private, no-store")
  async myRegister(@Req() req: RequestContext, @Query("month") value: string) {
    const organizationId = req.tenant!.organizationId;
    const month = parseInput(payPeriod, value);
    const { first, next } = monthDays(month);
    const employeeUserId = req.user!.id;
    const [organization, user] = await Promise.all([
      prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { name: true },
      }),
      prisma.user.findUniqueOrThrow({
        where: { id: employeeUserId },
        select: { name: true },
      }),
    ]);
    const [attendance, overtime] = await prisma.$transaction([
      prisma.restaurantAttendance.findMany({
        where: {
          employeeUserId,
          staff: { organizationId },
          workDate: { gte: first, lt: next },
        },
        include: { branch: { select: { name: true } } },
        orderBy: { startedAt: "asc" },
      }),
      prisma.hrOvertimeShift.findMany({
        where: {
          organizationId,
          employeeUserId,
          workDate: { gte: first, lt: next },
          status: "APPROVED",
        },
        orderBy: { startsAt: "asc" },
      }),
    ]);
    return printPdfFile(`my-attendance-${month}`, [
      {
        organization: organization.name,
        title: "My attendance",
        context: `${user.name} · ${month}`,
        headers: [
          "Date",
          "Branch",
          "Start (UTC)",
          "End (UTC)",
          "Break min",
          "Source",
        ],
        rows: attendance.map((row) => [
          row.workDate,
          row.branch.name,
          row.startedAt.toISOString(),
          row.endedAt.toISOString(),
          row.breakMinutes,
          row.source,
        ]),
      },
      {
        organization: organization.name,
        title: "My approved overtime",
        context: `${user.name} · ${month}`,
        headers: ["Date", "Role", "Day type", "Approved minutes", "KES"],
        rows: overtime.map((row) => [
          row.workDate,
          row.roleName,
          row.kind,
          row.minutes,
          ((row.amountMinor ?? 0) / 100).toFixed(2),
        ]),
      },
    ]);
  }
}
