"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";

type Branch = { id: string; name: string };
type Staff = { id: string; displayName: string; employeeNumber: string | null };
type Calendar = { weekdays: number[]; holidays: string[]; updatedAt: string };
type Cycle = {
  id: string;
  startsOn: string;
  endsOn: string;
  annualUnits: number;
  sickFullUnits: number;
  sickHalfUnits: number;
  updatedAt: string;
  requests: {
    annualUnits: number;
    sickFullUnits: number;
    sickHalfUnits: number;
  }[];
};
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Unable to save leave settings.";
const allowances = [
  ["annualUnits", "Annual leave"],
  ["sickFullUnits", "Sick leave at full pay"],
  ["sickHalfUnits", "Sick leave at half pay"],
] as const;
const weekdays = [
  [1, "Monday"],
  [2, "Tuesday"],
  [3, "Wednesday"],
  [4, "Thursday"],
  [5, "Friday"],
  [6, "Saturday"],
  [0, "Sunday"],
] as const;

export function LeaveSettings({ path }: { path: string }) {
  const [list, setList] = useState<Branch[]>();
  const [branch, setBranch] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void api<Branch[]>(`${path}/settings/branches`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then((rows) => {
        if (abort.signal.aborted) return;
        setList(rows);
        setBranch(rows[0]?.id ?? "");
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(errorText(cause));
      });
    return () => abort.abort();
  }, [path]);
  return (
    <section className="card">
      <h3>Leave settings</h3>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {list && (
        <label>
          Branch{" "}
          <select
            value={branch}
            onChange={(event) => setBranch(event.target.value)}
          >
            {!list.length && <option value="">No branches</option>}
            {list.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {branch && (
        <BranchSettings key={branch} path={`${path}/settings/${branch}`} />
      )}
    </section>
  );
}

function BranchSettings({ path }: { path: string }) {
  const [search, setSearch] = useState("");
  const [staff, setStaff] = useState("");
  const [data, setData] = useState<{
    calendar: Calendar | null;
    staff: Staff[];
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      void api<{ calendar: Calendar | null; staff: Staff[] }>(
        `${path}?${new URLSearchParams({ search })}`,
        { signal: abort.signal, cache: "no-store" },
      )
        .then((rows) => {
          if (!abort.signal.aborted) setData(rows);
        })
        .catch((cause) => {
          if (!abort.signal.aborted) setError(errorText(cause));
        });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [path, search]);
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {data && (
        <div className="employees-grid">
          <form
            key={data.calendar?.updatedAt ?? "new"}
            className="form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy) return;
              const fields = new FormData(event.currentTarget);
              setBusy(true);
              setError("");
              setNotice("");
              try {
                const updated = await api<Calendar>(`${path}/calendar`, {
                  method: "PATCH",
                  body: JSON.stringify({
                    weekdays: fields.getAll("weekday").map(Number),
                    holidays: String(fields.get("holidays") ?? "")
                      .split(/[,\s]+/)
                      .map((value) => value.trim())
                      .filter(Boolean),
                  }),
                });
                setData(
                  (current) => current && { ...current, calendar: updated },
                );
                setNotice("Branch calendar saved.");
              } catch (cause) {
                setError(errorText(cause));
              } finally {
                setBusy(false);
              }
            }}
          >
            <fieldset className="form" disabled={busy}>
              <legend>Working days and public holidays</legend>
              {weekdays.map(([value, label]) => (
                <label className="employee-checkbox" key={value}>
                  <input
                    type="checkbox"
                    name="weekday"
                    value={value}
                    defaultChecked={(
                      data.calendar?.weekdays ?? [1, 2, 3, 4, 5]
                    ).includes(value)}
                  />
                  {label}
                </label>
              ))}
              <label>
                Holidays and branch closures (YYYY-MM-DD, one per line)
                <textarea
                  name="holidays"
                  rows={6}
                  defaultValue={data.calendar?.holidays.join("\n") ?? ""}
                />
              </label>
              <button type="submit">Save calendar</button>
            </fieldset>
          </form>
          <div className="form">
            <h4>Employee leave cycles</h4>
            <label>
              Find staff{" "}
              <input
                type="search"
                value={search}
                maxLength={100}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setStaff("");
                }}
              />
            </label>
            <label>
              Employee{" "}
              <select
                value={staff}
                onChange={(event) => setStaff(event.target.value)}
              >
                <option value="">Choose employee</option>
                {data.staff.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.displayName}
                    {row.employeeNumber ? ` · ${row.employeeNumber}` : ""}
                  </option>
                ))}
              </select>
            </label>
            {staff && (
              <CycleSettings key={staff} path={`${path}/allowances/${staff}`} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

function CycleSettings({ path }: { path: string }) {
  const [rows, setRows] = useState<Cycle[]>();
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const active = rows?.find((row) => row.id === selected);
  useEffect(() => {
    const abort = new AbortController();
    void api<Cycle[]>(path, { signal: abort.signal, cache: "no-store" })
      .then((result) => {
        if (!abort.signal.aborted) setRows(result);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(errorText(cause));
      });
    return () => abort.abort();
  }, [path, revision]);
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {rows && (
        <>
          <label>
            Cycle{" "}
            <select
              value={selected}
              disabled={busy}
              onChange={(event) => {
                setSelected(event.target.value);
                setNotice("");
                setError("");
              }}
            >
              <option value="">New leave cycle</option>
              {rows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.startsOn} to {row.endsOn}
                </option>
              ))}
            </select>
          </label>
          <form
            key={active?.updatedAt ?? "new"}
            className="form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy) return;
              const fields = new FormData(event.currentTarget);
              setError("");
              setNotice("");
              setBusy(true);
              try {
                const saved = await api<Cycle>(path, {
                  method: "PATCH",
                  body: JSON.stringify({
                    startsOn: active?.startsOn ?? fields.get("startsOn"),
                    endsOn: fields.get("endsOn"),
                    ...Object.fromEntries(
                      allowances.map(([key]) => [
                        key,
                        Math.round(Number(fields.get(key)) * 4),
                      ]),
                    ),
                    expectedUpdatedAt: active?.updatedAt ?? null,
                  }),
                });
                setSelected(saved.id);
                refresh((value) => value + 1);
                setNotice("Leave cycle saved.");
              } catch (cause) {
                setError(errorText(cause));
              } finally {
                setBusy(false);
              }
            }}
          >
            <fieldset className="form" disabled={busy}>
              <legend>Days credited to this employee</legend>
              <label>
                Cycle starts{" "}
                <input
                  name="startsOn"
                  type="date"
                  defaultValue={active?.startsOn}
                  readOnly={!!active}
                  required
                />
              </label>
              <label>
                Cycle ends{" "}
                <input
                  name="endsOn"
                  type="date"
                  defaultValue={active?.endsOn}
                  required
                />
              </label>
              {allowances.map(([key, label]) => (
                <label key={key}>
                  {label} (days)
                  <input
                    type="number"
                    name={key}
                    min={0}
                    max={366}
                    step={0.25}
                    required
                    defaultValue={
                      active ? active[key] / 4 : key === "annualUnits" ? 21 : 7
                    }
                  />
                  {active && (
                    <small>
                      Approved use{" "}
                      {active.requests.reduce((sum, row) => sum + row[key], 0) /
                        4}{" "}
                      days
                    </small>
                  )}
                </label>
              ))}
              <p>
                Use the employee’s actual leave cycle, accrued days, carry-over
                and contractual entitlement.
              </p>
              <button type="submit">Save leave cycle</button>
            </fieldset>
          </form>
        </>
      )}
    </>
  );
}
