"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "../components/app-shell";
import { PdfActions } from "../components/pdf-actions";
import { usePermissions } from "../components/permission-context";
import { api, apiCsv, selectedOrganization } from "../lib/api";
import { formatMinorCurrency } from "../lib/catalogue";
import "./payroll.css";
import {
  PayoutDestination,
  SalaryPayout,
  payoutBlocksEdits,
  type Payout,
} from "./payout";

const earnings = [
  ["basicMinor", "Basic salary"],
  ["regularAllowancesMinor", "Regular cash allowances"],
  ["irregularPayMinor", "Overtime, bonus and irregular pay"],
  ["taxableBenefitsMinor", "Taxable non-cash benefits"],
] as const;
const adjustments = [
  ["additionalPensionMinor", "Additional pension withheld"],
  ["retirementMedicalMinor", "Retirement medical fund withheld"],
  ["mortgageInterestMinor", "Qualifying mortgage interest"],
  ["insurancePremiumMinor", "Qualifying insurance premiums"],
  ["exemptionMinor", "Documented disability exemption"],
  ["advanceMinor", "Advance or loan withheld"],
  ["otherDeductionsMinor", "Other cash deductions"],
] as const;
type AmountKey = (typeof earnings)[number][0] | (typeof adjustments)[number][0];
type Calculation = {
  workforce?: { attendedMinutes: number; fingerprintDays: number; overtimeMinutes: number; overtimeMinor: number;
    protectedSickLeave: { id: string }[]; absenceDeductionMinor: number };
  input: Record<AmountKey, number> & {
    resident: boolean;
    pensionableMinor?: number;
    exemptionReference?: string;
  };
  grossMinor: number;
  taxableMinor: number;
  payeMinor: number;
  nssfTierIMinor: number;
  nssfTierIIMinor: number;
  nssfMinor: number;
  shifMinor: number;
  housingMinor: number;
  netMinor: number;
  employerNssfMinor: number;
  employerHousingMinor: number;
  employerCostMinor: number;
};
type Profile = {
  basicMinor: number;
  resident: boolean;
  kraPin: string | null;
  nssfNumber: string | null;
  shaNumber: string | null;
  payoutLastFour?: string | null;
};
type Staff = {
  id: string;
  displayName: string;
  employeeNumber: string | null;
  user: { id: string; name: string } | null;
  payrollProfile: Profile | null;
};
type Entry = {
  id: string;
  staffId: string;
  employeeName: string | null;
  staff: { displayName: string };
  basicMinor: number;
  extraMinor: number;
  advanceMinor: number;
  taxMinor: number;
  netMinor: number;
  updatedAt: string;
  approvedAt: string | null;
  paidAt: string | null;
  paymentReference: string | null;
  payslipUserId: string | null;
  calculation: Calculation | null;
  payouts: Payout[];
};
type Attendance = {
  id: string;
  workDate: string;
  staff: { displayName: string };
  startedAt: string;
  endedAt: string;
  breakMinutes: number;
};
type PeriodData = {
  staff: Staff[];
  entries: Entry[];
  attendance: Attendance[];
  coverage: { firstPeriod: string; lastPeriod: string };
  payoutMode: "live" | "test" | null;
};
type Branch = { id: string; name: string; isActive: boolean };
const dateInNairobi = (date = new Date()) =>
  new Date(date.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : "The payroll request failed.";
const toMinor = (value: FormDataEntryValue | null) =>
  Math.round(Number(value) * 100);
const paymentMethods = [
  ["BANK_TRANSFER", "Bank transfer"],
  ["MPESA", "M-Pesa"],
  ["CASH", "Cash"],
  ["CHEQUE", "Cheque"],
];
const localTime = new Intl.DateTimeFormat("en-KE", {
  timeZone: "Africa/Nairobi",
  hour: "2-digit",
  minute: "2-digit",
});

export default function PayrollPage() {
  return (
    <AppShell title="Payroll">
      <PayrollWorkspace />
    </AppShell>
  );
}

function PayrollWorkspace() {
  const organizationId = selectedOrganization();
  const base = `/organizations/${organizationId}/payroll`;
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranch] = useState("");
  const [period, setPeriod] = useState(() => dateInNairobi().slice(0, 7));
  const [error, setError] = useState("");
  useEffect(() => {
    if (!organizationId) return;
    const abort = new AbortController();
    const requested = new URLSearchParams(window.location.search).get("branch");
    void api<Branch[]>(`${base}/branches`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then((result) => {
        if (abort.signal.aborted) return;
        setBranches(result);
        setBranch(
          result.find((branch) => branch.id === requested)?.id ??
            result[0]?.id ??
            "",
        );
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(errorText(cause));
      });
    return () => abort.abort();
  }, [base, organizationId]);
  const branch = branches.find((row) => row.id === branchId);
  return (
    <div className="payroll-workspace">
      <header className="card payroll-header">
        <div>
          <h2>Kenya payroll</h2>
          <p>
            Prepare salaries, review deductions, and issue payslips for each
            branch.
          </p>
        </div>
        <div className="actions">
          <label>
            Branch
            <select
              value={branchId}
              onChange={(event) => setBranch(event.target.value)}
            >
              {!branches.length && <option value="">No branches</option>}
              {branches.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                  {row.isActive ? "" : " (inactive)"}
                </option>
              ))}
            </select>
          </label>
          <label>
            Payroll month{" "}
            <input
              type="month"
              value={period}
              onChange={(event) => setPeriod(event.target.value)}
            />
          </label>
        </div>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {branch && period && (
        <BranchPayroll
          key={`${branch.id}:${period}`}
          period={period}
          path={`${base}/${branch.id}`}
          active={branch.isActive}
        />
      )}
    </div>
  );
}

