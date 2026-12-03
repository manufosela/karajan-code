/**
 * Telemetry field table (HU-5302). The only fields the endpoint stores. Each entry checks one
 * value: a present field that fails its check makes the request invalid (400); a field not in
 * this table is dropped. Pure: no Firebase import, so tests can load it directly.
 */

const ALLOWED_EVENTS = new Set(["install", "cli_command", "pipeline_complete"]);

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isShortString = (max) => (value) => typeof value === "string" && value.length <= max;
const isNullableNumber = (value) => value === null || isFiniteNumber(value);

export const TELEMETRY_FIELDS = Object.freeze({
  event: (value) => ALLOWED_EVENTS.has(value),
  v: isShortString(32),
  ts: isFiniteNumber,
  os: isShortString(32),
  node: isShortString(32),
  command: isShortString(64),
  mode: isShortString(32),
  agent: isShortString(32),
  taskType: isShortString(32),
  duration_s: isFiniteNumber,
  success: (value) => typeof value === "boolean",
  cached_pct_coder: isNullableNumber,
  cached_pct_reviewer: isNullableNumber,
  cached_pct_total: isNullableNumber,
});

const REQUIRED_FIELDS = ["event", "v", "ts"];

const isPresent = (payload, field) => payload[field] !== undefined;

/** True when the payload has the required fields and every present known field passes its check. */
export function isValidPayload(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (!REQUIRED_FIELDS.every((field) => isPresent(payload, field))) return false;
  return Object.entries(TELEMETRY_FIELDS).every(
    ([field, check]) => !isPresent(payload, field) || check(payload[field]),
  );
}

/** The known fields present in the payload, with their values. Unknown fields are dropped. */
export function pickTelemetryFields(payload) {
  const picked = {};
  for (const field of Object.keys(TELEMETRY_FIELDS)) {
    if (isPresent(payload, field)) picked[field] = payload[field];
  }
  return picked;
}
