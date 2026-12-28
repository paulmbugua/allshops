"use client";
import { useEffect, useState, useRef, type FormEvent } from "react";
import { AppShell } from "../components/app-shell";
import { Can } from "../components/permission-context";
import { api, selectedOrganization } from "../lib/api";
import { formatMinorCurrency as money } from "../lib/catalogue";
import type { Branch } from "../lib/phase4";
import styles from "./fleet.module.css";

type Entry = {
  id: string;
  date: string;
  kind: string;
  km: number | null;
  previousKm: number;
  driver: string | null;
  notes: string | null;
  vendor: string | null;
  reference: string | null;
  quantityMilli: number | null;
  method: string | null;
  expense?: { amountMinor: number; attachmentUrl?: string; status: string };
};
type Vehicle = {
  id: string;
  plate: string;
  model: string;
  vin: string;
  fuel: string;
  ownership: string;
  status: string;
  driver: string;
  notes: string;
  branch: Branch;
  branchId: string;
  km: number;
  acquisitionMinor: number | null;
  budgetMinor: number | null;
  serviceKm: number | null;
  serviceDate: string;
  insuranceDate: string;
  inspectionDate: string;
  permitDate: string;
  alerts: string[];
  entries: Entry[];
  distance: number;
  spend: number;
  kmPerLitre: number | null;
  revision: number;
};
type Dashboard = {
  today: string;
  month: string;
  kinds: string[];
  activity: string[];
  vehicles: Vehicle[];
};
const label = (s: string) =>
  s
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^./, (s) => s.toUpperCase());
const localDay = () =>
  new Date(Date.now() + 10800000).toISOString().slice(0, 10);
const states = ["ACTIVE", "IN_SERVICE", "GROUNDED", "RETIRED"];
const options = (items: string[]) =>
  items.map((x) => (
    <option value={x} key={x}>
      {label(x)}
    </option>
  ));
