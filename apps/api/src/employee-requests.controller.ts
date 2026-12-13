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
} from "@nestjs/common";
import { Prisma, prisma } from "@allshops/database";
import { z } from "zod";
import { RequireAnyPermission, RequirePermission } from "./permissions.decorator.js";
import type { RequestContext } from "./security.types.js";
import { assertUuid, parseInput } from "./validation.js";

const leaveKinds = [
  "ANNUAL",
  "SICK",
  "MATERNITY",
  "PATERNITY",
  "PRE_ADOPTIVE",
  "COMPASSIONATE",
  "STUDY",
  "UNPAID",
  "TIME_OFF_IN_LIEU",
  "OTHER_LEAVE",
] as const;
const kinds = [
  ...leaveKinds,
  "PAYROLL_QUERY",
  "SALARY_ADVANCE",
  "EXPENSE_CLAIM",
  "OVERTIME",
  "SHIFT_CHANGE",
  "ATTENDANCE_CORRECTION",
  "EMPLOYMENT_LETTER",
  "TAX_DOCUMENT",
  "PERSONAL_DETAILS",
  "BENEFITS",
  "TRAINING",
  "EQUIPMENT",
  "WORKPLACE_INJURY",
  "EXIT_CLEARANCE",
  "CONFIDENTIAL_HR",
  "OTHER_SERVICE",
] as const;
const statuses = [
  "SUBMITTED",
  "NEEDS_INFO",
  "APPROVED",
  "DECLINED",
  "FULFILLED",
  "CANCELLATION_REQUESTED",
  "CANCELLED",
  "WITHDRAWN",
] as const;
const active = [
  "SUBMITTED",
  "NEEDS_INFO",
  "APPROVED",
  "CANCELLATION_REQUESTED",
];
const consuming = ["APPROVED", "CANCELLATION_REQUESTED"];
const day = z.string().date();
const uid = z.string().uuid();
const message = z.string().trim().min(2).max(1600);
const timeoff = (kind: string) =>
  (leaveKinds as readonly string[]).includes(kind);
const units = z.number().int().min(0).max(1464);
const calendarDayMs = 86_400_000;
const kenyaToday = () =>
  new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
const utcDay = (value: string) => new Date(`${value}T00:00:00Z`);
const localDay = (value: string) => new Date(`${value}T00:00:00+03:00`);
const calendarDays = (start: string, end: string) =>
  (utcDay(end).getTime() - utcDay(start).getTime()) / calendarDayMs + 1;

function workingUnits(
  calendar: { weekdays: number[]; holidays: string[] },
  start: string,
  end: string,
) {
  const holiday = new Set(calendar.holidays);
  let total = 0;
  for (
    let current = utcDay(start);
    current <= utcDay(end);
    current = new Date(current.getTime() + calendarDayMs)
  ) {
    if (
      calendar.weekdays.includes(current.getUTCDay()) &&
      !holiday.has(current.toISOString().slice(0, 10))
    )
      total += 4;
  }
  return total;
}

