"use client";

import { useEffect, useState } from "react";
import { AppShell } from "../components/app-shell";
import { PdfActions } from "../components/pdf-actions";
import { api, selectedOrganization } from "../lib/api";

type Payslip = {
  id: string;
  period: string;
  paidAt: string | null;
  branch: { name: string };
};
const monthName = new Intl.DateTimeFormat("en-KE", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export default function MyPayslipPage() {
  return (
    <AppShell title="My payslips">
      <MyPayslips />
    </AppShell>
  );
}

function MyPayslips() {
  const organization = selectedOrganization();
  const path = `/organizations/${organization}/my-payslips`;
  const [rows, setRows] = useState<Payslip[]>();
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!organization) return;
    const abort = new AbortController();
    void api<Payslip[]>(path, { signal: abort.signal, cache: "no-store" })
      .then((data) => {
        if (!abort.signal.aborted) setRows(data);
      })
      .catch((cause) => {
        if (!abort.signal.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : "Unable to load your payslips.",
          );
      });
    return () => abort.abort();
  }, [organization, path]);
  const params = new URLSearchParams({ months: selected.join(",") });
  return (
    <section className="card">
      <h2>Download or print payslips</h2>
      <p>Choose up to 24 months to combine your payslips into one PDF.</p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!rows && !error && <p role="status">Loading payslips…</p>}
      {rows?.length === 0 && (
        <p>
          No approved payslips yet. Ask your payroll administrator to link your
          staff profile to this account if you’re expecting one.
        </p>
      )}
      {!!rows?.length && (
        <fieldset className="form">
          <legend>Available months</legend>
          {rows.map((row) => (
            <label className="check-label" key={row.id}>
              <input
                type="checkbox"
                checked={selected.includes(row.period)}
                disabled={
                  selected.length >= 24 && !selected.includes(row.period)
                }
                onChange={(event) =>
                  setSelected(
                    event.target.checked
                      ? [...selected, row.period]
                      : selected.filter((month) => month !== row.period),
                  )
                }
              />
              {monthName.format(new Date(`${row.period}-01T00:00:00Z`))} ·{" "}
              {row.branch.name} · {row.paidAt ? "Paid" : "Approved"}
            </label>
          ))}
        </fieldset>
      )}
      {selected.length > 0 && (
        <PdfActions
          key={params.toString()}
          path={`${path}/print.pdf?${params}`}
          filename={
            selected.length === 1
              ? `payslip-${selected[0]}`
              : "my-monthly-payslips"
          }
        />
      )}
    </section>
  );
}
