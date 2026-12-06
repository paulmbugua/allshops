import { BadRequestException } from "@nestjs/common";
import { z } from "zod";
import type { WorkforceSnapshot } from "./hr-workforce.js";

const maximumAmount = 2_147_483_647;
const money = z.number().int().min(0).max(maximumAmount);
export const payPeriod = z
  .string()
  .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Choose a valid payroll month.");
export const kenyaPayrollInput = z
  .object({
    basicMinor: money,
    regularAllowancesMinor: money.default(0),
    irregularPayMinor: money.default(0),
    taxableBenefitsMinor: money.default(0),
    pensionableMinor: money.optional(),
    additionalPensionMinor: money.default(0),
    retirementMedicalMinor: money.default(0),
    mortgageInterestMinor: money.default(0),
    insurancePremiumMinor: money.default(0),
    exemptionMinor: money.max(15_000_000).default(0),
    exemptionReference: z.string().trim().min(2).max(100).optional(),
    advanceMinor: money.default(0),
    otherDeductionsMinor: money.default(0),
    resident: z.boolean().default(true),
  })
  .superRefine((input, context) => {
    if (input.exemptionMinor && !input.exemptionReference) {
      context.addIssue({
        code: "custom",
        path: ["exemptionReference"],
        message: "Enter the valid tax exemption certificate reference.",
      });
    }
  });
type KenyaPayrollInput = z.infer<typeof kenyaPayrollInput>;

export const kenyaPayrollCoverage = {
  firstPeriod: "2025-02",
  lastPeriod: "2027-01",
} as const;
const PAYE_BANDS = [
  [2_400_000, 1_000],
  [833_300, 2_500],
  [46_766_700, 3_000],
  [30_000_000, 3_250],
  [Infinity, 3_500],
] as const;
const roundBasisPoints = (numerator: number) =>
  Math.floor((numerator + 5_000) / 10_000);

export function calculateKenyaPayroll(
  period: string,
  input: KenyaPayrollInput,
  workforce?: WorkforceSnapshot,
) {
  if (
    period < kenyaPayrollCoverage.firstPeriod ||
    period > kenyaPayrollCoverage.lastPeriod
  ) {
    throw new BadRequestException(
      "No verified statutory schedule is available for this month.",
    );
  }
  const yearFour = period >= "2026-02";
  const lower = yearFour ? 900_000 : 800_000;
  const upper = yearFour ? 10_800_000 : 7_200_000;
  const regularCashMinor = input.basicMinor + input.regularAllowancesMinor;
  const grossMinor = regularCashMinor + input.irregularPayMinor + (workforce?.overtimeMinor ?? 0);
  const taxableGrossMinor = grossMinor + input.taxableBenefitsMinor;
  if (
    taxableGrossMinor > maximumAmount ||
    (input.pensionableMinor ?? 0) > grossMinor
  ) {
    throw new BadRequestException("Check gross pay and pensionable earnings.");
  }
  const pensionableMinor = input.pensionableMinor ?? grossMinor;
  const nssfTierIMinor = roundBasisPoints(
    Math.min(pensionableMinor, lower) * 600,
  );
  const nssfTierIIMinor = roundBasisPoints(
    Math.max(0, Math.min(pensionableMinor, upper) - lower) * 600,
  );
  const nssfMinor = nssfTierIMinor + nssfTierIIMinor;
  const housingMinor = roundBasisPoints(regularCashMinor * 150);
  const shifMinor = grossMinor
    ? Math.max(30_000, roundBasisPoints(grossMinor * 275))
    : 0;
  const allowablePensionMinor = Math.min(
    nssfMinor + input.additionalPensionMinor,
    3_000_000,
  );
  const allowableRetirementMedicalMinor = Math.min(
    input.retirementMedicalMinor,
    1_500_000,
  );
  const allowableMortgageMinor = Math.min(
    input.mortgageInterestMinor,
    3_000_000,
  );
  const taxableMinor = Math.max(
    0,
    taxableGrossMinor -
      housingMinor -
      shifMinor -
      allowablePensionMinor -
      allowableRetirementMedicalMinor -
      allowableMortgageMinor -
      input.exemptionMinor,
  );
  let remainder = taxableMinor;
  let taxNumerator = 0;
  for (const [width, rate] of PAYE_BANDS) {
    const tier = Math.min(remainder, width);
    taxNumerator += tier * rate;
    remainder -= tier;
  }
  const grossTaxMinor = roundBasisPoints(taxNumerator);
  const personalReliefMinor = input.resident ? 240_000 : 0;
  const insuranceReliefMinor = input.resident
    ? Math.min(roundBasisPoints(input.insurancePremiumMinor * 1_500), 500_000)
    : 0;
  const payeMinor = Math.max(
    0,
    grossTaxMinor - personalReliefMinor - insuranceReliefMinor,
  );
  const statutoryMinor = nssfMinor + shifMinor + housingMinor;
  const netMinor =
    grossMinor -
    statutoryMinor -
    payeMinor -
    input.advanceMinor -
    input.otherDeductionsMinor -
    input.additionalPensionMinor -
    input.retirementMedicalMinor;
  if (netMinor < 0)
    throw new BadRequestException(
      "The deductions exceed cash pay. Review the employee’s amounts.",
    );
  return {
    ...(workforce && { workforce }),
    policy: yearFour ? "KE-NSSF-2026-Y4" : "KE-NSSF-2025-Y3",
    input,
    grossMinor,
    taxableGrossMinor,
    taxableMinor,
    grossTaxMinor,
    personalReliefMinor,
    insuranceReliefMinor,
    payeMinor,
    statutoryMinor,
    netMinor,
    nssfTierIMinor,
    nssfTierIIMinor,
    nssfMinor,
    pensionableMinor,
    housingMinor,
    shifMinor,
    allowablePensionMinor,
    allowableRetirementMedicalMinor,
    allowableMortgageMinor,
    employerNssfMinor: nssfMinor,
    employerHousingMinor: housingMinor,
    employerCostMinor: grossMinor + nssfMinor + housingMinor,
  };
}

export type KenyaPayrollCalculation = ReturnType<typeof calculateKenyaPayroll>;
