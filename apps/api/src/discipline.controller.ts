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
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { Prisma, prisma } from "@allshops/database";
import { z } from "zod";
import { MailService } from "./mail.service.js";
import { RequirePermission } from "./permissions.decorator.js";
import { printDate, printPdfFile } from "./print-pdf.js";
import type { RequestContext } from "./security.types.js";
import { assertUuid, parseInput } from "./validation.js";

const issue = "hr.discipline.issue";
const manage = "hr.discipline.manage";
const types = ["SHOW_CAUSE", "WARNING", "PIP"] as const;
const labels: Record<string, string> = {
  SHOW_CAUSE: "Notice to show cause",
  WARNING: "Written warning",
  PIP: "Performance improvement plan",
  HEARING: "Hearing invitation",
  REVIEW: "PIP review",
  OUTCOME: "Case outcome",
};
const formal = Object.keys(labels);
const text = z.string().trim().min(2).max(6000);
const date = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));
const mb = 1024 * 1024;
const entrySelect = {
  id: true,
  kind: true,
  text: true,
  createdAt: true,
  fileName: true,
  shared: true,
  emailStatus: true,
  emailedAt: true,
} as const;
type Upload = { buffer: Buffer; originalname: string };

@RequirePermission("organization.read")
@Controller("organizations/:organizationId/discipline")
export class DisciplineController {
  constructor(private readonly mail: MailService) {}

