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
import {
  RequireAnyPermission,
  RequirePermission,
} from "./permissions.decorator.js";
import type { RequestContext } from "./security.types.js";
import { assertUuid, parseInput } from "./validation.js";

const shortText = z.string().trim().min(2).max(160);
const httpsLink = z
  .string()
  .trim()
  .max(2048)
  .url()
  .refine(
    (value) => value.startsWith("https://"),
    "Use an HTTPS material link.",
  );
const materials = z
  .array(
    z
      .object({
        title: shortText,
        text: z.string().trim().max(10_000).default(""),
        url: httpsLink.optional(),
      })
      .refine(
        (item) => item.url || item.text,
        "Add lesson text or a material link.",
      ),
  )
  .min(1)
  .max(20);
const questions = z
  .array(
    z
      .object({
        prompt: z.string().trim().min(3).max(500),
        options: z.array(z.string().trim().min(1).max(220)).min(2).max(5),
        correct: z.number().int().min(0).max(4),
      })
      .refine(
        (question) =>
          question.correct < question.options.length &&
          new Set(question.options).size === question.options.length,
        "Each question needs distinct answers and a valid correct option.",
      ),
  )
  .min(1)
  .max(30);
const courseInput = z.object({
  title: shortText,
  description: z.string().trim().max(1500),
  materials,
  questions,
  passPercent: z.number().int().min(1).max(100),
});
const entry = { id: true, score: true, passed: true, createdAt: true } as const;
const history = {
  select: entry,
  orderBy: { createdAt: "desc" },
  take: 5,
} as const;

@Controller("organizations/:organizationId/learning")
export class LearningController {
  private admin(req: RequestContext) {
    if (req.tenant!.branchId)
      throw new ForbiddenException(
        "Learning administration requires organization-wide access.",
      );
    return req.tenant!.organizationId;
  }