@Controller("organizations/:organizationId/employee-requests")
export class EmployeeRequestsController {
  private tx<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return prisma
      .$transaction(work, { isolationLevel: "Serializable" })
      .catch((cause: unknown) => {
        if (
          cause instanceof Prisma.PrismaClientKnownRequestError &&
          ["P2034", "P2002"].includes(cause.code)
        ) {
          throw new ConflictException(
            "The request or leave balance changed. Reload and try again.",
          );
        }
        throw cause;
      });
  }

  private scope(
    req: RequestContext,
    admin = false,
  ): Prisma.EmployeeRequestWhereInput {
    return {
      organizationId: req.tenant!.organizationId,
      ...(admin
        ? { branchId: req.tenant!.branchId ?? undefined }
        : { requesterId: req.user!.id }),
    };
  }

  private audit(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    action: string,
    id: string,
    entityType = "EmployeeRequest",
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

  private async branch(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    branchId: string,
  ) {
    if (req.tenant!.branchId && req.tenant!.branchId !== branchId)
      throw new ForbiddenException("This branch is outside your access.");
    const branch = await tx.branch.findFirst({
      where: {
        id: branchId,
        organizationId: req.tenant!.organizationId,
        isActive: true,
      },
      select: { id: true, leaveCalendar: true },
    });
    if (!branch) throw new NotFoundException("Active branch not found.");
    return branch;
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Get("my")
  @Header("Cache-Control", "private, no-store")
  async mine(@Req() req: RequestContext) {
    const { organizationId, branchId } = req.tenant!;
    const staff = await prisma.staffProfile.findFirst({
      where: { organizationId, userId: req.user!.id, isActive: true },
      select: {
        id: true,
        branches: { where: { isActive: true }, select: { branchId: true } },
      },
    });
    const today = kenyaToday();
    const [branches, items, allowance] = await prisma.$transaction([
      prisma.branch.findMany({
        where: { organizationId, isActive: true, id: branchId ?? undefined },
        orderBy: { name: "asc" },
        select: { id: true, name: true },
      }),
      prisma.employeeRequest.findMany({
        where: this.scope(req),
        orderBy: { createdAt: "desc" },
        take: 100,
        include: { branch: { select: { name: true } } },
      }),
      prisma.leaveAllowance.findFirst({
        where: {
          staffProfileId: staff?.id ?? "00000000-0000-0000-0000-000000000000",
          startsOn: { lte: today },
          endsOn: { gte: today },
        },
        include: {
          requests: {
            where: { status: { in: consuming } },
            select: {
              annualUnits: true,
              sickFullUnits: true,
              sickHalfUnits: true,
            },
          },
        },
      }),
    ]);
    const balance = allowance && {
      startsOn: allowance.startsOn,
      endsOn: allowance.endsOn,
      annual:
        (allowance.annualUnits -
          allowance.requests.reduce(
            (total, row) => total + row.annualUnits,
            0,
          )) /
        4,
      sickFull:
        (allowance.sickFullUnits -
          allowance.requests.reduce(
            (total, row) => total + row.sickFullUnits,
            0,
          )) /
        4,
      sickHalf:
        (allowance.sickHalfUnits -
          allowance.requests.reduce(
            (total, row) => total + row.sickHalfUnits,
            0,
          )) /
        4,
    };
    return {
      branches,
      leaveBranches: staff?.branches.map((row) => row.branchId) ?? [],
      items,
      balance,
    };
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Post("my")
  create(@Req() req: RequestContext, @Body() body: unknown) {
    const input = parseInput(
      z.object({
        branchId: uid,
        kind: z.enum(kinds),
        subject: z.string().trim().min(3).max(120),
        details: message.optional(),
        startsOn: day.optional(),
        endsOn: day.optional(),
      }),
      body,
    );
    const isLeave = timeoff(input.kind);
    if (isLeave) {
      if (
        !input.startsOn ||
        !input.endsOn ||
        calendarDays(input.startsOn, input.endsOn) < 1 ||
        calendarDays(input.startsOn, input.endsOn) > 366
      )
        throw new BadRequestException(
          "Choose a valid leave period of up to 366 days.",
        );
      if (input.kind === "ANNUAL" && input.startsOn < kenyaToday())
        throw new BadRequestException(
          "Choose today or a future date for annual leave.",
        );
    } else if (input.startsOn || input.endsOn)
      throw new BadRequestException("Dates apply to leave requests only.");
    return this.tx(async (tx) => {
      await this.branch(tx, req, input.branchId);
      const organizationId = req.tenant!.organizationId;
      const requesterId = req.user!.id;
      const staff = isLeave
        ? await tx.staffProfile.findFirst({
            where: {
              organizationId,
              userId: requesterId,
              isActive: true,
              branches: { some: { branchId: input.branchId, isActive: true } },
            },
            select: { id: true },
          })
        : null;
      if (isLeave && !staff)
        throw new ForbiddenException(
          "Ask HR to link your sign-in to a staff profile assigned to this branch.",
        );
      if (
        staff &&
        (await tx.employeeRequest.findFirst({
          where: {
            organizationId,
            staffProfileId: staff.id,
            status: { in: active },
            startsOn: { lte: input.endsOn! },
            endsOn: { gte: input.startsOn! },
          },
          select: { id: true },
        }))
      )
        throw new ConflictException(
          "You already have a leave request covering these dates.",
        );
      const row = await tx.employeeRequest.create({
        data: {
          ...input,
          organizationId,
          requesterId,
          staffProfileId: staff?.id,
        },
      });
      await this.audit(tx, req, "EMPLOYEE_REQUEST_SUBMITTED", row.id);
      return row;
    });
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Get("my/:requestId")
  @Header("Cache-Control", "private, no-store")
  detail(@Req() req: RequestContext, @Param("requestId") id: string) {
    return this.getRequest(req, id, false);
  }

  @RequirePermission("hr.requests.manage")
  @Get("inbox/:requestId")
  @Header("Cache-Control", "private, no-store")
  managerDetail(@Req() req: RequestContext, @Param("requestId") id: string) {
    return this.getRequest(req, id, true);
  }

  private async getRequest(req: RequestContext, id: string, admin: boolean) {
    assertUuid(id, "requestId");
    const row = await prisma.employeeRequest.findFirst({
      where: { id, ...this.scope(req, admin) },
      include: {
        branch: { select: { name: true } },
        messages: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, authorRole: true, text: true, createdAt: true },
        },
      },
    });
    if (!row) throw new NotFoundException("Employee request not found.");
    return row;
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Post("my/:requestId/respond")
  respond(
    @Req() req: RequestContext,
    @Param("requestId") id: string,
    @Body() body: unknown,
  ) {
    assertUuid(id, "requestId");
    const { action, text } = parseInput(
      z.object({
        action: z.enum(["REPLY", "WITHDRAW", "REQUEST_CANCELLATION"]),
        text: message.optional(),
      }),
      body,
    );
    if (action !== "WITHDRAW" && !text)
      throw new BadRequestException("Enter a message for HR.");
    return this.tx(async (tx) => {
      const row = await tx.employeeRequest.findFirst({
        where: { id, ...this.scope(req) },
      });
      if (!row) throw new NotFoundException("Employee request not found.");
      const canEdit = ["SUBMITTED", "NEEDS_INFO"].includes(row.status);
      if (
        action === "REQUEST_CANCELLATION"
          ? row.status !== "APPROVED" ||
            !row.startsOn ||
            row.startsOn <= kenyaToday()
          : !canEdit
      )
        throw new ConflictException(
          "This request no longer accepts that action.",
        );
      const status =
        action === "WITHDRAW"
          ? "WITHDRAWN"
          : action === "REQUEST_CANCELLATION"
            ? "CANCELLATION_REQUESTED"
            : "SUBMITTED";
      await this.change(tx, req, row.id, status, text, "EMPLOYEE");
      return { status };
    });
  }

  @RequirePermission("hr.requests.manage")
  @Get("inbox")
  @Header("Cache-Control", "private, no-store")
  async inbox(@Req() req: RequestContext, @Query() query: unknown) {
    const { status, page } = parseInput(
      z.object({
        status: z.enum([...statuses, "OPEN", "ALL"]).default("OPEN"),
        page: z.coerce.number().int().min(1).max(1000).default(1),
      }),
      query,
    );
    const where = {
      ...this.scope(req, true),
      ...(status === "ALL"
        ? {}
        : {
            status:
              status === "OPEN"
                ? { in: ["SUBMITTED", "NEEDS_INFO", "CANCELLATION_REQUESTED"] }
                : status,
          }),
    };
    const [items, total] = await prisma.$transaction([
      prisma.employeeRequest.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * 25,
        take: 25,
        select: {
          id: true,
          requesterId: true,
          kind: true,
          subject: true,
          status: true,
          createdAt: true,
          branch: { select: { name: true } },
        },
      }),
      prisma.employeeRequest.count({ where }),
    ]);
    const users = await prisma.user.findMany({
      where: { id: { in: items.map((row) => row.requesterId) } },
      select: { id: true, name: true },
    });
    const names = new Map(users.map((row) => [row.id, row.name]));
    return {
      items: items.map(({ requesterId, ...row }) => ({
        ...row,
        requester: names.get(requesterId) ?? "Staff member",
      })),
      total,
      page,
    };
  }

  @RequirePermission("hr.requests.manage")
  @Post("inbox/:requestId/decide")
  decide(
    @Req() req: RequestContext,
    @Param("requestId") id: string,
    @Body() body: unknown,
  ) {
    assertUuid(id, "requestId");
    const input = parseInput(
      z.object({
        decision: z.enum([
          "NEEDS_INFO",
          "APPROVED",
          "DECLINED",
          "FULFILLED",
          "CANCELLED",
        ]),
        expectedUpdatedAt: z.string().datetime(),
        note: message,
        evidenceReviewed: z.boolean().default(false),
      }),
      body,
    );
    return this.tx(async (tx) => {
      const row = await tx.employeeRequest.findFirst({
        where: { id, ...this.scope(req, true) },
      });
      if (!row) throw new NotFoundException("Employee request not found.");
      if (row.requesterId === req.user!.id)
        throw new ForbiddenException(
          "A different HR approver must review your request.",
        );
      if (row.updatedAt.toISOString() !== input.expectedUpdatedAt)
        throw new ConflictException(
          "The request changed. Reload before deciding.",
        );
      const leave = timeoff(row.kind);
      const fresh = ["SUBMITTED", "NEEDS_INFO"].includes(row.status);
      const cancellation = row.status === "CANCELLATION_REQUESTED";
      const allowed =
        (fresh &&
          (["NEEDS_INFO", "DECLINED"].includes(input.decision) ||
            input.decision === (leave ? "APPROVED" : "FULFILLED"))) ||
        (cancellation && ["CANCELLED", "APPROVED"].includes(input.decision));
      if (!allowed)
        throw new ConflictException("This request cannot move to that status.");
      if (
        input.decision === "CANCELLED" &&
        (!row.startsOn || row.startsOn <= kenyaToday())
      )
        throw new ConflictException(
          "The leave period has started. Review the attendance record before making a correction.",
        );
      if (fresh && input.decision === "APPROVED")
        await this.approveLeave(tx, req, row, input.evidenceReviewed);
      if (input.decision === "CANCELLED" && row.timeOffId)
        await tx.staffTimeOff.delete({ where: { id: row.timeOffId } });
      await this.change(tx, req, row.id, input.decision, input.note, "HR");
      return { status: input.decision };
    });
  }

  private async change(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    id: string,
    status: string,
    text: string | undefined,
    role: string,
  ) {
    await tx.employeeRequest.update({ where: { id }, data: { status } });
    if (text)
      await tx.employeeRequestMessage.create({
        data: { requestId: id, authorId: req.user!.id, authorRole: role, text },
      });
    await this.audit(tx, req, `EMPLOYEE_REQUEST_${status}`, id);
  }

  @RequirePermission("hr.requests.manage")
  @Get("settings/branches")
  @Header("Cache-Control", "private, no-store")
  configBranches(@Req() req: RequestContext) {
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

  @RequirePermission("hr.requests.manage")
  @Get("settings/:branchId")
  @Header("Cache-Control", "private, no-store")
  async settings(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Query() query: unknown,
  ) {
    assertUuid(branchId, "branchId");
    const { search } = parseInput(
      z.object({ search: z.string().trim().max(100).default("") }),
      query,
    );
    const branch = await this.branch(prisma, req, branchId);
    const staff = await prisma.staffProfile.findMany({
      where: {
        organizationId: req.tenant!.organizationId,
        isActive: true,
        branches: { some: { branchId, isActive: true } },
        ...(search && {
          displayName: { contains: search, mode: "insensitive" },
        }),
      },
      select: { id: true, displayName: true, employeeNumber: true },
      orderBy: [{ displayName: "asc" }, { id: "asc" }],
      take: 100,
    });
    return { calendar: branch.leaveCalendar, staff };
  }

  @RequirePermission("hr.requests.manage")
  @Patch("settings/:branchId/calendar")
  setCalendar(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Body() body: unknown,
  ) {
    assertUuid(branchId, "branchId");
    const input = parseInput(
      z.object({
        weekdays: z
          .array(z.number().int().min(0).max(6))
          .min(1)
          .max(6)
          .transform((list) => [...new Set(list)].sort()),
        holidays: z
          .array(day)
          .max(200)
          .transform((list) => [...new Set(list)].sort()),
      }),
      body,
    );
    return this.tx(async (tx) => {
      await this.branch(tx, req, branchId);
      const saved = await tx.leaveCalendar.upsert({
        where: { branchId },
        create: { branchId, ...input },
        update: input,
      });
      await this.audit(tx, req, "LEAVE_CALENDAR_UPDATED", branchId, "Branch");
      return saved;
    });
  }

  @RequirePermission("hr.requests.manage")
  @Get("settings/:branchId/allowances/:staffId")
  @Header("Cache-Control", "private, no-store")
  async allowances(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
  ) {
    await this.requireStaff(prisma, req, branchId, staffId);
    return prisma.leaveAllowance.findMany({
      where: { staffProfileId: staffId },
      orderBy: { startsOn: "desc" },
      take: 36,
      include: {
        requests: {
          where: { status: { in: consuming } },
          select: {
            annualUnits: true,
            sickFullUnits: true,
            sickHalfUnits: true,
          },
        },
      },
    });
  }

  @RequirePermission("hr.requests.manage")
  @Patch("settings/:branchId/allowances/:staffId")
  setAllowance(
    @Req() req: RequestContext,
    @Param("branchId") branchId: string,
    @Param("staffId") staffId: string,
    @Body() body: unknown,
  ) {
    const { expectedUpdatedAt, ...input } = parseInput(
      z.object({
        startsOn: day,
        endsOn: day,
        annualUnits: units,
        sickFullUnits: units,
        sickHalfUnits: units,
        expectedUpdatedAt: z.string().datetime().nullable(),
      }),
      body,
    );
    const duration = calendarDays(input.startsOn, input.endsOn);
    if (duration < 1 || duration > 366)
      throw new BadRequestException("Choose a leave cycle of up to 366 days.");
    return this.tx(async (tx) => {
      await this.requireStaff(tx, req, branchId, staffId);
      const key = {
        staffProfileId_startsOn: {
          staffProfileId: staffId,
          startsOn: input.startsOn,
        },
      };
      const old = await tx.leaveAllowance.findUnique({
        where: key,
        include: {
          requests: {
            where: { status: { in: consuming } },
            select: {
              annualUnits: true,
              sickFullUnits: true,
              sickHalfUnits: true,
              endsOn: true,
            },
          },
        },
      });
      if ((old?.updatedAt.toISOString() ?? null) !== expectedUpdatedAt)
        throw new ConflictException(
          "The leave allowance changed. Reload before saving.",
        );
      if (
        old?.requests.some((row) => row.endsOn && row.endsOn > input.endsOn) ||
        (["annualUnits", "sickFullUnits", "sickHalfUnits"] as const).some(
          (field) =>
            (old?.requests.reduce((sum, row) => sum + row[field], 0) ?? 0) >
            input[field],
        )
      ) {
        throw new ConflictException(
          "The allowance cannot exclude already approved leave.",
        );
      }
      if (
        await tx.leaveAllowance.findFirst({
          where: {
            staffProfileId: staffId,
            ...(old && { id: { not: old.id } }),
            startsOn: { lte: input.endsOn },
            endsOn: { gte: input.startsOn },
          },
          select: { id: true },
        })
      )
        throw new ConflictException(
          "This leave cycle overlaps another cycle for the employee.",
        );
      const allowance = await tx.leaveAllowance.upsert({
        where: key,
        create: { staffProfileId: staffId, ...input },
        update: input,
      });
      await this.audit(
        tx,
        req,
        "LEAVE_ALLOWANCE_UPDATED",
        allowance.id,
        "LeaveAllowance",
      );
      return allowance;
    });
  }

  private async requireStaff(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    branchId: string,
    staffId: string,
  ) {
    assertUuid(branchId, "branchId");
    assertUuid(staffId, "staffId");
    await this.branch(tx, req, branchId);
    if (
      !(await tx.staffProfile.findFirst({
        where: {
          id: staffId,
          organizationId: req.tenant!.organizationId,
          isActive: true,
          branches: { some: { branchId, isActive: true } },
        },
        select: { id: true },
      }))
    )
      throw new NotFoundException(
        "Staff profile is not assigned to this branch.",
      );
  }

  private async approveLeave(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    row: Prisma.EmployeeRequestGetPayload<object>,
    evidenceReviewed: boolean,
  ) {
    const { staffProfileId, startsOn, endsOn, kind, organizationId, branchId } =
      row;
    if (!staffProfileId || !startsOn || !endsOn)
      throw new ConflictException(
        "This request is missing leave dates or a staff profile.",
      );
    if (
      !(await tx.staffProfile.findFirst({
        where: {
          id: staffProfileId,
          organizationId,
          userId: row.requesterId,
          isActive: true,
          branches: { some: { branchId, isActive: true } },
        },
        select: { id: true },
      }))
    )
      throw new ConflictException(
        "The employee’s staff profile or branch assignment changed. Review the request before approving.",
      );
    if (["SICK", "PRE_ADOPTIVE"].includes(kind) && !evidenceReviewed)
      throw new BadRequestException(
        "Confirm the required supporting evidence and eligibility before approving.",
      );
    const startAt = localDay(startsOn);
    const endAt = new Date(localDay(endsOn).getTime() + calendarDayMs);
    const [bookings, existing] = await Promise.all([
      tx.appointmentService.findFirst({
        where: {
          organizationId,
          staffProfileId,
          blockedStartAt: { lt: endAt },
          blockedEndAt: { gt: startAt },
          appointment: {
            status: { in: ["BOOKED", "CONFIRMED", "IN_PROGRESS"] },
          },
        },
        select: { id: true },
      }),
      tx.staffTimeOff.findFirst({
        where: {
          organizationId,
          staffProfileId,
          startAt: { lt: endAt },
          endAt: { gt: startAt },
        },
        select: { id: true },
      }),
    ]);
    if (bookings || existing)
      throw new ConflictException(
        "Resolve overlapping appointments or existing time off before approving this request.",
      );
    let allocation: {
      allowanceId?: string;
      annualUnits?: number;
      sickFullUnits?: number;
      sickHalfUnits?: number;
    } = {};
    if (kind === "ANNUAL" || kind === "SICK") {
      const branch = await this.branch(tx, req, branchId);
      if (!branch.leaveCalendar)
        throw new ConflictException(
          "Set the branch’s workdays and holidays before approving paid leave.",
        );
      const balance = await tx.leaveAllowance.findFirst({
        where: {
          staffProfileId,
          startsOn: { lte: startsOn },
          endsOn: { gte: endsOn },
        },
        include: {
          requests: {
            where: { status: { in: consuming } },
            select: {
              annualUnits: true,
              sickFullUnits: true,
              sickHalfUnits: true,
            },
          },
        },
      });
      if (!balance)
        throw new ConflictException(
          "Configure the employee’s leave cycle first. Split requests that cross cycles.",
        );
      const needed = workingUnits(branch.leaveCalendar, startsOn, endsOn);
      if (!needed)
        throw new BadRequestException(
          "This period contains no working days on the branch calendar.",
        );
      const remaining = (
        field: "annualUnits" | "sickFullUnits" | "sickHalfUnits",
      ) =>
        balance[field] -
        balance.requests.reduce((total, request) => total + request[field], 0);
      if (kind === "ANNUAL") {
        if (needed > remaining("annualUnits"))
          throw new ConflictException(
            "The request exceeds available annual leave.",
          );
        allocation = { allowanceId: balance.id, annualUnits: needed };
      } else {
        const full = Math.min(needed, remaining("sickFullUnits"));
        const half = needed - full;
        if (half > remaining("sickHalfUnits"))
          throw new ConflictException(
            "The request exceeds the available sick leave allowance. Review additional entitlement or arrange unpaid leave.",
          );
        allocation = {
          allowanceId: balance.id,
          sickFullUnits: full,
          sickHalfUnits: half,
        };
      }
    }
    const block = await tx.staffTimeOff.create({
      data: {
        organizationId,
        staffProfileId,
        startAt,
        endAt,
        reason: "Approved leave",
        createdBy: req.user!.id,
      },
    });
    await tx.employeeRequest.update({
      where: { id: row.id },
      data: { ...allocation, timeOffId: block.id },
    });
    if (evidenceReviewed && ["SICK", "PRE_ADOPTIVE"].includes(kind))
      await this.audit(tx, req, "LEAVE_EVIDENCE_REVIEWED", row.id);
  }
}
