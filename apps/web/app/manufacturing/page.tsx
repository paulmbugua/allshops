"use client";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AppShell } from "../components/app-shell";
import { usePermissions } from "../components/permission-context";
import { api, apiCsv, apiPdf, selectedOrganization } from "../lib/api";
import "./surface.css";

type Product = {
  id: string;
  name: string;
  sku: string | null;
  unit: { symbol: string };
};
type Location = {
  id: string;
  branchId: string;
  name: string;
  branch: { name: string };
};
type Part = { productId: string; perUnit: string };
type Spec = {
  productId: string;
  product: Omit<Product, "id"> & { isActive: boolean };
  stage: string;
  recipe: Part[];
  revision: number;
  packMl: number | null;
  minAbvBps: number | null;
  maxAbvBps: number | null;
  stampRequired: boolean;
  permitRef: string | null;
};
type Options = { products: Product[]; locations: Location[]; specs: Spec[] };
type Batch = {
  id: string;
  code: string;
  productId: string;
  productName: string;
  status: string;
  locationId: string;
  branchId: string;
  planned: string;
  actual: string | null;
  equipmentRef: string | null;
  abvBps: number | null;
  alcoholLitres: string | null;
  netLitres: string | null;
  qualityRef: string | null;
  disposition: string | null;
  materialCostMinor: number | null;
  activationRef: string | null;
  snapshot: Omit<Spec, "product" | "productId">;
};
type Detail = Batch & {
  inputs: {
    movementId: string;
    quantity: string;
    movement: { product: { name: string } };
    lot: {
      id: string;
      code: string;
      supplierLot: string | null;
      status: string;
    };
  }[];
  events: {
    id: string;
    action: string;
    details: string | null;
    createdAt: string;
  }[];
  lot: { id: string; code: string; status: string } | null;
};
type Lot = {
  id: string;
  productId: string;
  code: string;
  supplierLot: string | null;
  intakeRef: string | null;
  expiry: string | null;
  batchId: string | null;
  status: string;
  stock: { locationId: string; quantity: string }[];
};
type Stamp = {
  id: string;
  branchId: string;
  productId: string;
  egmsPack: string;
  received: number;
  applied: number;
  damaged: number;
  returned: number;
};
type Page<T> = { items: T[]; total: number; page: number };
type Trace = {
  allocations: {
    quantity: string;
    movement: {
      movementType: string;
      occurredAt: string;
      location: { name: string };
      referenceId: string | null;
    };
  }[];
  sales: { id: string; invoiceNumber: string; customerName: string | null }[];
  purchases: {
    id: string;
    purchaseNumber: string;
    supplier: { name: string };
    supplierInvoiceNumber: string | null;
  }[];
  batches: { id: string; code: string; status: string }[];
  transfers: { id: string; transferNumber: string; status: string }[];
};
const statusText: Record<string, string> = {
  DRAFT: "Planned",
  RUNNING: "In production",
  QC_HOLD: "Quality hold",
  RELEASED: "Released",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
  RECALLED: "Recalled",
};
const friendly = (value: unknown) =>
  value instanceof Error ? value.message : "The operation failed.";
const num = (form: FormData, name: string) =>
  form.get(name) ? Number(form.get(name)) : undefined;
const percent = (form: FormData, name: string) =>
  form.get(name) ? Math.round(Number(form.get(name)) * 100) : undefined;
const val = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();
const query = (params: Record<string, string>) =>
  new URLSearchParams(
    Object.entries(params).filter(([, value]) => value),
  ).toString();
const remaining = (stamp: Stamp) =>
  stamp.received - stamp.applied - stamp.damaged - stamp.returned;
const label = (value: string) =>
  statusText[value] ?? value.replaceAll("_", " ").toLowerCase();

function useData<T>(url: string, revision = 0) {
  const [data, set] = useState<{ url: string; value?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void api<T>(url, { signal: controller.signal, cache: "no-store" })
      .then((value) => {
        if (!controller.signal.aborted) set({ url, value });
      })
      .catch((error) => {
        if (!controller.signal.aborted) set({ url, error: friendly(error) });
      });
    return () => controller.abort();
  }, [url, revision]);
  return data?.url === url ? data : undefined;
}

