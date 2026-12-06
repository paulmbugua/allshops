"use client";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../lib/api";

export function useRecord<T>(path: string, revision = 0) {
  const [result, set] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    void api<T>(path, { cache: "no-store", signal: abort.signal })
      .then((data) => { if (!abort.signal.aborted) set({ path, data }); })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) set({ path, error: error instanceof Error ? error.message : "Unable to load this record." });
      });
    return () => abort.abort();
  }, [path, revision]);
  return result?.path === path ? result : undefined;
}

export const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();
export const nairobiTime = (value: string) => new Date(`${value}:00+03:00`).toISOString();
export const monthNow = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 7);
export const humanize = (value: string) => value.toLowerCase().replaceAll("_", " ");
export const localTime = (value: string) => new Intl.DateTimeFormat("en-KE", {
  timeZone: "Africa/Nairobi", dateStyle: "medium", timeStyle: "short",
}).format(new Date(value));
export type Option = { id: string; name: string };

export function Choices({ options, name, label, value, onChange, optional }: {
  options: Option[]; name: string; label: string; value?: string; onChange?: (value: string) => void; optional?: boolean;
}) {
  return <label>{label}<select name={name} required={!optional} value={value} defaultValue={value === undefined ? "" : undefined}
    onChange={(event) => onChange?.(event.target.value)}>
    <option value="">Choose {label.toLowerCase()}</option>
    {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
  </select></label>;
}

export function Write({ title, path, payload, success, children }: {
  title: string; path: string; payload: (fields: FormData) => unknown; success: (value: unknown) => void; children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error?: string; saved?: boolean }>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setFeedback(undefined);
    try {
      const value = await api(path, { method: "POST", body: JSON.stringify(payload(new FormData(event.currentTarget))) });
      success(value); setFeedback({ saved: true });
    } catch (error) {
      setFeedback({ error: error instanceof Error ? error.message : "Unable to save this record." });
    } finally { setBusy(false); }
  }
  return <form className="form" onSubmit={submit}>
    <fieldset className="form" disabled={busy}>
      <legend>{title}</legend>
      {children}
      {feedback?.error && <p role="alert" className="error">{feedback.error}</p>}
      {feedback?.saved && <p role="status">Saved.</p>}
      <button>{busy ? "Saving…" : title}</button>
    </fieldset>
  </form>;
}
