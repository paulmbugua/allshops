"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "../components/app-shell";
import { usePermissions } from "../components/permission-context";
import { api, selectedOrganization } from "../lib/api";
import { LeaveSettings } from "./leave-settings";
import "./employee-services.css";

const leave = {
  ANNUAL: "Annual leave",
  SICK: "Sick leave",
  MATERNITY: "Maternity leave",
  PATERNITY: "Paternity leave",
  PRE_ADOPTIVE: "Pre-adoptive leave",
  COMPASSIONATE: "Compassionate or bereavement leave",
  STUDY: "Study leave",
  UNPAID: "Unpaid leave",
  TIME_OFF_IN_LIEU: "Time off in lieu",
  OTHER_LEAVE: "Other leave",
};
const services = {
  PAYROLL_QUERY: "Payroll correction or query",
  SALARY_ADVANCE: "Salary advance",
  EXPENSE_CLAIM: "Expense reimbursement",
  OVERTIME: "Overtime approval",
  SHIFT_CHANGE: "Shift change or swap",
  EMPLOYMENT_LETTER: "Employment or reference letter",
  ATTENDANCE_CORRECTION: "Attendance correction",
  WORKPLACE_INJURY: "Workplace injury or incident",
  EXIT_CLEARANCE: "Exit clearance",
  TAX_DOCUMENT: "P9 or tax document",
  PERSONAL_DETAILS: "Update personal details",
  BENEFITS: "Benefits or pension",
  TRAINING: "Training request",
  EQUIPMENT: "Work equipment or access",
  CONFIDENTIAL_HR: "Confidential HR concern",
  OTHER_SERVICE: "Other employee service",
};
const labels: Record<string, string> = { ...leave, ...services };
const statusText: Record<string, string> = {
  SUBMITTED: "Submitted",
  NEEDS_INFO: "Awaiting information",
  APPROVED: "Approved",
  DECLINED: "Declined",
  FULFILLED: "Fulfilled",
  CANCELLATION_REQUESTED: "Cancellation requested",
  CANCELLED: "Cancelled",
  WITHDRAWN: "Withdrawn",
};
const today = () =>
  new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
const isLeave = (kind: string) => Object.hasOwn(leave, kind);
const date = (value: string) =>
  new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium",
    timeZone: "Africa/Nairobi",
  }).format(new Date(value));
const failure = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Unable to complete the request.";
type Branch = { id: string; name: string };
type Row = {
  id: string;
  kind: string;
  subject: string;
  status: string;
  createdAt: string;
  branch: { name: string };
  requester?: string;
};
type Thread = Row & {
  details: string | null;
  startsOn: string | null;
  endsOn: string | null;
  updatedAt: string;
  annualUnits: number;
  sickFullUnits: number;
  sickHalfUnits: number;
  messages: {
    id: string;
    authorRole: string;
    text: string;
    createdAt: string;
  }[];
};
type Mine = {
  branches: Branch[];
  leaveBranches: string[];
  items: Row[];
  balance: {
    startsOn: string;
    endsOn: string;
    annual: number;
    sickFull: number;
    sickHalf: number;
  } | null;
};
type Inbox = { items: Row[]; total: number; page: number };

export default function EmployeeServicesPage() {
  return (
    <AppShell title="Employee services">
      <Workspace />
    </AppShell>
  );
}

