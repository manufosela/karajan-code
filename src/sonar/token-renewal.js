// HU-5157: the one path to a Sonar token the server accepts. Passwords and
// tokens travel in fetch headers, never in process arguments or messages.
import { randomUUID } from "node:crypto";
import { bootstrapSonarToken, call, persistSecret } from "./token-bootstrap.js";
import { loadSonarCredentials, saveSonarToken } from "./credentials.js";
import { readSonarTokenFile, rememberRenewedToken, resolveSonarCredentials, serverAddress } from "./config-resolver.js";

/** A token logs in as the user, with no password. @returns {Promise<"valid"|"rejected"|"unknown">} unknown = no clear answer */
export async function checkSonarLogin(host, user, pass = "") {
  const res = await call(host, "/api/authentication/validate", { user, pass }).catch(() => null);
  if (res?.status === 401 || (res?.status === 200 && res.body?.valid === false)) return "rejected";
  return res?.status === 200 && res.body?.valid === true ? "valid" : "unknown";
}

// An expired env token must not cost a new token per process: the last renewal may still work.
async function persistedToken(host, rejected) {
  const saved = new Set([(await loadSonarCredentials())?.token, readSonarTokenFile()]);
  for (const token of saved) {
    if (token && token !== rejected && (await checkSonarLogin(host, token)) === "valid") return token;
  }
  return null;
}

const createOne = (host) => `Fix: create one at ${serverAddress(host)}/account/security and set it in KJ_SONAR_TOKEN`;
const noToken = (host, why) => new Error(`SonarQube at ${serverAddress(host)} accepted the admin login but created no token (${why}). ${createOne(host)}`);

// The default login goes through the bootstrap, which rotates its password.
async function bootstrapToken(host) {
  const boot = await bootstrapSonarToken({ host });
  if (!boot.ok) throw noToken(host, "default login");
  if (boot.passwordRotationError) process.stderr.write(`sonar: admin/admin is still active, change it at ${serverAddress(host)}/account/security\n`);
  return boot.token;
}

async function generateToken(host, user, pass) {
  const res = await call(host, "/api/user_tokens/generate", { method: "POST", user, pass, form: { name: `karajan-${randomUUID()}` } }).catch(() => null);
  if (res?.status === 200 && res.body?.token) return res.body.token;
  throw noToken(host, `HTTP ${res?.status ?? "no answer"}`);
}

async function createToken(config, host) {
  const { user, passwords } = await resolveSonarCredentials(config);
  let answered = true;
  for (const pass of passwords) {
    const login = await checkSonarLogin(host, user, pass);
    if (login === "valid") return user === "admin" && pass === "admin" ? bootstrapToken(host) : generateToken(host, user, pass);
    if (login === "unknown") answered = false;
  }
  throw new Error(`SonarQube at ${serverAddress(host)} ${answered
    ? "rejects every admin password kj knows. Fix: set KJ_SONAR_ADMIN_PASSWORD to its current admin password and run kj again"
    : "did not answer the login check. Fix: run 'kj sonar start'"}`);
}

async function persistToken(token) {
  try {
    persistSecret("sonar.token", token);
    await saveSonarToken(token);
  } catch (error) {
    process.stderr.write(`sonar: the renewed token works but could not be saved (${error.code ?? error.name})\n`);
  }
  return token;
}

/** The cause and the one step when the server is not kj's to log in to. */
export const externalTokenReason = (host, rejected) =>
  `the external SonarQube at ${serverAddress(host)} ${rejected ? "rejects the Sonar token." : "needs a Sonar token and none is configured."} ${createOne(host)}`;

/** Replaces a rejected or missing token: in force in this process for its host only, and persisted. Throws with the cause and one step. */
export async function renewSonarToken(config, host, rejected = null) {
  if (config?.sonarqube?.external === true) throw new Error(externalTokenReason(host, rejected));
  const token = (await persistedToken(host, rejected)) ?? (await persistToken(await createToken(config, host)));
  rememberRenewedToken(host, token);
  return token;
}
