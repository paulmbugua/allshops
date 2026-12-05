"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { formatMinorCurrency } from "../lib/catalogue";

type Pay = {
  id: string;
  staffId: string;
  basicMinor: number;
  extraMinor: number;
  taxMinor: number;
  statutoryMinor: number;
  advanceMinor: number;
  netMinor: number;
  approvedAt: string | null;
  updatedAt: string;
  staff: { displayName: string };
};
type Attendance = {
  id: string;
  workDate: string;
  staff: { displayName: string };
  startedAt: string;
  endedAt: string;
  breakMinutes: number;
};
type Payroll = {
  staff: { id: string; displayName: string; employeeNumber: string | null }[];
  entries: Pay[];
  attendance: Attendance[];
};
const components = [
  ["basicMinor", "Basic pay"],
  ["extraMinor", "Allowances and overtime"],
  ["taxMinor", "PAYE withheld"],
  ["statutoryMinor", "Other statutory deductions"],
  ["advanceMinor", "Advance and loan deductions"],
] as const;
const localMonth = () =>
  new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 7);
const time = new Intl.DateTimeFormat("en-KE", {
  timeZone: "Africa/Nairobi",
  hour: "2-digit",
  minute: "2-digit",
});

export function PayrollDesk({ root }: { root: string }) {
  const [period, setPeriod] = useState(localMonth);
  const [staffId, setStaffId] = useState("");
  const [data, setData] = useState<Payroll>();
  const [rev, setRev] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const pay = data?.entries.find((entry) => entry.staffId === staffId);
  useEffect(() => {
    if (!period) return;
    const abort = new AbortController();
    void api<Payroll>(`${root}/payroll?period=${period}`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then((row) => {
        if (!abort.signal.aborted) setData(row);
      })
      .catch((cause) => {
        if (!abort.signal.aborted)
          setError(
            cause instanceof Error ? cause.message : "Unable to load payroll.",
          );
      });
    return () => abort.abort();
  }, [root, period, rev]);
  async function save(
    path: string,
    method: string,
    body: unknown,
    success: string,
  ) {
    if (working) return;
    setWorking(true);
    setError("");
    setNotice("");
    try {
      await api(`${root}/${path}`, { method, body: JSON.stringify(body) });
      setNotice(success);
      setRev((value) => value + 1);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Unable to save payroll.",
      );
    } finally {
      setWorking(false);
    }
  }
  function savePay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const amounts = Object.fromEntries(
      components.map(([key]) => [
        key,
        Math.round(Number(fields.get(key)) * 100),
      ]),
    );
    void save(
      `payroll/${staffId}`,
      "PATCH",
      {
        ...amounts,
        period,
        expectedUpdatedAt: pay?.updatedAt ?? null,
      },
      "Payroll draft saved.",
    );
  }
  function saveAttendance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const start = new Date(`${fields.get("startedAt")}:00+03:00`);
    const end = new Date(`${fields.get("endedAt")}:00+03:00`);
    if (!Number.isFinite(start.valueOf()) || !Number.isFinite(end.valueOf())) {
      setError("Enter the start and end times in Nairobi time.");
      return;
    }
    void save(
      `attendance/${staffId}`,
      "PATCH",
      {
        startedAt: start.toISOString(),
        endedAt: end.toISOString(),
        breakMinutes: Number(fields.get("breakMinutes")),
      },
      "Attendance saved.",
    );
  }
  return (
    <section className="card">
      <h3>Payroll and attendance</h3>
      <div className="actions">
        <label>
          Payroll month{" "}
          <input
            type="month"
            value={period}
            required
            disabled={working}
            onChange={(event) => {
              setPeriod(event.target.value);
              setData(undefined);
              setError("");
              setNotice("");
            }}
          />
        </label>
        <label>
          Staff member{" "}
          <select
            value={staffId}
            disabled={working || !data}
            onChange={(event) => setStaffId(event.target.value)}
          >
            <option value="">Choose staff</option>
            {data?.staff.map((staff) => (
              <option key={staff.id} value={staff.id}>
                {staff.displayName}
                {staff.employeeNumber ? ` · ${staff.employeeNumber}` : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {data && staffId && (
        <div className="restaurant-floor-layout">
          <form
            className="form"
            key={pay?.updatedAt ?? `${staffId}:${period}`}
            onSubmit={savePay}
          >
            <fieldset
              className="form"
              disabled={working || Boolean(pay?.approvedAt)}
            >
              <legend>Monthly pay (KES)</legend>
              <p>
                Enter the amounts already calculated for this payroll period.
              </p>
              {components.map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    name={key}
                    type="number"
                    min={0}
                    max="21474836.47"
                    step="0.01"
                    defaultValue={((pay?.[key] ?? 0) / 100).toFixed(2)}
                    required
                  />
                </label>
              ))}
              <button type="submit">Save payroll draft</button>
            </fieldset>
            {pay && (
              <strong>
                Net pay {formatMinorCurrency(pay.netMinor)}
                {pay.approvedAt && " · Approved"}
              </strong>
            )}
            {pay && !pay.approvedAt && (
              <button
                type="button"
                disabled={working}
                onClick={() => {
                  if (
                    window.confirm(
                      "Approve and lock the saved payroll amounts?",
                    )
                  )
                    void save(
                      `payroll/${pay.id}/approve`,
                      "POST",
                      { expectedUpdatedAt: pay.updatedAt },
                      "Payroll approved.",
                    );
                }}
              >
                Approve saved amounts
              </button>
            )}
          </form>
          <form className="form" key={staffId} onSubmit={saveAttendance}>
            <fieldset className="form" disabled={working}>
              <legend>Record or correct attendance</legend>
              <label>
                Shift started (Nairobi){" "}
                <input name="startedAt" type="datetime-local" required />
              </label>
              <label>
                Shift ended (Nairobi){" "}
                <input name="endedAt" type="datetime-local" required />
              </label>
              <label>
                Break minutes{" "}
                <input
                  name="breakMinutes"
                  type="number"
                  min={0}
                  max={1439}
                  defaultValue={0}
                  required
                />
              </label>
              <button type="submit">Save shift</button>
            </fieldset>
          </form>
        </div>
      )}
      {data && (
        <div className="restaurant-floor-layout">
          <div>
            <h4>Monthly payroll</h4>
            {data.entries.map((entry) => (
              <p key={entry.id}>
                {entry.staff.displayName} ·{" "}
                {formatMinorCurrency(entry.netMinor)} ·{" "}
                {entry.approvedAt ? "Approved" : "Draft"}
              </p>
            ))}
            {data.entries.length === 0 && <p>No payroll entries this month.</p>}
          </div>
          <div>
            <h4>Attendance log</h4>
            {data.attendance.map((entry) => (
              <p key={entry.id}>
                {entry.workDate} · {entry.staff.displayName} ·{" "}
                {time.format(new Date(entry.startedAt))}–
                {time.format(new Date(entry.endedAt))} · {entry.breakMinutes}{" "}
                min break
              </p>
            ))}
            {data.attendance.length === 0 && (
              <p>No attendance entries this month.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
