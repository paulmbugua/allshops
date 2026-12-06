"use client";
import Link from "next/link";
import { useState } from "react";
import { AppShell } from "../components/app-shell";
import { PdfActions } from "../components/pdf-actions";
import { usePermissions } from "../components/permission-context";
import { selectedOrganization } from "../lib/api";
import {
  Choices,
  field,
  humanize,
  localTime,
  monthNow,
  nairobiTime,
  useRecord,
  Write,
  type Option,
} from "./forms";
import "./workforce.css";

type Staff = { id: string; displayName: string; employeeNumber: string | null };
type Device = {
  id: string;
  name: string;
  active: boolean;
  lastEventAt: string | null;
  enrollments: { employeeCode: string; staffId: string }[];
};
type Shift = {
  id: string;
  staffId: string;
  employeeName: string;
  roleName: string;
  status: string;
  kind: string;
  startsAt: string;
  endsAt: string;
  minutes: number | null;
  amountMinor: number | null;
  reason: string;
};
type Desk = {
  staff: Staff[];
  roles: Option[];
  devices: Device[];
  shifts: Shift[];
  rates: {
    id: string;
    roleName: string;
    effectiveOn: string;
    hourlyMinor: number;
    ordinaryBps: number;
    restBps: number;
  }[];
  attendance: {
    id: string;
    staff: Staff;
    startedAt: string;
    endedAt: string;
    breakMinutes: number;
    source: string;
  }[];
  exceptions: {
    id: string;
    staffId: string;
    shiftRef: string;
    direction: string;
    punchedAt: string;
    reviewReason: string | null;
  }[];
};
const kes = (minor: number) => `Ksh ${(minor / 100).toFixed(2)}`;
const staffOptions = (data: Desk) =>
  data.staff.map((staff) => ({
    id: staff.id,
    name: staff.employeeNumber
      ? `${staff.displayName} · ${staff.employeeNumber}`
      : staff.displayName,
  }));

export default function WorkforcePage() {
  return (
    <AppShell title="Time and attendance">
      <Workforce />
    </AppShell>
  );
}

