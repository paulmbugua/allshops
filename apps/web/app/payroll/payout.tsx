"use client";

import { api } from "../lib/api";
import { formatMinorCurrency } from "../lib/catalogue";

export type Payout = {
  id: string;
  status: string;
  reference: string;
  mode: "test" | "live";
};
type Run = (
  task: () => Promise<void>,
  notice?: string,
  refresh?: boolean,
) => Promise<void>;
const labels: Record<string, string> = {
  PREPARING: "Preparing",
  PENDING: "Awaiting Paystack confirmation",
  OTP: "Owner’s Paystack OTP required",
  REVIEW: "Needs reconciliation",
  PAID: "Paystack confirmed payment",
  FAILED: "Failed",
  REVERSED: "Reversed",
  TEST_SUCCESS: "Sandbox transfer verified",
};
export const payoutBlocksEdits = (payout?: Payout) =>
  !!payout &&
  ["PREPARING", "PENDING", "OTP", "REVIEW", "PAID"].includes(payout.status);

export function PayoutDestination({
  path,
  lastFour,
  busy,
  run,
}: {
  path: string;
  lastFour?: string | null;
  busy: boolean;
  run: Run;
}) {
  return (
    <details>
      <summary>
        Salary M-Pesa destination {lastFour ? `· ending ${lastFour}` : ""}
      </summary>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const phone = new FormData(form).get("phone");
          void run(
            async () => {
              await api(path, {
                method: "PATCH",
                body: JSON.stringify({ phone }),
              });
              form.reset();
            },
            "Salary destination updated.",
            true,
          );
        }}
      >
        <label>
          Employee M-Pesa number{" "}
          <input
            name="phone"
            type="tel"
            autoComplete="off"
            maxLength={25}
            required
          />
        </label>
        <button type="submit" disabled={busy}>
          Save destination
        </button>
        {lastFour && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              if (window.confirm("Remove this employee’s salary destination?"))
                void run(
                  async () => {
                    await api(path, {
                      method: "PATCH",
                      body: JSON.stringify({ phone: null }),
                    });
                  },
                  "Salary destination removed.",
                  true,
                );
            }}
          >
            Remove saved destination
          </button>
        )}
      </form>
    </details>
  );
}

export function SalaryPayout({
  path,
  payout,
  mode,
  amount,
  version,
  lastFour,
  paid,
  busy,
  run,
}: {
  path: string;
  payout?: Payout;
  mode: "live" | "test" | null;
  amount: number;
  version: string;
  lastFour?: string | null;
  paid: boolean;
  busy: boolean;
  run: Run;
}) {
  const canStart =
    !paid && !!mode && !!lastFour && amount > 0 && !payoutBlocksEdits(payout);
  const canVerify = payout && payoutBlocksEdits(payout);
  return (
    <fieldset className="form" disabled={busy}>
      <legend>M-Pesa salary payout</legend>
      {payout && (
        <p role="status">
          {labels[payout.status] ?? payout.status} · {payout.reference}
        </p>
      )}
      {!mode && (
        <p>
          Connect a Paystack payout account for this business to send salaries
          here.
        </p>
      )}
      {mode === "test" && (
        <p>Sandbox transfers do not send money or mark payroll paid.</p>
      )}
      {mode && !lastFour && !paid && (
        <p>Save an employee M-Pesa number before sending.</p>
      )}
      {canStart && (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const confirmLastFour = new FormData(form).get("confirmLastFour");
            if (
              !window.confirm(
                `${mode === "live" ? "Send" : "Simulate sending"} ${formatMinorCurrency(amount)} to M-Pesa ending ${lastFour}?`,
              )
            )
              return;
            void run(
              async () => {
                await api(path, {
                  method: "POST",
                  body: JSON.stringify({
                    expectedUpdatedAt: version,
                    confirmLastFour,
                  }),
                });
                form.reset();
              },
              "Payout request saved. Check the transfer status below.",
              true,
            );
          }}
        >
          <label>
            Confirm the last four digits ({lastFour})
            <input
              name="confirmLastFour"
              inputMode="numeric"
              autoComplete="off"
              pattern="[0-9]{4}"
              maxLength={4}
              required
            />
          </label>
          <button type="submit">
            {mode === "live" ? "Send" : "Test payout"} ·{" "}
            {formatMinorCurrency(amount)}
          </button>
        </form>
      )}
      {canVerify && (
        <>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              void run(
                async () => {
                  await api(`${path}/${payout.id}/verify`, {
                    method: "POST",
                    body: "{}",
                  });
                },
                "",
                true,
              );
            }}
          >
            Check Paystack status
          </button>
          {payout.status === "OTP" && (
            <form
              className="form"
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const otp = new FormData(form).get("otp");
                form.reset();
                void run(
                  async () => {
                    await api(`${path}/${payout.id}/verify`, {
                      method: "POST",
                      body: JSON.stringify({ otp }),
                    });
                  },
                  "",
                  true,
                );
              }}
            >
              <label>
                Paystack approval code{" "}
                <input
                  name="otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{4,8}"
                  required
                />
              </label>
              <button type="submit">Approve transfer</button>
            </form>
          )}
        </>
      )}
    </fieldset>
  );
}
