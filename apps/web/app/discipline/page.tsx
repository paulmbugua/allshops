"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "../components/app-shell";
import { usePermissions } from "../components/permission-context";
import { api, apiPdf, selectedOrganization } from "../lib/api";
import "../employee-services/employee-services.css";
import "./surface.css";

const types: Record<string, string> = {
  SHOW_CAUSE: "Notice to show cause",
  WARNING: "Written warning",
  PIP: "Performance improvement plan",
  HEARING: "Hearing invitation",
  HEARING_RECORD: "Hearing record",
  REVIEW: "PIP review",
  OUTCOME: "Case outcome",
  ESCALATE: "HR handover",
  PRIVATE_NOTE: "Private HR note",
  RESPONSE: "Employee response",
  ACKNOWLEDGED: "Receipt acknowledged",
  APPEAL: "Employee appeal",
};
const statuses: Record<string, string> = {
  OPEN: "Open",
  ESCALATED: "With HR",
  APPEALED: "Under appeal",
  CLOSED: "Closed",
};
const notices = [
  "SHOW_CAUSE",
  "WARNING",
  "PIP",
  "HEARING",
  "REVIEW",
  "OUTCOME",
];
const formatDate = (date: string) =>
  new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Nairobi",
  }).format(new Date(date));
const message = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "The request could not be completed.";
type Person = {
  userId: string;
  employeeNumber?: string;
  user: { name: string };
};
type Options = {
  branches: { id: string; name: string }[];
  employees: Person[];
  custodians: Person[];
};
type Row = {
  id: string;
  kind: string;
  title: string;
  status: string;
  version: number;
  responseBy: string;
  employeeId: string;
  employeeName: string;
  employeeNumber: string;
  branchId: string;
  branch?: { name: string };
};
type Entry = {
  id: string;
  kind: string;
  text: string;
  shared: boolean;
  fileName: string | null;
  createdAt: string;
  emailStatus?: string | null;
};
type Detail = Row & { entries: Entry[] };