  private transaction<T>(body: (tx: Prisma.TransactionClient) => Promise<T>) {
    return prisma
      .$transaction(body, { isolationLevel: "Serializable" })
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          ["P2002", "P2034"].includes(error.code)
        )
          throw new ConflictException(
            "Learning progress changed. Reload and try again.",
          );
        throw error;
      });
  }

  private audit(
    tx: Prisma.TransactionClient,
    req: RequestContext,
    entityId: string,
    action: string,
    entityType = "LearningCourse",
  ) {
    return tx.auditLog.create({
      data: {
        organizationId: req.tenant!.organizationId,
        userId: req.user!.id,
        action,
        entityId,
        entityType,
      },
    });
  }

  @RequirePermission("staff.update")
  @RequireAnyPermission("learning.manage", "organization.update")
  @Get("admin")
  @Header("Cache-Control", "private, no-store")
  async catalog(@Req() req: RequestContext, @Query() query: unknown) {
    const organizationId = this.admin(req);
    const { search } = parseInput(
      z.object({ search: z.string().trim().max(90).optional() }),
      query,
    );
    const [courses, staff] = await prisma.$transaction([
      prisma.learningCourse.findMany({
        where: { organizationId },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: {
          id: true,
          title: true,
          description: true,
          publishedAt: true,
          updatedAt: true,
          _count: { select: { assignments: true } },
        },
      }),
      prisma.organizationUser.findMany({
        where: {
          organizationId,
          status: "ACTIVE",
          user: {
            status: "ACTIVE",
            ...(search && { name: { contains: search, mode: "insensitive" } }),
          },
        },
        select: {
          user: { select: { id: true, name: true } },
          branch: { select: { name: true } },
        },
        orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
        take: 100,
      }),
    ]);
    return { courses, staff };
  }

  @RequirePermission("staff.update")
  @RequireAnyPermission("learning.manage", "organization.update")
  @Post("admin/courses")
  create(@Req() req: RequestContext, @Body() body: unknown) {
    const organizationId = this.admin(req);
    const input = parseInput(courseInput, body);
    return this.transaction(async (tx) => {
      const course = await tx.learningCourse.create({
        data: { ...input, organizationId },
      });
      await this.audit(tx, req, course.id, "LEARNING_COURSE_CREATED");
      return { id: course.id };
    });
  }

  @RequirePermission("staff.update")
  @RequireAnyPermission("learning.manage", "organization.update")
  @Get("admin/courses/:courseId")
  @Header("Cache-Control", "private, no-store")
  async course(
    @Req() req: RequestContext,
    @Param("courseId") courseId: string,
  ) {
    const organizationId = this.admin(req);
    assertUuid(courseId, "courseId");
    const course = await prisma.learningCourse.findFirst({
      where: { id: courseId, organizationId },
      include: {
        assignments: {
          include: {
            user: { select: { id: true, name: true } },
            attempts: history,
          },
          orderBy: { user: { name: "asc" } },
        },
      },
    });
    if (!course) throw new NotFoundException("Course not found.");
    return course;
  }

  @RequirePermission("staff.update")
  @RequireAnyPermission("learning.manage", "organization.update")
  @Patch("admin/courses/:courseId")
  update(
    @Req() req: RequestContext,
    @Param("courseId") courseId: string,
    @Body() body: unknown,
  ) {
    const organizationId = this.admin(req);
    assertUuid(courseId, "courseId");
    const { expectedUpdatedAt, publish, ...input } = parseInput(
      courseInput.extend({
        expectedUpdatedAt: z.string().datetime(),
        publish: z.boolean().default(false),
      }),
      body,
    );
    return this.transaction(async (tx) => {
      const saved = await tx.learningCourse.updateMany({
        where: {
          id: courseId,
          organizationId,
          publishedAt: null,
          updatedAt: new Date(expectedUpdatedAt),
        },
        data: { ...input, ...(publish && { publishedAt: new Date() }) },
      });
      if (!saved.count)
        throw new ConflictException(
          "The course changed or is already published. Reload before continuing.",
        );
      await this.audit(
        tx,
        req,
        courseId,
        publish ? "LEARNING_COURSE_PUBLISHED" : "LEARNING_COURSE_UPDATED",
      );
      return { saved: true };
    });
  }

  @RequirePermission("staff.update")
  @RequireAnyPermission("learning.manage", "organization.update")
  @Post("admin/courses/:courseId/assign")
  assign(
    @Req() req: RequestContext,
    @Param("courseId") courseId: string,
    @Body() body: unknown,
  ) {
    const organizationId = this.admin(req);
    assertUuid(courseId, "courseId");
    const { userIds, dueDate } = parseInput(
      z.object({
        userIds: z
          .array(z.string().uuid())
          .min(1)
          .max(100)
          .transform((ids) => [...new Set(ids)]),
        dueDate: z.string().date().nullable(),
      }),
      body,
    );
    const dueAt = dueDate ? new Date(`${dueDate}T23:59:59+03:00`) : null;
    if (dueAt && dueAt <= new Date())
      throw new BadRequestException("Choose a due date today or later.");
    return this.transaction(async (tx) => {
      if (
        !(await tx.learningCourse.findFirst({
          where: { id: courseId, organizationId, publishedAt: { not: null } },
        }))
      )
        throw new NotFoundException("Publish the course before assigning it.");
      const members = await tx.organizationUser.findMany({
        where: {
          organizationId,
          userId: { in: userIds },
          status: "ACTIVE",
          user: { status: "ACTIVE" },
        },
        select: { userId: true },
      });
      if (members.length !== userIds.length)
        throw new BadRequestException(
          "Choose active staff from this organization.",
        );
      const assigned = await tx.learningAssignment.createMany({
        data: userIds.map((userId) => ({ courseId, userId, dueAt })),
        skipDuplicates: true,
      });
      if (assigned.count)
        await this.audit(tx, req, courseId, "LEARNING_COURSE_ASSIGNED");
      return { added: assigned.count };
    });
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Get("my")
  @Header("Cache-Control", "private, no-store")
  async mine(@Req() req: RequestContext) {
    const rows = await prisma.learningAssignment.findMany({
      where: this.own(req),
      orderBy: [
        { completedAt: { sort: "asc", nulls: "first" } },
        { createdAt: "desc" },
      ],
      take: 100,
      select: {
        id: true,
        dueAt: true,
        readLessons: true,
        completedAt: true,
        course: {
          select: {
            title: true,
            description: true,
            materials: true,
            passPercent: true,
          },
        },
      },
    });
    return rows.map(({ course, ...row }) => ({
      ...row,
      title: course.title,
      description: course.description,
      lessonCount: materials.parse(course.materials).length,
      passPercent: course.passPercent,
    }));
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Get("my/:assignmentId")
  @Header("Cache-Control", "private, no-store")
  async detail(
    @Req() req: RequestContext,
    @Param("assignmentId") assignmentId: string,
  ) {
    assertUuid(assignmentId, "assignmentId");
    const row = await prisma.learningAssignment.findFirst({
      where: { id: assignmentId, ...this.own(req) },
      include: { course: true, attempts: history },
    });
    if (!row) throw new NotFoundException("Training assignment not found.");
    return {
      id: row.id,
      dueAt: row.dueAt,
      readLessons: row.readLessons,
      completedAt: row.completedAt,
      attempts: row.attempts,
      title: row.course.title,
      description: row.course.description,
      passPercent: row.course.passPercent,
      materials: materials.parse(row.course.materials),
      questions: questions
        .parse(row.course.questions)
        .map(({ prompt, options }) => ({ prompt, options })),
    };
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Post("my/:assignmentId/read")
  read(
    @Req() req: RequestContext,
    @Param("assignmentId") assignmentId: string,
    @Body() body: unknown,
  ) {
    assertUuid(assignmentId, "assignmentId");
    const { lesson } = parseInput(
      z.object({ lesson: z.number().int().min(0).max(19) }),
      body,
    );
    return this.transaction(async (tx) => {
      const assigned = await tx.learningAssignment.findFirst({
        where: { id: assignmentId, ...this.own(req) },
        include: { course: true },
      });
      if (!assigned)
        throw new NotFoundException("Training assignment not found.");
      if (lesson >= materials.parse(assigned.course.materials).length)
        throw new BadRequestException("Lesson unavailable.");
      if (assigned.readLessons.includes(lesson))
        return { readLessons: assigned.readLessons };
      const readLessons = [...assigned.readLessons, lesson];
      await tx.learningAssignment.update({
        where: { id: assignmentId },
        data: { readLessons },
      });
      return { readLessons };
    });
  }

  @RequireAnyPermission("organization.read", "employee.self_service")
  @Post("my/:assignmentId/attempts")
  attempt(
    @Req() req: RequestContext,
    @Param("assignmentId") assignmentId: string,
    @Body() body: unknown,
  ) {
    assertUuid(assignmentId, "assignmentId");
    const { attemptKey, answers } = parseInput(
      z.object({
        attemptKey: z.string().uuid(),
        answers: z.array(z.number().int().min(0).max(4)).min(1).max(30),
      }),
      body,
    );
    return this.transaction(async (tx) => {
      const row = await tx.learningAssignment.findFirst({
        where: { id: assignmentId, ...this.own(req) },
        include: { course: true },
      });
      if (!row) throw new NotFoundException("Training assignment not found.");
      const replay = await tx.learningAttempt.findUnique({
        where: { assignmentId_attemptKey: { assignmentId, attemptKey } },
      });
      if (replay) {
        if (JSON.stringify(replay.answers) !== JSON.stringify(answers))
          throw new ConflictException("This attempt key was already used.");
        return {
          score: replay.score,
          passed: replay.passed,
          completedAt: row.completedAt,
        };
      }
      if (row.completedAt)
        throw new ConflictException("This course is already complete.");
      if (
        row.readLessons.length !== materials.parse(row.course.materials).length
      )
        throw new BadRequestException(
          "Complete the lessons before taking the quiz.",
        );
      const quiz = questions.parse(row.course.questions);
      if (
        answers.length !== quiz.length ||
        quiz.some(
          (question, index) => answers[index]! >= question.options.length,
        )
      )
        throw new BadRequestException("Choose an answer for every question.");
      const correct = quiz.filter(
        (question, index) => question.correct === answers[index],
      ).length;
      const passed = correct * 100 >= row.course.passPercent * quiz.length;
      const score = Math.floor((correct * 100) / quiz.length);
      const completedAt = passed ? new Date() : null;
      await tx.learningAttempt.create({
        data: { assignmentId, attemptKey, answers, score, passed },
      });
      if (completedAt) {
        await tx.learningAssignment.update({
          where: { id: assignmentId },
          data: { completedAt },
        });
        await this.audit(
          tx,
          req,
          assignmentId,
          "LEARNING_COURSE_COMPLETED",
          "LearningAssignment",
        );
      }
      return { score, passed, completedAt };
    });
  }

  private own(req: RequestContext): Prisma.LearningAssignmentWhereInput {
    return {
      userId: req.user!.id,
      course: {
        organizationId: req.tenant!.organizationId,
        publishedAt: { not: null },
      },
    };
  }
}
