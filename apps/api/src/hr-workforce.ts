import { ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@allshops/database";

export const nairobiDay = (date: Date) =>
  new Date(date.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);

export function monthDays(period: string) {
  const first = `${period}-01`;
  const boundary = new Date(`${first}T00:00:00Z`);
  boundary.setUTCMonth(boundary.getUTCMonth() + 1);
  return { first, next: boundary.toISOString().slice(0, 10) };
}

export async function assertOpenAttendanceMonth(
  tx: Prisma.TransactionClient,
  staffId: string,
  day: string,
) {
  if (
    await tx.restaurantPayrollEntry.findFirst({
      where: { staffId, period: day.slice(0, 7), approvedAt: { not: null } },
      select: { id: true },
    })
  )
    throw new ConflictException(
      "Payroll is already approved for this month. Reopen it before editing work records.",
    );
}

export async function workforceSnapshot(
  tx: Prisma.TransactionClient,
  organizationId: string,
  staffId: string,
  period: string,
) {
  const { first, next } = monthDays(period);
  const [attendance, overtime, sick] = await Promise.all([
    tx.restaurantAttendance.findMany({
      where: {
        staffId,
        staff: { organizationId },
        workDate: { gte: first, lt: next },
      },
      select: {
        workDate: true,
        startedAt: true,
        endedAt: true,
        breakMinutes: true,
        source: true,
      },
    }),
    tx.hrOvertimeShift.findMany({
      where: {
        organizationId,
        staffId,
        workDate: { gte: first, lt: next },
        status: "APPROVED",
      },
      select: { id: true, minutes: true, amountMinor: true },
      orderBy: { id: "asc" },
    }),
    tx.employeeRequest.findMany({
      where: {
        organizationId,
        staffProfileId: staffId,
        kind: "SICK",
        status: { in: ["APPROVED", "CANCELLATION_REQUESTED"] },
        startsOn: { lt: next },
        endsOn: { gte: first },
      },
      select: { id: true, startsOn: true, endsOn: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const attendedMinutes = attendance.reduce(
    (sum, shift) =>
      sum +
      Math.max(
        0,
        Math.floor(
          (shift.endedAt.getTime() - shift.startedAt.getTime()) / 60_000,
        ) - shift.breakMinutes,
      ),
    0,
  );
  return {
    attendedMinutes,
    fingerprintDays: attendance.filter((row) => row.source === "FINGERPRINT")
      .length,
    overtimeIds: overtime.map(({ id }) => id),
    overtimeMinutes: overtime.reduce((sum, row) => sum + (row.minutes ?? 0), 0),
    overtimeMinor: overtime.reduce(
      (sum, row) => sum + (row.amountMinor ?? 0),
      0,
    ),
    protectedSickLeave: sick,
    absenceDeductionMinor: 0,
  };
}

export type WorkforceSnapshot = Awaited<ReturnType<typeof workforceSnapshot>>;

export async function currentStaff(
  tx: Prisma.TransactionClient,
  organizationId: string,
  branchId: string,
  staffId: string,
) {
  const staff = await tx.staffProfile.findFirst({
    where: {
      id: staffId,
      organizationId,
      isActive: true,
      branches: { some: { branchId, isActive: true } },
    },
    select: {
      id: true,
      userId: true,
      displayName: true,
      jobTitle: true,
      employeeNumber: true,
    },
  });
  if (!staff)
    throw new NotFoundException(
      "An active staff record assigned to this branch is required.",
    );
  return staff;
}
