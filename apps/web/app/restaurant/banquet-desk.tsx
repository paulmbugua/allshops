"use client";

import { useEffect, useState, type FormEvent } from "react";
import { PdfActions } from "../components/pdf-actions";
import { api } from "../lib/api";
import { formatMinorCurrency } from "../lib/catalogue";
import type { Paged } from "../lib/sales";

type EventQuote = {
  id: string;
  title: string;
  organizer: string;
  room: string;
  guests: number;
  startsAt: string;
  endsAt: string;
  seating: string;
  packageName: string;
  totalMinor: number;
  status: "QUOTED" | "CONFIRMED" | "COMPLETED" | "CANCELLED";
};
const pageSize = 15;
const time = new Intl.DateTimeFormat("en-KE", {
  timeZone: "Africa/Nairobi",
  dateStyle: "medium",
  timeStyle: "short",
});
const datetime = (value: FormDataEntryValue | null) =>
  new Date(`${value}:00+03:00`).toISOString();

export function BanquetDesk({ root }: { root: string }) {
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [quotes, setQuotes] = useState<Paged<EventQuote>>();
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const path = `${root}/banquets`;
  const handleError = (cause: unknown) =>
    setError(
      cause instanceof Error ? cause.message : "Unable to save the event.",
    );
  useEffect(() => {
    const abort = new AbortController();
    void api<Paged<EventQuote>>(`${path}?page=${page}&pageSize=${pageSize}`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then((rows) => {
        if (!abort.signal.aborted) setQuotes(rows);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) handleError(cause);
      });
    return () => abort.abort();
  }, [path, page, refresh]);
  async function save(
    route: string,
    method: string,
    getBody: () => unknown,
    done?: () => void,
  ) {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      await api(route, { method, body: JSON.stringify(getBody()) });
      done?.();
      setRefresh((value) => value + 1);
    } catch (cause) {
      handleError(cause);
    } finally {
      setWorking(false);
    }
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void save(
      path,
      "POST",
      () => ({
        title: data.get("title"),
        organizer: data.get("organizer"),
        room: data.get("room"),
        guests: Number(data.get("guests")),
        startsAt: datetime(data.get("startsAt")),
        endsAt: datetime(data.get("endsAt")),
        seating: data.get("seating"),
        packageName: data.get("packageName"),
        catering: data.get("catering") || undefined,
        rateUnit: data.get("rateUnit"),
        rateMinor: Math.round(Number(data.get("rate")) * 100),
      }),
      () => {
        form.reset();
        setPage(1);
      },
    );
  }
  return (
    <div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="restaurant-floor-layout">
        <section className="card">
          <h3>Banquet calendar</h3>
          {!quotes && !error && <p role="status">Loading events…</p>}
          {quotes?.items.length === 0 && <p>No event quotes at this outlet.</p>}
          {quotes?.items.map((quote) => (
            <article className="restaurant-record" key={quote.id}>
              <strong>
                {quote.title} · {quote.status.toLowerCase()}
              </strong>
              <span>
                {quote.organizer} · {quote.room} · {quote.guests} guests
              </span>
              <span>
                {time.format(new Date(quote.startsAt))} to{" "}
                {time.format(new Date(quote.endsAt))}
              </span>
              <span>
                {quote.packageName} · {quote.seating} ·{" "}
                {formatMinorCurrency(quote.totalMinor)}
              </span>
              <PdfActions
                path={`${path}/${quote.id}/quote.pdf`}
                filename={`banquet-${quote.id.slice(0, 8)}`}
              />
              {["QUOTED", "CONFIRMED"].includes(quote.status) && (
                <div className="actions">
                  {quote.status === "QUOTED" && (
                    <button
                      type="button"
                      disabled={working}
                      onClick={() =>
                        void save(`${path}/${quote.id}`, "PATCH", () => ({
                          status: "CONFIRMED",
                        }))
                      }
                    >
                      Confirm event
                    </button>
                  )}
                  {quote.status === "CONFIRMED" &&
                    Date.parse(quote.startsAt) <= Date.now() && (
                      <button
                        type="button"
                        disabled={working}
                        onClick={() =>
                          void save(`${path}/${quote.id}`, "PATCH", () => ({
                            status: "COMPLETED",
                          }))
                        }
                      >
                        Mark completed
                      </button>
                    )}
                  <button
                    type="button"
                    className="secondary"
                    disabled={working}
                    onClick={() => {
                      if (window.confirm(`Cancel ${quote.title}?`))
                        void save(`${path}/${quote.id}`, "PATCH", () => ({
                          status: "CANCELLED",
                        }));
                    }}
                  >
                    Cancel event
                  </button>
                </div>
              )}
            </article>
          ))}
          {quotes && (page > 1 || quotes.total > pageSize) && (
            <div className="actions">
              <button disabled={page === 1} onClick={() => setPage(page - 1)}>
                Previous
              </button>
              <span>Page {page}</span>
              <button
                disabled={page * pageSize >= quotes.total}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </section>
        <section className="card">
          <h3>New event quote</h3>
          <form className="form" onSubmit={create}>
            <fieldset className="form" disabled={working}>
              {(
                [
                  ["title", "Event name"],
                  ["organizer", "Organizer"],
                  ["room", "Room or venue"],
                  ["packageName", "Package"],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input name={key} minLength={2} maxLength={120} required />
                </label>
              ))}
              <label>
                Guests{" "}
                <input
                  name="guests"
                  type="number"
                  min={1}
                  max={50000}
                  required
                />
              </label>
              <label>
                Starts in Nairobi{" "}
                <input name="startsAt" type="datetime-local" required />
              </label>
              <label>
                Ends in Nairobi{" "}
                <input name="endsAt" type="datetime-local" required />
              </label>
              <label>
                Seating layout{" "}
                <select name="seating">
                  {[
                    "Theatre",
                    "Classroom",
                    "Banquet rounds",
                    "Boardroom",
                    "Reception",
                    "Custom",
                  ].map((layout) => (
                    <option key={layout}>{layout}</option>
                  ))}
                </select>
              </label>
              <label>
                Catering or buffet details
                <textarea name="catering" maxLength={2000} />
              </label>
              <label>
                Rate per{" "}
                <select name="rateUnit">
                  <option value="EVENT">Event</option>
                  <option value="GUEST">Guest</option>
                  <option value="HOUR">Hour</option>
                  <option value="DAY">Day</option>
                </select>
              </label>
              <label>
                Rate (KES){" "}
                <input
                  name="rate"
                  type="number"
                  min={0}
                  step="0.01"
                  max="21474836.47"
                  required
                />
              </label>
              <button type="submit">Create quote</button>
            </fieldset>
          </form>
        </section>
      </div>
    </div>
  );
}