function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function ActionForm({
  path,
  title,
  children,
  encode,
  method = "POST",
  done,
  caption,
  disabled,
}: {
  path: string;
  title: string;
  children: ReactNode;
  encode: (data: FormData) => unknown;
  method?: string;
  done: (result: unknown) => void;
  caption?: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api(path, {
        method,
        body: JSON.stringify(encode(new FormData(event.currentTarget))),
      });
      setNotice("Saved.");
      done(result);
    } catch (error) {
      setError(friendly(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="form factory-form" onSubmit={submit}>
      <fieldset disabled={busy} className="form">
        <legend>{title}</legend>
        {caption && <p>{caption}</p>}
        {children}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        <button disabled={disabled}>{busy ? "Saving…" : title}</button>
      </fieldset>
    </form>
  );
}

function Qty({
  name,
  title,
  optional = false,
  whole = false,
  value,
}: {
  name: string;
  title: string;
  optional?: boolean;
  whole?: boolean;
  value?: string | number;
}) {
  return (
    <label>
      {title}
      <input
        name={name}
        required={!optional}
        type="number"
        inputMode={whole ? "numeric" : "decimal"}
        step={whole ? "1" : "0.0001"}
        min={whole ? 1 : 0.0001}
        max={999999999}
        defaultValue={value}
      />
    </label>
  );
}
function Note({
  title = "Notes",
  required = false,
}: {
  title?: string;
  required?: boolean;
}) {
  return (
    <label>
      {title}
      <textarea
        name="note"
        rows={3}
        minLength={2}
        maxLength={2000}
        required={required}
      />
    </label>
  );
}
function Locations({
  rows,
  name = "locationId",
  value,
}: {
  rows: Location[];
  name?: string;
  value?: string;
}) {
  return (
    <label>
      Stock location
      <select name={name} defaultValue={value ?? ""} required>
        <option value="">Select stock location</option>
        {rows.map((row) => (
          <option value={row.id} key={row.id}>
            {row.branch.name} · {row.name}
          </option>
        ))}
      </select>
    </label>
  );
}
function ProductOptions({ rows }: { rows: Spec[] }) {
  return (
    <>
      {rows.map((row) => (
        <option key={row.productId} value={row.productId}>
          {row.product.name}
          {row.product.sku ? ` · ${row.product.sku}` : ""} (
          {row.product.unit.symbol})
        </option>
      ))}
    </>
  );
}
function Pager({
  page,
  size,
  set,
}: {
  page: Page<unknown>;
  size: number;
  set: (page: number) => void;
}) {
  return (
    <div className="actions">
      <button
        className="secondary"
        disabled={page.page <= 1}
        onClick={() => set(page.page - 1)}
      >
        Previous
      </button>
      <span>
        Page {page.page} · {page.total} records
      </span>
      <button
        className="secondary"
        disabled={page.page * size >= page.total}
        onClick={() => set(page.page + 1)}
      >
        Next
      </button>
    </div>
  );
}

export default function Page() {
  return (
    <AppShell title="Manufacturing">
      <Workspace />
    </AppShell>
  );
}

function Workspace() {
  const organization = selectedOrganization();
  const path = organization
    ? `/organizations/${organization}/manufacturing`
    : "";
  const [tab, setTab] = useState("Batches");
  const [revision, bump] = useState(0);
  const [selected, setSelected] = useState("");
  const { can } = usePermissions();
  const canConfigure = can("manufacturing.configure");
  const options = useData<Options>(path && `${path}/options`, revision);
  const refresh = () => bump((value) => value + 1);
  const tabs = [
    "Batches",
    "Lots",
    ...(canConfigure
      ? ["SKU setup"]
      : can("manufacturing.recipe.edit")
        ? ["Recipes"]
        : []),
    ...(can("manufacturing.quality") ? ["Excise stamps"] : []),
    "Registers",
  ];
  return (
    <div className="factory-workspace">
      <header className="card factory-header">
        <div>
          <h2>Production and lot control</h2>
          <p>
            From material intake to quality release, bottling and dispatch
            traceability.
          </p>
        </div>
        {can("purchase.read") && <a href="/purchases">Purchasing</a>}
      </header>
      <nav className="actions factory-tabs" aria-label="Manufacturing sections">
        {tabs.map((name) => (
          <button
            className="secondary"
            key={name}
            aria-pressed={tab === name}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </nav>
      {options?.error && (
        <p role="alert" className="error">
          {options.error}
        </p>
      )}
      {!options && <p role="status">Loading manufacturing workspace…</p>}
      {options?.value && tab === "Batches" && (
        <Batches
          path={path}
          options={options.value}
          revision={revision}
          refresh={refresh}
          selected={selected}
          setSelected={setSelected}
        />
      )}
      {options?.value && tab === "Lots" && (
        <Lots
          path={path}
          options={options.value}
          revision={revision}
          refresh={refresh}
          openBatch={(id) => {
            setSelected(id);
            setTab("Batches");
          }}
        />
      )}
      {options?.value && (tab === "SKU setup" || tab === "Recipes") && (
        <Specifications
          path={path}
          options={options.value}
          revision={revision}
          refresh={refresh}
          recipeOnly={tab === "Recipes"}
        />
      )}
      {options?.value && tab === "Excise stamps" && (
        <Stamps
          path={path}
          options={options.value}
          revision={revision}
          refresh={refresh}
        />
      )}
      {options?.value && tab === "Registers" && <Register path={path} />}
    </div>
  );
}

function Specifications({
  path,
  options,
  revision,
  refresh,
  recipeOnly,
}: {
  path: string;
  options: Options;
  revision: number;
  refresh: () => void;
  recipeOnly: boolean;
}) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState("");
  const current = options.specs.find(({ productId }) => productId === selected);
  const productionSpecs = options.specs.filter(
    (item) => item.stage !== "INPUT" && item.product.isActive,
  );
  const found = useData<Options>(
    search && !recipeOnly ? `${path}/options?${query({ search })}` : "",
    revision,
  );
  return (
    <section className="card">
      <h3>{recipeOnly ? "Mixing recipes" : "SKU and recipe setup"}</h3>
      <p>
        {recipeOnly
          ? "Set material quantities per output unit. Changes apply to newly planned batches."
          : "Configure the intake materials first. Set up bulk liquid in litres and each finished pack size as a separate SKU. Start lot control before receiving stock for the SKU."}
      </p>
      <div className="factory-fields">
        {!recipeOnly && (
          <label>
            Find a stock SKU
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Product or SKU"
            />
          </label>
        )}
        <label>
          Stock SKU
          <select
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="">Select stock SKU</option>
            {(recipeOnly
              ? productionSpecs.map((item) => ({
                  ...item.product,
                  id: item.productId,
                }))
              : [
                  ...new Map(
                    [
                      ...options.specs.map((item) => ({
                        ...item.product,
                        id: item.productId,
                      })),
                      ...((search
                        ? found?.value?.products
                        : options.products) ?? []),
                    ].map((product) => [product.id, product]),
                  ).values(),
                ]
            ).map((product) => (
              <option value={product.id} key={product.id}>
                {product.name}
                {product.sku ? ` · ${product.sku}` : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      {found?.error && (
        <p className="error" role="alert">
          {found.error}
        </p>
      )}
      {selected && (!recipeOnly || current) && (
        <SpecForm
          key={`${selected}:${current?.revision ?? 0}`}
          path={`${path}/specs/${selected}${recipeOnly ? "/recipe" : ""}`}
          productId={selected}
          spec={current}
          options={options}
          refresh={refresh}
          recipeOnly={recipeOnly}
        />
      )}
    </section>
  );
}

function SpecForm({
  path,
  productId,
  spec,
  options,
  refresh,
  recipeOnly,
}: {
  path: string;
  productId: string;
  spec?: Spec;
  options: Options;
  refresh: () => void;
  recipeOnly: boolean;
}) {
  const [stage, setStage] = useState(spec?.stage ?? "INPUT");
  const [stamps, setStamps] = useState(spec?.stampRequired ?? false);
  const [parts, setParts] = useState<Part[]>(spec?.recipe ?? []);
  const changePart = (index: number, fields: Partial<Part>) =>
    setParts((previous) =>
      previous.map((part, i) => (i === index ? { ...part, ...fields } : part)),
    );
  return (
    <ActionForm
      path={path}
      method="PATCH"
      title={
        recipeOnly ? "Save mixing recipe" : "Save manufacturing specification"
      }
      done={refresh}
      encode={(form) =>
        recipeOnly
          ? { revision: spec!.revision, recipe: parts }
          : {
              stage,
              revision: spec?.revision ?? 0,
              recipe: stage === "INPUT" ? [] : parts,
              packMl:
                stage === "FINISHED"
                  ? spec
                    ? (spec.packMl ?? undefined)
                    : num(form, "packMl")
                  : undefined,
              minAbvBps: percent(form, "minAbv"),
              maxAbvBps: percent(form, "maxAbv"),
              permitRef: val(form, "permitRef") || undefined,
              stampRequired: stage === "FINISHED" && stamps,
            }
      }
    >
      {!recipeOnly && (
        <>
          <div className="factory-fields">
            <label>
              Manufacturing stage
              <select
                value={stage}
                disabled={!!spec}
                onChange={(event) => setStage(event.target.value)}
              >
                <option value="INPUT">Raw material or packaging</option>
                <option value="BULK">
                  Bulk liquid or work in progress (litres)
                </option>
                <option value="FINISHED">Finished and saleable</option>
              </select>
            </label>
            {stage === "FINISHED" && (
              <label>
                Pack size in millilitres
                <input
                  name="packMl"
                  readOnly={!!spec}
                  type="number"
                  min={1}
                  max={50000}
                  required={stamps}
                  defaultValue={spec?.packMl ?? ""}
                />
              </label>
            )}
            {stage !== "INPUT" && (
              <>
                <label>
                  Minimum ABV %
                  <input
                    name="minAbv"
                    type="number"
                    step=".01"
                    min={0}
                    max={100}
                    required={stamps && stage === "FINISHED"}
                    defaultValue={
                      spec?.minAbvBps != null ? spec.minAbvBps / 100 : ""
                    }
                  />
                </label>
                <label>
                  Maximum ABV %
                  <input
                    name="maxAbv"
                    type="number"
                    step=".01"
                    min={0}
                    max={100}
                    required={stamps && stage === "FINISHED"}
                    defaultValue={
                      spec?.maxAbvBps != null ? spec.maxAbvBps / 100 : ""
                    }
                  />
                </label>
                <label>
                  Product permit reference
                  <input
                    name="permitRef"
                    minLength={2}
                    maxLength={80}
                    required={stamps && stage === "FINISHED"}
                    defaultValue={spec?.permitRef ?? ""}
                  />
                </label>
              </>
            )}
          </div>
          {stage === "FINISHED" && (
            <label className="factory-check">
              <input
                type="checkbox"
                checked={stamps}
                disabled={!!spec}
                onChange={(event) => setStamps(event.target.checked)}
              />
              Require one excise stamp for each released package
            </label>
          )}
        </>
      )}
      {stage !== "INPUT" && (
        <div className="form">
          <h4>Material quantities per output unit</h4>
          {parts.map((part, index) => (
            <div className="factory-fields" key={index}>
              <label>
                Component
                <select
                  required
                  value={part.productId}
                  onChange={(event) =>
                    changePart(index, { productId: event.target.value })
                  }
                >
                  <option value="">Choose material</option>
                  <ProductOptions
                    rows={options.specs.filter(
                      (row) =>
                        row.productId !== productId &&
                        row.stage !== "FINISHED" &&
                        row.product.isActive,
                    )}
                  />
                </select>
              </label>
              <label>
                Quantity per unit
                <input
                  required
                  type="number"
                  step=".0001"
                  min=".0001"
                  value={part.perUnit}
                  onChange={(event) =>
                    changePart(index, { perUnit: event.target.value })
                  }
                />
              </label>
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  setParts((all) => all.filter((_, i) => i !== index))
                }
              >
                Remove component
              </button>
            </div>
          ))}
          <button
            type="button"
            className="secondary"
            disabled={parts.length >= 60}
            onClick={() =>
              setParts((all) => [...all, { productId: "", perUnit: "" }])
            }
          >
            Add component
          </button>
        </div>
      )}
    </ActionForm>
  );
}

function Batches({
  path,
  options,
  revision,
  refresh,
  selected,
  setSelected,
}: {
  path: string;
  options: Options;
  revision: number;
  refresh: () => void;
  selected: string;
  setSelected: (id: string) => void;
}) {
  const { can } = usePermissions();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [create, setCreate] = useState(false);
  const rows = useData<Page<Batch>>(
    `${path}/batches?${query({ search, status, page: String(page) })}`,
    revision,
  );
  return (
    <>
      {can("manufacturing.run") && (
        <div className="actions">
          <button onClick={() => setCreate(!create)}>
            {create ? "Hide planning form" : "Plan a batch"}
          </button>
        </div>
      )}
      {create && (
        <section className="card">
          <ActionForm
            path={`${path}/batches`}
            title="Create planned batch"
            done={(result) => {
              setSelected((result as Batch).id);
              setCreate(false);
              setStatus("");
              setPage(1);
              refresh();
            }}
            encode={(data) => ({
              code: val(data, "code"),
              productId: val(data, "productId"),
              locationId: val(data, "locationId"),
              planned: val(data, "planned"),
              equipmentRef: val(data, "equipmentRef") || undefined,
              operatorNotes: val(data, "note") || undefined,
            })}
          >
            <div className="factory-fields">
              <label>
                Batch or run code
                <input
                  name="code"
                  pattern="[A-Za-z0-9][A-Za-z0-9._-]+"
                  minLength={2}
                  maxLength={48}
                  required
                />
              </label>
              <label>
                Output SKU
                <select name="productId" required>
                  <option value="">Select output</option>
                  <ProductOptions
                    rows={options.specs.filter(
                      (spec) => spec.stage !== "INPUT" && spec.product.isActive,
                    )}
                  />
                </select>
              </label>
              <Locations rows={options.locations} />
              <Qty name="planned" title="Planned units" />
              <label>
                Tank, still, or line reference
                <input name="equipmentRef" minLength={2} maxLength={80} />
              </label>
            </div>
            <Note />
          </ActionForm>
        </section>
      )}
      <div className="factory-split">
        <section className="card">
          <h3>Batch register</h3>
          <label>
            Find batch
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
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
              {Object.entries(statusText).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {rows?.error && <p role="alert">{rows.error}</p>}
          {rows?.value?.items.length === 0 && (
            <p>No batches match the filters.</p>
          )}
          {rows?.value?.items.map((batch) => (
            <button
              type="button"
              className="secondary factory-row"
              key={batch.id}
              aria-pressed={selected === batch.id}
              onClick={() => setSelected(batch.id)}
            >
              <strong>
                {batch.code} · {batch.productName}
              </strong>
              <span>{label(batch.status)}</span>
            </button>
          ))}
          {rows?.value && <Pager page={rows.value} size={30} set={setPage} />}
        </section>
        {selected ? (
          <BatchDetails
            key={selected}
            path={path}
            id={selected}
            options={options}
            revision={revision}
            refresh={refresh}
          />
        ) : (
          <section className="card">
            <p>
              Choose a batch to see its material lots, yield, quality checks and
              release history.
            </p>
          </section>
        )}
      </div>
    </>
  );
}

function BatchDetails({
  path,
  id,
  options,
  revision,
  refresh,
}: {
  path: string;
  id: string;
  options: Options;
  revision: number;
  refresh: () => void;
}) {
  const { can } = usePermissions();
  const endpoint = `${path}/batches/${id}`;
  const loaded = useData<Detail>(endpoint, revision);
  const row = loaded?.value;
  const stamps = useData<Stamp[]>(
    row?.snapshot.stampRequired && can("manufacturing.quality")
      ? `${path}/stamps`
      : "",
    revision,
  );
  const [error, setError] = useState("");
  const [decision, setDecision] = useState("RELEASE");
  if (!row)
    return (
      <section className="card" role={loaded?.error ? "alert" : "status"}>
        {loaded?.error ?? "Loading batch…"}
      </section>
    );
  return (
    <section className="card factory-detail">
      <header>
        <span className="factory-status" data-status={row.status}>
          {label(row.status)}
        </span>
        <h3>
          {row.code} · {row.productName}
        </h3>
        <p>
          {options.locations.find(({ id }) => id === row.locationId)?.name ??
            "Stock location"}{" "}
          · Recipe revision {row.snapshot.revision}
        </p>
      </header>
      <dl className="factory-metrics">
        <div>
          <dt>Planned</dt>
          <dd>{row.planned}</dd>
        </div>
        <div>
          <dt>Actual</dt>
          <dd>{row.actual ?? "—"}</dd>
        </div>
        <div>
          <dt>Net litres</dt>
          <dd>{row.netLitres ?? "—"}</dd>
        </div>
        <div>
          <dt>Pure alcohol (L)</dt>
          <dd>{row.alcoholLitres ?? "—"}</dd>
        </div>
        <div>
          <dt>ABV</dt>
          <dd>{row.abvBps != null ? `${row.abvBps / 100}%` : "—"}</dd>
        </div>
        <div>
          <dt>Materials</dt>
          <dd>
            {row.materialCostMinor != null
              ? `Ksh ${(row.materialCostMinor / 100).toFixed(2)}`
              : "—"}
          </dd>
        </div>
      </dl>
      <p>
        {[
          row.equipmentRef,
          row.qualityRef && `Quality ${row.qualityRef}`,
          row.activationRef && `EGMS ${row.activationRef}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="actions">
        <button
          className="secondary"
          onClick={() =>
            void apiPdf(`${endpoint}/record.pdf`)
              .then((blob) => saveFile(blob, `batch-${row.code}.pdf`))
              .catch((error) => setError(friendly(error)))
          }
        >
          Download batch PDF
        </button>
      </div>
      {row.status === "DRAFT" && can("manufacturing.run") && (
        <>
          <IssueMaterials
            path={path}
            batch={row}
            options={options}
            revision={revision}
            refresh={refresh}
          />
          <details>
            <summary>Cancel planned batch</summary>
            <ActionForm
              path={`${endpoint}/cancel`}
              title="Cancel batch"
              done={refresh}
              encode={(data) => ({ note: val(data, "note") })}
            >
              <Note title="Cancellation reason" required />
            </ActionForm>
          </details>
        </>
      )}
      {row.status === "RUNNING" && can("manufacturing.run") && (
        <ActionForm
          path={`${endpoint}/complete`}
          title="Record output and hold for quality"
          done={refresh}
          encode={(data) => ({
            actual: val(data, "actual"),
            abvBps: percent(data, "abv"),
            note: val(data, "note") || undefined,
          })}
        >
          <div className="factory-fields">
            <Qty
              name="actual"
              title="Actual output"
              whole={!!row.snapshot.packMl}
            />
            <label>
              Measured ABV %
              <input
                type="number"
                name="abv"
                min={0}
                max={100}
                step=".01"
                required={row.snapshot.minAbvBps != null}
              />
            </label>
          </div>
          <Note title="Yield variance, losses or production notes" />
        </ActionForm>
      )}
      {(row.status === "QC_HOLD" || row.status === "RUNNING") &&
        can("manufacturing.quality") && (
          <details open={row.status === "QC_HOLD"}>
            <summary>Quality review</summary>
            <ActionForm
              path={`${endpoint}/review`}
              title="Record quality decision"
              done={refresh}
              caption="The reviewer must be a different person from the staff who issued materials or recorded the output."
              encode={(data) => ({
                decision: row.status === "RUNNING" ? "REJECT" : decision,
                qualityRef: val(data, "qualityRef"),
                note: val(data, "note"),
                expiry: val(data, "expiry") || undefined,
                stampStockId: val(data, "stampStockId") || undefined,
                activationRef: val(data, "activationRef") || undefined,
                stampsApplied: num(data, "stampsApplied"),
                stampsDamaged: num(data, "stampsDamaged"),
              })}
            >
              <div className="factory-fields">
                {row.status === "QC_HOLD" && (
                  <label>
                    Decision
                    <select
                      value={decision}
                      onChange={(event) => setDecision(event.target.value)}
                    >
                      <option value="RELEASE">Release to stock</option>
                      <option value="REJECT">Reject</option>
                    </select>
                  </label>
                )}
                <label>
                  QC test, lab report or disposition reference
                  <input
                    name="qualityRef"
                    minLength={2}
                    maxLength={80}
                    required
                  />
                </label>
                {row.status === "QC_HOLD" && decision === "RELEASE" && (
                  <label>
                    Expiry (optional)
                    <input type="date" name="expiry" />
                  </label>
                )}
              </div>
              {row.status === "QC_HOLD" &&
                decision === "RELEASE" &&
                row.snapshot.stampRequired && (
                  <div className="factory-fields">
                    <label>
                      EGMS packet
                      <select name="stampStockId" required>
                        <option value="">Choose packet</option>
                        {stamps?.value
                          ?.filter(
                            (stamp) =>
                              stamp.productId === row.productId &&
                              stamp.branchId === row.branchId &&
                              remaining(stamp) >= Number(row.actual),
                          )
                          .map((stamp) => (
                            <option key={stamp.id} value={stamp.id}>
                              {stamp.egmsPack} · {remaining(stamp)} unused
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      EGMS activation reference
                      <input
                        name="activationRef"
                        required
                        minLength={2}
                        maxLength={80}
                      />
                    </label>
                    <label>
                      Stamps applied
                      <input
                        type="number"
                        name="stampsApplied"
                        min={1}
                        step={1}
                        defaultValue={row.actual ?? ""}
                        required
                      />
                    </label>
                    <label>
                      Damaged stamps
                      <input
                        type="number"
                        name="stampsDamaged"
                        min={0}
                        step={1}
                      />
                    </label>
                  </div>
                )}
              <Note title="Quality findings or reject disposition" required />
            </ActionForm>
          </details>
        )}
      {row.inputs.length > 0 && (
        <div>
          <h4>Materials issued</h4>
          <ul>
            {row.inputs.map((input) => (
              <li key={`${input.movementId}:${input.lot.id}`}>
                {input.movement.product.name} ·{" "}
                {input.lot.supplierLot ?? input.lot.code} ·{" "}
                {Math.abs(Number(input.quantity))}
                {input.lot.status === "RECALLED" && " · Recalled input"}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h4>Batch history</h4>
        <ol className="factory-timeline">
          {row.events.map((event) => (
            <li key={event.id}>
              <strong>{label(event.action)}</strong>
              <span>
                {new Date(event.createdAt).toLocaleString("en-KE", {
                  timeZone: "Africa/Nairobi",
                })}
              </span>
              {event.details && <p>{event.details}</p>}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function IssueMaterials({
  path,
  batch,
  options,
  revision,
  refresh,
}: {
  path: string;
  batch: Batch;
  options: Options;
  revision: number;
  refresh: () => void;
}) {
  const [more, setMore] = useState<string[]>([]);
  const ingredients = [
    ...batch.snapshot.recipe,
    ...more.map((id) =>
      batch.snapshot.recipe.find((part) => part.productId === id)!,
    ),
  ];
  return (
    <ActionForm
      path={`${path}/batches/${batch.id}/start`}
      title="Issue materials and start batch"
      done={refresh}
      encode={(form) => ({
        materials: ingredients.map((_, index) => ({
          lotId: val(form, `lot${index}`),
          quantity: val(form, `quantity${index}`),
        })),
        note: val(form, "note") || undefined,
      })}
    >
      {ingredients.map((item, index) => (
        <MaterialRow
          key={`${item.productId}:${index}`}
          path={path}
          batch={batch}
          item={item}
          options={options}
          index={index}
          extra={index >= batch.snapshot.recipe.length}
          revision={revision}
        />
      ))}
      <div className="actions">
        {batch.snapshot.recipe.map((item) => (
          <button
            key={item.productId}
            type="button"
            className="secondary"
            onClick={() => setMore((prior) => [...prior, item.productId])}
          >
            Split{" "}
            {options.specs.find((row) => row.productId === item.productId)
              ?.product.name ?? "material"}{" "}
            across lots
          </button>
        ))}
        {more.length > 0 && (
          <button
            type="button"
            className="secondary"
            onClick={() => setMore((prior) => prior.slice(0, -1))}
          >
            Remove last split
          </button>
        )}
      </div>
      <Note title="Required if material quantities differ from the recipe" />
    </ActionForm>
  );
}

function MaterialRow({
  path,
  batch,
  item,
  options,
  index,
  extra,
  revision,
}: {
  path: string;
  batch: Batch;
  item: Part;
  options: Options;
  index: number;
  extra: boolean;
  revision: number;
}) {
  const [search, setSearch] = useState("");
  const lots = useData<Page<Lot>>(
    `${path}/lots?${query({ locationId: batch.locationId, productId: item.productId, available: "yes", search })}`,
    revision,
  );
  const spec = options.specs.find((row) => row.productId === item.productId);
  return (
    <div className="factory-fields">
      <label>
        Find {spec?.product.name ?? "material"} lot
        <input
          type="search"
          placeholder="Lot or supplier code"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <label>
        Released lot
        <select key={search} name={`lot${index}`} required>
          <option value="">Choose lot</option>
          {lots?.value?.items
            .filter((lot) => lot.batchId || lot.supplierLot)
            .map((lot) => (
              <option key={lot.id} value={lot.id}>
                {lot.supplierLot ?? lot.code} · {lot.stock[0]?.quantity ?? "0"}{" "}
                available
              </option>
            ))}
        </select>
      </label>
      <Qty
        name={`quantity${index}`}
        title={`Issue quantity (${spec?.product.unit.symbol ?? "units"})`}
        value={
          extra
            ? ""
            : Number((Number(batch.planned) * Number(item.perUnit)).toFixed(4))
        }
      />
      {lots?.error && <p role="alert">{lots.error}</p>}
    </div>
  );
}

function Lots({
  path,
  options,
  revision,
  refresh,
  openBatch,
}: {
  path: string;
  options: Options;
  revision: number;
  refresh: () => void;
  openBatch: (id: string) => void;
}) {
  const { can } = usePermissions();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, choose] = useState<Lot>();
  const rows = useData<Page<Lot>>(
    `${path}/lots?${query({ search, page: String(page) })}`,
    revision,
  );
  const selectedLot =
    rows?.value?.items.find((lot) => lot.id === selected?.id) ?? selected;
  return (
    <div className="factory-split">
      <section className="card">
        <h3>Lot register</h3>
        <label>
          Search lot or supplier code
          <input
            type="search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </label>
        {rows?.error && <p role="alert">{rows.error}</p>}
        {rows?.value?.items.length === 0 && <p>No lots match the search.</p>}
        {rows?.value?.items.map((lot) => (
          <button
            key={lot.id}
            className="secondary factory-row"
            aria-pressed={selected?.id === lot.id}
            onClick={() => choose(lot)}
          >
            <strong>{lot.supplierLot ?? lot.code}</strong>
            <span>
              {
                options.specs.find(
                  ({ productId }) => lot.productId === productId,
                )?.product.name
              }{" "}
              · {label(lot.status)}
            </span>
          </button>
        ))}
        {rows?.value && <Pager page={rows.value} size={60} set={setPage} />}
      </section>
      {selectedLot && (
        <section className="card factory-detail" key={selectedLot.id}>
          <h3>{selectedLot.supplierLot ?? selectedLot.code}</h3>
          <span className="factory-status" data-status={selectedLot.status}>
            {label(selectedLot.status)}
          </span>
          {selectedLot.batchId && (
            <button
              className="secondary"
              onClick={() => openBatch(selectedLot.batchId!)}
            >
              Open production batch
            </button>
          )}
          <ul>
            {selectedLot.stock.map((stock) => (
              <li key={stock.locationId}>
                {options.locations.find((row) => row.id === stock.locationId)
                  ?.name ?? "Recorded location"}{" "}
                · {stock.quantity}
              </li>
            ))}
          </ul>
          {!selectedLot.batchId &&
            selectedLot.status === "RELEASED" &&
            can("manufacturing.run") && (
              <details>
                <summary>Record intake identity</summary>
                <ActionForm
                  path={`${path}/lots/${selectedLot.id}/intake`}
                  method="PATCH"
                  title="Save intake details"
                  done={refresh}
                  encode={(data) => ({
                    supplierLot: val(data, "supplierLot"),
                    intakeRef: val(data, "intakeRef"),
                    expiry: val(data, "expiry") || undefined,
                  })}
                >
                  <label>
                    Supplier or opening stock lot code
                    <input
                      name="supplierLot"
                      required
                      minLength={2}
                      maxLength={80}
                      defaultValue={selectedLot.supplierLot ?? ""}
                    />
                  </label>
                  <label>
                    Goods-received or inspection reference
                    <input
                      name="intakeRef"
                      required
                      minLength={2}
                      maxLength={80}
                      defaultValue={selectedLot.intakeRef ?? ""}
                    />
                  </label>
                  <label>
                    Expiry (optional)
                    <input
                      type="date"
                      name="expiry"
                      defaultValue={selectedLot.expiry?.slice(0, 10)}
                    />
                  </label>
                </ActionForm>
              </details>
            )}
          <TraceView
            path={`${path}/lots/${selectedLot.id}/trace`}
            revision={revision}
            openBatch={openBatch}
          />
          {can("manufacturing.quality") && (
            <details>
              <summary>Recall or write off stock</summary>
              {selectedLot.status === "RELEASED" && (
                <ActionForm
                  path={`${path}/lots/${selectedLot.id}/recall`}
                  title="Recall affected stock"
                  done={refresh}
                  caption="Blocks this lot and its downstream output lots across all branches."
                  encode={(data) => ({ note: val(data, "note") })}
                >
                  <Note title="Recall reason or incident reference" required />
                  <label className="factory-check">
                    <input type="checkbox" required /> Confirm recall across
                    branches
                  </label>
                </ActionForm>
              )}
              <ActionForm
                path={`${path}/lots/${selectedLot.id}/write-off`}
                title="Post lot write-off"
                done={refresh}
                encode={(data) => ({
                  locationId: val(data, "locationId"),
                  quantity: val(data, "quantity"),
                  note: val(data, "note"),
                })}
              >
                <Locations
                  rows={options.locations.filter(({ id }) =>
                    selectedLot.stock.some(
                      ({ locationId, quantity }) =>
                        locationId === id && Number(quantity) > 0,
                    ),
                  )}
                />
                <Qty name="quantity" title="Quantity to write off" />
                <Note title="Disposal or breakage reference" required />
              </ActionForm>
            </details>
          )}
        </section>
      )}
    </div>
  );
}

function TraceView({
  path,
  revision,
  openBatch,
}: {
  path: string;
  revision: number;
  openBatch: (id: string) => void;
}) {
  const trace = useData<Trace>(path, revision);
  return (
    <section>
      <h4>Traceability</h4>
      {trace?.error && <p role="alert">{trace.error}</p>}
      {trace?.value && (
        <>
          <ul>
            {trace.value.purchases.map((receipt) => (
              <li key={receipt.id}>
                <a href={`/purchases/${receipt.id}`}>
                  {receipt.purchaseNumber}
                </a>{" "}
                · {receipt.supplier.name}
              </li>
            ))}
            {trace.value.sales.map((sale) => (
              <li key={sale.id}>
                <a href={`/sales/${sale.id}`}>{sale.invoiceNumber ?? "Sale"}</a>{" "}
                · {sale.customerName ?? "Walk-in"}
              </li>
            ))}
            {trace.value.batches.map((batch) => (
              <li key={batch.id}>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => openBatch(batch.id)}
                >
                  {batch.code}
                </button>{" "}
                · {label(batch.status)}
              </li>
            ))}
            {trace.value.transfers.map((move) => (
              <li key={move.id}>
                <a href={`/inventory/transfers/${move.id}`}>
                  {move.transferNumber}
                </a>{" "}
                · {label(move.status)}
              </li>
            ))}
          </ul>
          <details>
            <summary>
              {trace.value.allocations.length} stock movements shown (up to 500)
            </summary>
            <ol className="factory-timeline">
              {trace.value.allocations.map(({ movement, quantity }, index) => (
                <li key={index}>
                  <strong>
                    {label(movement.movementType)} · {quantity}
                  </strong>{" "}
                  · {movement.location.name}
                  <span>
                    {new Date(movement.occurredAt).toLocaleString("en-KE", {
                      timeZone: "Africa/Nairobi",
                    })}
                  </span>
                </li>
              ))}
            </ol>
          </details>
        </>
      )}
    </section>
  );
}

function Stamps({
  path,
  options,
  revision,
  refresh,
}: {
  path: string;
  options: Options;
  revision: number;
  refresh: () => void;
}) {
  const rows = useData<Stamp[]>(`${path}/stamps`, revision);
  return (
    <div className="factory-split">
      <section className="card">
        <h3>Excise stamp custody</h3>
        <ActionForm
          path={`${path}/stamps`}
          title="Record stamp packet received"
          done={refresh}
          caption="Use the actual EGMS packet or reel reference. Keep stamp ordering, activation and returns in KRA EGMS."
          encode={(data) => ({
            locationId: val(data, "locationId"),
            productId: val(data, "productId"),
            egmsPack: val(data, "egmsPack"),
            serialFirst: val(data, "serialFirst") || undefined,
            serialLast: val(data, "serialLast") || undefined,
            received: num(data, "received"),
          })}
        >
          <Locations rows={options.locations} />
          <label>
            Stamped SKU
            <select name="productId" required>
              <option value="">Select SKU</option>
              <ProductOptions
                rows={options.specs.filter(
                  (spec) => spec.stampRequired && spec.product.isActive,
                )}
              />
            </select>
          </label>
          <label>
            EGMS packet reference
            <input name="egmsPack" required minLength={2} maxLength={80} />
          </label>
          <label>
            First serial (optional)
            <input name="serialFirst" minLength={2} maxLength={80} />
          </label>
          <label>
            Last serial (optional)
            <input name="serialLast" minLength={2} maxLength={80} />
          </label>
          <Qty name="received" title="Stamps received" whole />
        </ActionForm>
      </section>
      <section className="card">
        <h3>Packet balances</h3>
        {rows?.error && <p role="alert">{rows.error}</p>}
        {rows?.value?.length === 0 && <p>No stamp packets recorded.</p>}
        {rows?.value?.map((stamp) => (
          <details key={stamp.id}>
            <summary>
              {stamp.egmsPack} · {remaining(stamp)} unused
            </summary>
            <p>
              {
                options.specs.find(
                  ({ productId }) => productId === stamp.productId,
                )?.product.name
              }{" "}
              · {stamp.received} received · {stamp.applied} applied ·{" "}
              {stamp.damaged} damaged · {stamp.returned} returned
            </p>
            {remaining(stamp) > 0 && (
              <ActionForm
                path={`${path}/stamps/${stamp.id}/reconcile`}
                title="Record stamp movement"
                done={refresh}
                encode={(data) => ({
                  kind: val(data, "kind"),
                  quantity: num(data, "quantity"),
                  reference: val(data, "reference"),
                })}
              >
                <label>
                  Movement
                  <select name="kind">
                    <option value="DAMAGED">Damaged</option>
                    <option value="RETURNED">Returned in EGMS</option>
                  </select>
                </label>
                <Qty name="quantity" title="Stamps" whole />
                <label>
                  Document or EGMS reference
                  <input
                    name="reference"
                    minLength={2}
                    maxLength={80}
                    required
                  />
                </label>
              </ActionForm>
            )}
          </details>
        ))}
      </section>
    </div>
  );
}

function Register({ path }: { path: string }) {
  const { can } = usePermissions();
  const [view, setView] = useState("production");
  const [month, setMonth] = useState(
    new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 7),
  );
  const [error, setError] = useState("");
  return (
    <section className="card">
      <h3>Monthly production and excise register</h3>
      <p>
        Export actual output, measured ABV, litres of pure alcohol, quality
        release, and stamp references. Review the register with your compliance
        team before filing in iTax.
      </p>
      <div className="actions">
        <label>
          Register
          <select
            value={view}
            onChange={(event) => {
              setView(event.target.value);
              setError("");
            }}
          >
            <option value="production">Production and quality release</option>
            <option value="dispatch">Sales, transfers and write-offs</option>
            {can("manufacturing.quality") && (
              <option value="stamps">Excise stamp movements</option>
            )}
          </select>
        </label>
        <label>
          Reporting month
          <input
            type="month"
            value={month}
            onChange={(event) => {
              setMonth(event.target.value);
              setError("");
            }}
          />
        </label>
        <button
          disabled={!month}
          onClick={() =>
            void apiCsv(`${path}/register.csv?${query({ month, view })}`)
              .then((blob) => saveFile(blob, `${view}-register-${month}.csv`))
              .catch((error) => setError(friendly(error)))
          }
        >
          Download register CSV
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