  private tx<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) {
    return prisma
      .$transaction(fn, { isolationLevel: "Serializable" })
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2034"
        ) {
          throw new ConflictException(
            "This case changed. Reload and try again.",
          );
        }
        throw error;
      });
  }

  private audit(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    caseId: string,
    action: string,
  ) {
    return tx.auditLog.create({
      data: {
        organizationId: req.tenant!.organizationId,
        userId: req.user!.id,
        action: `DISCIPLINE_${action}`,
        entityType: "DisciplineCase",
        entityId: caseId,
      },
    });
  }

  private where(
    req: RequestContext,
    staff = false,
  ): Prisma.DisciplineCaseWhereInput {
    const tenant = req.tenant!;
    const organizationId = tenant.organizationId;
    if (!staff) return { organizationId, employeeId: req.user!.id };
    const scope = {
      organizationId,
      branchId: tenant.branchId ?? undefined,
      employeeId: { not: req.user!.id },
    };
    if (tenant.permissions.includes(manage)) return scope;
    if (!tenant.permissions.includes(issue) || !tenant.branchId) {
      throw new ForbiddenException(
        "Disciplinary access requires an HR permission or a branch supervisor assignment.",
      );
    }
    return {
      ...scope,
      issuerId: req.user!.id,
      custodianId: null,
      status: "OPEN",
    };
  }

  private async getCase(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    id: string,
    staff: boolean,
  ) {
    const row = await tx.disciplineCase.findFirst({
      where: { id: assertUuid(id, "caseId"), ...this.where(req, staff) },
    });
    if (!row) throw new NotFoundException("Case not found.");
    return row;
  }

  @Get("my")
  @Header("Cache-Control", "private, no-store")
  mine(@Req() req: RequestContext) {
    return this.list(req, false);
  }

  @Get("desk")
  @Header("Cache-Control", "private, no-store")
  desk(@Req() req: RequestContext, @Query("status") status?: string) {
    return this.list(req, true, status);
  }

  private list(req: RequestContext, staff: boolean, status?: string) {
    const filter =
      status &&
      parseInput(z.enum(["OPEN", "ESCALATED", "APPEALED", "CLOSED"]), status);
    return prisma.disciplineCase.findMany({
      where: {
        ...this.where(req, staff),
        ...(filter && { AND: { status: filter } }),
      },
      include: { branch: { select: { name: true } } },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: 200,
    });
  }

  @Get("desk/options")
  @Header("Cache-Control", "private, no-store")
  async options(@Req() req: RequestContext, @Query() query: unknown) {
    this.where(req, true);
    const { branchId, search } = parseInput(
      z.object({
        branchId: z.string().uuid().optional(),
        search: z.string().trim().max(100).optional(),
      }),
      query,
    );
    const tenant = req.tenant!;
    const organizationId = tenant.organizationId;
    const branches = await prisma.branch.findMany({
      where: {
        organizationId,
        isActive: true,
        id: tenant.branchId ?? undefined,
      },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
    if (branchId && !branches.some((branch) => branch.id === branchId)) {
      throw new NotFoundException("Branch not found.");
    }
    const effective = branchId ?? tenant.branchId;
    if (!effective) return { branches, employees: [], custodians: [] };
    const employees = await prisma.organizationUser.findMany({
      where: {
        ...this.employeeScope(req, effective),
        ...(search && {
          OR: [
            { user: { name: { contains: search, mode: "insensitive" } } },
            { employeeNumber: { contains: search, mode: "insensitive" } },
          ],
        }),
      },
      select: {
        userId: true,
        employeeNumber: true,
        user: { select: { name: true } },
      },
      orderBy: { user: { name: "asc" } },
      take: 100,
    });
    const custodians = await prisma.organizationUser.findMany({
      where: this.custodianScope(organizationId, effective),
      select: { userId: true, user: { select: { name: true } } },
      orderBy: { user: { name: "asc" } },
    });
    return { branches, employees, custodians };
  }

  private employeeScope(
    req: RequestContext,
    branchId: string,
  ): Prisma.OrganizationUserWhereInput {
    const tenant = req.tenant!;
    const hr = tenant.permissions.includes(manage);
    return {
      organizationId: tenant.organizationId,
      status: "ACTIVE",
      userId: { not: req.user!.id },
      user: { status: "ACTIVE" },
      AND: [
        {
          OR: [
            { branchId },
            {
              branchId: null,
              user: {
                staffProfiles: {
                  some: {
                    organizationId: tenant.organizationId,
                    isActive: true,
                    branches: { some: { branchId, isActive: true } },
                  },
                },
              },
            },
          ],
        },
        ...(!hr
          ? [
              {
                role: {
                  permissions: { none: { permission: { code: manage } } },
                },
              },
            ]
          : []),
      ],
    };
  }

  private custodianScope(
    organizationId: string,
    branchId: string,
  ): Prisma.OrganizationUserWhereInput {
    return {
      organizationId,
      status: "ACTIVE",
      user: { status: "ACTIVE" },
      OR: [{ branchId }, { branchId: null }],
      role: { permissions: { some: { permission: { code: manage } } } },
    };
  }

  @Post("desk")
  create(@Req() req: RequestContext, @Body() body: unknown) {
    this.where(req, true);
    const input = parseInput(
      z.object({
        branchId: z.string().uuid(),
        employeeId: z.string().uuid(),
        kind: z.enum(types),
        title: z.string().trim().min(3).max(120),
        text,
        responseBy: date,
        goals: text.optional(),
        support: text.optional(),
        reviewAt: date.optional(),
      }),
      body,
    );
    if (input.responseBy <= new Date())
      throw new BadRequestException("Choose a future response deadline.");
    if (
      input.kind === "PIP" &&
      (!input.goals ||
        !input.support ||
        !input.reviewAt ||
        input.reviewAt <= input.responseBy)
    ) {
      throw new BadRequestException(
        "Enter measurable goals, employer support, and a review after the response deadline.",
      );
    }
    return this.tx(async (tx) => {
      const tenant = req.tenant!;
      const branch = await tx.branch.findFirst({
        where: {
          organizationId: tenant.organizationId,
          isActive: true,
          AND: [
            { id: input.branchId },
            ...(tenant.branchId ? [{ id: tenant.branchId }] : []),
          ],
        },
      });
      if (!branch) throw new NotFoundException("Branch not found.");
      const employee = await tx.organizationUser.findFirst({
        where: {
          ...this.employeeScope(req, branch.id),
          AND: [
            this.employeeScope(req, branch.id),
            { userId: input.employeeId },
          ],
        },
        include: { user: { select: { name: true } } },
      });
      if (!employee)
        throw new ForbiddenException(
          "Choose an eligible employee from this branch.",
        );
      const details =
        input.kind === "PIP"
          ? `${input.text}\n\nMeasurable goals\n${input.goals}\n\nEmployer support\n${input.support}\n\nReview date\n${printDate(input.reviewAt)}`
          : input.text;
      const row = await tx.disciplineCase.create({
        data: {
          organizationId: tenant.organizationId,
          branchId: branch.id,
          employeeId: employee.userId,
          employeeName: employee.user.name,
          employeeNumber: employee.employeeNumber,
          issuerId: req.user!.id,
          kind: input.kind,
          title: input.title,
          responseBy: input.responseBy,
          entries: {
            create: { authorId: req.user!.id, kind: input.kind, text: details },
          },
        },
      });
      await this.audit(tx, req, row.id, "ISSUED");
      return row;
    });
  }

  @Get(":view/:caseId")
  @Header("Cache-Control", "private, no-store")
  detail(
    @Req() req: RequestContext,
    @Param("view") view: string,
    @Param("caseId") id: string,
  ) {
    const staff = this.staffView(view);
    return this.tx(async (tx) => {
      const row = await this.getCase(tx, req, id, staff);
      const entries = await tx.disciplineEntry.findMany({
        where: { caseId: id, shared: staff ? undefined : true },
        select: staff
          ? entrySelect
          : { ...entrySelect, emailStatus: false, emailedAt: false },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      return { ...row, entries };
    });
  }

  private staffView(view: string) {
    if (view !== "my" && view !== "desk") throw new NotFoundException();
    return view === "desk";
  }

  @Post("my/:caseId/respond")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { files: 1, fileSize: 3 * mb, fields: 4, fieldSize: 32 * 1024 },
    }),
  )
  respond(
    @Req() req: RequestContext,
    @Param("caseId") id: string,
    @Body() body: unknown,
    @UploadedFile() file?: Upload,
  ) {
    const input = parseInput(
      z.object({
        action: z.enum(["RESPONSE", "ACKNOWLEDGED", "APPEAL"]),
        text: text.optional(),
      }),
      body,
    );
    if (
      file &&
      (file.buffer.subarray(0, 5).toString("ascii") !== "%PDF-" ||
        !file.buffer.subarray(-1024).includes("%%EOF"))
    ) {
      throw new BadRequestException("Upload a valid PDF file of up to 3 MB.");
    }
    if (
      input.action === "ACKNOWLEDGED"
        ? !!file || !!input.text
        : !file && !input.text
    ) {
      throw new BadRequestException("Enter a reply or attach a signed PDF.");
    }
    return this.tx(async (tx) => {
      const row = await this.getCase(tx, req, id, false);
      if (
        input.action === "APPEAL"
          ? row.status !== "CLOSED"
          : row.status === "CLOSED"
      ) {
        throw new ConflictException("This case no longer accepts that action.");
      }
      const duplicate = await tx.disciplineEntry.findFirst({
        where: { caseId: id, kind: input.action },
      });
      if (duplicate && input.action !== "RESPONSE")
        throw new ConflictException("You already submitted this action.");
      if (
        input.action === "RESPONSE" &&
        file &&
        (await tx.disciplineEntry.count({
          where: { caseId: id, fileName: { not: null } },
        })) >= 10
      )
        throw new ConflictException(
          "This case already has ten attachments. Submit a written response.",
        );
      if (input.action === "APPEAL") {
        await tx.disciplineCase.update({
          where: { id },
          data: {
            status: "APPEALED",
            custodianId: null,
            version: { increment: 1 },
          },
        });
      } else {
        await tx.disciplineCase.update({
          where: { id },
          data: { version: { increment: 1 } },
        });
      }
      const saved = await tx.disciplineEntry.create({
        data: {
          caseId: id,
          authorId: req.user!.id,
          kind: input.action,
          text:
            input.text ??
            (file
              ? "Employee response attached."
              : "Employee acknowledged receipt."),
          ...(file && {
            file: new Uint8Array(file.buffer),
            fileName: "employee-response.pdf",
          }),
        },
        select: entrySelect,
      });
      await this.audit(tx, req, id, input.action);
      return saved;
    });
  }

  @Post("desk/:caseId/action")
  action(
    @Req() req: RequestContext,
    @Param("caseId") id: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(
      z.object({
        action: z.enum([
          "HEARING",
          "HEARING_RECORD",
          "REVIEW",
          "ESCALATE",
          "OUTCOME",
          "PRIVATE_NOTE",
        ]),
        version: z.number().int().positive(),
        text,
        custodianId: z.string().uuid().optional(),
        outcome: z
          .enum([
            "RESOLVED",
            "NO_ACTION",
            "WARNING",
            "PIP_COMPLETE",
            "REFER_FOR_HR_DECISION",
          ])
          .optional(),
        meetingAt: date.optional(),
      }),
      body,
    );
    return this.tx(async (tx) => {
      const row = await this.getCase(tx, req, id, true);
      const hr = req.tenant!.permissions.includes(manage);
      if (row.version !== input.version || row.status === "CLOSED")
        throw new ConflictException("Reload the case before acting.");
      if (
        ["OUTCOME", "HEARING_RECORD", "PRIVATE_NOTE"].includes(input.action) &&
        !hr
      ) {
        throw new ForbiddenException(
          "An HR custodian must perform this action.",
        );
      }
      if (
        row.custodianId &&
        row.custodianId !== req.user!.id &&
        input.action !== "ESCALATE"
      ) {
        throw new ForbiddenException(
          "The assigned HR custodian must review this case.",
        );
      }
      const data: Prisma.DisciplineCaseUpdateInput = {
        version: { increment: 1 },
      };
      let details = input.text;
      if (input.action === "ESCALATE") {
        if (!input.custodianId || input.custodianId === row.employeeId)
          throw new BadRequestException("Select an eligible HR custodian.");
        const custodian = await tx.organizationUser.findFirst({
          where: {
            ...this.custodianScope(row.organizationId, row.branchId),
            userId: input.custodianId,
          },
          select: { user: { select: { name: true } } },
        });
        if (!custodian)
          throw new BadRequestException(
            "The selected user cannot manage cases for this branch.",
          );
        data.status = row.status === "APPEALED" ? "APPEALED" : "ESCALATED";
        data.custodianId = input.custodianId;
        details = `Assigned to ${custodian.user.name}\n\n${details}`;
      }
      if (input.action === "HEARING") {
        if (!input.meetingAt || input.meetingAt <= new Date())
          throw new BadRequestException("Choose a future hearing time.");
        const time = new Intl.DateTimeFormat("en-KE", {
          timeZone: "Africa/Nairobi",
          dateStyle: "full",
          timeStyle: "short",
        }).format(input.meetingAt);
        details = `Hearing on ${time} (Nairobi)\n\n${details}\n\nYou may respond and may have another employee or shop-floor union representative of your choice present.`;
      }
      if (input.action === "REVIEW" && row.kind !== "PIP")
        throw new BadRequestException(
          "PIP reviews apply to performance plans.",
        );
      if (input.action === "OUTCOME") {
        if (!input.outcome)
          throw new BadRequestException("Select and explain the outcome.");
        if (input.outcome === "PIP_COMPLETE" && row.kind !== "PIP")
          throw new BadRequestException("This is not a performance plan.");
        const previous = await tx.disciplineEntry.findFirst({
          where: { caseId: id, kind: "OUTCOME" },
          orderBy: { createdAt: "desc" },
        });
        if (row.status === "APPEALED" && previous?.authorId === req.user!.id) {
          throw new ForbiddenException(
            "A different HR custodian must decide the appeal.",
          );
        }
        const grounds = await tx.disciplineEntry.findMany({
          where: {
            caseId: id,
            kind: { in: ["RESPONSE", "HEARING_RECORD", "REVIEW"] },
          },
          select: { kind: true },
        });
        if (
          !grounds.some(
            ({ kind }) => kind === "RESPONSE" || kind === "HEARING_RECORD",
          ) &&
          row.responseBy > new Date() &&
          input.outcome !== "NO_ACTION"
        ) {
          throw new ConflictException(
            "Allow the employee to respond before closing, or wait until the response deadline.",
          );
        }
        if (
          input.outcome === "REFER_FOR_HR_DECISION" &&
          !grounds.some(({ kind }) => kind === "HEARING_RECORD")
        ) {
          throw new ConflictException(
            "Record the hearing and employee representations before referring the case.",
          );
        }
        if (
          input.outcome === "PIP_COMPLETE" &&
          !grounds.some(({ kind }) => kind === "REVIEW")
        ) {
          throw new ConflictException(
            "Record a PIP review before completing the plan.",
          );
        }
        data.status = "CLOSED";
        details = `Outcome: ${input.outcome.toLowerCase().replaceAll("_", " ")}\n\n${details}\n\nYou can submit an appeal from this case in Employee services.`;
      }
      await tx.disciplineCase.update({ where: { id }, data });
      const entry = await tx.disciplineEntry.create({
        data: {
          authorId: req.user!.id,
          caseId: id,
          kind: input.action,
          text: details,
          shared: !["PRIVATE_NOTE", "HEARING_RECORD", "ESCALATE"].includes(
            input.action,
          ),
        },
        select: entrySelect,
      });
      await this.audit(tx, req, id, input.action);
      return entry;
    });
  }

  @Get(":view/:caseId/entries/:entryId/:fileType")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async document(
    @Req() req: RequestContext,
    @Param("view") view: string,
    @Param("caseId") id: string,
    @Param("entryId") entryId: string,
    @Param("fileType") fileType: string,
  ) {
    const staff = this.staffView(view);
    assertUuid(entryId, "entryId");
    const { row, entry, organization } = await this.tx(async (tx) => {
      const row = await this.getCase(tx, req, id, staff);
      const entry = await tx.disciplineEntry.findFirst({
        where: { caseId: id, id: entryId, shared: true },
      });
      if (!entry) throw new NotFoundException("Document not found.");
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: row.organizationId },
        select: { name: true },
      });
      return { row, entry, organization };
    });
    if (fileType === "attachment.pdf" && entry.file && entry.fileName) {
      return new StreamableFile(Buffer.from(entry.file), {
        type: "application/pdf",
        disposition: 'attachment; filename="employee-response.pdf"',
      });
    }
    const label = labels[entry.kind];
    if (!label || fileType !== "notice.pdf")
      throw new NotFoundException("Notice not found.");
    const blocks = entry.text
      .split("\n")
      .flatMap((line) => line.match(/.{1,145}(?:\s|$)|.{1,145}/gu) ?? [" "]);
    return printPdfFile(`${entry.kind.toLowerCase()}-${id.slice(0, 8)}`, {
      title: label,
      organization: organization.name,
      context: `CONFIDENTIAL · Case ${id.slice(0, 8).toUpperCase()}`,
      summary: [
        ["Employee", `${row.employeeName} · ${row.employeeNumber}`],
        ["Subject", row.title],
        ["Issued", printDate(entry.createdAt)],
        ...(types.includes(entry.kind as (typeof types)[number])
          ? [
              [
                "Respond by",
                new Intl.DateTimeFormat("en-KE", {
                  timeZone: "Africa/Nairobi",
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(row.responseBy) + " (Nairobi)",
              ] as [string, string],
            ]
          : []),
      ],
      headers: ["Notice and next steps"],
      rows: blocks.map((line) => [line]),
      closingNote:
        "Open Employee services in AllShops to respond or upload your signed PDF.",
    });
  }

  @Post("desk/:caseId/entries/:entryId/email")
  async email(
    @Req() req: RequestContext,
    @Param("caseId") id: string,
    @Param("entryId") entryId: string,
  ) {
    assertUuid(entryId, "entryId");
    const claim = await this.tx(async (tx) => {
      const row = await this.getCase(tx, req, id, true);
      if (row.custodianId && row.custodianId !== req.user!.id)
        throw new ForbiddenException(
          "Only the assigned custodian may send this notice.",
        );
      const entry = await tx.disciplineEntry.findFirst({
        where: { id: entryId, caseId: id, kind: { in: formal }, shared: true },
        select: entrySelect,
      });
      if (!entry) throw new NotFoundException("Notice not found.");
      if (entry.emailStatus === "SENT" || entry.emailStatus === "SENDING")
        return null;
      const employee = await tx.organizationUser.findFirst({
        where: {
          organizationId: row.organizationId,
          userId: row.employeeId,
          status: "ACTIVE",
        },
        select: {
          user: {
            select: { email: true, emailVerifiedAt: true, status: true },
          },
        },
      });
      if (
        !employee?.user.email ||
        !employee.user.emailVerifiedAt ||
        employee.user.status !== "ACTIVE"
      ) {
        throw new ConflictException(
          "The employee needs an active account with a verified email address.",
        );
      }
      await tx.disciplineEntry.update({
        where: { id: entryId },
        data: { emailStatus: "SENDING" },
      });
      return { email: employee.user.email, organizationId: row.organizationId };
    });
    if (!claim)
      throw new ConflictException(
        "This notice is already sent or is being sent.",
      );
    let delivered = false;
    try {
      await this.mail.sendPrivateEmployeeNotice(
        claim.email,
        claim.organizationId,
        id,
        entryId,
      );
      delivered = true;
    } finally {
      await prisma.$transaction(async (tx) => {
        await tx.disciplineEntry.update({
          where: { id: entryId },
          data: {
            emailStatus: delivered ? "SENT" : "FAILED",
            emailedAt: delivered ? new Date() : null,
          },
        });
        await this.audit(
          tx,
          req,
          id,
          delivered ? "EMAIL_SENT" : "EMAIL_FAILED",
        );
      });
      if (!delivered)
        throw new ConflictException(
          "Email delivery failed. The notice is available in Employee services. You can retry after checking mail delivery.",
        );
    }
    return { emailStatus: "SENT" };
  }
}
