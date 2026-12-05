ALTER TABLE "restaurant_payroll_entries" ADD COLUMN "payslipUserId" UUID;
CREATE INDEX "restaurant_payroll_entries_payslipUserId_period_idx" ON "restaurant_payroll_entries" ("payslipUserId", "period");