function BranchPayroll({
  path,
  period,
  active,
}: {
  path: string;
  period: string;
  active: boolean;
}) {
  const { can } = usePermissions();
  const [data, setData] = useState<PeriodData>();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    void api<PeriodData>(`${path}?period=${period}`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then((result) => {
        if (!abort.signal.aborted) setData(result);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(errorText(cause));
      });
    return () => abort.abort();
  }, [path, period, revision]);
  async function run(task: () => Promise<void>, notice = "", refresh = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await task();
      setMessage(notice);
      if (refresh) setRevision((value) => value + 1);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  async function download(endpoint: string, filename: string) {
    await run(async () => {
      const href = URL.createObjectURL(await apiCsv(`${path}/${endpoint}`));
      const link = document.createElement("a");
      link.href = href;
      link.download = filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
    });
  }
  const entry = data?.entries.find((row) => row.staffId === selected);
  const staff = data?.staff.find((row) => row.id === selected);
  const canPrepare = can("payroll.manage") && active;
  const approved = data?.entries.filter((row) => row.approvedAt) ?? [];
  const sum = (get: (row: Entry) => number) =>
    approved.reduce((total, row) => total + get(row), 0);
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="payroll-status" role="status">
          {message}
        </p>
      )}
      {!data && !error && <p role="status">Loading payroll…</p>}
      {data && (
        <>
          <section
            className="payroll-totals"
            aria-label="Approved payroll totals"
          >
            {[
              ["Approved net pay", sum((row) => row.netMinor)],
              ["Paid net pay", sum((row) => (row.paidAt ? row.netMinor : 0))],
              ["PAYE", sum((row) => row.taxMinor)],
              [
                "NSSF to remit",
                sum(
                  (row) =>
                    (row.calculation?.nssfMinor ?? 0) +
                    (row.calculation?.employerNssfMinor ?? 0),
                ),
              ],
              ["SHIF to remit", sum((row) => row.calculation?.shifMinor ?? 0)],
              [
                "Housing levy to remit",
                sum(
                  (row) =>
                    (row.calculation?.housingMinor ?? 0) +
                    (row.calculation?.employerHousingMinor ?? 0),
                ),
              ],
            ].map(([label, value]) => (
              <article key={label}>
                <span>{label}</span>
                <strong>{formatMinorCurrency(Number(value))}</strong>
              </article>
            ))}
          </section>
          {approved.some((row) => !row.calculation) && (
            <p>
              Historical manual entries omit the individual NSSF, SHIF and
              housing levy amounts.
            </p>
          )}
          <div className="payroll-grid">
            <section className="card">
              <h3>Payroll register</h3>
              <button
                className="secondary"
                type="button"
                disabled={busy || !approved.length}
                onClick={() =>
                  void download(
                    `register.csv?period=${period}`,
                    `payroll-register-${period}.csv`,
                  )
                }
              >
                Download approved register CSV
              </button>
              <div className="payroll-register">
                {data.entries.map((row) => (
                  <button
                    className="secondary"
                    type="button"
                    key={row.id}
                    aria-pressed={row.staffId === selected}
                    onClick={() => setSelected(row.staffId)}
                  >
                    <strong>{row.employeeName ?? row.staff.displayName}</strong>
                    <span>
                      {row.paidAt
                        ? "Paid"
                        : row.approvedAt
                          ? "Approved"
                          : "Draft"}{" "}
                      · {formatMinorCurrency(row.netMinor)}
                    </span>
                  </button>
                ))}
                {!data.entries.length && (
                  <p>No payroll entries for this month.</p>
                )}
              </div>
              <h3>Attendance</h3>
              {data.attendance.map((row) => (
                <p key={row.id}>
                  {row.workDate} · {row.staff.displayName} ·{" "}
                  {localTime.format(new Date(row.startedAt))}–
                  {localTime.format(new Date(row.endedAt))} · {row.breakMinutes}{" "}
                  min break
                </p>
              ))}
              {!data.attendance.length && (
                <p>No attendance recorded for this month.</p>
              )}
            </section>
            <section className="card">
              <h3>Employee payroll</h3>
              <label>
                Staff member
                <select
                  value={selected}
                  disabled={busy}
                  onChange={(event) => setSelected(event.target.value)}
                >
                  <option value="">Choose employee</option>
                  {data.staff.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.displayName}
                      {row.employeeNumber ? ` · ${row.employeeNumber}` : ""}
                    </option>
                  ))}
                  {data.entries
                    .filter(
                      (row) =>
                        !data.staff.some((choice) => choice.id === row.staffId),
                    )
                    .map((row) => (
                      <option key={row.id} value={row.staffId}>
                        {row.employeeName ?? row.staff.displayName} (historical)
                      </option>
                    ))}
                </select>
              </label>
              {!data.staff.length && can("staff.create") && (
                <Link href="/staff/new">Add a staff member</Link>
              )}
              {staff && canPrepare && !entry?.approvedAt && (
                <>
                  {period >= data.coverage.firstPeriod &&
                  period <= data.coverage.lastPeriod ? (
                    <PayEditor
                      key={`${staff.id}:${entry?.updatedAt ?? "draft"}`}
                      path={path}
                      period={period}
                      staff={staff}
                      entry={entry}
                      busy={busy}
                      run={run}
                    />
                  ) : (
                    <p>
                      Verified calculation periods run from{" "}
                      {data.coverage.firstPeriod} through{" "}
                      {data.coverage.lastPeriod}.
                    </p>
                  )}
                </>
              )}
              {entry && (
                <div className="payroll-record">
                  <strong>
                    Saved net pay {formatMinorCurrency(entry.netMinor)}
                  </strong>
                  {entry.calculation && (
                    <PayBreakdown calculation={entry.calculation} />
                  )}
                  {!entry.calculation && <p>Manual payroll entry</p>}
                  {can("payroll.approve") && !entry.approvedAt && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (
                          window.confirm(
                            "Approve and lock this employee’s saved payroll?",
                          )
                        )
                          void run(
                            async () => {
                              await api(`${path}/entries/${entry.id}/approve`, {
                                method: "POST",
                                body: JSON.stringify({
                                  expectedUpdatedAt: entry.updatedAt,
                                }),
                              });
                            },
                            "Payroll approved.",
                            true,
                          );
                      }}
                    >
                      Approve saved payroll
                    </button>
                  )}
                  {entry.approvedAt && (
                    <PdfActions
                      path={`${path}/entries/${entry.id}/payslip.pdf`}
                      filename={`payslip-${period}-${entry.id.slice(0, 8)}`}
                    />
                  )}
                  {entry.approvedAt &&
                    !entry.payslipUserId &&
                    can("payroll.approve") && (
                      <button
                        className="secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              "Share this payslip with the account currently linked to this employee?",
                            )
                          )
                            void run(
                              async () => {
                                await api(
                                  `${path}/entries/${entry.id}/share-payslip`,
                                  { method: "POST" },
                                );
                              },
                              "Payslip shared with the linked employee.",
                              true,
                            );
                        }}
                      >
                        Share historical payslip with employee
                      </button>
                    )}
                  {entry.paidAt && (
                    <p>Payment recorded · {entry.paymentReference}</p>
                  )}
                  {entry.approvedAt &&
                    can("payroll.approve") &&
                    (active || entry.payouts[0]) && (
                      <SalaryPayout
                        key={entry.id}
                        path={`${path}/entries/${entry.id}/payout`}
                        payout={entry.payouts[0]}
                        mode={active ? data.payoutMode : null}
                        amount={entry.netMinor}
                        version={entry.updatedAt}
                        lastFour={staff?.payrollProfile?.payoutLastFour}
                        paid={!!entry.paidAt}
                        busy={busy}
                        run={run}
                      />
                    )}
                  {entry.approvedAt &&
                    !entry.paidAt &&
                    !payoutBlocksEdits(entry.payouts[0]) &&
                    can("payroll.approve") && (
                      <>
                        <PaymentForm
                          key={entry.id}
                          entry={entry}
                          path={path}
                          busy={busy}
                          run={run}
                        />
                        {active && (
                          <details>
                            <summary>
                              Reopen approved payroll for correction
                            </summary>
                            <form
                              className="form"
                              onSubmit={(event) => {
                                event.preventDefault();
                                const reason = new FormData(
                                  event.currentTarget,
                                ).get("reason");
                                void run(
                                  async () => {
                                    await api(
                                      `${path}/entries/${entry.id}/reopen`,
                                      {
                                        method: "POST",
                                        body: JSON.stringify({
                                          reason,
                                          expectedUpdatedAt: entry.updatedAt,
                                        }),
                                      },
                                    );
                                  },
                                  "Payroll reopened. Approve it again after the correction.",
                                  true,
                                );
                              }}
                            >
                              <label>
                                Reason for reopening{" "}
                                <input
                                  name="reason"
                                  required
                                  minLength={5}
                                  maxLength={250}
                                />
                              </label>
                              <button
                                type="submit"
                                className="secondary"
                                disabled={busy}
                              >
                                Reopen payroll
                              </button>
                            </form>
                          </details>
                        )}
                      </>
                    )}
                </div>
              )}
              {selected && (
                <button
                  className="secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const year = period.slice(0, 4);
                    void download(
                      `p9-worksheet.csv?year=${year}&staffId=${selected}`,
                      `p9-worksheet-${year}.csv`,
                    );
                  }}
                >
                  Download annual P9 worksheet
                </button>
              )}
              {staff && canPrepare && (
                <EmployeeDetails
                  key={`${staff.id}:${staff.payrollProfile?.basicMinor ?? "none"}`}
                  staff={staff}
                  path={path}
                  busy={busy}
                  run={run}
                />
              )}
              {staff && active && can("payroll.approve") && (
                <PayoutDestination
                  key={staff.id}
                  path={`${path}/profiles/${staff.id}/payout`}
                  lastFour={staff.payrollProfile?.payoutLastFour}
                  busy={busy}
                  run={run}
                />
              )}
              {staff &&
                active &&
                can("payroll.approve", "organization.update") &&
                !staff.user && (
                  <PayslipAccount
                    key={staff.id}
                    staffId={staff.id}
                    path={path}
                    busy={busy}
                    run={run}
                  />
                )}
              {staff?.user && <p>Payslip account · {staff.user.name}</p>}
              {staff && canPrepare && (
                <AttendanceForm
                  key={staff.id}
                  staff={staff}
                  path={path}
                  busy={busy}
                  run={run}
                />
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}

type Run = (
  task: () => Promise<void>,
  notice?: string,
  refresh?: boolean,
) => Promise<void>;

function PayslipAccount({
  staffId,
  path,
  busy,
  run,
}: {
  staffId: string;
  path: string;
  busy: boolean;
  run: Run;
}) {
  const [search, setSearch] = useState("");
  const [accounts, setAccounts] = useState<
    { id: string; name: string; email: string | null }[]
  >([]);
  return (
    <details>
      <summary>Link this employee’s sign-in account</summary>
      <div className="form">
        <label>
          Find an account by name or email{" "}
          <input
            value={search}
            maxLength={100}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            void run(async () =>
              setAccounts(
                await api(
                  `${path}/accounts?${new URLSearchParams({ search })}`,
                ),
              ),
            );
          }}
        >
          Find accounts
        </button>
        {accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  `Link this payroll profile to ${account.name}${account.email ? ` (${account.email})` : ""}?`,
                )
              )
                void run(
                  async () => {
                    await api(`${path}/profiles/${staffId}/account`, {
                      method: "PATCH",
                      body: JSON.stringify({ userId: account.id }),
                    });
                  },
                  "Employee account linked. You can share eligible historical payslips individually.",
                  true,
                );
            }}
          >
            {account.name}
            {account.email ? ` · ${account.email}` : ""}
          </button>
        ))}
      </div>
    </details>
  );
}

