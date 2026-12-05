"use client";

import { businessProfiles, orderStages } from "@allshops/contracts";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { api } from "../lib/api";
import { formatMinorCurrency } from "../lib/catalogue";
import type { Paged, Sale, SaleSummary } from "../lib/sales";
import { Can } from "./permission-context";
import type { RestaurantTable } from "../lib/restaurant";

type Workflow = NonNullable<(typeof businessProfiles)[string]["workflow"]>;
const pageSize = 24;
const errorText = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "The register could not finish this action. Try again.";
const ticketNumber = (id: string) => id.slice(0, 8).toUpperCase();

function OrderDialog({
  title,
  children,
  onClose,
  busy,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="pos-order-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="pos-order-dialog-heading">
        <h2>{title}</h2>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={onClose}
        >
          Close
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function PlaceOrderDialog({
  workflow,
  total,
  currency,
  busy,
  error,
  onClose,
  onPlace,
  tables,
  initialTable,
}: {
  workflow: Workflow;
  total: number;
  currency: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  tables?: RestaurantTable[];
  initialTable?: string | null;
  onPlace: (details: {
    channel: string;
    reference: string;
    notes: string;
    restaurantTableId?: string;
  }) => Promise<void>;
}) {
  const [channel, setChannel] = useState(workflow.channels[0] ?? "");
  const [tableId, setTableId] = useState(initialTable ?? "");
  const useTable =
    channel === "Dine-in" &&
    !!tables?.some(
      (table) =>
        table.id === tableId &&
        !table.sales.length &&
        ["VACANT", "RESERVED", "OCCUPIED"].includes(table.status),
    );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (channel === "Dine-in" && tableId && !useTable) return;
    const form = new FormData(event.currentTarget);
    void onPlace({
      channel: String(form.get("channel")),
      reference: useTable ? "Dine-in" : String(form.get("reference")),
      notes: String(form.get("notes")),
      restaurantTableId: useTable ? tableId : undefined,
    });
  }
  return (
    <OrderDialog
      title={`Place ${workflow.ticket.toLowerCase()}`}
      onClose={onClose}
      busy={busy}
    >
      <form className="form" onSubmit={submit}>
        <p className="pos-order-money">
          {formatMinorCurrency(total, currency)}
        </p>
        <label>
          Order type
          <select
            name="channel"
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
          >
            {workflow.channels.map((channel) => (
              <option key={channel}>{channel}</option>
            ))}
          </select>
        </label>
        {channel === "Dine-in" && !!tables?.length && (
          <label>
            Floor table
            <select
              value={tableId}
              onChange={(event) => setTableId(event.target.value)}
            >
              <option value="">Enter a table reference manually</option>
              {tables.map((table) => {
                const available =
                  !table.sales.length &&
                  ["VACANT", "RESERVED", "OCCUPIED"].includes(table.status);
                return (
                  <option key={table.id} value={table.id} disabled={!available}>
                    {table.area} · {table.name} · {table.seats} seats
                    {available ? "" : " (unavailable)"}
                  </option>
                );
              })}
            </select>
          </label>
        )}
        {!useTable && (
          <label>
            {workflow.reference}
            <input
              name="reference"
              placeholder={workflow.example}
              required
              maxLength={120}
              autoFocus
            />
          </label>
        )}
        <label>
          Instructions <small>(optional)</small>
          <textarea name="notes" rows={3} maxLength={1000} />
        </label>
        <p className="muted">
          The order enters the queue unpaid. Take payment after handover.
        </p>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {channel === "Dine-in" && tableId && !useTable && (
          <p role="status">Choose an available table, or clear the selection to enter a table reference.</p>
        )}
        <button type="submit" disabled={busy || (channel === "Dine-in" && !!tableId && !useTable)}>
          {busy ? "Placing order…" : "Place order"}
        </button>
      </form>
    </OrderDialog>
  );
}

export function PosOrderBoard({
  organizationId,
  branchId,
  title,
  onClose,
  onPaid,
  initialOrderId,
}: {
  organizationId: string;
  branchId: string;
  title: string;
  onClose: () => void;
  onPaid: (sale: Sale) => void;
  initialOrderId?: string;
}) {
  const base = `/organizations/${organizationId}`;
  const [page, setPage] = useState(1);
  const [queue, setQueue] = useState<Paged<SaleSummary>>();
  const [selected, setSelected] = useState<Sale>();
  const [paid, setPaid] = useState<Sale>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [method, setMethod] = useState("CASH");
  const [cash, setCash] = useState("");
  const [reference, setReference] = useState("");
  const [voidReason, setVoidReason] = useState("");
  const paymentAttempt = useRef<{ payload: string; key: string }>(null);
  const billAttempt = useRef<{ payload: string; key: string }>(null);
  const [billNotice, setBillNotice] = useState("");

  function editBill(event: FormEvent<HTMLFormElement>, action: "split" | "merge") {
    event.preventDefault();
    if (!selected) return;
    const form = new FormData(event.currentTarget);
    const body = JSON.stringify(action === "merge" ? { sourceId: form.get("sourceId") } : {
      lines: selected.items.flatMap((item) => {
        const quantity = String(form.get(item.id) ?? "");
        return Number(quantity) > 0 ? [{ itemId: item.id, quantity }] : [];
      }),
    });
    if (action === "split" && JSON.parse(body).lines.length === 0) {
      setError("Enter a quantity to move onto the new check.");
      return;
    }
    const path = `${base}/pos/orders/${selected.id}/${action}`;
    const payload = `${path}:${body}`;
    if (billAttempt.current?.payload !== payload) billAttempt.current = { payload, key: crypto.randomUUID() };
    const key = billAttempt.current.key;
    void act(async () => {
      if (action === "split") {
        const result = await api<{ original: Sale; split: Sale }>(path, {
          method: "POST", headers: { "Idempotency-Key": key }, body,
        });
        setSelected(result.split);
        setBillNotice("New check opened. Settle it from this screen, then return to the original check.");
      } else {
        const result = await api<Sale>(path, { method: "POST", headers: { "Idempotency-Key": key }, body });
        setSelected(result);
        setBillNotice("Bills merged into this check.");
      }
      billAttempt.current = null;
      await load();
    });
  }

  useEffect(() => {
    if (!initialOrderId) return;
    const abort = new AbortController();
    void api<Sale>(`${base}/sales/${initialOrderId}`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then(setSelected)
      .catch((cause) => {
        if (!abort.signal.aborted) setError(errorText(cause));
      });
    return () => abort.abort();
  }, [base, initialOrderId]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const next = await api<Paged<SaleSummary>>(
          `${base}/pos/orders?branchId=${branchId}&page=${page}&pageSize=${pageSize}`,
          { signal, cache: "no-store" },
        );
        if (next.items.length === 0 && page > 1) setPage(page - 1);
        else setQueue(next);
      } catch (cause) {
        if (!signal?.aborted) setError(errorText(cause));
      }
    },
    [base, branchId, page],
  );

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    const timer = window.setInterval(() => void load(abort.signal), 12_000);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, [load]);

  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function openOrder(id: string) {
    void act(async () => {
      const sale = await api<Sale>(`${base}/sales/${id}`, {
        cache: "no-store",
      });
      if (sale.status !== "HELD" || !sale.orderStage) {
        await load();
        throw new Error(
          "This order is no longer open. The queue has been refreshed.",
        );
      }
      setSelected(sale);
      setMethod("CASH");
      setCash("");
      setReference("");
    });
  }

  function advance() {
    if (!selected?.orderStage) return;
    void act(async () => {
      const updated = await api<Sale>(
        `${base}/pos/orders/${selected.id}/advance`,
        {
          method: "POST",
          body: JSON.stringify({ from: selected.orderStage }),
        },
      );
      setSelected(updated);
      await load();
    });
  }

  function cancel() {
    if (!selected) return;
    const requiresReason = selected.orderCategory === "RESTAURANT_CAFE";
    if (requiresReason && voidReason.trim().length < 2) {
      setError("Enter a reason to void this kitchen ticket.");
      return;
    }
    if (!window.confirm("Cancel this unpaid order?")) return;
    void act(async () => {
      await api(`${base}/sales/${selected.id}/cancel`, {
        method: "POST",
        body: requiresReason
          ? JSON.stringify({ reason: voidReason })
          : undefined,
      });
      setSelected(undefined);
      setVoidReason("");
      await load();
    });
  }

  function voidItem(itemId: string) {
    if (!selected) return;
    if (voidReason.trim().length < 2) {
      setError("Enter a reason to void this item.");
      return;
    }
    void act(async () => {
      const updated = await api<Sale>(
        `${base}/pos/orders/${selected.id}/items/${itemId}/void`,
        {
          method: "POST",
          body: JSON.stringify({ reason: voidReason }),
        },
      );
      setSelected(updated);
      setVoidReason("");
      await load();
    });
  }

  function pay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const total = selected.totalMinor;
    const split = total > 0 && method === "SPLIT";
    const cashPortion = Math.round(Number(cash) * 100);
    if (
      split &&
      (!Number.isSafeInteger(cashPortion) ||
        cashPortion <= 0 ||
        cashPortion >= total ||
        !reference.trim())
    ) {
      setError(
        "Enter a cash portion below the total and the card terminal approval reference.",
      );
      return;
    }
    const tender =
      method === "CASH" && cash.trim() ? Math.round(Number(cash) * 100) : total;
    if (!Number.isSafeInteger(tender) || tender < total) {
      setError("The amount received must cover the order total.");
      return;
    }
    const payment =
      method === "MPESA"
        ? {
            method: "OTHER",
            reference: `M-PESA MANUAL:${reference.trim().toUpperCase()}`,
          }
        : method === "CARD"
          ? { method, reference: `LOCAL:${reference.trim()}` }
          : { method };
    const body = JSON.stringify({
      payments: split
        ? [
            { method: "CASH", amountMinor: cashPortion },
            {
              method: "CARD",
              amountMinor: total - cashPortion,
              reference: `LOCAL:${reference.trim()}`,
            },
          ]
        : total
          ? [{ ...payment, amountMinor: tender }]
          : [],
    });
    const payload = `${selected.id}:${body}`;
    if (paymentAttempt.current?.payload !== payload)
      paymentAttempt.current = { payload, key: crypto.randomUUID() };
    const key = paymentAttempt.current.key;
    void act(async () => {
      const completed = await api<Sale>(
        `${base}/sales/${selected.id}/complete`,
        {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body,
        },
      );
      setPaid(completed);
      setSelected(undefined);
      onPaid(completed);
      await load();
    });
  }

  const workflow = (category?: string | null) =>
    category ? businessProfiles[category]?.workflow : undefined;
  const selectedWorkflow = workflow(selected?.orderCategory);
  const stageIndex = selected?.orderStage
    ? orderStages.indexOf(selected.orderStage)
    : -1;
  const cashChange =
    selected && method === "CASH" && cash
      ? Math.max(0, Math.round(Number(cash) * 100) - selected.totalMinor)
      : 0;
  return (
    <OrderDialog title={title} onClose={onClose} busy={busy}>
      {billNotice && <p role="status" className="notice">{billNotice}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {paid ? (
        <div className="pos-order-detail">
          <h3>Payment complete</h3>
          <p className="pos-order-money">
            {formatMinorCurrency(paid.totalMinor, paid.currency)}
          </p>
          <p>
            {paid.invoiceNumber}
            {paid.changeMinor > 0
              ? ` · Give ${formatMinorCurrency(paid.changeMinor, paid.currency)} change`
              : ""}
          </p>
          <div className="actions">
            <Can permissions={["receipt.print"]}>
              <Link
                className="button-link"
                href={`/sales/${paid.id}/receipt`}
                target="_blank"
                rel="opener"
              >
                Open receipt
              </Link>
            </Can>
            <button
              type="button"
              className="secondary"
              onClick={() => setPaid(undefined)}
            >
              Back to orders
            </button>
          </div>
        </div>
      ) : selected ? (
        <div className="pos-order-detail">
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setSelected(undefined);
                setError("");
              }}
            >
              Back to queue
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => openOrder(selected.id)}
            >
              Refresh ticket
            </button>
            <Link
              className="button-link secondary"
              href={`/pos/orders/${selected.id}`}
              target="_blank"
              rel="opener"
            >
              Print {selectedWorkflow?.ticket.toLowerCase() ?? "ticket"}
            </Link>
            {selected.orderCategory === "RESTAURANT_CAFE" && (
              <Link
                className="button-link secondary"
                href={`/pos/orders/${selected.id}?view=guest-check`}
                target="_blank"
                rel="opener"
              >
                Guest check
              </Link>
            )}
          </div>
          <h3>{selected.orderReference}</h3>
          <p>
            #{ticketNumber(selected.id)} · {selected.orderChannel} ·{" "}
            {selectedWorkflow?.steps[stageIndex] ?? selected.orderStage}
          </p>
          {selected.notes && (
            <p className="pos-order-notes">{selected.notes}</p>
          )}
          {selected.orderCategory === "RESTAURANT_CAFE" &&
            selected.status === "HELD" &&
            selected.orderStage !== "FULFILLED" && (
              <Can permissions={["sale.cancel_draft"]}>
                <label>
                  Void reason
                  <input
                    value={voidReason}
                    onChange={(event) => setVoidReason(event.target.value)}
                    maxLength={500}
                  />
                </label>
              </Can>
            )}
          <ul className="pos-order-lines">
            {selected.items.map((item) => (
              <li key={item.id}>
                <span>
                  {item.quantity} × {item.productNameSnapshot}
                  {item.variantNameSnapshot
                    ? ` · ${item.variantNameSnapshot}`
                    : ""}
                  {item.staffProfile?.displayName
                    ? ` · ${item.staffProfile.displayName}`
                    : ""}
                </span>
                <strong>
                  {formatMinorCurrency(item.totalMinor, selected.currency)}
                </strong>
                {selected.orderCategory === "RESTAURANT_CAFE" &&
                  selected.status === "HELD" &&
                  selected.orderStage !== "FULFILLED" &&
                  selected.items.length > 1 && (
                    <Can permissions={["sale.cancel_draft"]}>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => voidItem(item.id)}
                        aria-label={`Void ${item.productNameSnapshot}`}
                      >
                        Void
                      </button>
                    </Can>
                  )}
              </li>
            ))}
          </ul>
          <p className="pos-order-money">
            {formatMinorCurrency(selected.totalMinor, selected.currency)}
          </p>
          {selected.orderCategory === "RESTAURANT_CAFE" && selected.status === "HELD" &&
            selected.orderStage === "FULFILLED" && !selected.splitFromSaleId && !selected.discountMinor && (
            <Can permissions={["sale.hold", "sale.create", "payment.record"]}>
              <details key={selected.id}><summary>Split or merge guest checks</summary>
                <form className="form" onSubmit={(event) => editBill(event, "split")}>
                  <p>Enter the quantity to move to a separate receipt. Leave the other quantities blank.</p>
                  {selected.items.map((item) => <label key={item.id}>
                    {item.productNameSnapshot}{item.variantNameSnapshot && ` · ${item.variantNameSnapshot}`}
                    <input name={item.id} type="number" min="0" max={item.quantity} step="0.0001" placeholder="0" disabled={busy} />
                  </label>)}
                  <button disabled={busy}>Create separate check</button>
                </form>
                <form className="form" onSubmit={(event) => editBill(event, "merge")}>
                  <label>Unpaid check to merge<select name="sourceId" required disabled={busy}>
                    <option value="">Choose a check</option>
                    {queue?.items.filter((item) => item.id !== selected.id && item.orderStage === "FULFILLED" &&
                      item.orderCategory === "RESTAURANT_CAFE" && item.orderChannel === selected.orderChannel &&
                      (!item.splitFromSaleId || item.splitFromSaleId === selected.id) && !item.discountMinor)
                      .map((item) => <option key={item.id} value={item.id}>{item.orderReference} · {ticketNumber(item.id)} · {formatMinorCurrency(item.totalMinor, item.currency)}</option>)}
                  </select></label>
                  <button disabled={busy}>Merge into this check</button>
                </form>
              </details>
            </Can>
          )}
          {selected.orderStage === "FULFILLED" ? (
            <Can permissions={["sale.create", "payment.record"]}>
              <form className="form" onSubmit={pay}>
                {selected.totalMinor > 0 && (
                  <>
                    <label>
                      Payment method
                      <select
                        value={method}
                        disabled={busy}
                        onChange={(event) => {
                          setMethod(event.target.value);
                          setCash("");
                          setReference("");
                        }}
                      >
                        <option value="CASH">Cash</option>
                        <option value="CARD">Local bank card</option>
                        <option value="MPESA">M-Pesa PayBill received</option>
                        {selected.orderCategory === "RESTAURANT_CAFE" && (
                          <option value="SPLIT">
                            Split cash and local card
                          </option>
                        )}
                      </select>
                    </label>
                    {method === "SPLIT" && (
                      <label>
                        Cash portion
                        <input
                          type="number"
                          min="0.01"
                          max={(selected.totalMinor - 1) / 100}
                          step="0.01"
                          value={cash}
                          onChange={(event) => setCash(event.target.value)}
                          required
                          disabled={busy}
                        />
                        <span>
                          Card portion{" "}
                          {formatMinorCurrency(
                            Math.max(
                              0,
                              selected.totalMinor -
                                Math.round(Number(cash) * 100),
                            ),
                            selected.currency,
                          )}
                        </span>
                      </label>
                    )}
                    {method === "CASH" ? (
                      <label>
                        Cash received
                        <input
                          type="number"
                          step="0.01"
                          min={selected.totalMinor / 100}
                          value={cash}
                          onChange={(event) => setCash(event.target.value)}
                          placeholder={(selected.totalMinor / 100).toFixed(2)}
                          disabled={busy}
                        />
                      </label>
                    ) : (
                      <label>
                        {method === "MPESA"
                          ? "Verified M-Pesa transaction code"
                          : "Terminal approval reference"}
                        <input
                          required
                          pattern={
                            method === "MPESA" ? "[A-Za-z0-9]{8,16}" : undefined
                          }
                          maxLength={80}
                          value={reference}
                          onChange={(event) => setReference(event.target.value)}
                          disabled={busy}
                        />
                      </label>
                    )}
                    {method === "MPESA" && (
                      <p className="muted">
                        Confirm the amount and transaction code in your PayBill
                        account before recording payment.
                      </p>
                    )}
                    {cashChange > 0 && (
                      <p>
                        Change due{" "}
                        <strong>
                          {formatMinorCurrency(cashChange, selected.currency)}
                        </strong>
                      </p>
                    )}
                  </>
                )}
                <button type="submit" disabled={busy}>
                  {busy ? "Recording…" : "Complete payment"}
                </button>
              </form>
            </Can>
          ) : (
            <div className="actions">
              <Can permissions={["sale.hold"]}>
                <button type="button" disabled={busy} onClick={advance}>
                  {selected.orderStage === "READY" &&
                  selected.orderCategory === "RESTAURANT_CAFE"
                    ? "Confirm served or delivered"
                    : `Mark ${selectedWorkflow?.steps[stageIndex + 1]?.toLowerCase() ?? "next stage"}`}
                </button>
              </Can>
              <Can permissions={["sale.cancel_draft"]}>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={cancel}
                >
                  Cancel order
                </button>
              </Can>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="pos-order-queue-toolbar">
            <p>
              {queue
                ? `${queue.total} open ${queue.total === 1 ? "order" : "orders"}`
                : "Loading orders…"}
            </p>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setError("");
                void load();
              }}
            >
              Refresh
            </button>
          </div>
          {queue?.items.length === 0 && (
            <p className="muted">
              Orders for this branch will appear here as soon as they’re placed.
            </p>
          )}
          <div className="pos-order-queue">
            {queue?.items.map((item) => {
              const stage = item.orderStage
                ? orderStages.indexOf(item.orderStage)
                : -1;
              return (
                <button
                  type="button"
                  key={item.id}
                  className="pos-order-card"
                  onClick={() => openOrder(item.id)}
                  disabled={busy}
                >
                  <span
                    className="pos-order-stage"
                    data-stage={item.orderStage}
                  >
                    {item.orderStage === "FULFILLED"
                      ? "Awaiting payment"
                      : (workflow(item.orderCategory)?.steps[stage] ??
                        item.orderStage)}
                  </span>
                  <strong>{item.orderReference}</strong>
                  <span>
                    {item.orderChannel} · #{ticketNumber(item.id)}
                  </span>
                  <span>
                    {item._count.items} lines ·{" "}
                    {formatMinorCurrency(item.totalMinor, item.currency)}
                  </span>
                </button>
              );
            })}
          </div>
          {queue && queue.total > pageSize && (
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </button>
              <span>Page {page}</span>
              <button
                type="button"
                className="secondary"
                disabled={page * pageSize >= queue.total}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </OrderDialog>
  );
}
