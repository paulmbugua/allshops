"use client";
import { useState } from "react";
import { AppShell } from "../components/app-shell";
import { PdfActions } from "../components/pdf-actions";
import { selectedOrganization } from "../lib/api";
import {
  Choices,
  field,
  humanize,
  localTime,
  useRecord,
  Write,
  type Option,
} from "../workforce/forms";
import "../workforce/workforce.css";

type Options = {
  branches: Option[];
  staff: { id: string; displayName: string; jobTitle: string | null }[];
  custodians: { userId: string; user: { name: string } }[];
  employment: string[];
  company: string[];
};
type Row = {
  id: string;
  title: string;
  category: string;
  status: string;
  employeeName: string | null;
  branchId: string;
};
type Detail = Row & {
  summary: string;
  updatedAt: string;
  outcome: string | null;
  effectiveOn: string | null;
  events: { id: string; action: string; details: string; createdAt: string }[];
};
const basic = ["NOTE", "EVIDENCE", "ESCALATE", "CLOSE"];
const exitActions = [
  "HEARING",
  "NOTICE",
  "REDUNDANCY_NOTICE",
  "FINAL_DUES",
  "HANDOVER",
];
const stepFiles: Record<string, string> = {
  HEARING: "hearing",
  NOTICE: "notice",
  FINAL_DUES: "dues",
  HANDOVER: "handover",
  REDUNDANCY_NOTICE: "redundancy",
};

export default function HrCases() {
  return (
    <AppShell title="HR cases and separations">
      <Desk />
    </AppShell>
  );
}