const dueFields = [
  ["serviceDate", "Next service"],
  ["insuranceDate", "Insurance expiry"],
  ["inspectionDate", "Inspection due"],
  ["permitDate", "Permit expiry"],
] as const;
function download(rows: (string | number | null)[][]) {
  const csv = rows
    .map((r) =>
      r
        .map(
          (v) =>
            '"' +
            String(v ?? "")
              .replace(/^([\s]*[=+@-])/, "'$1")
              .replaceAll('"', '""') +
            '"',
        )
        .join(","),
    )
    .join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob(["\uFEFF" + csv], { type: "text/csv" }),
  );
  a.download = "fleet-ledger.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export default function Fleet() {
  const org = selectedOrganization(),
    path = "/organizations/" + org + "/fleet";
  const [month, setMonth] = useState(localDay().slice(0, 7)),
    [data, setData] = useState<Dashboard>(),
    [branches, setBranches] = useState<Branch[]>([]),
    [reload, refresh] = useState(0);
  const [query, search] = useState(""),
    [branch, filter] = useState(""),
    [selected, pick] = useState(""),
    [attention, flag] = useState(false);
  const [mode, edit] = useState(""),
    [kind, choose] = useState("FUEL"),
    [busy, lock] = useState(false),
    [message, say] = useState(""),
    [error, fail] = useState("");
  const modal = useRef<HTMLDialogElement>(null),
    attempt = useRef({ key: "", body: "" });
  useEffect(() => {
    if (!org || !month) return;
    let active = true;
    setData(undefined);
    void api<Dashboard>(path + "?month=" + month)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [org, path, month, reload]);
  useEffect(() => {
    if (org)
      void api<Branch[]>("/organizations/" + org + "/branches")
        .then(setBranches)
        .catch(() => setBranches([]));
  }, [org]);
  const all = data?.vehicles ?? [],
    rows = all.filter(
      (v) =>
        (!branch || v.branchId === branch) &&
        (!attention || v.alerts.length > 0) &&
        [v.plate, v.driver, v.model, v.branch.name]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase()),
    );
  const car = rows.find((v) => v.id === selected) ?? rows[0],
    record = mode === "entry",
    v = mode === "edit" ? car : undefined;
  const cost = rows.reduce((n, v) => n + v.spend, 0),
    distance = rows.reduce((n, v) => n + v.distance, 0);
  const paid = !data?.activity.includes(kind),
    energy = ["FUEL", "CHARGING"].includes(kind);
  const breakdown = new Map<string, number>();
  for (const e of car?.entries ?? [])
    if (e.expense?.status === "RECORDED")
      breakdown.set(
        e.kind,
        (breakdown.get(e.kind) ?? 0) + e.expense.amountMinor,
      );
  function open(action: string) {
    fail("");
    say("");
    edit(action);
    choose("FUEL");
    attempt.current = { key: "", body: "" };
    modal.current?.showModal();
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    lock(true);
    fail("");
    const raw = new FormData(e.currentTarget);
    const payload: Record<string, unknown> = {};
    for (const [key, val] of raw.entries()) {
      const s = String(val).trim();
      if (!s) continue;
      payload[key] = key.endsWith("Minor")
        ? Math.round(Number(s) * 100)
        : key === "quantityMilli"
          ? Math.round(Number(s) * 1000)
          : ["km", "serviceKm"].includes(key)
            ? Number(s)
            : key === "fullTank"
              ? true
              : s;
    }
    if (v) payload.revision = v.revision;
    const body = JSON.stringify(payload);
    if (body !== attempt.current.body)
      attempt.current = { key: crypto.randomUUID(), body };
    try {
      const result = await api<{ id: string }>(
        path + (record ? "/" + car!.id + "/entries" : v ? "/" + v.id : ""),
        {
          method: v ? "PATCH" : "POST",
          body,
          headers: { "Idempotency-Key": attempt.current.key },
        },
      );
      pick(record ? car!.id : result.id);
      search("");
      flag(false);
      if (mode === "new") filter("");
      if (record) setMonth(String(payload.date).slice(0, 7));
      modal.current?.close();
      edit("");
      say(
        record && paid
          ? "Saved to the vehicle and Expenses. No second entry is needed."
          : "Fleet record saved.",
      );
      refresh((n) => n + 1);
    } catch (err) {
      fail(
        err instanceof Error
          ? err.message
          : "Could not save. Check your entry.",
      );
    } finally {
      lock(false);
    }
  }
  return (
    <AppShell title="Fleet & vehicle costs">
      <div className={styles.fleet}>
        <section className={styles.banner}>
          <div>
            <small>TRANSPORT / KENYA</small>
            <h2>Fleet overview</h2>
            <span>
              Running costs · {month} · {rows.length} vehicles
            </span>
          </div>
          <Can permissions={["expense.create"]}>
            <button disabled={!data} onClick={() => open("new")}>
              ＋ Add vehicle
            </button>
          </Can>
        </section>
        <div className={styles.tools}>
          <input
            type="month"
            aria-label="Reporting month"
            value={month}
            onChange={(e) => {
              if (e.target.value) setMonth(e.target.value);
            }}
          />
          <select
            aria-label="Branch"
            value={branch}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">All branches</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <input
            type="search"
            aria-label="Search fleet"
            placeholder="Plate, model or driver"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <button aria-pressed={attention} onClick={() => flag(!attention)}>
            {attention ? "Show all" : "Needs attention"}
          </button>
          <button
            onClick={() => {
              fail("");
              refresh((n) => n + 1);
            }}
          >
            Refresh
          </button>
        </div>
        {message && <p role="status">{message}</p>}
        {!mode && error && <p role="alert">{error}</p>}
        {!data && !error && <p>Loading fleet…</p>}
        {data && (
          <>
            <div className={styles.metrics}>
              {[
                ["Running costs", money(cost)],
                ["Distance logged", distance.toLocaleString() + " km"],
                [
                  "Cost per km",
                  distance ? money(Math.round(cost / distance)) : "—",
                ],
                ["Needs attention", rows.filter((v) => v.alerts.length).length],
              ].map(([title, n]) => (
                <div key={title}>
                  <small>{title}</small>
                  <strong>{n}</strong>
                </div>
              ))}
            </div>
            {!car ? (
              <section className="card">
                <h3>
                  {all.length
                    ? "No matching vehicles"
                    : "Start with your first company vehicle"}
                </h3>
                <p>
                  {all.length
                    ? "Change your filters."
                    : "Register the number plate, current mileage and renewal dates. Record future costs here to include them in Expenses."}
                </p>
              </section>
            ) : (
              <div className={styles.columns}>
                <div className={styles.list}>
                  {rows.map((row) => (
                    <button
                      key={row.id}
                      aria-pressed={row.id === car.id}
                      onClick={() => pick(row.id)}
                    >
                      <strong>
                        {row.plate} · {row.model}
                      </strong>
                      <span>
                        {row.branch.name} · {label(row.status)}
                      </span>
                      <span>
                        {row.driver || "Unassigned"} · {row.km.toLocaleString()}{" "}
                        km
                      </span>
                      <b>{money(row.spend)}</b>
                      {row.alerts.length > 0 && (
                        <em>{row.alerts.length} reminders</em>
                      )}
                    </button>
                  ))}
                </div>
                <section className={styles.detail}>
                  <div className={styles.head}>
                    <div>
                      <small>
                        {car.branch.name} / {label(car.status)}
                      </small>
                      <h2>
                        {car.plate} · {car.model}
                      </h2>
                    </div>
                    <Can permissions={["expense.create"]}>
                      <button onClick={() => open("edit")}>Edit vehicle</button>
                      <button
                        disabled={car.status === "RETIRED"}
                        onClick={() => open("entry")}
                      >
                        ＋ Log activity
                      </button>
                    </Can>
                  </div>
                  <p>
                    {car.driver || "Driver unassigned"} · {label(car.fuel)} ·{" "}
                    {label(car.ownership)} · {car.km.toLocaleString()} km
                  </p>
                  {car.alerts.length > 0 && (
                    <div className={styles.alerts}>
                      {car.alerts.map((x) => (
                        <span key={x}>{x}</span>
                      ))}
                    </div>
                  )}
                  <div className={styles.grid}>
                    {dueFields.map(([k, title]) => (
                      <div key={k}>
                        <small>{title}</small>
                        <b>
                          {car[k] || "—"}
                          {k === "serviceDate" && car.serviceKm != null
                            ? " / " + car.serviceKm + " km"
                            : ""}
                        </b>
                      </div>
                    ))}
                  </div>
                  <h3>Monthly running costs · {money(car.spend)}</h3>
                  {car.budgetMinor ? (
                    <>
                      <progress
                        value={Math.min(car.spend, car.budgetMinor)}
                        max={car.budgetMinor}
                      />
                      <p>
                        {money(Math.abs(car.budgetMinor - car.spend))}{" "}
                        {car.spend > car.budgetMinor ? "over" : "left from"} a{" "}
                        {money(car.budgetMinor)} budget
                      </p>
                    </>
                  ) : (
                    <p>Set a monthly budget in Edit vehicle.</p>
                  )}
                  <p>
                    {car.distance} km logged ·{" "}
                    {car.distance
                      ? money(Math.round(car.spend / car.distance)) + " / km"
                      : "No distance yet"}{" "}
                    ·{" "}
                    {car.kmPerLitre == null
                      ? "Mark two full tanks this month to measure km/L"
                      : car.kmPerLitre.toFixed(2) + " km/L"}
                  </p>
                  {Array.from(breakdown.entries())
                    .sort((a, b) => b[1] - a[1])
                    .map(([k, n]) => (
                      <div className={styles.bar} key={k}>
                        <span>{label(k)}</span>
                        <progress max={car.spend} value={n} />
                        <b>{money(n)}</b>
                      </div>
                    ))}
                  <div className={styles.head}>
                    <h3>Vehicle log · {month}</h3>
                    <button onClick={() => window.print()}>Print</button>
                    <Can permissions={["report.export"]}>
                      <button
                        onClick={() =>
                          download([
                            [
                              "Plate",
                              "Branch",
                              "Date",
                              "Activity",
                              "Driver",
                              "Odometer",
                              "Distance",
                              "Vendor",
                              "Reference",
                              "Payment",
                              "Litres or kWh",
                              "KES",
                              "Notes",
                            ],
                            ...rows.flatMap((r) =>
                              r.entries.map((e) => [
                                r.plate,
                                r.branch.name,
                                e.date,
                                e.kind,
                                e.driver,
                                e.km,
                                e.km == null ? null : e.km - e.previousKm,
                                e.vendor,
                                e.reference,
                                e.method,
                                e.quantityMilli ? e.quantityMilli / 1000 : null,
                                e.expense?.status === "RECORDED"
                                  ? e.expense.amountMinor / 100
                                  : null,
                                e.notes,
                              ]),
                            ),
                          ])
                        }
                      >
                        Export filtered fleet
                      </button>
                    </Can>
                  </div>
                  {!car.entries.length && (
                    <p>No activity recorded for {month}.</p>
                  )}
                  {car.entries.map((e) => (
                    <div key={e.id} className={styles.log}>
                      <strong>
                        {label(e.kind)} · {e.date}
                      </strong>
                      <b>{e.expense ? money(e.expense.amountMinor) : ""}</b>
                      <span>
                        {[
                          e.driver,
                          e.km != null ? e.km + " km" : null,
                          e.vendor,
                          e.reference,
                          e.method,
                          e.quantityMilli
                            ? e.quantityMilli / 1000 +
                              (e.kind === "FUEL" ? " L" : " kWh")
                            : null,
                          e.quantityMilli && e.expense
                            ? money(
                                Math.round(
                                  (e.expense.amountMinor * 1000) /
                                    e.quantityMilli,
                                ),
                              ) + " per unit"
                            : null,
                          e.notes,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      {e.expense?.attachmentUrl && (
                        <a
                          href={e.expense.attachmentUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Receipt
                        </a>
                      )}
                    </div>
                  ))}
                </section>
              </div>
            )}
          </>
        )}
        <dialog
          ref={modal}
          onCancel={(e) => {
            if (busy) e.preventDefault();
          }}
          onClose={() => {
            edit("");
            fail("");
          }}
        >
          {mode && (
            <form key={mode} onSubmit={save}>
              <h2>
                {record
                  ? "Log activity · " + car?.plate
                  : v
                    ? "Edit vehicle"
                    : "Add vehicle"}
              </h2>
              <div className={styles.grid}>
                {record ? (
                  <>
                    <label>
                      Activity
                      <select
                        name="kind"
                        value={kind}
                        onChange={(e) => choose(e.target.value)}
                      >
                        {options(data?.kinds ?? [])}
                      </select>
                    </label>
                    <label>
                      Date
                      <input
                        required
                        type="date"
                        name="date"
                        defaultValue={data?.today}
                        max={data?.today}
                      />
                    </label>
                    <label>
                      Odometer · current {car?.km} km
                      <input
                        required={
                          energy ||
                          ["TRIP", "SERVICE", "ODOMETER"].includes(kind)
                        }
                        name="km"
                        type="number"
                        min={car?.km}
                      />
                    </label>
                    <label>
                      Driver
                      <input name="driver" defaultValue={car?.driver ?? ""} />
                    </label>
                    {paid && (
                      <>
                        <label>
                          Amount (KES)
                          <input
                            name="amountMinor"
                            required
                            type="number"
                            step=".01"
                            min=".01"
                          />
                        </label>
                        <label>
                          Paid by
                          <select name="paymentMethod">
                            {options([
                              "MPESA",
                              "CASH",
                              "BANK_TRANSFER",
                              "CARD",
                              "OTHER",
                            ])}
                          </select>
                        </label>
                        <label>
                          Receipt / voucher number
                          <input name="reference" required minLength={2} />
                        </label>
                        <label>
                          Vendor or garage
                          <input name="vendor" />
                        </label>
                        <label>
                          Receipt link
                          <input
                            name="attachmentUrl"
                            type="url"
                            placeholder="https://"
                            pattern="https://.*"
                          />
                        </label>
                      </>
                    )}
                    {energy && (
                      <label>
                        {kind === "FUEL" ? "Litres" : "Energy (kWh)"}
                        <input
                          type="number"
                          step=".001"
                          min=".001"
                          name="quantityMilli"
                          required
                        />
                      </label>
                    )}
                    {kind === "FUEL" && (
                      <label>
                        <input type="checkbox" name="fullTank" /> Filled to full
                      </label>
                    )}
                    {kind === "SERVICE" && (
                      <>
                        <label>
                          Next service (km)
                          <input
                            type="number"
                            name="serviceKm"
                            min={(car?.km ?? 0) + 1}
                          />
                        </label>
                        <label>
                          Next service date
                          <input type="date" name="serviceDate" />
                        </label>
                      </>
                    )}
                    {["INSURANCE", "PERMIT", "INSPECTION"].includes(kind) && (
                      <label>
                        New expiry / due date
                        <input name="renewalDate" type="date" />
                      </label>
                    )}
                  </>
                ) : (
                  <>
                    <label>
                      Number plate
                      <input
                        required
                        name="plate"
                        defaultValue={v?.plate}
                        placeholder="KDA 001A"
                      />
                    </label>
                    <label>
                      Make, model & year
                      <input name="model" required defaultValue={v?.model} />
                    </label>
                    {!v && (
                      <>
                        <label>
                          Branch
                          <select
                            required
                            name="branchId"
                            defaultValue={branch || branches[0]?.id}
                          >
                            {branches.map((b) => (
                              <option value={b.id} key={b.id}>
                                {b.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Opening km
                          <input name="km" type="number" min={0} required />
                        </label>
                      </>
                    )}
                    <label>
                      Assigned driver
                      <input name="driver" defaultValue={v?.driver ?? ""} />
                    </label>
                    <label>
                      VIN / chassis
                      <input name="vin" defaultValue={v?.vin ?? ""} />
                    </label>
                    <label>
                      Ownership
                      <select name="ownership" defaultValue={v?.ownership}>
                        {options(["OWNED", "LEASED", "FINANCED", "HIRED"])}
                      </select>
                    </label>
                    <label>
                      Power source
                      <select name="fuel" defaultValue={v?.fuel}>
                        {options([
                          "DIESEL",
                          "PETROL",
                          "HYBRID",
                          "ELECTRIC",
                          "OTHER",
                        ])}
                      </select>
                    </label>
                    <label>
                      Status
                      <select name="status" defaultValue={v?.status}>
                        {options(states)}
                      </select>
                    </label>
                    <label>
                      Purchase value (KES)
                      <input
                        name="acquisitionMinor"
                        type="number"
                        step=".01"
                        min=".01"
                        defaultValue={
                          v?.acquisitionMinor ? v.acquisitionMinor / 100 : ""
                        }
                      />
                    </label>
                    <label>
                      Monthly budget (KES)
                      <input
                        name="budgetMinor"
                        type="number"
                        step=".01"
                        min=".01"
                        defaultValue={v?.budgetMinor ? v.budgetMinor / 100 : ""}
                      />
                    </label>
                    <label>
                      Next service (km)
                      <input
                        name="serviceKm"
                        type="number"
                        min={0}
                        defaultValue={v?.serviceKm ?? ""}
                      />
                    </label>
                    {dueFields.map(([k, t]) => (
                      <label key={k}>
                        {t}
                        <input
                          type="date"
                          name={k}
                          defaultValue={v?.[k] ?? ""}
                        />
                      </label>
                    ))}
                  </>
                )}
                <label>
                  {record
                    ? "Route, purpose or work done"
                    : "Policy, supplier or vehicle notes"}
                  <textarea
                    required={record && !paid}
                    name="notes"
                    maxLength={600}
                    defaultValue={v?.notes ?? ""}
                  />
                </label>
              </div>
              <p>
                {record
                  ? paid
                    ? "This posts one expense. Use a new reference for each payment."
                    : "This activity does not post an expense."
                  : "Purchase value is for reference only. Changes to the driver apply to future logs."}
              </p>
              {error && <p role="alert">{error}</p>}
              <div className={styles.head}>
                <button
                  disabled={busy}
                  type="button"
                  onClick={() => modal.current?.close()}
                >
                  Cancel
                </button>
                <button disabled={busy}>
                  {busy ? "Saving…" : record && paid ? "Post expense" : "Save"}
                </button>
              </div>
            </form>
          )}
        </dialog>
      </div>
    </AppShell>
  );
}
