// HU-5619 (ADR 0079): kj login linear, the browser OAuth 2.0 sign-in with PKCE S256 against a loopback redirect.
// kj ships no client id: it comes from --client-id, LINEAR_CLIENT_ID, the 0600 credentials file or a TTY prompt.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { BoardRejectedError } from "./board-errors.js";
import { deleteLinearCredentials, readLinearCredentials, writeLinearCredentials } from "./credentials.js";

const AUTHORIZE_URL = "https://linear.app/oauth/authorize";
const TOKEN_URL = "https://api.linear.app/oauth/token";
const LOOPBACK_HOSTS = ["127.0.0.1", "::1"]; // `localhost` in the redirect may reach either: kj holds both, or the login does not start
const NO_IPV6 = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]); // a host without IPv6 serves the login on 127.0.0.1 alone
const LOOPBACK_PORT = 41917; // the redirect the team's Linear app registers; loginLinear's `port` moves it only for tests
const redirectUriOf = (port) => `http://localhost:${port}/callback`;
const DEFAULT_TIMEOUT_MS = 5 * 60_000;

const nonEmpty = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

const missingClientId = () => new BoardRejectedError(
  "Linear login needs the client id of your team's OAuth app: export LINEAR_CLIENT_ID=<id> "
  + "or run kj login linear --client-id <id> with the client id your team shares",
);

/** --client-id, else LINEAR_CLIENT_ID, else the stored one, else asked at a TTY; never a default shipped in kj. */
async function resolveClientId({ clientId, env, isTTY, prompt }) {
  const known = nonEmpty(clientId) ?? nonEmpty(env.LINEAR_CLIENT_ID) ?? nonEmpty((await readLinearCredentials({ env }))?.client_id);
  if (known) return known;
  if (!isTTY || typeof prompt !== "function") throw missingClientId();
  const typed = nonEmpty(await prompt("Client id of your team's Linear OAuth app: "));
  if (!typed) throw missingClientId();
  return typed;
}

/** A fresh PKCE verifier, its S256 challenge and a random state for every login. */
function pkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge, state: randomBytes(24).toString("base64url") };
}

const authorizeUrl = ({ clientId, challenge, state, redirectUri }) => {
  const url = new URL(AUTHORIZE_URL);
  for (const [key, value] of Object.entries({
    client_id: clientId, response_type: "code", scope: "read,write", redirect_uri: redirectUri,
    code_challenge: challenge, code_challenge_method: "S256", state, prompt: "consent",
  })) url.searchParams.set(key, value);
  return url.toString();
};

/** Why a callback that carries this login's state is refused, or null when it brings a code. */
function callbackRefusal(params) {
  if (params.has("error")) return `Linear refused the sign-in (${params.get("error")})`;
  if (!nonEmpty(params.get("code"))) return "the callback carries no authorization code";
  return null;
}

const answer = (res, status, body, onSent) =>
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", connection: "close" }).end(body, onSent);

/**
 * Answers one request. Only a callback with this login's state settles it, with its code or its refusal once the answer
 * is sent; a malformed target (`//[`), another path or another state is refused here and the login keeps waiting.
 * Its page never claims the sign-in: the token exchange and the credential write can still fail, the terminal says.
 */
function handleCallback(req, res, state, settle) {
  const url = URL.parse(req.url ?? "/", "http://localhost");
  if (url?.pathname !== "/callback") return answer(res, url ? 404 : 400, "");
  if (url.searchParams.get("state") !== state) return answer(res, 400, "kj login linear: this callback is not from the sign-in in progress.");
  const refusal = callbackRefusal(url.searchParams);
  const body = refusal ? `kj login linear failed: ${refusal}.` : "Linear authorization received. Return to the terminal, which says whether kj finished signing in. You can close this tab.";
  return answer(res, refusal ? 400 : 200, body, () => settle(refusal ? new BoardRejectedError(refusal) : null, url.searchParams.get("code")));
}

