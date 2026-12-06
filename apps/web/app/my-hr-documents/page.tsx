"use client";
import Link from "next/link";
import { useState } from "react";
import { AppShell } from "../components/app-shell";
import { PdfActions } from "../components/pdf-actions";
import { selectedOrganization } from "../lib/api";
import { monthNow, useRecord } from "../workforce/forms";

export default function MyHrDocuments() {
  return (
    <AppShell title="My HR documents">
      <Documents />
    </AppShell>
  );
}

function Documents() {
  const id = selectedOrganization();
  const root = id ? `/organizations/${id}` : "";
  const [month, setMonth] = useState(monthNow);
  const certificates = useRecord<{ id: string; effectiveOn: string }[]>(
    root && `${root}/hr-cases/my-documents`,
  );
  return (
    <section className="card form">
      <h2>My HR documents</h2>
      <div className="actions">
        <Link href="/my-payslips">My payslips</Link>
        <Link href="/discipline">My disciplinary notices</Link>
      </div>
      <h3>Attendance and overtime</h3>
      <label>
        Reporting month
        <input
          type="month"
          value={month}
          onChange={(event) => setMonth(event.target.value)}
        />
      </label>
      {root && month && (
        <PdfActions
          path={`${root}/my-timekeeping/register.pdf?month=${month}`}
          filename={`my-attendance-${month}`}
        />
      )}
      <h3>Certificates of service</h3>
      {certificates?.error && (
        <p role="alert" className="error">
          {certificates.error}
        </p>
      )}
      {certificates?.data?.length === 0 && (
        <p>No certificate has been issued.</p>
      )}
      {certificates?.data?.map(({ id, effectiveOn }) => (
        <div key={id}>
          <strong>Employment ended {effectiveOn}</strong>
          <PdfActions
            path={`${root}/hr-cases/my-documents/${id}/certificate.pdf`}
            filename={`certificate-of-service-${effectiveOn}`}
          />
        </div>
      ))}
    </section>
  );
}