function Workforce() {
  const organization = selectedOrganization();
  const root = organization ? `/organizations/${organization}/timekeeping` : "";
  const { can } = usePermissions();
  const [chosen, setChosen] = useState("");
  const [month, setMonth] = useState(monthNow);
  const [revision, refresh] = useState(0);
  const [tab, setTab] = useState("Attendance");
  const branches = useRecord<Option[]>(root && `${root}/branches`);
  const branch = chosen || branches?.data?.[0]?.id || "";
  const endpoint = root && branch ? `${root}/${branch}` : "";
  const desk = useRecord<Desk>(
    endpoint && month ? `${endpoint}?month=${month}` : "",
    revision,
  );
  const reload = () => refresh((value) => value + 1);
  const tabs = [
    "Attendance",
    "Overtime",
    ...(can("hr.clock.manage") ? ["Fingerprint devices"] : []),
  ];
  return (
    <div className="workforce">
      <header className="card workforce-header">
        <div>
          <h2>Time and attendance</h2>
          <p>Review clock records, plan overtime and prepare payroll.</p>
        </div>
        {can("payroll.read") && <Link href="/payroll">Payroll</Link>}
      </header>
      <section className="card form">
        <div className="form-grid">
          <Choices
            options={branches?.data ?? []}
            name="branch"
            label="Branch"
            value={branch}
            onChange={setChosen}
          />
          <label>
            Month
            <input
              type="month"
              value={month}
              onChange={(event) => setMonth(event.target.value)}
            />
          </label>
        </div>
        {(branches?.error || desk?.error) && (
          <p role="alert" className="error">
            {branches?.error ?? desk?.error}
          </p>
        )}
        {endpoint && month && (
          <PdfActions
            path={`${endpoint}/register.pdf?month=${month}`}
            filename={`attendance-${month}`}
          />
        )}
      </section>
      <nav className="actions" aria-label="Timekeeping sections">
        {tabs.map((name) => (
          <button
            className="secondary"
            type="button"
            key={name}
            aria-pressed={tab === name}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </nav>
      {endpoint && month && !desk && <p role="status">Loading attendance…</p>}
      {desk?.data && tab === "Attendance" && <Attendance data={desk.data} />}
      {desk?.data && tab === "Overtime" && (
        <Overtime
          key={branch}
          data={desk.data}
          path={endpoint}
          reload={reload}
        />
      )}
      {desk?.data &&
        tab === "Fingerprint devices" &&
        can("hr.clock.manage") && (
          <Devices
            key={branch}
            data={desk.data}
            path={endpoint}
            reload={reload}
          />
        )}
    </div>
  );
}

function Attendance({ data }: { data: Desk }) {
  return (
    <section className="card">
      <h3>Completed shifts</h3>
      {!data.attendance.length && <p>No completed shifts this month.</p>}
      <ul className="workforce-list">
        {data.attendance.map((entry) => (
          <li key={entry.id}>
            <strong>{entry.staff.displayName}</strong> ·{" "}
            {localTime(entry.startedAt)} to {localTime(entry.endedAt)}
            <p>
              {humanize(entry.source)} · {entry.breakMinutes} minutes of
              recorded breaks
            </p>
          </li>
        ))}
      </ul>
      <h3>Clock events to check</h3>
      {!data.exceptions.length && <p>No unmatched or conflicting events.</p>}
      <ul className="workforce-list">
        {data.exceptions.map((event) => (
          <li key={event.id}>
            <strong>
              {data.staff.find((staff) => staff.id === event.staffId)
                ?.displayName ?? "Staff profile"}
            </strong>
            <p>
              {event.direction} · {localTime(event.punchedAt)} · Shift{" "}
              {event.shiftRef} ·{" "}
              {event.reviewReason ?? "Waiting for paired event"}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Devices({
  data,
  path,
  reload,
}: {
  data: Desk;
  path: string;
  reload: () => void;
}) {
  const [credential, setCredential] = useState<{ id: string; token: string }>();
  const [action, setAction] = useState("LINK");
  const update = (value: unknown) => {
    const response = value as { id?: string; token?: string };
    if (response.id && response.token)
      setCredential({ id: response.id, token: response.token });
    reload();
  };
  return (
    <section className="card form">
      <h3>Fingerprint readers and gateways</h3>
      <p>
        Enroll and match fingerprints on the reader. Give the gateway a device
        ID and token, then link each terminal code to a staff profile.
      </p>
      <Write
        title="Register a clock"
        path={`${path}/devices`}
        payload={(data) => ({ name: field(data, "name") })}
        success={update}
      >
        <label>
          Clock name
          <input name="name" required maxLength={100} />
        </label>
      </Write>
      {credential && (
        <div className="workforce-token" role="status">
          <strong>
            Copy this credential to the approved gateway. It appears once.
          </strong>
          <label>
            Device ID
            <input readOnly value={credential.id} />
          </label>
          <label>
            Device token
            <input readOnly value={credential.token} autoComplete="off" />
          </label>
          <button
            type="button"
            className="secondary"
            onClick={() => setCredential(undefined)}
          >
            Hide credential
          </button>
        </div>
      )}
      {data.devices.map((device) => (
        <details key={device.id}>
          <summary>
            {device.name} · {device.active ? "Active" : "Revoked"}
          </summary>
          <p>
            {device.enrollments.length} linked staff ·{" "}
            {device.lastEventAt
              ? `Last event ${localTime(device.lastEventAt)}`
              : "No clock events yet"}
          </p>
          <Write
            title="Save device change"
            path={`${path}/devices/${device.id}/setup`}
            success={update}
            payload={(data) => ({
              action,
              employeeCode: field(data, "employeeCode") || undefined,
              staffId: field(data, "staffId") || undefined,
            })}
          >
            <label>
              Action
              <select
                value={action}
                onChange={(event) => setAction(event.target.value)}
              >
                <option value="LINK">Link a staff profile</option>
                <option value="ROTATE">Issue a new token</option>
                <option value="REVOKE">Revoke access</option>
              </select>
            </label>
            {action === "LINK" && (
              <>
                <Choices
                  label="Employee"
                  name="staffId"
                  options={staffOptions(data).filter(
                    ({ id }) =>
                      !device.enrollments.some(({ staffId }) => id === staffId),
                  )}
                />
                <label>
                  Reader employee code
                  <input name="employeeCode" required maxLength={100} />
                </label>
              </>
            )}
            {action !== "LINK" && (
              <label>
                <input type="checkbox" required /> Confirm that the current
                credential will stop working
              </label>
            )}
          </Write>
        </details>
      ))}
    </section>
  );
}

function Overtime({
  data,
  path,
  reload,
}: {
  data: Desk;
  path: string;
  reload: () => void;
}) {
  const { can } = usePermissions();
  return (
    <section className="card form">
      <h3>Overtime schedules and rates</h3>
      <p>
        Approved time is added to payroll. The scheduled window, completed
        attendance and recorded breaks limit the minutes payable.
      </p>
      {can("hr.overtime.approve") && (
        <details>
          <summary>Role-based overtime rates</summary>
          <Write
            title="Add effective-dated rate"
            path={`${path}/rates`}
            success={reload}
            payload={(data) => ({
              roleId: field(data, "roleId"),
              effectiveOn: field(data, "effectiveOn"),
              hourlyMinor: Math.round(Number(field(data, "hourly")) * 100),
              ordinaryBps: Math.round(Number(field(data, "ordinary")) * 10000),
              restBps: Math.round(Number(field(data, "rest")) * 10000),
            })}
          >
            <div className="form-grid">
              <Choices label="Role" name="roleId" options={data.roles} />
              <label>
                Effective date
                <input name="effectiveOn" type="date" required />
              </label>
              <label>
                Normal hourly rate (KES)
                <input
                  name="hourly"
                  type="number"
                  min=".01"
                  step=".01"
                  required
                />
              </label>
              <label>
                Ordinary multiplier
                <input
                  name="ordinary"
                  type="number"
                  min="1.5"
                  step=".01"
                  defaultValue="1.5"
                  required
                />
              </label>
              <label>
                Rest-day and holiday multiplier
                <input
                  name="rest"
                  type="number"
                  min="2"
                  step=".01"
                  defaultValue="2"
                  required
                />
              </label>
            </div>
          </Write>
          <ul>
            {data.rates.map((row) => (
              <li key={row.id}>
                {row.roleName} · {row.effectiveOn} · {kes(row.hourlyMinor)} base
                · {row.ordinaryBps / 10000}× / {row.restBps / 10000}×
              </li>
            ))}
          </ul>
        </details>
      )}
      {can("hr.overtime.schedule") && (
        <details>
          <summary>Schedule an overtime window</summary>
          <Write
            title="Schedule overtime"
            path={`${path}/overtime`}
            success={reload}
            payload={(data) => ({
              staffId: field(data, "staffId"),
              startsAt: nairobiTime(field(data, "startsAt")),
              endsAt: nairobiTime(field(data, "endsAt")),
              kind: field(data, "kind"),
              reason: field(data, "reason"),
            })}
          >
            <div className="form-grid">
              <Choices
                label="Employee"
                name="staffId"
                options={staffOptions(data)}
              />
              <label>
                Starts (Nairobi)
                <input name="startsAt" type="datetime-local" required />
              </label>
              <label>
                Ends (Nairobi)
                <input name="endsAt" type="datetime-local" required />
              </label>
              <label>
                Day type
                <select name="kind">
                  <option value="ORDINARY">Ordinary</option>
                  <option value="REST_DAY">Employee rest day</option>
                  <option value="PUBLIC_HOLIDAY">Public holiday</option>
                </select>
              </label>
            </div>
            <label>
              Reason
              <input name="reason" required minLength={3} maxLength={500} />
            </label>
          </Write>
        </details>
      )}
      {data.shifts.length === 0 && <p>No overtime windows in this month.</p>}
      {data.shifts.map((shift) => (
        <details key={shift.id}>
          <summary>
            {shift.employeeName} · {localTime(shift.startsAt)} ·{" "}
            {humanize(shift.status)}
          </summary>
          <p>
            {shift.roleName} · {localTime(shift.endsAt)} ·{" "}
            {humanize(shift.kind)} · {shift.reason}
          </p>
          {shift.minutes != null && (
            <p>
              {shift.minutes} minutes · {kes(shift.amountMinor ?? 0)}
            </p>
          )}
          {shift.status === "SCHEDULED" && can("hr.overtime.approve") && (
            <ReviewShift
              path={`${path}/overtime/${shift.id}/review`}
              reload={reload}
            />
          )}
          {shift.status === "APPROVED" && can("hr.overtime.approve") && (
            <Write
              title="Reopen approval"
              path={`${path}/overtime/${shift.id}/review`}
              success={reload}
              payload={(data) => ({
                decision: "REOPEN",
                note: field(data, "note"),
              })}
            >
              <label>
                Reason for correction
                <input name="note" required minLength={3} maxLength={500} />
              </label>
            </Write>
          )}
        </details>
      ))}
    </section>
  );
}

function ReviewShift({ path, reload }: { path: string; reload: () => void }) {
  const [decision, setDecision] = useState("APPROVED");
  return (
    <Write
      title="Record overtime decision"
      path={path}
      success={reload}
      payload={(data) => ({
        decision,
        minutes:
          decision === "APPROVED" ? Number(field(data, "minutes")) : undefined,
        note: field(data, "note"),
      })}
    >
      <label>
        Decision
        <select
          value={decision}
          onChange={(event) => setDecision(event.target.value)}
        >
          <option value="APPROVED">Approve actual minutes</option>
          <option value="REJECTED">Reject or cancel schedule</option>
        </select>
      </label>
      {decision === "APPROVED" && (
        <label>
          Payable minutes
          <input type="number" name="minutes" min="1" step="1" required />
        </label>
      )}
      <label>
        Review note
        <input name="note" required minLength={3} maxLength={500} />
      </label>
    </Write>
  );
}
