"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "../components/app-shell";
import { Can } from "../components/permission-context";
import { PosOrderBoard } from "../components/pos-orders";
import { api, selectedOrganization } from "../lib/api";
import { formatMinorCurrency } from "../lib/catalogue";
import type {
  DeliveryCustomerHistory,
  DeliveryOrder,
  KitchenQueue,
  KitchenRoutes,
  RestaurantFloor,
  RestaurantTable,
} from "../lib/restaurant";
import type { Paged, SaleSummary } from "../lib/sales";
import { KitchenInventory } from "./kitchen-inventory";
import { MenuPublications } from "./menu-publications";
import { BanquetDesk } from "./banquet-desk";
import { PayrollDesk } from "./payroll-desk";
import "./restaurant.css";

const labels: Record<string, string> = {
  VACANT: "Vacant",
  RESERVED: "Reserved",
  OCCUPIED: "Occupied",
  UNSETTLED: "Unsettled",
  UNCLEAN: "Needs cleaning",
  OUT_OF_SERVICE: "Out of service",
};
const kitchen = {
  PLACED: "Pending",
  IN_PROGRESS: "Cooking",
  READY: "Ready for service",
  FULFILLED: "Served / handed over",
};
const confirmationStatus: Record<string, string> = {
  PENDING: "Confirmation email queued",
  SENDING: "Sending confirmation email",
  SENT: "Confirmation email sent",
  FAILED: "Confirmation email could not be sent",
  SKIPPED: "Confirmation email skipped",
};
const smsStatus: Record<string, string> = {
  PENDING: "Confirmation SMS queued",
  SENDING: "Sending confirmation SMS",
  SUBMITTED: "Confirmation SMS accepted by provider",
  FAILED: "Confirmation SMS failed",
  REVIEW: "Check SMS provider before resending",
  SKIPPED: "Confirmation SMS skipped",
};
const time = new Intl.DateTimeFormat("en-KE", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Africa/Nairobi",
});
const message = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : "This action could not be completed.";

export default function RestaurantPage() {
  return (
    <AppShell title="Restaurant">
      <Restaurant />
    </AppShell>
  );
}