function Desk() {
  const organization = selectedOrganization();
  const root = organization ? `/organizations/${organization}/hr-cases` : "";
  const [revision, advance] = useState(0);
  const [branch, setBranch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [id, setId] = useState("");
  const [creating, setCreating] = useState(false);
  const options = useRecord<Options>(root && `${root}/options`);
  const listQuery = new URLSearchParams({
    page: String(page),
    ...(branch && { branch }),
    ...(status && { status }),
  });
  const list = useRecord<{ items: Row[]; total: number }>(
    root && `${root}?${listQuery}`,
    revision,
  );
  const reload = () => advance((value) => value + 1);
  return (
    <div className="workforce">
      <header className="card workforce-header">
        <div>
          <h2>HR cases and separations</h2>
          <p>
            Handle employee exits, grievances and company incidents with a
            confidential case history.
          </p>
        </div>
        <button type="button" onClick={() => setCreating(!creating)}>
          {creating ? "Hide case form" : "Open a case"}
        </button>
      </header>
      {options?.error && (
        <p role="alert" className="error">
          {options.error}
        </p>
      )}
      {creating && options?.data && (
        <NewCase
          root={root}
          options={options.data}
          done={(id) => {
            setCreating(false);
            setId(id);
            setStatus("");
            setPage(1);
            reload();
          }}
        />
      )}
      <section className="card form">
        <h3>Case register</h3>
        <div className="form-grid">
          <label>
            Branch
            <select
              value={branch}
              onChange={(event) => {
                setBranch(event.target.value);
                setPage(1);
              }}
            >
              <option value="">All accessible branches</option>
              {options?.data?.branches.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}
            >
              <option value="">All statuses</option>
              <option value="OPEN">Open</option>
              <option value="ESCALATED">Escalated</option>
              <option value="CLOSED">Closed</option>
            </select>
          </label>
        </div>
        {list?.error && (
          <p role="alert" className="error">
            {list.error}
          </p>
        )}
        {list?.data?.items.length === 0 && <p>No cases match these filters.</p>}
        <div className="actions">
          {list?.data?.items.map((row) => (
            <button
              type="button"
              className="secondary"
              key={row.id}
              aria-pressed={id === row.id}
              onClick={() => setId(row.id)}
            >
              {row.title} · {humanize(row.status)}
            </button>
          ))}
        </div>
        {list?.data && (
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            <span>
              Page {page} · {list.data.total} cases
            </span>
            <button
              type="button"
              className="secondary"
              disabled={page * 40 >= list.data.total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </div>
        )}
      </section>
      {id && options?.data && (
        <CaseDetails
          key={id}
          root={root}
          id={id}
          employment={options.data.employment}
          revision={revision}
          reload={reload}
        />
      )}
    </div>
  );
}

function NewCase({
  root,
  options,
  done,
}: {
  root: string;
  options: Options;
  done: (id: string) => void;
}) {
  const [category, setCategory] = useState("EMPLOYEE_GRIEVANCE");
  const [branch, setBranch] = useState(options.branches[0]?.id ?? "");
  const [staff, setStaff] = useState("");
  const available = useRecord<Options>(
    branch ? `${root}/options?branch=${branch}` : "",
  );
  const separation = options.employment.includes(category);
  const profile = available?.data?.staff.find((row) => row.id === staff);
  return (
    <section className="card">
      <Write
        title="Open confidential case"
        path={root}
        success={(result) => done((result as Row).id)}
        payload={(data) => ({
          branchId: branch,
          staffId: staff || undefined,
          category,
          title: field(data, "title"),
          summary: field(data, "summary"),
          ...(separation && {
            employmentStart: field(data, "employmentStart"),
            effectiveOn: field(data, "effectiveOn"),
            employmentRole: field(data, "employmentRole"),
            workplace: field(data, "workplace"),
          }),
        })}
      >
        <div className="form-grid">
          <Choices
            name="branchId"
            label="Branch"
            options={options.branches}
            value={branch}
            onChange={(branch) => {
              setBranch(branch);
              setStaff("");
            }}
          />
          <label>
            Case category
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              <optgroup label="Company and employee cases">
                {options.company.map((value) => (
                  <option key={value} value={value}>
                    {humanize(value)}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Separations">
                {options.employment.map((value) => (
                  <option key={value} value={value}>
                    {humanize(value)}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          <Choices
            name="staffId"
            label={separation ? "Employee" : "Employee (optional)"}
            optional={!separation}
            options={(available?.data?.staff ?? []).map(
              ({ id, displayName }) => ({ id, name: displayName }),
            )}
            value={staff}
            onChange={setStaff}
          />
          <label>
            Subject
            <input name="title" required minLength={3} maxLength={120} />
          </label>
          {separation && (
            <>
              <label>
                Employment start
                <input name="employmentStart" type="date" required />
              </label>
              <label>
                Effective date
                <input name="effectiveOn" type="date" required />
              </label>
              <label>
                Nature of employment
                <input
                  key={staff}
                  name="employmentRole"
                  required
                  minLength={2}
                  maxLength={120}
                  defaultValue={profile?.jobTitle ?? ""}
                />
              </label>
              <label>
                Usual workplace and address
                <input
                  name="workplace"
                  required
                  minLength={2}
                  maxLength={180}
                />
              </label>
            </>
          )}
        </div>
        <label>
          Case summary
          <textarea
            name="summary"
            required
            minLength={3}
            maxLength={4000}
            rows={4}
          />
        </label>
        {available?.error && (
          <p role="alert" className="error">
            {available.error}
          </p>
        )}
      </Write>
    </section>
  );
}

function CaseDetails({
  root,
  id,
  employment,
  revision,
  reload,
}: {
  root: string;
  id: string;
  employment: string[];
  revision: number;
  reload: () => void;
}) {
  const path = `${root}/desk/${id}`;
  const result = useRecord<Detail>(path, revision);
  const row = result?.data;
  const custodians = useRecord<Options>(
    row ? `${root}/options?branch=${row.branchId}` : "",
  );
  const [action, setAction] = useState("NOTE");
  if (!row)
    return (
      <section className="card" role={result?.error ? "alert" : "status"}>
        {result?.error ?? "Loading case…"}
      </section>
    );
  const separation = employment.includes(row.category);
  return (
    <section className="card form">
      <header>
        <h3>{row.title}</h3>
        <p>
          {humanize(row.category)} · {humanize(row.status)}
          {row.employeeName && ` · ${row.employeeName}`}
        </p>
        {row.effectiveOn && <p>Effective separation date {row.effectiveOn}</p>}
      </header>
      <p className="workforce-list">{row.summary}</p>
      <div className="actions">
        <div>
          <strong>Confidential case record</strong>
          <PdfActions path={`${path}/case.pdf`} filename="confidential-case" />
        </div>
        {row.status === "CLOSED" && (
          <div>
            <strong>Written outcome</strong>
            <PdfActions path={`${path}/outcome.pdf`} filename="case-outcome" />
          </div>
        )}
        {row.status === "CLOSED" && separation && (
          <div>
            <strong>Certificate of service</strong>
            <PdfActions
              path={`${path}/certificate.pdf`}
              filename="certificate-of-service"
            />
          </div>
        )}
        {[...new Set(row.events.map((event) => event.action))]
          .filter((action) => stepFiles[action])
          .map((action) => (
            <div key={action}>
              <strong>{humanize(action)} record</strong>
              <PdfActions
                path={`${path}/${stepFiles[action]}.pdf`}
                filename={`${stepFiles[action]}-record`}
              />
            </div>
          ))}
      </div>
      <ol className="workforce-list">
        {row.events.map((event) => (
          <li key={event.id}>
            <strong>{humanize(event.action)}</strong> ·{" "}
            {localTime(event.createdAt)}
            <p>{event.details}</p>
          </li>
        ))}
      </ol>
      {row.status !== "CLOSED" && (
        <Write
          title="Record case action"
          path={`${path}/actions`}
          success={reload}
          payload={(data) => ({
            action,
            version: row.updatedAt,
            details: field(data, "details"),
            custodianId: field(data, "custodianId") || undefined,
          })}
        >
          <label>
            Action
            <select
              value={action}
              onChange={(event) => setAction(event.target.value)}
            >
              {[...basic, ...(separation ? exitActions : [])].map((value) => (
                <option key={value} value={value}>
                  {humanize(value)}
                </option>
              ))}
            </select>
          </label>
          {action === "ESCALATE" && (
            <Choices
              name="custodianId"
              label="HR custodian"
              options={(custodians?.data?.custodians ?? []).map((row) => ({
                id: row.userId,
                name: row.user.name,
              }))}
            />
          )}
          {action === "HEARING" && (
            <p>
              Enter the hearing reference, employee representations and any
              accompanying representative.
            </p>
          )}
          {action === "FINAL_DUES" && (
            <p>
              Record the payroll review reference for final pay, leave, notice
              pay and applicable severance.
            </p>
          )}
          {action === "REDUNDANCY_NOTICE" && (
            <p>
              Record the statutory notice recipients, delivery dates and
              reference.
            </p>
          )}
          <label>
            {action === "CLOSE"
              ? "Written outcome"
              : "Details or evidence reference"}
            <textarea
              name="details"
              minLength={3}
              maxLength={4000}
              required
              rows={4}
            />
          </label>
        </Write>
      )}
    </section>
  );
}
