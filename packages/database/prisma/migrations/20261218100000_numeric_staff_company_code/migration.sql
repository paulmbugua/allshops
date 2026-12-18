BEGIN;

CREATE SEQUENCE "staff_company_code_seq" AS integer MINVALUE 1 MAXVALUE 999 NO CYCLE;

ALTER TABLE "organizations"
  ADD COLUMN "staffCompanyCode" INTEGER NOT NULL DEFAULT nextval('staff_company_code_seq'::regclass),
  ADD CONSTRAINT "organizations_staffCompanyCode_range" CHECK ("staffCompanyCode" BETWEEN 1 AND 999);

ALTER SEQUENCE "staff_company_code_seq" OWNED BY "organizations"."staffCompanyCode";
CREATE UNIQUE INDEX "organizations_staffCompanyCode_key" ON "organizations"("staffCompanyCode");

COMMIT;