function Restaurant() {
  const organization = selectedOrganization();
  const base = `/organizations/${organization}`;
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [branch, setBranch] = useState("");
  const [floor, setFloor] = useState<RestaurantFloor>();
  const [section, setSection] = useState("Floor");
  const [selected, setSelected] = useState("");
  const [board, setBoard] = useState<string>();
  const [records, setRecords] = useState<Paged<SaleSummary>>();
  const [deliveries, setDeliveries] = useState<DeliveryOrder[]>();
  const [kitchenResult, setKitchenResult] = useState<{
    filters: string;
    queue: KitchenQueue;
  }>();
  const [station, setStation] = useState("");
  const [configureKitchen, setConfigureKitchen] = useState(false);
  const [stage, setStage] = useState<keyof typeof kitchen>("PLACED");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [page, setPage] = useState(1);
  const root = `${base}/restaurant/${branch}`;
  const kitchenFilters = new URLSearchParams({
    stage,
    page: String(page),
    pageSize: "24",
  });
  if (station) kitchenFilters.set("station", station);
  const kitchenQuery = kitchenFilters.toString();
  const kitchenQueue =
    kitchenResult?.filters === kitchenQuery ? kitchenResult.queue : undefined;
  const table = floor?.tables.find((item) => item.id === selected);

  useEffect(() => {
    if (!organization) return;
    const requested = new URLSearchParams(window.location.search).get("branch");
    void api<typeof branches>(`${base}/restaurant/outlets`)
      .then((outlets) => {
        setBranches(outlets);
        setBranch(
          outlets.find((outlet) => outlet.id === requested)?.id ??
            outlets[0]?.id ??
            "",
        );
      })
      .catch((cause) => setError(message(cause)));
  }, [organization, base]);

  useEffect(() => {
    if (!branch) return;
    const abort = new AbortController();
    const options = { cache: "no-store" as const, signal: abort.signal };
    const tick = async () => {
      try {
        const next = await api<RestaurantFloor>(`${root}/floor`, options);
        if (abort.signal.aborted) return;
        setFloor(next);
        if (section === "Dispatch") {
          const orders = await api<DeliveryOrder[]>(
            `${root}/delivery`,
            options,
          );
          if (!abort.signal.aborted) setDeliveries(orders);
        }
        if (section === "Kitchen") {
          const queue = await api<KitchenQueue>(
            `${root}/kitchen?${kitchenQuery}`,
            options,
          );
          if (!abort.signal.aborted)
            setKitchenResult({ filters: kitchenQuery, queue });
        }
        if (section === "Receipts") {
          const rows = await api<Paged<SaleSummary>>(
            `${base}/sales?status=COMPLETED&restaurant=true&branchId=${branch}&page=${page}&pageSize=24`,
            options,
          );
          if (!abort.signal.aborted) setRecords(rows);
        }
        if (!abort.signal.aborted) setReadError("");
      } catch (cause) {
        if (!abort.signal.aborted) setReadError(message(cause));
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 8000);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, [base, branch, root, section, refresh, kitchenQuery, page]);

  function edit(
    event: FormEvent<HTMLFormElement>,
    route: string,
    transform: (data: FormData) => object,
    method = "POST",
  ) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    void change(
      route,
      () => transform(values),
      method,
      method === "POST" ? () => form.reset() : undefined,
    );
  }

  async function change(
    route: string,
    payload: () => object,
    method = "PATCH",
    done?: () => void,
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api(`${root}/${route}`, {
        method,
        body: JSON.stringify(payload()),
      });
      done?.();
      setRefresh((value) => value + 1);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  function switchSection(next: string) {
    setSection(next);
    setRecords(undefined);
    setDeliveries(undefined);
    setKitchenResult(undefined);
    setPage(1);
  }

  function status(item: RestaurantTable) {
    if (item.sales.length)
      return item.sales[0]?.orderStage === "FULFILLED"
        ? "UNSETTLED"
        : "OCCUPIED";
    if (
      item.status === "VACANT" &&
      floor?.bookings.some(
        (booking) =>
          booking.tableId === item.id &&
          booking.status === "RESERVED" &&
          Date.parse(booking.startsAt) <= Date.now() &&
          Date.parse(booking.endsAt) > Date.now(),
      )
    )
      return "RESERVED";
    return item.status;
  }

  return (
    <div className="restaurant-workspace">
      <header className="restaurant-heading">
        <div>
          <h2>Service desk</h2>
          <p>Manage tables, reservations and orders for this outlet.</p>
        </div>
        <div className="actions">
          <label>
            Outlet
            <select
              value={branch}
              onChange={(event) => {
                setBranch(event.target.value);
                setSelected("");
                setFloor(undefined);
                setRecords(undefined);
                setDeliveries(undefined);
                setKitchenResult(undefined);
                setStation("");
                setConfigureKitchen(false);
                setPage(1);
              }}
            >
              {branches.map((outlet) => (
                <option key={outlet.id} value={outlet.id}>
                  {outlet.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="secondary"
            onClick={() => setRefresh((value) => value + 1)}
          >
            Refresh
          </button>
          <Link className="button-link secondary" href="/pos">
            Open register
          </Link>
        </div>
      </header>
      <nav className="restaurant-tabs" aria-label="Restaurant operations">
        {["Floor", "Reservations", "Kitchen", "Dispatch", "Receipts"].map(
          (tab) => (
            <button
              key={tab}
              type="button"
              className="secondary"
              aria-pressed={section === tab}
              onClick={() => switchSection(tab)}
            >
              {tab}
            </button>
          ),
        )}
        <Can permissions={["inventory.read"]}>
          <button
            type="button"
            className="secondary"
            aria-pressed={section === "Kitchen stock"}
            onClick={() => switchSection("Kitchen stock")}
          >
            Kitchen stock
          </button>
        </Can>
        <Can permissions={["organization.update", "product.update"]}>
          <button
            className="secondary"
            type="button"
            aria-pressed={section === "Head office"}
            onClick={() => switchSection("Head office")}
          >
            Head office
          </button>
        </Can>
        <Can permissions={["organization.update"]}>
          <button
            className="secondary"
            type="button"
            aria-pressed={section === "Banquets"}
            onClick={() => switchSection("Banquets")}
          >
            Banquets
          </button>
        </Can>
        <Can permissions={["organization.update", "staff.update"]}>
          <button
            className="secondary"
            type="button"
            aria-pressed={section === "Payroll"}
            onClick={() => switchSection("Payroll")}
          >
            Payroll
          </button>
        </Can>
      </nav>
      <Can permissions={["organization.update", "staff.update"]}>
        {section === "Payroll" && floor && (
          <PayrollDesk key={root} root={root} />
        )}
      </Can>
      <Can permissions={["organization.update", "product.update"]}>
        {section === "Head office" && floor && (
          <MenuPublications key={root} root={root} />
        )}
      </Can>
      <Can
        permissions={["organization.update", "report.sales", "alert.manage"]}
      >
        {section === "Head office" && floor && (
          <ManagementBrief key={root} root={root} />
        )}
      </Can>
      <Can permissions={["organization.update"]}>
        {section === "Head office" && floor && (
          <LoyaltyPolicy key={root} root={root} />
        )}
      </Can>
      <Can permissions={["organization.update"]}>
        {section === "Banquets" && floor && (
          <BanquetDesk key={root} root={root} />
        )}
      </Can>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {readError && (
        <p role="alert" className="error">
          {readError}
        </p>
      )}
      {!branch && !error && (
        <p role="status">
          Choose an active restaurant outlet to view its service desk.
        </p>
      )}
      {branch && !floor && !readError && <p role="status">Loading outlet…</p>}
      {section === "Kitchen stock" && floor && (
        <KitchenInventory key={root} root={root} branchId={branch} />
      )}
      {section === "Floor" && floor && (
        <div className="restaurant-floor-layout">
          <section className="card">
            {!floor.tables.length && (
              <p>
                No tables yet. Add the first table to lay out your restaurant.
              </p>
            )}
            {[...new Set(floor.tables.map((item) => item.area))].map((area) => {
              const tables = floor.tables.filter((item) => item.area === area);
              return (
                <section key={area}>
                  <h3>{area}</h3>
                  <div className="restaurant-floor-scroll">
                    <div
                      className="restaurant-floor"
                      style={{
                        gridTemplateColumns: `repeat(${Math.max(...tables.map((item) => item.column))}, minmax(7rem, 1fr))`,
                      }}
                    >
                      {tables.map((item) => (
                        <button
                          type="button"
                          key={item.id}
                          data-status={status(item)}
                          aria-pressed={item.id === selected}
                          onClick={() => setSelected(item.id)}
                          style={{ gridColumn: item.column, gridRow: item.row }}
                        >
                          <strong>{item.name}</strong>
                          <span>{labels[status(item)]}</span>
                          <small>{item.seats} seats</small>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              );
            })}
          </section>
          <section className="card">
            {table && (
              <>
                <h3>
                  {table.name} · {labels[status(table)]}
                </h3>
                {table.sales[0] ? (
                  <button
                    type="button"
                    onClick={() => setBoard(table.sales[0]?.id)}
                  >
                    Open bill · {formatMinorCurrency(table.sales[0].totalMinor)}
                  </button>
                ) : (
                  ["VACANT", "RESERVED", "OCCUPIED"].includes(table.status) && (
                    <Can permissions={["sale.create", "payment.record"]}>
                      <Link
                        className="button-link"
                        href={`/pos?table=${table.id}&branch=${branch}`}
                      >
                        Start dine-in order
                      </Link>
                    </Can>
                  )
                )}
                <Can permissions={["sale.hold"]}>
                  <form
                    key={`${table.id}:${table.updatedAt}`}
                    className="form"
                    onSubmit={(event) =>
                      edit(
                        event,
                        `tables/${table.id}`,
                        (data) => ({
                          status: data.get("status"),
                          waiterId: data.get("waiterId") || null,
                          expectedUpdatedAt: table.updatedAt,
                        }),
                        "PATCH",
                      )
                    }
                  >
                    <label>
                      Table status
                      <select name="status" defaultValue={table.status}>
                        {Object.entries(labels)
                          .filter(([key]) => key !== "UNSETTLED")
                          .map(([key, caption]) => (
                            <option key={key} value={key}>
                              {caption}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Waiter
                      <select
                        name="waiterId"
                        defaultValue={table.waiterId ?? ""}
                      >
                        <option value="">Unassigned</option>
                        {floor.waiters.map((waiter) => (
                          <option value={waiter.id} key={waiter.id}>
                            {waiter.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button disabled={busy}>Save table</button>
                  </form>
                </Can>
              </>
            )}
            <Can permissions={["organization.update"]}>
              <details open={!floor.tables.length}>
                <summary>Add table</summary>
                <form
                  className="form"
                  onSubmit={(event) =>
                    edit(event, "tables", (values) => ({
                      name: values.get("name"),
                      area: values.get("area"),
                      seats: Number(values.get("seats")),
                      column: Number(values.get("column")),
                      row: Number(values.get("row")),
                    }))
                  }
                >
                  <label>
                    Table name
                    <input
                      name="name"
                      required
                      maxLength={40}
                      placeholder="T1"
                    />
                  </label>
                  <label>
                    Area
                    <input
                      name="area"
                      required
                      maxLength={50}
                      defaultValue="Main room"
                    />
                  </label>
                  <div className="form-grid">
                    {[
                      ["seats", 100, 4],
                      ["column", 8, 1],
                      ["row", 30, 1],
                    ].map(([name, max, value]) => (
                      <label key={name}>
                        {name}
                        <input
                          name={String(name)}
                          type="number"
                          min={1}
                          max={max}
                          defaultValue={value}
                          required
                        />
                      </label>
                    ))}
                  </div>
                  <button disabled={busy}>Add table</button>
                </form>
              </details>
            </Can>
          </section>
        </div>
      )}
      {section === "Reservations" && floor && (
        <div className="restaurant-floor-layout">
          <section className="card">
            {["RESERVED", "WAITING"].map((state) => (
              <section key={state}>
                <h3>
                  {state === "RESERVED" ? "Reservations" : "Waiting list"}
                </h3>
                {!floor.bookings.some((entry) => entry.status === state) && (
                  <p>No guests listed.</p>
                )}
                {floor.bookings
                  .filter((entry) => entry.status === state)
                  .map((entry) => (
                    <article key={entry.id} className="restaurant-record">
                      <strong>
                        {entry.guest} · {entry.partySize} guests
                      </strong>
                      <span>
                        {time.format(new Date(entry.startsAt))} ·{" "}
                        {floor.tables.find((item) => item.id === entry.tableId)
                          ?.name ?? "Unassigned"}
                      </span>
                      {entry.confirmation && (
                        <small>
                          {confirmationStatus[entry.confirmation.status]}
                        </small>
                      )}
                      {entry.smsConfirmation && (
                        <small>{smsStatus[entry.smsConfirmation.status]}</small>
                      )}
                      <Can permissions={["sale.hold"]}>
                        <div className="actions">
                          <form
                            className="actions"
                            onSubmit={(event) =>
                              edit(
                                event,
                                `bookings/${entry.id}`,
                                (data) => ({
                                  status: "SEATED",
                                  tableId: data.get("tableId") || undefined,
                                }),
                                "PATCH",
                              )
                            }
                          >
                            {!entry.tableId && (
                              <label>
                                Seat at
                                <select name="tableId" required>
                                  <option value="">Choose table</option>
                                  {floor.tables
                                    .filter(
                                      (item) =>
                                        status(item) === "VACANT" &&
                                        item.seats >= entry.partySize,
                                    )
                                    .map((item) => (
                                      <option value={item.id} key={item.id}>
                                        {item.area} · {item.name}
                                      </option>
                                    ))}
                                </select>
                              </label>
                            )}
                            <button disabled={busy}>Mark seated</button>
                          </form>
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() =>
                              void change(`bookings/${entry.id}`, () => ({
                                status: "CANCELLED",
                              }))
                            }
                          >
                            Cancel booking
                          </button>
                          {entry.confirmation?.status === "FAILED" && (
                            <button
                              type="button"
                              className="secondary"
                              disabled={busy}
                              onClick={() =>
                                void change(
                                  `bookings/${entry.id}/retry-confirmation`,
                                  () => ({}),
                                  "POST",
                                )
                              }
                            >
                              Retry confirmation email
                            </button>
                          )}
                        </div>
                      </Can>
                    </article>
                  ))}
              </section>
            ))}
          </section>
          <Can permissions={["sale.hold"]}>
            <section className="card">
              <h3>Add guest</h3>
              <form
                className="form"
                onSubmit={(event) =>
                  edit(event, "bookings", (data) => ({
                    guest: data.get("guest"),
                    partySize: Number(data.get("partySize")),
                    tableId: data.get("tableId") || undefined,
                    confirmationEmail:
                      data.get("confirmationEmail") || undefined,
                    confirmationPhone:
                      data.get("confirmationPhone") || undefined,
                    startsAt: new Date(
                      `${data.get("startsAt")}:00+03:00`,
                    ).toISOString(),
                    endsAt: new Date(
                      `${data.get("endsAt")}:00+03:00`,
                    ).toISOString(),
                  }))
                }
              >
                <label>
                  Guest name
                  <input name="guest" required maxLength={120} />
                </label>
                <label>
                  Party size
                  <input
                    name="partySize"
                    type="number"
                    min={1}
                    max={100}
                    defaultValue={2}
                    required
                  />
                </label>
                <label>
                  Table
                  <select name="tableId">
                    <option value="">Add to waiting list</option>
                    {floor.tables
                      .filter((item) => item.status !== "OUT_OF_SERVICE")
                      .map((item) => (
                        <option value={item.id} key={item.id}>
                          {item.area} · {item.name} ({item.seats})
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  Starts (Nairobi)
                  <input name="startsAt" type="datetime-local" required />
                </label>
                <label>
                  Reservation email (optional)
                  <input
                    name="confirmationEmail"
                    type="email"
                    maxLength={254}
                  />
                </label>
                <label>
                  Ends (Nairobi)
                  <input name="endsAt" type="datetime-local" required />
                </label>
                {floor.smsAvailable && (
                  <label>
                    Reservation SMS (optional)
                    <input
                      name="confirmationPhone"
                      type="tel"
                      maxLength={25}
                      placeholder="0712 345 678"
                    />
                  </label>
                )}
                <button disabled={busy}>Save booking</button>
              </form>
            </section>
          </Can>
        </div>
      )}
      {section === "Dispatch" && floor && (
        <section className="card">
          <h3>Delivery dispatch</h3>
          <Can permissions={["customer.read", "sale.read"]}>
            <DeliveryLookup key={root} root={root} />
          </Can>
          {!deliveries && !readError && (
            <p role="status">Loading deliveries…</p>
          )}
          {deliveries?.length === 0 && (
            <p>No open deliveries at this outlet.</p>
          )}
          <div className="restaurant-ticket-grid">
            {deliveries?.map((order) => {
              const delivery = order.restaurantDelivery;
              const driver = floor.waiters.find(
                (person) => person.id === delivery?.driverId,
              );
              const released = Boolean(
                delivery?.dispatchedAt || order.orderStage === "FULFILLED",
              );
              return (
                <article className="restaurant-record" key={order.id}>
                  <strong>
                    {order.orderReference ?? order.id.slice(0, 8)}
                  </strong>
                  {order.customerName && <span>{order.customerName}</span>}
                  <span>
                    {delivery?.deliveredAt
                      ? `Delivered ${time.format(new Date(delivery.deliveredAt))}`
                      : delivery?.dispatchedAt
                        ? `Dispatched ${time.format(new Date(delivery.dispatchedAt))}`
                        : (kitchen[order.orderStage as keyof typeof kitchen] ??
                          "Awaiting preparation")}
                  </span>
                  {delivery && (
                    <div>
                      <p>
                        {driver?.name ?? "Assigned driver"} · {delivery.address}
                      </p>
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(delivery.address)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open directions
                      </a>
                    </div>
                  )}
                  {!released && (
                    <Can permissions={["sale.hold"]}>
                      <form
                        key={delivery?.updatedAt ?? "unassigned"}
                        className="form"
                        onSubmit={(event) => {
                          const dispatch =
                            (
                              event.nativeEvent as SubmitEvent
                            ).submitter?.getAttribute("value") === "dispatch";
                          edit(
                            event,
                            `delivery/${order.id}`,
                            (data) => ({
                              address: data.get("address"),
                              driverId: data.get("driverId"),
                              dispatch,
                            }),
                            "PATCH",
                          );
                        }}
                      >
                        <label>
                          Delivery address
                          <input
                            name="address"
                            defaultValue={delivery?.address}
                            required
                            minLength={4}
                            maxLength={400}
                          />
                        </label>
                        <label>
                          Driver
                          <select
                            name="driverId"
                            defaultValue={delivery?.driverId ?? ""}
                            required
                          >
                            <option value="">Choose staff member</option>
                            {floor.waiters.map((person) => (
                              <option key={person.id} value={person.id}>
                                {person.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="actions">
                          <button
                            type="submit"
                            className="secondary"
                            disabled={busy}
                          >
                            Save assignment
                          </button>
                          <button
                            type="submit"
                            value="dispatch"
                            disabled={busy || order.orderStage !== "READY"}
                          >
                            Dispatch
                          </button>
                        </div>
                      </form>
                    </Can>
                  )}
                  {delivery?.dispatchedAt && !delivery.deliveredAt && (
                    <Can permissions={["sale.cancel_draft"]}>
                      <details>
                        <summary>Record failed delivery</summary>
                        <form
                          className="form"
                          onSubmit={async (event) => {
                            event.preventDefault();
                            if (busy) return;
                            const reason = new FormData(
                              event.currentTarget,
                            ).get("reason");
                            setBusy(true);
                            setError("");
                            try {
                              await api(`${base}/sales/${order.id}/cancel`, {
                                method: "POST",
                                body: JSON.stringify({
                                  reason,
                                  deliveryReturned: true,
                                }),
                              });
                              setRefresh((value) => value + 1);
                            } catch (cause) {
                              setError(message(cause));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          <label>
                            Reason{" "}
                            <input
                              name="reason"
                              minLength={2}
                              maxLength={500}
                              required
                            />
                          </label>
                          <button
                            type="submit"
                            className="secondary"
                            disabled={busy}
                          >
                            Cancel returned order
                          </button>
                        </form>
                      </details>
                    </Can>
                  )}
                  <button type="button" onClick={() => setBoard(order.id)}>
                    Open ticket
                  </button>
                </article>
              );
            })}
          </div>
        </section>
      )}
      {section === "Kitchen" && floor && (
        <section className="card">
          <nav className="restaurant-tabs" aria-label="Kitchen stages">
            {Object.entries(kitchen).map(([key, value]) => (
              <button
                className="secondary"
                type="button"
                key={key}
                aria-pressed={key === stage}
                onClick={() => {
                  if (stage === key) return;
                  setStage(key as keyof typeof kitchen);
                  setPage(1);
                }}
              >
                {value}
              </button>
            ))}
          </nav>
          <div className="actions">
            <label>
              Kitchen station
              <select
                value={station}
                onChange={(event) => {
                  setStation(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">All stations</option>
                {[
                  ...new Set([
                    ...(kitchenResult?.queue.stations ?? []),
                    ...(station ? [station] : []),
                  ]),
                ].map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <Can permissions={["organization.update"]}>
              <button
                type="button"
                className="secondary"
                aria-expanded={configureKitchen}
                onClick={() => setConfigureKitchen((value) => !value)}
              >
                Configure stations
              </button>
            </Can>
          </div>
          {configureKitchen && (
            <Can permissions={["organization.update"]}>
              <KitchenStationSettings
                key={root}
                root={root}
                onSaved={() => setRefresh((value) => value + 1)}
              />
            </Can>
          )}
          {!kitchenQueue && !readError && (
            <p role="status">Loading kitchen tickets…</p>
          )}
          {kitchenQueue?.items.length === 0 && (
            <p>No tickets for this stage and station.</p>
          )}
          <div className="restaurant-ticket-grid">
            {kitchenQueue?.items.map((ticket) => (
              <article className="restaurant-record" key={ticket.id}>
                <strong>
                  {ticket.orderReference ?? ticket.id.slice(0, 8)} ·{" "}
                  {ticket.orderChannel}
                </strong>
                <ul>
                  {ticket.items.map((item) => (
                    <li key={item.id}>
                      {item.quantity} × {item.productNameSnapshot}
                      {item.variantNameSnapshot
                        ? ` · ${item.variantNameSnapshot}`
                        : ""}
                      {!station ? ` · ${item.kitchenStation ?? "General"}` : ""}
                      {["PLACED", "IN_PROGRESS"].includes(stage) && (
                        <Can permissions={["sale.hold"]}>
                          <form
                            className="restaurant-station-action"
                            key={item.kitchenStation ?? "General"}
                            onSubmit={(event) =>
                              edit(
                                event,
                                `kitchen/${ticket.id}/items/${item.id}`,
                                (data) => ({
                                  station: data.get("station") || null,
                                  previousStation: item.kitchenStation,
                                }),
                                "PATCH",
                              )
                            }
                          >
                            <select
                              aria-label={`Station for ${item.productNameSnapshot}`}
                              name="station"
                              defaultValue={item.kitchenStation ?? ""}
                            >
                              <option value="">General</option>
                              {kitchenQueue.configuredStations.map((name) => (
                                <option key={name}>{name}</option>
                              ))}
                              {item.kitchenStation &&
                                !kitchenQueue.configuredStations.includes(
                                  item.kitchenStation,
                                ) && (
                                  <option disabled>
                                    {item.kitchenStation}
                                  </option>
                                )}
                            </select>
                            <button
                              type="submit"
                              disabled={busy}
                              className="secondary"
                            >
                              Move
                            </button>
                          </form>
                        </Can>
                      )}
                    </li>
                  ))}
                </ul>
                {ticket.notes && <p>{ticket.notes}</p>}
                <div className="actions">
                  <button type="button" onClick={() => setBoard(ticket.id)}>
                    Open ticket
                  </button>
                  <Link
                    className="button-link secondary"
                    href={`/pos/orders/${ticket.id}`}
                  >
                    Print KOT
                  </Link>
                </div>
              </article>
            ))}
          </div>
          {!!kitchenQueue && (kitchenQueue.total > 24 || page > 1) && (
            <div className="actions">
              <button disabled={page === 1} onClick={() => setPage(page - 1)}>
                Previous
              </button>
              <span>Page {page}</span>
              <button
                disabled={page * 24 >= kitchenQueue.total}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </section>
      )}
      {section === "Receipts" && floor && (
        <section className="card">
          {!records ? (
            <p role="status">Loading tickets…</p>
          ) : !records.items.length ? (
            <p>No matching tickets.</p>
          ) : (
            <div className="restaurant-ticket-grid">
              {records.items.map((item) => (
                <article key={item.id} className="restaurant-record">
                  <strong>
                    {item.invoiceNumber ??
                      item.orderReference ??
                      item.id.slice(0, 8)}
                  </strong>
                  <span>
                    {item.orderChannel ?? "Counter"} · {item._count.items} lines
                    · {formatMinorCurrency(item.totalMinor)}
                  </span>
                  <div className="actions">
                    <Link
                      className="button-link secondary"
                      href={`/sales/${item.id}`}
                    >
                      Sale details
                    </Link>
                    <Can permissions={["receipt.print"]}>
                      <Link
                        className="button-link secondary"
                        href={`/sales/${item.id}/receipt`}
                      >
                        Open receipt
                      </Link>
                    </Can>
                  </div>
                </article>
              ))}
            </div>
          )}
          {records && records.total > 24 && (
            <div className="actions">
              <button
                disabled={page === 1}
                onClick={() => {
                  setRecords(undefined);
                  setPage(page - 1);
                }}
              >
                Previous
              </button>
              <span>Page {page}</span>
              <button
                disabled={page * 24 >= records.total}
                onClick={() => {
                  setRecords(undefined);
                  setPage(page + 1);
                }}
              >
                Next
              </button>
            </div>
          )}
        </section>
      )}
      {board && organization && branch && (
        <PosOrderBoard
          organizationId={organization}
          branchId={branch}
          title="Restaurant ticket"
          initialOrderId={board}
          onPaid={() => setRefresh((value) => value + 1)}
          onClose={() => {
            setBoard(undefined);
            setRefresh((value) => value + 1);
          }}
        />
      )}
    </div>
  );
}

function ManagementBrief({ root }: { root: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const yesterday = new Date(Date.now() + 3 * 3_600_000 - 86_400_000)
    .toISOString()
    .slice(0, 10);
  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const date = new FormData(event.currentTarget).get("date");
    setSummary("");
    setError("");
    setBusy(true);
    try {
      const response = await api<{ message: string }>(
        `${root}/management-brief`,
        {
          method: "POST",
          body: JSON.stringify({ date }),
        },
      );
      setSummary(response.message);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card">
      <h3>Notify managers</h3>
      <form className="actions" onSubmit={publish}>
        <label>
          Reporting day (Nairobi){" "}
          <input
            name="date"
            type="date"
            defaultValue={yesterday}
            max={yesterday}
            required
          />
        </label>
        <button disabled={busy}>Publish daily summary</button>
      </form>
      {summary && (
        <p role="status">
          {summary} <Link href="/alerts">See operational alerts</Link>
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

type RewardsPolicy = {
  loyaltyEnabled: boolean;
  loyaltyStepMinor: number;
  loyaltyPointsPerStep: number;
  loyaltyExpiryDays: number | null;
};

function LoyaltyPolicy({ root }: { root: string }) {
  const [policy, setPolicy] = useState<RewardsPolicy>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const path = `${root}/loyalty-policy`;
  useEffect(() => {
    const abort = new AbortController();
    void api<RewardsPolicy>(path, { signal: abort.signal, cache: "no-store" })
      .then((settings) => {
        if (!abort.signal.aborted) setPolicy(settings);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(message(cause));
      });
    return () => abort.abort();
  }, [path]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working) return;
    const data = new FormData(event.currentTarget);
    setWorking(true);
    setError("");
    setNotice("");
    try {
      const saved = await api<RewardsPolicy>(path, {
        method: "PATCH",
        body: JSON.stringify({
          loyaltyEnabled: data.has("enabled"),
          loyaltyStepMinor: Math.round(Number(data.get("step")) * 100),
          loyaltyPointsPerStep: Number(data.get("points")),
          loyaltyExpiryDays: data.get("expiry")
            ? Number(data.get("expiry"))
            : null,
        }),
      });
      setPolicy(saved);
      setNotice("Reward rules saved for future awards.");
    } catch (cause) {
      setError(message(cause));
    } finally {
      setWorking(false);
    }
  }
  return (
    <section className="card">
      <h3>Loyalty points</h3>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {policy && (
        <form className="form" onSubmit={save}>
          <fieldset disabled={working} className="form">
            <legend>Earning rules</legend>
            <label>
              <input
                type="checkbox"
                name="enabled"
                defaultChecked={policy.loyaltyEnabled}
              />{" "}
              Award points on eligible paid sales
            </label>
            <label>
              Spend per step (KES){" "}
              <input
                name="step"
                type="number"
                min="1"
                max="21474836.47"
                step="0.01"
                defaultValue={(policy.loyaltyStepMinor / 100).toFixed(2)}
                required
              />
            </label>
            <label>
              Points per step{" "}
              <input
                name="points"
                type="number"
                min={1}
                max={100}
                defaultValue={policy.loyaltyPointsPerStep}
                required
              />
            </label>
            <label>
              Expiry in days (optional){" "}
              <input
                name="expiry"
                type="number"
                min={1}
                max={3650}
                defaultValue={policy.loyaltyExpiryDays ?? ""}
              />
            </label>
            <button type="submit">Save reward rules</button>
          </fieldset>
        </form>
      )}
    </section>
  );
}

function KitchenStationSettings({
  root,
  onSaved,
}: {
  root: string;
  onSaved: () => void;
}) {
  const [data, setData] = useState<KitchenRoutes>();
  const [categoryId, setCategoryId] = useState("");
  const [station, setStation] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void api<KitchenRoutes>(`${root}/kitchen-routes`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then(setData)
      .catch((cause) => {
        if (!abort.signal.aborted) setError(message(cause));
      });
    return () => abort.abort();
  }, [root]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !categoryId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const route = await api<{ categoryId: string; station: string | null }>(
        `${root}/kitchen-routes/${categoryId}`,
        {
          method: "PATCH",
          body: JSON.stringify({ station: station.trim() || null }),
        },
      );
      setData(
        (current) =>
          current && {
            ...current,
            routes: [
              ...current.routes.filter(
                (item) => item.categoryId !== route.categoryId,
              ),
              ...(route.station
                ? [{ categoryId: route.categoryId, station: route.station }]
                : []),
            ],
          },
      );
      setNotice(
        route.station
          ? `New orders will route this category to ${route.station}.`
          : "New orders will route this category to General.",
      );
      onSaved();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={save}>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <label>
        Menu category
        <select
          required
          disabled={busy || !data}
          value={categoryId}
          onChange={(event) => {
            const id = event.target.value;
            setCategoryId(id);
            setStation(
              data?.routes.find((route) => route.categoryId === id)?.station ??
                "",
            );
            setNotice("");
          }}
        >
          <option value="">Choose a category</option>
          {data?.categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.parent ? `${category.parent.name} / ` : ""}
              {category.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Station name
        <input
          value={station}
          disabled={busy || !categoryId}
          maxLength={40}
          placeholder="General"
          list="existing-kitchen-stations"
          onChange={(event) => setStation(event.target.value)}
        />
        <datalist id="existing-kitchen-stations">
          {[...new Set(data?.routes.map((route) => route.station))].map(
            (name) => (
              <option key={name} value={name} />
            ),
          )}
        </datalist>
      </label>
      <button disabled={busy || !categoryId}>Save routing</button>
    </form>
  );
}

function DeliveryLookup({ root }: { root: string }) {
  const [history, setHistory] = useState<DeliveryCustomerHistory>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <details>
      <summary>Find a delivery customer by phone</summary>
      <form
        className="actions"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const phone = new FormData(event.currentTarget).get("phone");
          setBusy(true);
          setError("");
          setHistory(undefined);
          try {
            setHistory(
              await api<DeliveryCustomerHistory>(
                `${root}/delivery/customer-lookup`,
                {
                  method: "POST",
                  body: JSON.stringify({ phone }),
                },
              ),
            );
          } catch (cause) {
            setError(message(cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Customer phone{" "}
          <input
            name="phone"
            type="tel"
            required
            minLength={9}
            maxLength={25}
            placeholder="0712 345 678"
          />
        </label>
        <button type="submit" disabled={busy}>
          Look up customer
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {history && (
        <>
          <p role="status">
            {history.customers.length
              ? history.customers.map((customer) => customer.name).join(", ")
              : "No active customer profile found."}
          </p>
          {!history.orders.length && (
            <p>No completed deliveries for this number at this outlet.</p>
          )}
          {history.orders.map((order) => (
            <article key={order.id} className="restaurant-record">
              <Link href={`/sales/${order.id}`}>
                {order.invoiceNumber ?? order.orderReference ?? "View sale"}
              </Link>
              <span>
                {order.customerName} · {time.format(new Date(order.createdAt))}{" "}
                · {formatMinorCurrency(order.totalMinor)}
              </span>
              {order.restaurantDelivery?.address && (
                <span>{order.restaurantDelivery.address}</span>
              )}
            </article>
          ))}
        </>
      )}
    </details>
  );
}
