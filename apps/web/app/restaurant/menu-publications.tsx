"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api } from "../lib/api";

type Outlet = { id: string; name: string };
type Product = {
  id: string;
  name: string;
  sku: string | null;
  limitToPublishedOutlets: boolean;
  publishedOutlets: { branchId: string }[];
};
type Menu = { outlets: Outlet[]; products: Product[] };
const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Unable to update the menu.";

export function MenuPublications({ root }: { root: string }) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [menu, setMenu] = useState<Menu>();
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const filters = new URLSearchParams({ search });
    void api<Menu>(`${root}/menu-publications?${filters}`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then((data) => {
        if (!abort.signal.aborted) setMenu(data);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(errorText(cause));
      });
    return () => abort.abort();
  }, [root, search]);
  const product = menu?.products.find((item) => item.id === selected);
  return (
    <section className="card">
      <h3>Publish products to outlets</h3>
      <form
        className="actions"
        onSubmit={(event) => {
          event.preventDefault();
          if (query === search) return;
          setError("");
          setSelected("");
          setMenu(undefined);
          setSearch(query);
        }}
      >
        <label>
          Product name{" "}
          <input
            value={query}
            maxLength={100}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <button type="submit">Find products</button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!menu && !error && <p role="status">Loading products…</p>}
      {menu && (
        <label>
          Product
          <select
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="">
              {menu.products.length
                ? "Choose a product"
                : "No matching products"}
            </option>
            {menu.products.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.sku ? ` · ${item.sku}` : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      {menu && product && (
        <PublicationForm
          key={product.id}
          root={root}
          product={product}
          outlets={menu.outlets}
          onSaved={(outlets) =>
            setMenu(
              (current) =>
                current && {
                  ...current,
                  products: current.products.map((item) =>
                    item.id === product.id
                      ? {
                          ...item,
                          limitToPublishedOutlets: outlets !== null,
                          publishedOutlets: (outlets ?? []).map((branchId) => ({
                            branchId,
                          })),
                        }
                      : item,
                  ),
                },
            )
          }
        />
      )}
    </section>
  );
}

function PublicationForm({
  product,
  outlets,
  root,
  onSaved,
}: {
  product: Product;
  outlets: Outlet[];
  root: string;
  onSaved: (outlets: string[] | null) => void;
}) {
  const [limited, setLimited] = useState(product.limitToPublishedOutlets);
  const [branches, setBranches] = useState(
    product.publishedOutlets.map((outlet) => outlet.branchId),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    const published = limited
      ? outlets
          .filter((outlet) => branches.includes(outlet.id))
          .map((outlet) => outlet.id)
      : null;
    try {
      await api(`${root}/menu-publications/${product.id}`, {
        method: "PATCH",
        body: JSON.stringify({ outlets: published }),
      });
      onSaved(published);
      setNotice(
        published === null
          ? "Published to all outlets."
          : published.length
            ? "Published to the selected outlets."
            : "Hidden from all outlet registers.",
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="form" onSubmit={save}>
      <fieldset className="form" disabled={busy}>
        <legend>{product.name}</legend>
        <label>
          Availability
          <select
            value={limited ? "selected" : "all"}
            onChange={(event) => {
              setNotice("");
              setLimited(event.target.value === "selected");
            }}
          >
            <option value="all">All current and future outlets</option>
            <option value="selected">Selected outlets</option>
          </select>
        </label>
        {limited && (
          <>
            {outlets.map((outlet) => (
              <label key={outlet.id} className="actions">
                <input
                  type="checkbox"
                  checked={branches.includes(outlet.id)}
                  onChange={(event) => {
                    setNotice("");
                    setBranches(
                      event.target.checked
                        ? [...branches, outlet.id]
                        : branches.filter((branch) => branch !== outlet.id),
                    );
                  }}
                />
                {outlet.name}
              </label>
            ))}
            {!outlets.some((outlet) => branches.includes(outlet.id)) && (
              <p>This product will be hidden from all outlet registers.</p>
            )}
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        <button type="submit">Save publication</button>
      </fieldset>
    </form>
  );
}
