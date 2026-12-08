// HU-5618 (ADR 0079): the stored Linear OAuth token refreshes itself (PKCE: client_id, no secret) when it expires.
import { setTimeout as delay } from "node:timers/promises";
import { BoardOfflineError, BoardRejectedError } from "./board-errors.js";
import { readLinearCredentialsSync, storedLinearToken, writeLinearCredentials } from "./credentials.js";

const TOKEN_URL = "https://api.linear.app/oauth/token";
const EXPIRY_MARGIN_MS = 60_000;
const RECHECKS_MS = [0, 100, 250, 500]; // the file read now, then after short waits: the other kj may still be saving
const AGAIN = "run kj login linear again";

const refused = (why) => new BoardRejectedError(`${why}: ${AGAIN}`);
const expiresSoon = ({ expires_at: at }) => typeof at === "number" && at - Date.now() <= EXPIRY_MARGIN_MS;

// No token, access or refresh, ever reaches an error message.
const redactor = (stored) => (text) => [stored.access_token, stored.refresh_token]
  .filter((secret) => typeof secret === "string" && secret !== "")
  .reduce((clean, secret) => clean.split(secret).join("[redacted]"), String(text));

async function postRefresh(stored, fetch) {
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: stored.refresh_token, client_id: stored.client_id });
  try {
    return await fetch(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
  } catch (err) {
    throw new BoardOfflineError(`Linear unreachable while refreshing the sign-in: ${redactor(stored)(err.message)}`);
  }
}

/** Throttled (429) or down (5xx): Linear judged no token, so kj may retry later with the stored sign-in as it is. */
function throwIfUnavailable(res) {
  if (res.status === 429) throw new BoardOfflineError(`Linear rate limit while refreshing the sign-in: retry in ${res.headers.get("retry-after") ?? "unknown"} seconds`);
  if (res.status >= 500) throw new BoardOfflineError(`Linear unreachable while refreshing the sign-in: HTTP ${res.status}`);
}

async function readGrant(res) {
  if (!res.ok) throw refused(`Linear refused to refresh the sign-in (HTTP ${res.status})`);
  const grant = await res.json().catch(() => null);
  if (typeof grant?.access_token !== "string" || grant.access_token === "") throw refused("Linear answered the refresh without a token");
  return grant;
}

/** The access token another kj saved over the one this refresh started from, or null when none lands in time. */
async function tokenSavedByAnotherKj(started, env) {
  for (const wait of RECHECKS_MS) {
    await delay(wait);
    const token = readLinearCredentialsSync({ env })?.access_token;
    if (typeof token === "string" && token !== "" && token !== started) return token;
  }
  return null;
}

// Still the sign-in the refresh started from: same access token, refresh token and OAuth app.
const sameSignIn = (current, stored) => ["access_token", "refresh_token", "client_id"].every((key) => current?.[key] === stored[key]);

/** The token of the sign-in saved while the refresh was pending, or the refusal when the sign-in was removed meanwhile. */
function tokenOfNewerSignIn(current) {
  if (typeof current?.access_token === "string" && current.access_token !== "") return current.access_token;
  throw refused("the stored Linear sign-in was removed while it was being refreshed");
}

/** Trades the stored refresh token for a new pair and saves it unless the sign-in changed meanwhile; returns the token to send. */
async function refreshStoredToken({ env, fetch }) {
  const stored = readLinearCredentialsSync({ env });
  if (!stored?.refresh_token || !stored.client_id) throw refused("the stored Linear sign-in cannot be refreshed");
  const res = await postRefresh(stored, fetch);
  throwIfUnavailable(res);
  // Refused: another kj sharing the file may have spent this refresh token first (no lock file, which a crash leaves stale).
  const saved = res.ok ? null : await tokenSavedByAnotherKj(stored.access_token, env);
  if (saved) return saved;
  const grant = await readGrant(res);
  const expires_at = typeof grant.expires_in === "number" ? Date.now() + grant.expires_in * 1000 : undefined;
  // Saved only over the sign-in it started from: a sign-in, a sign-out or another kj's refresh that landed while the POST
  // was pending is kept. Lock-free on purpose (no lock file a crash could leave stale): the brief window between this
  // re-read and the write is accepted.
  const current = readLinearCredentialsSync({ env });
  if (!sameSignIn(current, stored)) return tokenOfNewerSignIn(current);
  // OAuth may not rotate the refresh token: the stored one then stays valid.
  await writeLinearCredentials({ ...stored, access_token: grant.access_token, refresh_token: grant.refresh_token ?? stored.refresh_token, expires_at }, { env });
  return grant.access_token;
}

/** The getter the client asks before each request: the stored token, refreshed when it expires within 60 s or Linear rejected it. */
export function storedTokenGetter({ env = process.env, fetch = globalThis.fetch } = {}) {
  let refreshing; // one refresh at a time: a rotated refresh token is spent on first use
  const refresh = () => (refreshing ??= refreshStoredToken({ env, fetch }).finally(() => { refreshing = undefined; }));
  return async ({ rejected } = {}) => {
    const token = storedLinearToken({ env });
    // A rejected token is refreshed (or joins the refresh in flight) only while it is still the stored one; one already
    // replaced, by an earlier refresh or another kj, is sent as is, so the new refresh token is never spent twice.
    if (token === rejected) return refresh();
    return expiresSoon(readLinearCredentialsSync({ env })) ? refresh() : token;
  };
}