function Workspace() {
  const org = selectedOrganization();
  const { can } = usePermissions();
  const [tab, setTab] = useState("mine");
  const path = `/organizations/${org}/employee-requests`;
  const manage = can("hr.requests.manage");
  return (
    <div className="employees-workspace">
      <header className="card employees-header">
        <div>
          <h2>Employee services</h2>
          <p>Book leave, contact HR, and track your requests.</p>
        </div>
        <div className="actions">
          <Link href="/my-payslips">My payslips</Link>
          <Link href="/learning">My training</Link>
          <Link href="/discipline">Disciplinary cases and PIPs</Link>
          <Link href="/my-hr-documents">My HR documents</Link>
        </div>
      </header>
      {manage && (
        <nav className="actions" aria-label="Employee services views">
          {(
            [
              ["mine", "My requests"],
              ["inbox", "HR inbox"],
              ["settings", "Leave settings"],
            ] as const
          ).map(([value, label]) => (
            <button
              type="button"
              className="secondary"
              key={value}
              aria-pressed={tab === value}
              onClick={() => setTab(value)}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
      {org &&
        (tab === "settings" && manage ? (
          <LeaveSettings key={path} path={path} />
        ) : (
          <Requests
            key={`${path}:${tab}`}
            path={path}
            admin={tab === "inbox" && manage}
          />
        ))}
    </div>
  );
}

function useData<T>(url: string, revision = 0) {
  const [state, setState] = useState<{
    url: string;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    const abort = new AbortController();
    void api<T>(url, { signal: abort.signal, cache: "no-store" })
      .then((data) => {
        if (!abort.signal.aborted) setState({ url, data });
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setState({ url, error: failure(cause) });
      });
    return () => abort.abort();
  }, [url, revision]);
  return state?.url === url ? state : undefined;
}

function Requests({ path, admin }: { path: string; admin: boolean }) {
  const base = `${path}/${admin ? "inbox" : "my"}`;
  const [selected, setSelected] = useState("");
  const [revision, revise] = useState(0);
  const [status, setStatus] = useState("OPEN");
  const [page, setPage] = useState(1);
  const state = useData<Mine | Inbox>(
    admin ? `${base}?status=${status}&page=${page}` : base,
    revision,
  );
  const mine = state?.data && "branches" in state.data ? state.data : undefined;
  const inbox = state?.data && "total" in state.data ? state.data : undefined;
  const refresh = () => revise((value) => value + 1);
  return (
    <>
      {mine?.balance && (
        <section
          className="employees-balance"
          aria-label="Current leave balance"
        >
          <div>
            <span>Annual leave</span>
            <strong>{mine.balance.annual} days</strong>
          </div>
          <div>
            <span>Sick leave · full pay</span>
            <strong>{mine.balance.sickFull} days</strong>
          </div>
          <div>
            <span>Sick leave · half pay</span>
            <strong>{mine.balance.sickHalf} days</strong>
          </div>
          <div>
            <span>Cycle ends</span>
            <strong>{date(mine.balance.endsOn)}</strong>
          </div>
        </section>
      )}
      {mine && !mine.balance && (
        <p>
          Ask HR to confirm your current leave allowance. You can still submit a
          request.
        </p>
      )}
      <div className="employees-grid">
        <section className="card">
          <h3>{admin ? "HR inbox" : "My requests"}</h3>
          {admin && (
            <label>
              Show
              <select
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value);
                  setPage(1);
                  setSelected("");
                }}
              >
                <option value="OPEN">Needs attention</option>
                <option value="ALL">All requests</option>
                {Object.entries(statusText).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {state?.error && (
            <p className="error" role="alert">
              {state.error}
            </p>
          )}
          {!state && <p role="status">Loading requests…</p>}
          {state?.data?.items.length === 0 && <p>No requests to show.</p>}
          <div className="employees-list">
            {state?.data?.items.map((row) => (
              <button
                className="secondary"
                type="button"
                key={row.id}
                aria-pressed={selected === row.id}
                onClick={() => setSelected(row.id)}
              >
                <strong>{row.subject}</strong>
                <small>
                  {[
                    row.requester,
                    labels[row.kind],
                    row.branch.name,
                    statusText[row.status],
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </button>
            ))}
          </div>
          {inbox && (page > 1 || inbox.total > 25) && (
            <div className="actions">
              <button
                type="button"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </button>
              <span>Page {page}</span>
              <button
                type="button"
                disabled={25 * page >= inbox.total}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </section>
        {selected ? (
          <RequestDetail
            key={selected}
            url={`${base}/${selected}`}
            admin={admin}
            onChange={refresh}
            onClose={() => setSelected("")}
          />
        ) : (
          mine && (
            <RequestForm
              key={base}
              path={base}
              data={mine}
              onCreated={(id) => {
                refresh();
                setSelected(id);
              }}
            />
          )
        )}
      </div>
    </>
  );
}

function RequestForm({
  path,
  data,
  onCreated,
}: {
  path: string;
  data: Mine;
  onCreated: (id: string) => void;
}) {
  const [kind, setKind] = useState("ANNUAL");
  const [branch, setBranch] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const leaveRequest = isLeave(kind);
  const branches = leaveRequest
    ? data.branches.filter((row) => data.leaveBranches.includes(row.id))
    : data.branches;
  const chosen = branches.some((row) => row.id === branch)
    ? branch
    : (branches[0]?.id ?? "");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !chosen) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const created = await api<{ id: string }>(path, {
        method: "POST",
        body: JSON.stringify({
          branchId: chosen,
          kind,
          subject: fields.get("subject"),
          details: fields.get("details") || undefined,
          ...(leaveRequest && {
            startsOn: fields.get("start"),
            endsOn: fields.get("end"),
          }),
        }),
      });
      onCreated(created.id);
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="card">
      <h3>New request</h3>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <form className="form" onSubmit={submit}>
        <fieldset className="form" disabled={pending}>
          <legend>Request details</legend>
          <label>
            Request type{" "}
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value)}
            >
              <optgroup label="Leave and time off">
                {Object.entries(leave).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Employee services">
                {Object.entries(services).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          {!chosen && (
            <p>
              {leaveRequest
                ? "Ask HR to link your sign-in to your staff profile and assign your branch."
                : "No branch is available for this request."}
            </p>
          )}
          <label>
            Branch{" "}
            <select
              value={chosen}
              onChange={(event) => setBranch(event.target.value)}
              required
            >
              {!branches.length && <option value="">No eligible branch</option>}
              {branches.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Subject{" "}
            <input
              key={kind}
              name="subject"
              defaultValue={labels[kind]}
              required
              minLength={3}
              maxLength={120}
            />
          </label>
          {leaveRequest && (
            <div className="actions">
              <label>
                First day{" "}
                <input
                  name="start"
                  type="date"
                  min={kind === "ANNUAL" ? today() : undefined}
                  required
                />
              </label>
              <label>
                Last day <input name="end" type="date" required />
              </label>
            </div>
          )}
          {["SICK", "PRE_ADOPTIVE"].includes(kind) && (
            <p>
              Arrange supporting documents privately with HR. Use this form to
              provide dates and your availability.
            </p>
          )}
          <label>
            Message to HR (optional){" "}
            <textarea name="details" maxLength={1600} rows={4} />
          </label>
          <button type="submit" disabled={!chosen}>
            Submit request
          </button>
        </fieldset>
      </form>
    </section>
  );
}

function RequestDetail({
  url,
  admin,
  onChange,
  onClose,
}: {
  url: string;
  admin: boolean;
  onChange: () => void;
  onClose: () => void;
}) {
  const [revision, revise] = useState(0);
  const state = useData<Thread>(url, revision);
  const row = state?.data;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState("");
  const open = row && ["SUBMITTED", "NEEDS_INFO"].includes(row.status);
  const cancelPending = row?.status === "CANCELLATION_REQUESTED";
  const cancelEligible =
    row?.status === "APPROVED" && row.startsOn && row.startsOn > today();
  const opts = cancelPending
    ? [
        ["CANCELLED", "Approve cancellation"],
        ["APPROVED", "Keep leave booked"],
      ]
    : [
        ["NEEDS_INFO", "Request more information"],
        ["DECLINED", "Decline request"],
        isLeave(row?.kind ?? "")
          ? ["APPROVED", "Approve and book leave"]
          : ["FULFILLED", "Mark as fulfilled"],
      ];
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute(
      "value",
    );
    if (!row || busy) return;
    if (action === "WITHDRAW" && !window.confirm("Withdraw this request?"))
      return;
    setBusy(true);
    setError("");
    try {
      await api(`${url}/${admin ? "decide" : "respond"}`, {
        method: "POST",
        body: JSON.stringify(
          admin
            ? {
                decision,
                note: fields.get("message"),
                expectedUpdatedAt: row.updatedAt,
                evidenceReviewed: fields.has("evidenceReviewed"),
              }
            : {
                action: action ?? "REPLY",
                text: fields.get("message") || undefined,
              },
        ),
      });
      form.reset();
      setDecision("");
      revise((value) => value + 1);
      onChange();
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card">
      <button type="button" className="secondary" onClick={onClose}>
        {admin ? "Back to inbox" : "New request"}
      </button>
      {(error || state?.error) && (
        <p className="error" role="alert">
          {error || state?.error}
        </p>
      )}
      {!state && <p role="status">Loading request…</p>}
      {row && (
        <>
          <h3>{row.subject}</h3>
          <p>
            {labels[row.kind]} · {row.branch.name} · {statusText[row.status]}
          </p>
          {row.startsOn && row.endsOn && (
            <p>
              {date(row.startsOn)} to {date(row.endsOn)}
            </p>
          )}
          {row.annualUnits > 0 && (
            <p>Annual leave booked · {row.annualUnits / 4} days</p>
          )}
          {(row.sickFullUnits > 0 || row.sickHalfUnits > 0) && (
            <p>
              Sick leave · {row.sickFullUnits / 4} days full pay ·{" "}
              {row.sickHalfUnits / 4} days half pay
            </p>
          )}
          {row.details && <p className="employee-message">{row.details}</p>}
          {row.messages.map((item) => (
            <article className="employee-message" key={item.id}>
              <strong>{item.authorRole === "HR" ? "HR" : "Employee"}</strong> ·{" "}
              <small>{date(item.createdAt)}</small>
              <p>{item.text}</p>
            </article>
          ))}
          {(open || (admin ? cancelPending : cancelEligible)) && (
            <form className="form" onSubmit={send}>
              {admin && (
                <label>
                  Decision{" "}
                  <select
                    value={decision}
                    required
                    onChange={(event) => setDecision(event.target.value)}
                  >
                    <option value="">Choose action</option>
                    {opts.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {admin &&
                open &&
                decision === "APPROVED" &&
                ["SICK", "PRE_ADOPTIVE"].includes(row.kind) && (
                  <label className="employee-checkbox">
                    <input type="checkbox" name="evidenceReviewed" required /> I
                    reviewed the supporting document and eligibility
                  </label>
                )}
              <label>
                {admin
                  ? "Note to employee"
                  : cancelEligible
                    ? "Why are you cancelling?"
                    : "Message to HR"}
                <textarea
                  name="message"
                  minLength={2}
                  maxLength={1600}
                  required
                />
              </label>
              <div className="actions">
                <button
                  type="submit"
                  value={
                    cancelEligible && !admin ? "REQUEST_CANCELLATION" : "REPLY"
                  }
                  disabled={busy}
                >
                  {admin
                    ? "Save decision"
                    : cancelEligible
                      ? "Request cancellation"
                      : "Send message"}
                </button>
                {!admin && open && (
                  <button
                    type="submit"
                    formNoValidate
                    value="WITHDRAW"
                    className="secondary"
                    disabled={busy}
                  >
                    Withdraw
                  </button>
                )}
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
