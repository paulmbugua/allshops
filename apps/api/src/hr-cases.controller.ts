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
} from "@nestjs/common";
import { Prisma, prisma } from "@allshops/database";
import { z } from "zod";
import { currentStaff, nairobiDay } from "./hr-workforce.js";
import { RequireAnyPermission, RequirePermission } from "./permissions.decorator.js";
import { printPdfFile } from "./print-pdf.js";
import type { RequestContext } from "./security.types.js";
import { assertUuid, parseInput } from "./validation.js";

const manage = "hr.cases.manage";
const employment = [
  "RESIGNATION",
  "RETIREMENT",
  "FIXED_TERM_END",
  "MUTUAL_SEPARATION",
  "REDUNDANCY",
  "MISCONDUCT_DISMISSAL",
  "SUMMARY_DISMISSAL",
  "POOR_PERFORMANCE",
  "INCAPACITY",
  "PROBATION_TERMINATION",
  "DEATH_IN_SERVICE",
] as const;
const company = [
  "EMPLOYEE_GRIEVANCE",
  "HARASSMENT_DISCRIMINATION",
  "WHISTLEBLOWING",
  "PAY_DISPUTE",
  "LABOUR_CLAIM",
  "WORKPLACE_INCIDENT",
  "FRAUD_OR_LOSS",
  "CUSTOMER_DISPUTE",
  "SUPPLIER_DISPUTE",
  "REGULATORY_NOTICE",
  "DATA_INCIDENT",
  "OTHER_COMPANY_CASE",
] as const;
const hearing = [
  "MISCONDUCT_DISMISSAL",
  "SUMMARY_DISMISSAL",
  "POOR_PERFORMANCE",
  "INCAPACITY",
  "PROBATION_TERMINATION",
];
const notices = [
  "REDUNDANCY",
  "MISCONDUCT_DISMISSAL",
  "POOR_PERFORMANCE",
  "INCAPACITY",
  "PROBATION_TERMINATION",
];
const isSeparation = (category: string) =>
  (employment as readonly string[]).includes(category);
const words = (value: string) => value.toLowerCase().replaceAll("_", " ");
const text = z.string().trim().min(3).max(4000);
type Tx = Prisma.TransactionClient;
type Case = Prisma.HrCaseGetPayload<object>;

@Controller("organizations/:organizationId/hr-cases")
export class HrCasesController {
  private where(req: RequestContext) {
    return {
      organizationId: req.tenant!.organizationId,
      branchId: req.tenant!.branchId ?? undefined,
    };
  }