function PayEditor({
  path,
  period,
  staff,
  entry,
  busy,
  run,
}: {
  path: string;
  period: string;
  staff: Staff;
  entry?: Entry;
  busy: boolean;
  run: Run;
}) {
  const [preview, setPreview] = useState<Calculation>();
  const input = entry?.calculation?.input;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const button = (event.nativeEvent as SubmitEvent).submitter;
    const save = button?.getAttribute("value") === "save";
    const input = Object.fromEntries(
      [...earnings, ...adjustments].map(([key]) => [
        key,
        toMinor(data.get(key)),
      ]),
    );
    const payload = {
      ...input,
      resident: data.has("resident"),
      pensionableMinor: data.get("pensionableMinor")
        ? toMinor(data.get("pensionableMinor"))
        : undefined,
      exemptionReference: data.get("exemptionReference") || undefined,
    };
    void run(
      async () => {
        if (save) {
          await api(`${path}/staff/${staff.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              period,
              input: payload,
              expectedUpdatedAt: entry?.updatedAt ?? null,
            }),
          });
          setPreview(undefined);
        } else
          setPreview(
            await api<Calculation>(`${path}/preview`, {
              method: "POST",
              body: JSON.stringify({ period, staffId: staff.id, input: payload }),
            }),
          );
      },
      save ? "Payroll draft saved." : "",
      save,
    );
  }
  const moneyInput = (key: AmountKey, label: string) => (
    <label key={key}>
      {label} (KES)
      <input
        name={key}
        type="number"
        min="0"
        max="21474836.47"
        step="0.01"
        required
        defaultValue={(
          (input?.[key] ??
            (key === "basicMinor"
              ? (entry?.basicMinor ?? staff.payrollProfile?.basicMinor ?? 0)
              : key === "irregularPayMinor"
                ? (entry?.extraMinor ?? 0)
                : key === "advanceMinor"
                  ? (entry?.advanceMinor ?? 0)
                  : 0)) / 100
        ).toFixed(2)}
      />
    </label>
  );
  return (
    <form
      className="form"
      onSubmit={submit}
      onChange={() => setPreview(undefined)}
    >
      <fieldset className="form" disabled={busy}>
        <legend>Prepare monthly payroll</legend>
        {earnings.map(([key, label]) => moneyInput(key, label))}
        <label className="payroll-checkbox">
          <input
            name="resident"
            type="checkbox"
            defaultChecked={
              input?.resident ?? staff.payrollProfile?.resident ?? true
            }
          />{" "}
          Kenya tax resident
        </label>
        <details>
          <summary>Statutory adjustments and other deductions</summary>
          <div className="form">
            <label>
              NSSF pensionable earnings (optional override)
              <input
                name="pensionableMinor"
                type="number"
                min="0"
                max="21474836.47"
                step="0.01"
                defaultValue={
                  input?.pensionableMinor != null
                    ? (input.pensionableMinor / 100).toFixed(2)
                    : ""
                }
              />
            </label>
            {adjustments.map(([key, label]) => moneyInput(key, label))}
            <label>
              Tax exemption certificate reference{" "}
              <input
                name="exemptionReference"
                maxLength={100}
                defaultValue={input?.exemptionReference}
              />
            </label>
          </div>
        </details>
        <div className="actions">
          <button type="submit" value="preview" className="secondary">
            Preview deductions
          </button>
          <button type="submit" value="save">
            Save draft
          </button>
        </div>
      </fieldset>
      {preview && (
        <div role="status">
          <strong>Preview</strong>
          <PayBreakdown calculation={preview} />
        </div>
      )}
    </form>
  );
}

function PayBreakdown({ calculation }: { calculation: Calculation }) {
  const fields = [
    ...(calculation.workforce ? [["Approved overtime", calculation.workforce.overtimeMinor] as const] : []),
    ["Gross cash", calculation.grossMinor],
    ["Taxable pay", calculation.taxableMinor],
    ["PAYE", calculation.payeMinor],
    ["NSSF Tier I", calculation.nssfTierIMinor],
    ["NSSF Tier II", calculation.nssfTierIIMinor],
    ["SHIF", calculation.shifMinor],
    ["Housing levy", calculation.housingMinor],
    ["Net pay", calculation.netMinor],
    ["Employer cost", calculation.employerCostMinor],
  ] as const;
  return (
    <>
    <dl className="payroll-breakdown">
      {fields.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{formatMinorCurrency(value)}</dd>
        </div>
      ))}
    </dl>
    {calculation.workforce && <p>
      {calculation.workforce.attendedMinutes} attendance minutes · {calculation.workforce.fingerprintDays} fingerprint shift records · {calculation.workforce.overtimeMinutes} approved overtime minutes
      {calculation.workforce.protectedSickLeave.length > 0 && " · Approved sick leave protected from absence deductions"}
    </p>}
    </>
  );
}

function EmployeeDetails({
  staff,
  path,
  busy,
  run,
}: {
  staff: Staff;
  path: string;
  busy: boolean;
  run: Run;
}) {
  const profile = staff.payrollProfile;
  return (
    <details>
      <summary>Employee statutory details and defaults</summary>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          void run(
            async () => {
              await api(`${path}/profiles/${staff.id}`, {
                method: "PATCH",
                body: JSON.stringify({
                  basicMinor: toMinor(data.get("defaultBasic")),
                  resident: data.has("defaultResident"),
                  kraPin: data.get("kraPin") || null,
                  nssfNumber: data.get("nssfNumber") || null,
                  shaNumber: data.get("shaNumber") || null,
                }),
              });
            },
            "Employee payroll details saved.",
            true,
          );
        }}
      >
        <fieldset className="form" disabled={busy}>
          <legend>Payroll profile</legend>
          <label>
            Default basic salary (KES){" "}
            <input
              name="defaultBasic"
              type="number"
              min="0"
              max="21474836.47"
              step="0.01"
              required
              defaultValue={((profile?.basicMinor ?? 0) / 100).toFixed(2)}
            />
          </label>
          <label className="payroll-checkbox">
            <input
              name="defaultResident"
              type="checkbox"
              defaultChecked={profile?.resident ?? true}
            />{" "}
            Kenya tax resident by default
          </label>
          <label>
            KRA PIN{" "}
            <input
              name="kraPin"
              maxLength={11}
              defaultValue={profile?.kraPin ?? ""}
            />
          </label>
          <label>
            NSSF number{" "}
            <input
              name="nssfNumber"
              maxLength={40}
              defaultValue={profile?.nssfNumber ?? ""}
            />
          </label>
          <label>
            SHA number{" "}
            <input
              name="shaNumber"
              maxLength={40}
              defaultValue={profile?.shaNumber ?? ""}
            />
          </label>
          <button type="submit">Save employee details</button>
        </fieldset>
      </form>
    </details>
  );
}

function PaymentForm({
  entry,
  path,
  busy,
  run,
}: {
  entry: Entry;
  path: string;
  busy: boolean;
  run: Run;
}) {
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void run(
          async () => {
            await api(`${path}/entries/${entry.id}/payment`, {
              method: "POST",
              body: JSON.stringify({
                paidDate: data.get("paidDate"),
                method: data.get("method"),
                reference: data.get("reference"),
                expectedUpdatedAt: entry.updatedAt,
              }),
            });
          },
          "Salary payment recorded.",
          true,
        );
      }}
    >
      <fieldset disabled={busy} className="form">
        <legend>Record completed salary payment</legend>
        <label>
          Payment date{" "}
          <input
            name="paidDate"
            type="date"
            max={dateInNairobi()}
            defaultValue={dateInNairobi()}
            required
          />
        </label>
        <label>
          Payment method{" "}
          <select name="method">
            {paymentMethods.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Payment or voucher reference{" "}
          <input name="reference" minLength={2} maxLength={100} required />
        </label>
        <button type="submit">Record payment</button>
      </fieldset>
    </form>
  );
}

function AttendanceForm({
  staff,
  path,
  busy,
  run,
}: {
  staff: Staff;
  path: string;
  busy: boolean;
  run: Run;
}) {
  return (
    <details>
      <summary>Record or correct attendance</summary>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          void run(
            async () => {
              await api(`${path}/attendance/${staff.id}`, {
                method: "PATCH",
                body: JSON.stringify({
                  startedAt: new Date(
                    `${data.get("started")}:00+03:00`,
                  ).toISOString(),
                  endedAt: new Date(
                    `${data.get("ended")}:00+03:00`,
                  ).toISOString(),
                  breakMinutes: Number(data.get("break")),
                }),
              });
              form.reset();
            },
            "Attendance saved.",
            true,
          );
        }}
      >
        <fieldset disabled={busy} className="form">
          <legend>Shift times in Nairobi</legend>
          <label>
            Start <input name="started" type="datetime-local" required />
          </label>
          <label>
            End <input name="ended" type="datetime-local" required />
          </label>
          <label>
            Break minutes{" "}
            <input
              name="break"
              type="number"
              min="0"
              max="1439"
              defaultValue="0"
              required
            />
          </label>
          <button type="submit">Save shift</button>
        </fieldset>
      </form>
    </details>
  );
}