/** Binds one loopback address; only a host without IPv6 goes on without [::1], any other failure stops the login. */
const listen = (server, port, host) => new Promise((resolveListen, rejectListen) => {
  server.once("error", (err) => (host === "::1" && NO_IPV6.has(err.code) ? resolveListen()
    : rejectListen(new BoardRejectedError(`port ${port} on ${host} is not free for the Linear login (${err.code})`))));
  server.listen({ port, host, ipv6Only: host === "::1" }, resolveListen);
});

const closeServer = (server) => new Promise((resolveClose) => {
  server.closeAllConnections();
  server.close(() => resolveClose());
});

/** Listens on both loopback addresses before `onListening`, which it never awaits, and resolves with the code; always frees the ports. */
async function awaitAuthorizationCode({ state, timeoutMs, port, onListening }) {
  const { promise, resolve, reject } = Promise.withResolvers();
  promise.catch(() => {}); // awaited below; a timeout while the port is still opening must not go unhandled
  const settle = (err, code) => (err ? reject(err) : resolve(code));
  const servers = LOOPBACK_HOSTS.map(() => createServer((req, res) => handleCallback(req, res, state, settle)));
  const timer = setTimeout(() => reject(new BoardRejectedError("Linear login timed out waiting for the browser")), timeoutMs);
  try {
    for (const [index, host] of LOOPBACK_HOSTS.entries()) await listen(servers[index], port, host);
    onListening();
    return await promise;
  } finally {
    clearTimeout(timer);
    await Promise.all(servers.filter((server) => server.listening).map(closeServer));
  }
}

/** Trades the code for tokens with the PKCE verifier (no client secret) in the shape HU-5618 refreshes. */
async function exchangeCode({ code, verifier, clientId, fetch, redirectUri }) {
  const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier });
  const res = await fetch(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
  if (!res.ok) throw new BoardRejectedError(`Linear refused the token exchange (HTTP ${res.status})`);
  const grant = await res.json().catch(() => null);
  if (!nonEmpty(grant?.access_token)) throw new BoardRejectedError("Linear answered the token exchange without a token");
  const expires_at = typeof grant.expires_in === "number" ? Date.now() + grant.expires_in * 1000 : undefined;
  return { access_token: grant.access_token, refresh_token: grant.refresh_token, expires_at, client_id: clientId };
}

/** Never awaited and never rejects: a launcher that fails or never returns leaves the printed URL to open by hand. */
async function openAuthorizePage(url, { openBrowser, print }) {
  print(`Open this URL to sign kj in to Linear: ${url}`);
  try {
    await openBrowser(url);
  } catch (err) {
    print(`The browser could not be opened (${err.message}): open the URL above by hand.`);
  }
}

/** kj login linear: signs in through the browser and stores the tokens and the client id in the Karajan home (0600). */
export async function loginLinear({
  clientId, env = process.env, fetch = globalThis.fetch, openBrowser, print = (line) => process.stdout.write(`${line}\n`),
  prompt, isTTY = Boolean(process.stdin?.isTTY), timeoutMs = DEFAULT_TIMEOUT_MS, port = LOOPBACK_PORT,
} = {}) {
  if (typeof openBrowser !== "function") throw new TypeError("loginLinear needs an openBrowser function");
  const resolvedClientId = await resolveClientId({ clientId, env, isTTY, prompt });
  const { verifier, challenge, state } = pkcePair();
  const redirectUri = redirectUriOf(port);
  const url = authorizeUrl({ clientId: resolvedClientId, challenge, state, redirectUri });
  const code = await awaitAuthorizationCode({ state, timeoutMs, port, onListening: () => openAuthorizePage(url, { openBrowser, print }) });
  const credentials = await exchangeCode({ code, verifier, clientId: resolvedClientId, fetch, redirectUri });
  await writeLinearCredentials(credentials, { env });
  print("kj is signed in to Linear.");
  return { expires_at: credentials.expires_at };
}

/** kj logout linear: the stored sign-in is deleted; already signed out is fine. */
export async function logoutLinear({ env = process.env } = {}) {
  await deleteLinearCredentials({ env });
}