  private tx<T>(action: (tx: Tx) => Promise<T>) {
    return prisma
      .$transaction(action, { isolationLevel: "Serializable" })
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2034"
        ) {
          throw new ConflictException(
            "The case changed. Reload before saving.",
          );
        }
        throw error;
      });
  }

  private async event(
    tx: Tx,
    req: RequestContext,
    caseId: string,
    action: string,
    details: string,
  ) {
    await tx.hrCaseEvent.create({
      data: { caseId, actorId: req.user!.id, action, details },
    });
    await tx.auditLog.create({
      data: {
        organizationId: req.tenant!.organizationId,
        userId: req.user!.id,
        action: `HR_CASE_${action}`,
        entityType: "HrCase",
        entityId: caseId,
      },
    });
  }

  @RequirePermission(manage)
  @Get("options")
  @Header("Cache-Control", "private, no-store")
  async options(@Req() req: RequestContext, @Query("branch") branch?: string) {
    const scope = this.where(req);
    if (branch) assertUuid(branch, "branch");
    const branches = await prisma.branch.findMany({
      where: {
        organizationId: scope.organizationId,
        id: scope.branchId,
        isActive: true,
      },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
    if (branch && !branches.some((row) => row.id === branch))
      throw new NotFoundException("Active branch not found.");
    const branchId = branch ?? scope.branchId;
    const [staff, custodians] = branchId
      ? await Promise.all([
          prisma.staffProfile.findMany({
            where: {
              organizationId: scope.organizationId,
              isActive: true,
              branches: { some: { branchId, isActive: true } },
              OR: [{ userId: null }, { userId: { not: req.user!.id } }],
            },
            select: { id: true, displayName: true, jobTitle: true },
            orderBy: { displayName: "asc" },
          }),
          prisma.organizationUser.findMany({
            where: {
              organizationId: scope.organizationId,
              status: "ACTIVE",
              OR: [{ branchId }, { branchId: null }],
              user: { status: "ACTIVE" },
              role: { permissions: { some: { permission: { code: manage } } } },
            },
            select: { userId: true, user: { select: { name: true } } },
          }),
        ])
      : [[], []];
    return { branches, staff, custodians, employment, company };
  }

  @RequirePermission(manage)
  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(@Req() req: RequestContext, @Query() query: unknown) {
    const options = parseInput(
      z.object({
        page: z.coerce.number().int().min(1).max(1000).default(1),
        status: z.enum(["OPEN", "ESCALATED", "CLOSED"]).optional(),
        branch: z.string().uuid().optional(),
      }),
      query,
    );
    const scope = this.where(req);
    if (options.branch && scope.branchId && options.branch !== scope.branchId)
      throw new ForbiddenException("This branch is outside your access.");
    const where: Prisma.HrCaseWhereInput = {
      ...scope,
      branchId: scope.branchId ?? options.branch,
      status: options.status,
      OR: [{ employeeUserId: null }, { employeeUserId: { not: req.user!.id } }],
    };
    const [items, total] = await prisma.$transaction([
      prisma.hrCase.findMany({
        where,
        take: 40,
        skip: (options.page - 1) * 40,
        select: {
          id: true,
          title: true,
          category: true,
          status: true,
          employeeName: true,
          branchId: true,
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      }),
      prisma.hrCase.count({ where }),
    ]);
    return { items, total, page: options.page };
  }

  @RequirePermission(manage)
  @Post()
  async create(@Req() req: RequestContext, @Body() body: unknown) {
    const input = parseInput(
      z.object({
        branchId: z.string().uuid(),
        staffId: z.string().uuid().optional(),
        category: z.enum([...employment, ...company]),
        title: z.string().trim().min(3).max(120),
        summary: text,
        employmentStart: z.string().date().optional(),
        effectiveOn: z.string().date().optional(),
        employmentRole: z.string().trim().min(2).max(120).optional(),
        workplace: z.string().trim().min(2).max(180).optional(),
      }),
      body,
    );
    const scope = this.where(req);
    if (scope.branchId && scope.branchId !== input.branchId)
      throw new ForbiddenException("This branch is outside your access.");
    if (
      isSeparation(input.category) &&
      (!input.staffId ||
        !input.employmentStart ||
        !input.effectiveOn ||
        !input.workplace ||
        !input.employmentRole ||
        input.employmentStart > input.effectiveOn)
    ) {
      throw new BadRequestException(
        "A separation requires the employee, employment dates, workplace and nature of the job.",
      );
    }
    return this.tx(async (tx) => {
      if (
        !(await tx.branch.findFirst({
          where: {
            id: input.branchId,
            organizationId: scope.organizationId,
            isActive: true,
          },
          select: { id: true },
        }))
      ) {
        throw new NotFoundException("Active branch not found.");
      }
      const staff = input.staffId
        ? await currentStaff(
            tx,
            scope.organizationId,
            input.branchId,
            input.staffId,
          )
        : null;
      if (staff?.userId === req.user!.id)
        throw new ForbiddenException(
          "Ask another custodian to open your case.",
        );
      const row = await tx.hrCase.create({
        data: {
          ...input,
          organizationId: scope.organizationId,
          employeeUserId: staff?.userId,
          employeeName: staff?.displayName,
          openedBy: req.user!.id,
        },
      });
      await this.event(tx, req, row.id, "OPENED", "Case opened");
      return row;
    });
  }

  private async get(req: RequestContext, id: string, tx: Tx = prisma) {
    const row = await tx.hrCase.findFirst({
      where: {
        id: assertUuid(id, "caseId"),
        ...this.where(req),
        OR: [
          { employeeUserId: null },
          { employeeUserId: { not: req.user!.id } },
        ],
      },
    });
    if (!row) throw new NotFoundException("Case not found.");
    return row;
  }

  @RequirePermission(manage)
  @Get("desk/:id")
  @Header("Cache-Control", "private, no-store")
  async detail(@Req() req: RequestContext, @Param("id") id: string) {
    const row = await this.get(req, id);
    return {
      ...row,
      events: await prisma.hrCaseEvent.findMany({
        where: { caseId: id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    };
  }

  @RequirePermission(manage)
  @Post("desk/:id/actions")
  action(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(
      z.object({
        action: z.enum([
          "NOTE",
          "EVIDENCE",
          "HEARING",
          "NOTICE",
          "REDUNDANCY_NOTICE",
          "FINAL_DUES",
          "HANDOVER",
          "ESCALATE",
          "CLOSE",
        ]),
        details: text,
        custodianId: z.string().uuid().optional(),
        version: z.string().datetime(),
      }),
      body,
    );
    return this.tx(async (tx) => {
      const row = await this.get(req, id, tx);
      if (
        row.status === "CLOSED" ||
        row.updatedAt.toISOString() !== input.version
      )
        throw new ConflictException(
          "This case was closed or changed. Reload it.",
        );
      if (
        row.custodianId &&
        row.custodianId !== req.user!.id &&
        input.action !== "ESCALATE"
      ) {
        throw new ForbiddenException(
          "The assigned custodian must act on this case.",
        );
      }
      let data: Prisma.HrCaseUpdateInput = { updatedAt: new Date() };
      if (input.action === "ESCALATE") {
        if (!input.custodianId || input.custodianId === row.employeeUserId)
          throw new BadRequestException("Select another eligible custodian.");
        const receiver = await tx.organizationUser.findFirst({
          where: {
            organizationId: row.organizationId,
            userId: input.custodianId,
            status: "ACTIVE",
            OR: [{ branchId: row.branchId }, { branchId: null }],
            user: { status: "ACTIVE" },
            role: { permissions: { some: { permission: { code: manage } } } },
          },
          select: { userId: true },
        });
        if (!receiver)
          throw new BadRequestException(
            "That user lacks active HR custody for this branch.",
          );
        data = { ...data, status: "ESCALATED", custodianId: receiver.userId };
      }
      if (input.action === "CLOSE") {
        if (isSeparation(row.category)) {
          if (row.openedBy === req.user!.id)
            throw new ForbiddenException(
              "A different HR custodian must close the separation.",
            );
          if (!row.effectiveOn || row.effectiveOn > nairobiDay(new Date()))
            throw new ConflictException(
              "The effective separation date has not arrived.",
            );
          const recorded = new Set(
            (
              await tx.hrCaseEvent.findMany({
                where: { caseId: id },
                select: { action: true },
              })
            ).map(({ action }) => action),
          );
          if (
            !recorded.has("FINAL_DUES") ||
            (hearing.includes(row.category) && !recorded.has("HEARING")) ||
            (notices.includes(row.category) && !recorded.has("NOTICE")) ||
            (row.category === "REDUNDANCY" &&
              !recorded.has("REDUNDANCY_NOTICE"))
          ) {
            throw new ConflictException(
              "Record final-dues review and the applicable hearing, notice or redundancy process before closing.",
            );
          }
        }
        data = {
          ...data,
          status: "CLOSED",
          closedBy: req.user!.id,
          closedAt: new Date(),
          outcome: input.details,
        };
      }
      await this.event(tx, req, id, input.action, input.details);
      return tx.hrCase.update({ where: { id }, data });
    });
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Get("my-documents")
  @Header("Cache-Control", "private, no-store")
  myDocs(@Req() req: RequestContext) {
    return prisma.hrCase.findMany({
      where: {
        organizationId: req.tenant!.organizationId,
        employeeUserId: req.user!.id,
        status: "CLOSED",
        category: { in: [...employment] },
      },
      select: { id: true, effectiveOn: true },
      orderBy: { effectiveOn: "desc" },
    });
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Get("my-documents/:id/certificate.pdf")
  @Header("Cache-Control", "private, no-store")
  async employeeCertificate(
    @Req() req: RequestContext,
    @Param("id") id: string,
  ) {
    const row = await prisma.hrCase.findFirst({
      where: {
        id: assertUuid(id, "caseId"),
        organizationId: req.tenant!.organizationId,
        employeeUserId: req.user!.id,
        status: "CLOSED",
        category: { in: [...employment] },
      },
    });
    if (!row) throw new NotFoundException("Certificate not found.");
    return this.certificate(row);
  }

  @RequirePermission(manage)
  @Get("desk/:id/:type")
  @Header("Cache-Control", "private, no-store")
  async document(
    @Req() req: RequestContext,
    @Param("id") id: string,
    @Param("type") type: string,
  ) {
    const row = await this.get(req, id);
    if (type === "certificate.pdf") return this.certificate(row);
    const sections: Record<string, [string, string]> = {
      "notice.pdf": ["NOTICE", "Employment notice"],
      "hearing.pdf": ["HEARING", "Hearing record"],
      "dues.pdf": ["FINAL_DUES", "Final dues review"],
      "handover.pdf": ["HANDOVER", "Handover and clearance record"],
      "redundancy.pdf": ["REDUNDANCY_NOTICE", "Redundancy notice record"],
    };
    const section = sections[type];
    if (
      (!section && !["case.pdf", "outcome.pdf"].includes(type)) ||
      (type === "outcome.pdf" && !row.closedAt)
    ) {
      throw new NotFoundException("Document not found.");
    }
    const org = await prisma.organization.findUniqueOrThrow({
      where: { id: row.organizationId },
      select: { name: true, legalName: true },
    });
    const isOutcome = type === "outcome.pdf";
    const internalEvents = isOutcome
      ? []
      : await prisma.hrCaseEvent.findMany({
          where: { caseId: id, action: section?.[0] },
          orderBy: { createdAt: "asc" },
        });
    if (section && !internalEvents.length)
      throw new NotFoundException(
        "Record this step before downloading the document.",
      );
    return printPdfFile(`case-${id.slice(0, 8)}`, {
      organization: org.legalName ?? org.name,
      title:
        section?.[1] ??
        (isOutcome ? "HR case outcome" : "Confidential case record"),
      context: id.slice(0, 8).toUpperCase(),
      headers: ["Case"],
      rows: [],
      summary: [
        ["Subject", row.title],
        ["Category", words(row.category)],
        ["Status", words(row.status)],
        ["Employee", row.employeeName],
      ],
      narrative: isOutcome
        ? (row.outcome ?? "")
        : [
            ...(section ? [] : [row.summary]),
            ...internalEvents.map(
              (event) =>
                `${event.createdAt.toISOString().slice(0, 10)} · ${words(event.action)}\n${event.details}`,
            ),
          ].join("\n\n"),
    });
  }

  private async certificate(row: Case) {
    if (
      !isSeparation(row.category) ||
      !row.closedAt ||
      !row.employeeName ||
      !row.employmentStart ||
      !row.effectiveOn ||
      !row.workplace ||
      !row.employmentRole
    )
      throw new NotFoundException(
        "Certificate is available for completed separations.",
      );
    const [org, branch] = await Promise.all([
      prisma.organization.findUniqueOrThrow({
        where: { id: row.organizationId },
        select: { name: true, legalName: true },
      }),
      prisma.branch.findFirst({
        where: { id: row.branchId, organizationId: row.organizationId },
        select: { address: true },
      }),
    ]);
    const name = org.legalName ?? org.name;
    return printPdfFile(`certificate-of-service-${row.id.slice(0, 8)}`, {
      organization: name,
      title: "Certificate of service",
      context: `Issued ${nairobiDay(row.closedAt)} · ${row.id.slice(0, 8).toUpperCase()}`,
      headers: ["Certificate"],
      rows: [],
      narrative: [
        `Employer: ${name}\nEmployer address: ${branch?.address ?? row.workplace}`,
        `Employee: ${row.employeeName}\nEmployment started: ${row.employmentStart}\nEmployment ended: ${row.effectiveOn}`,
        `Nature and usual place of employment: ${row.employmentRole}, ${row.workplace}`,
        "For the employer: ______________________________________",
      ].join("\n\n"),
    });
  }
}
