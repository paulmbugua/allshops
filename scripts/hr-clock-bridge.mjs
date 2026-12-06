import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const { ALLSHOPS_CLOCK_URL, ALLSHOPS_CLOCK_ID, ALLSHOPS_CLOCK_TOKEN } =
  process.env;
if (
  !ALLSHOPS_CLOCK_URL ||
  !/^[0-9a-f-]{36}$/i.test(ALLSHOPS_CLOCK_ID ?? "") ||
  !/^[\w-]{43}$/.test(ALLSHOPS_CLOCK_TOKEN ?? "")
) {
  throw new Error(
    "Set ALLSHOPS_CLOCK_URL, ALLSHOPS_CLOCK_ID and ALLSHOPS_CLOCK_TOKEN for this gateway.",
  );
}
const base = new URL(ALLSHOPS_CLOCK_URL);
if (
  (base.protocol !== "https:" &&
    !["localhost", "127.0.0.1"].includes(base.hostname)) ||
  base.username ||
  base.password ||
  base.search ||
  base.hash ||
  !base.pathname.endsWith("/api/v1")
) {
  throw new Error("Use the HTTPS AllShops API base URL ending in /api/v1.");
}
const endpoint = new URL(
  `${base.pathname}/timekeeping/devices/${ALLSHOPS_CLOCK_ID}/punches`,
  base,
);
const allowedFields = new Set([
  "eventRef",
  "shiftRef",
  "employeeCode",
  "direction",
  "punchedAt",
  "breakMinutes",
]);

for await (const line of createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
})) {
  if (!line.trim()) continue;
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    throw new Error(
      "A clock event was not valid JSON. Replay it after correction.",
    );
  }
  if (
    !event ||
    Array.isArray(event) ||
    typeof event !== "object" ||
    !Object.keys(event).every((key) => allowedFields.has(key))
  ) {
    throw new Error(
      "Only normalized clock event fields may be forwarded. Remove biometric data before export.",
    );
  }
  let response;
  for (let attempt = 0; attempt < 5; attempt++) {
    response = await fetch(endpoint, {
      method: "POST",
      signal: AbortSignal.timeout(12_000),
      redirect: "error",
      headers: {
        Authorization: `Bearer ${ALLSHOPS_CLOCK_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(event),
    }).catch(() => undefined);
    if (response && response.status < 500 && response.status !== 429) break;
    if (attempt < 4) await delay((attempt + 1) * 1200);
  }
  if (!response?.ok)
    throw new Error(
      `AllShops did not accept an event (HTTP ${response?.status ?? "unavailable"}). Keep it for replay.`,
    );
  const result = await response.json();
  process.stdout.write(
    JSON.stringify({
      eventRef: event.eventRef,
      status: result.status,
      duplicate: result.duplicate,
    }) + "\n",
  );
}
