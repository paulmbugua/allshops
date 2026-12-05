"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Can } from "../components/permission-context";
import { api } from "../lib/api";
import { idempotencyKey } from "../lib/catalogue";

type ProductChoice = { id: string; name: string; unit: { symbol: string } };
type Location = { id: string; name: string };
type Ingredient = { ingredient: ProductChoice; quantity: string };
const message = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : "This action could not be completed.";

function ProductPicker({
  root,
  kind,
  label,
  onChoose,
  onLocations,
}: {
  root: string;
  kind: "menu" | "ingredients";
  label: string;
  onChoose: (product: ProductChoice) => void;
  onLocations?: (locations: Location[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [products, setProducts] = useState<ProductChoice[]>([]);
  const [searching, setSearching] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      const filter = new URLSearchParams({ kind, search: query });
      void api<{ products: ProductChoice[]; locations: Location[] }>(
        `${root}/kitchen-stock-options?${filter}`,
        { signal: abort.signal },
      )
        .then((result) => {
          if (abort.signal.aborted) return;
          setProducts(result.products);
          onLocations?.(result.locations);
          setSearching(false);
        })
        .catch((cause) => {
          if (abort.signal.aborted) return;
          setError(message(cause));
          setSearching(false);
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [root, kind, query, onLocations]);
  return (
    <div>
      <label>
        Search {label.toLowerCase()}
        <input
          type="search"
          value={query}
          maxLength={100}
          onChange={(event) => {
            setSearching(true);
            setError("");
            setQuery(event.target.value);
          }}
        />
      </label>
      <label>
        {label}
        <select
          value=""
          disabled={searching}
          onChange={(event) => {
            const product = products.find(
              (row) => row.id === event.target.value,
            );
            if (product) onChoose(product);
          }}
        >
          <option value="">
            {searching
              ? "Searching…"
              : products.length
                ? "Choose a product"
                : "No matching products"}
          </option>
          {products.map((product) => (
            <option key={product.id} value={product.id}>
              {product.name} ({product.unit.symbol})
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}

function RecipeEditor({ root, menu }: { root: string; menu: ProductChoice }) {
  const [rows, setRows] = useState<Ingredient[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void api<Ingredient[]>(`${root}/recipes/${menu.id}`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then((result) => {
        if (!abort.signal.aborted) setRows(result);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(message(cause));
      });
    return () => abort.abort();
  }, [root, menu.id]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!rows || busy) return;
    setError("");
    setSaved(false);
    setBusy(true);
    try {
      await api(`${root}/recipes/${menu.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ingredients: rows.map(({ ingredient, quantity }) => ({
            productId: ingredient.id,
            quantity,
          })),
        }),
      });
      setSaved(true);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="form" onSubmit={submit}>
      <h4>{menu.name}</h4>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {saved && <p role="status">Recipe saved for new orders.</p>}
      {!rows ? (
        !error && <p role="status">Loading recipe…</p>
      ) : (
        <fieldset disabled={busy} className="form">
          <legend>Ingredients per {menu.unit.symbol}</legend>
          <ProductPicker
            root={root}
            kind="ingredients"
            label="Add ingredient"
            onChoose={(product) => {
              if (rows.some((row) => row.ingredient.id === product.id)) return;
              if (rows.length >= 60) {
                setError("This recipe can have up to 60 ingredients.");
                return;
              }
              setRows([...rows, { ingredient: product, quantity: "1" }]);
              setSaved(false);
            }}
          />
          {rows.map((row) => (
            <div key={row.ingredient.id} className="actions">
              <label>
                {row.ingredient.name} ({row.ingredient.unit.symbol})
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  value={row.quantity}
                  required
                  onChange={(event) => {
                    setRows(
                      rows.map((item) =>
                        item === row
                          ? { ...row, quantity: event.target.value }
                          : item,
                      ),
                    );
                    setSaved(false);
                  }}
                />
              </label>
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  setRows(rows.filter((item) => item !== row));
                  setSaved(false);
                }}
              >
                Remove
              </button>
            </div>
          ))}
          <button type="submit">Save recipe</button>
        </fieldset>
      )}
    </form>
  );
}

function WasteForm({ root }: { root: string }) {
  const [ingredient, setIngredient] = useState<ProductChoice>();
  const [locations, setLocations] = useState<Location[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState<{ body: string; key: string }>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !ingredient) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const body = JSON.stringify({
      productId: ingredient.id,
      locationId: fields.get("locationId"),
      quantity: fields.get("quantity"),
      reason: fields.get("reason"),
    });
    const key = attempt?.body === body ? attempt.key : idempotencyKey();
    setAttempt({ body, key });
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await api(`${root}/kitchen-waste`, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body,
      });
      form.reset();
      setIngredient(undefined);
      setAttempt(undefined);
      setNotice("Waste recorded and stock updated.");
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="form" onSubmit={submit}>
      <fieldset disabled={busy} className="form">
        <legend>Record ingredient waste</legend>
        <ProductPicker
          root={root}
          kind="ingredients"
          label="Ingredient"
          onChoose={setIngredient}
          onLocations={setLocations}
        />
        {ingredient && (
          <p>
            Selected {ingredient.name} ({ingredient.unit.symbol})
          </p>
        )}
        <label>
          Stock location
          <select name="locationId" required>
            {locations.map((location) => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Quantity wasted {ingredient ? `(${ingredient.unit.symbol})` : ""}
          <input
            name="quantity"
            type="number"
            step="0.0001"
            min="0.0001"
            required
          />
        </label>
        <label>
          Reason <input name="reason" minLength={3} maxLength={250} required />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        <button disabled={!ingredient || !locations.length}>
          Record waste
        </button>
      </fieldset>
    </form>
  );
}

export function KitchenInventory({
  root,
  branchId,
}: {
  root: string;
  branchId: string;
}) {
  const [menu, setMenu] = useState<ProductChoice>();
  return (
    <div className="restaurant-floor-layout">
      <Can permissions={["product.update", "organization.update"]}>
        <section className="card">
          <h3>Menu recipes</h3>
          <p>
            The kitchen issues the ingredients from the order’s stock location
            when preparation starts.
          </p>
          <ProductPicker
            root={root}
            kind="menu"
            label="Menu item"
            onChoose={setMenu}
          />
          {menu && <RecipeEditor key={menu.id} root={root} menu={menu} />}
        </section>
      </Can>
      <section className="card">
        <Can permissions={["inventory.adjust"]}>
          <WasteForm root={root} />
        </Can>
        <Link
          className="button-link secondary"
          href={`/inventory/movements?branchId=${branchId}`}
        >
          View stock movements
        </Link>
      </section>
    </div>
  );
}