function useLoad<T>(path: string, revision = 0) {
  const [state, setState] = useState<{
    path: string;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    void api<T>(path, { cache: "no-store", signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setState({ path, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setState({ path, error: message(error) });
      });
    return () => controller.abort();
  }, [path, revision]);
  return state?.path === path ? state : undefined;
}

export default function Discipline() {
  return (
    <AppShell title="Disciplinary cases">
      <Workspace />
    </AppShell>
  );
}

function Workspace() {
  const { can } = usePermissions();
  const [desk, setDesk] = useState(false);
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState("");
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("case");
    if (id && /^[\da-f-]{36}$/i.test(id)) setSelected(id);
  }, []);
  const org = selectedOrganization();
  const manage = can("hr.discipline.manage");
  const mayIssue = manage || can("hr.discipline.issue");
  const path = org ? `/organizations/${org}/discipline` : "";
  const view = desk && mayIssue ? "desk" : "my";
  const root = path && `${path}/${view}`;
  const rows = useLoad<Row[]>(
    root && `${root}${view === "desk" && status ? `?status=${status}` : ""}`,
    revision,
  );
  const reload = () => setRevision((count) => count + 1);
  return (
    <div className="employees-workspace discipline">
      <header className="card employees-header">
        <div>
          <h2>Disciplinary cases and PIPs</h2>
          <p>Private notices, responses, hearings and decisions.</p>
        </div>
        <Link href="/employee-services">Employee services</Link>
      </header>
      {mayIssue && (
        <div className="actions">
          <button
            className="secondary"
            aria-pressed={!desk}
            onClick={() => {
              setDesk(false);
              setSelected("");
              setCreating(false);
            }}
          >
            My cases
          </button>
          <button
            className="secondary"
            aria-pressed={desk}
            onClick={() => {
              setDesk(true);
              setSelected("");
            }}
          >
            Case desk
          </button>
        </div>
      )}
      {view === "desk" && (
        <div className="actions">
          <button onClick={() => setCreating((value) => !value)}>
            {creating ? "Close form" : "Issue notice or PIP"}
          </button>
          <label>
            Case status{" "}
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">All cases</option>
              {Object.entries(statuses).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {creating && view === "desk" && root && (
        <IssueForm
          root={root}
          onCreated={(id) => {
            setCreating(false);
            setStatus("");
            setSelected(id);
            reload();
          }}
        />
      )}
      <div className="discipline-grid">
        <section className="card">
          <h3>{view === "desk" ? "Case register" : "My cases"}</h3>
          {root && !rows && <p role="status">Loading cases…</p>}
          {rows?.error && (
            <p className="error" role="alert">
              {rows.error}
            </p>
          )}
          {rows?.data?.length === 0 && <p>No cases to display.</p>}
          {rows?.data?.map((row) => (
            <button
              className="secondary discipline-row"
              key={row.id}
              aria-pressed={selected === row.id}
              onClick={() => setSelected(row.id)}
            >
              <strong>{row.title}</strong>
              <span>
                {types[row.kind]} · {statuses[row.status]}
              </span>
              {view === "desk" && (
                <span>
                  {row.employeeName} · {row.branch?.name}
                </span>
              )}
            </button>
          ))}
        </section>
        {selected && root ? (
          <CaseDetail
            key={`${view}:${selected}`}
            path={`${root}/${selected}`}
            root={root}
            desk={view === "desk"}
            manage={manage}
            revision={revision}
            reload={reload}
          />
        ) : (
          <section className="card">
            <p>Select a case to view its notices and history.</p>
          </section>
        )}
      </div>
    </div>
  );
}

function IssueForm({
  root,
  onCreated,
}: {
  root: string;
  onCreated: (id: string) => void;
}) {
  const [branch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("SHOW_CAUSE");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const options = useLoad<Options>(
    `${root}/options?${new URLSearchParams({ ...(branch && { branchId: branch }), ...(search && { search }) })}`,
  );
  const [branches, setBranches] = useState<Options["branches"]>([]);
  useEffect(() => {
    if (options?.data) setBranches(options.data.branches);
  }, [options]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const result = await api<Row>(root, {
        method: "POST",
        body: JSON.stringify({
          branchId: branch,
          kind,
          employeeId: fields.get("employeeId"),
          title: fields.get("title"),
          text: fields.get("text"),
          responseBy: nairobi(fields.get("responseBy")),
          ...(kind === "PIP" && {
            goals: fields.get("goals"),
            support: fields.get("support"),
            reviewAt: nairobi(fields.get("reviewAt")),
          }),
        }),
      });
      onCreated(result.id);
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card">
      <h3>Issue notice or PIP</h3>
      <p>
        Issuing shares the notice immediately in the employee’s private
        workspace. You can send an email from the case.
      </p>
      <form className="form" onSubmit={submit}>
        <fieldset className="form" disabled={busy}>
          <legend>Employee and notice</legend>
          <div className="discipline-fields">
            <label>
              Branch
              <select
                required
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
              >
                <option value="">Choose branch</option>
                {branches.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Find employee
              <input
                type="search"
                placeholder="Name or staff ID"
                value={search}
                disabled={!branch}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label>
              Employee
              <select
                key={`${branch}:${search}`}
                name="employeeId"
                required
                disabled={!branch || !options?.data}
              >
                <option value="">Choose employee</option>
                {options?.data?.employees.map((person) => (
                  <option value={person.userId} key={person.userId}>
                    {person.user.name} · {person.employeeNumber}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Notice type
              <select
                value={kind}
                onChange={(event) => setKind(event.target.value)}
              >
                {["SHOW_CAUSE", "WARNING", "PIP"].map((value) => (
                  <option key={value} value={value}>
                    {types[value]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Subject
              <input name="title" required maxLength={120} />
            </label>
            <label>
              Response deadline (Nairobi)
              <input type="datetime-local" name="responseBy" required />
            </label>
          </div>
          <label>
            {kind === "PIP"
              ? "Performance concerns and expectations"
              : "Facts, reason, and employee instructions"}
            <textarea name="text" required rows={5} maxLength={6000} />
          </label>
          {kind === "PIP" && (
            <>
              <label>
                Measurable improvement goals
                <textarea name="goals" rows={3} required maxLength={6000} />
              </label>
              <label>
                Support the employer will provide
                <textarea name="support" rows={3} required maxLength={6000} />
              </label>
              <label>
                Review date and time (Nairobi)
                <input type="datetime-local" name="reviewAt" required />
              </label>
            </>
          )}
          {(error || options?.error) && (
            <p role="alert" className="error">
              {error || options?.error}
            </p>
          )}
          <button disabled={!branch || !options?.data?.employees.length}>
            Issue {kind === "PIP" ? "performance plan" : "notice"}
          </button>
        </fieldset>
      </form>
    </section>
  );
}

function nairobi(value: FormDataEntryValue | null) {
  return new Date(`${value}:00+03:00`).toISOString();
}

function CaseDetail({
  path,
  root,
  desk,
  manage,
  revision,
  reload,
}: {
  path: string;
  root: string;
  desk: boolean;
  manage: boolean;
  revision: number;
  reload: () => void;
}) {
  const result = useLoad<Detail>(path, revision);
  const row = result?.data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState(desk ? "HEARING" : "RESPONSE");
  const options = useLoad<Options>(
    desk && row ? `${root}/options?branchId=${row.branchId}` : "",
  );
  if (!row)
    return (
      <section className="card">
        {result?.error ? (
          <p role="alert" className="error">
            {result.error}
          </p>
        ) : (
          <p role="status">Loading case…</p>
        )}
      </section>
    );
  const record = row;
  const choices = [
    "HEARING",
    ...(row.kind === "PIP" ? ["REVIEW"] : []),
    "ESCALATE",
    ...(manage ? ["HEARING_RECORD", "PRIVATE_NOTE", "OUTCOME"] : []),
  ];
  async function perform(work: () => Promise<void>, success: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
      setNotice(success);
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
      reload();
    }
  }
  function response(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void perform(async () => {
      if (desk) {
        await api(`${path}/action`, {
          method: "POST",
          body: JSON.stringify({
            action,
            version: record.version,
            text: fields.get("text"),
            custodianId: fields.get("custodianId") || undefined,
            outcome: fields.get("outcome") || undefined,
            meetingAt:
              action === "HEARING"
                ? nairobi(fields.get("meetingAt"))
                : undefined,
          }),
        });
      } else {
        fields.set(
          "action",
          record.status === "CLOSED" ? "APPEAL" : "RESPONSE",
        );
        if (!String(fields.get("text") ?? "").trim()) fields.delete("text");
        const file = fields.get("file");
        if (!(file instanceof File) || !file.size) fields.delete("file");
        await api(`${path}/respond`, { method: "POST", body: fields });
      }
      form.reset();
    }, "Saved to the case history.");
  }
  async function download(entry: Entry, attachment: boolean) {
    try {
      setError("");
      const file = await apiPdf(
        `${path}/entries/${entry.id}/${attachment ? "attachment" : "notice"}.pdf`,
      );
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment
        ? "employee-response.pdf"
        : `${entry.kind.toLowerCase()}-${record.id.slice(0, 8)}.pdf`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      setError(message(error));
    }
  }
  const alreadyAppealed = row.entries.some((entry) => entry.kind === "APPEAL");
  return (
    <section className="card discipline-detail">
      <header>
        <span className="discipline-status">{statuses[row.status]}</span>
        <h3>{row.title}</h3>
        <p>
          {row.employeeName} · {row.employeeNumber} · {types[row.kind]}
        </p>
        <p>Respond by {formatDate(row.responseBy)} (Nairobi)</p>
      </header>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <ol className="discipline-history">
        {row.entries.map((entry) => (
          <li key={entry.id}>
            <strong>{types[entry.kind] ?? entry.kind}</strong>{" "}
            <small>
              {formatDate(entry.createdAt)}
              {!entry.shared && " · HR only"}
            </small>
            <p>{entry.text}</p>
            <div className="actions">
              {notices.includes(entry.kind) && (
                <button
                  className="secondary"
                  onClick={() => void download(entry, false)}
                >
                  Download printable notice
                </button>
              )}
              {entry.fileName && (
                <button
                  className="secondary"
                  onClick={() => void download(entry, true)}
                >
                  Download employee PDF
                </button>
              )}
              {desk && notices.includes(entry.kind) && (
                <button
                  className="secondary"
                  disabled={
                    busy ||
                    entry.emailStatus === "SENT" ||
                    entry.emailStatus === "SENDING"
                  }
                  onClick={() =>
                    void perform(async () => {
                      await api(`${path}/entries/${entry.id}/email`, {
                        method: "POST",
                      });
                    }, "The mail provider accepted the notification.")
                  }
                >
                  {{
                    SENT: "Email sent",
                    SENDING: "Email sending",
                    FAILED: "Retry email",
                  }[entry.emailStatus ?? ""] ?? "Email private link"}
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>
      {!desk &&
        row.status !== "CLOSED" &&
        !row.entries.some((entry) => entry.kind === "ACKNOWLEDGED") && (
          <button
            disabled={busy}
            className="secondary"
            onClick={() =>
              void perform(async () => {
                await api(`${path}/respond`, {
                  method: "POST",
                  body: JSON.stringify({ action: "ACKNOWLEDGED" }),
                });
              }, "Receipt acknowledged.")
            }
          >
            Acknowledge receipt
          </button>
        )}
      {((desk && row.status !== "CLOSED") ||
        (!desk && (row.status !== "CLOSED" || !alreadyAppealed))) && (
        <form className="form" onSubmit={response}>
          <fieldset className="form" disabled={busy}>
            <legend>
              {desk
                ? "Add case action"
                : row.status === "CLOSED"
                  ? "Appeal the outcome"
                  : "Submit your response"}
            </legend>
            {desk && (
              <label>
                Action
                <select
                  value={action}
                  onChange={(event) => setAction(event.target.value)}
                >
                  {choices.map((value) => (
                    <option value={value} key={value}>
                      {value === "ESCALATE"
                        ? "Escalate or reassign to HR"
                        : types[value]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {desk && action === "ESCALATE" && (
              <label>
                HR custodian
                <select name="custodianId" required>
                  <option value="">Choose custodian</option>
                  {options?.data?.custodians
                    .filter((person) => person.userId !== row.employeeId)
                    .map((person) => (
                      <option key={person.userId} value={person.userId}>
                        {person.user.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {desk && action === "HEARING" && (
              <label>
                Hearing time (Nairobi)
                <input type="datetime-local" name="meetingAt" required />
              </label>
            )}
            {desk && action === "OUTCOME" && (
              <label>
                Outcome
                <select name="outcome" required>
                  <option value="">Choose outcome</option>
                  <option value="NO_ACTION">No action</option>
                  <option value="RESOLVED">Resolved</option>
                  <option value="WARNING">Written warning</option>
                  {row.kind === "PIP" && (
                    <option value="PIP_COMPLETE">PIP complete</option>
                  )}
                  <option value="REFER_FOR_HR_DECISION">
                    Refer for separate HR decision
                  </option>
                </select>
              </label>
            )}
            <label>
              {desk && action === "HEARING_RECORD"
                ? "Record the hearing, representation and employee’s response"
                : "Details"}
              <textarea name="text" rows={5} maxLength={6000} required={desk} />
            </label>
            {!desk && (
              <label>
                Signed response or evidence (PDF, up to 3 MB)
                <input type="file" name="file" accept=".pdf,application/pdf" />
              </label>
            )}
            <button>
              {busy
                ? "Saving…"
                : desk
                  ? "Record action"
                  : row.status === "CLOSED"
                    ? "Submit appeal"
                    : "Submit response"}
            </button>
          </fieldset>
        </form>
      )}
    </section>
  );
}
