/**
 * Models the provider has retired, remembered (KJC-TSK-0827).
 *
 * KJC-TSK-0859 made a dead model recoverable: the chain moves on. What it does
 * not do is stop the SECOND run from paying for the same corpse, and the third,
 * and every one after, because the dead model is still what the config pins.
 * The field case: codex retired gpt-5.4 and gpt-5.4-mini on 2026-09-09 and the
 * reviewer kept calling a dead model on every single run.
 *
 * So kj remembers, per account (this is a global fact, not a project one), and
 * skips a model it has watched die. Two deliberate limits:
 *
 *  - kj NEVER edits the user's declaration. The pin is theirs; kj says which
 *    line to change and keeps working meanwhile. (The card asked for the
 *    config to be rewritten; that part is the user's call, and it is asked in
 *    the card rather than decided here.)
 *  - an entry expires. A wrong verdict must heal by itself, and a provider
 *    bringing a model back must not need a cache flush nobody would think of.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { isModelCompatible } from "../config/model-family.js"; // HU-6163: a leaf, so role resolution may read this store
import { projectKey } from "../accounts/project-key.js";
import { accountFor, readAccounts } from "../accounts/store.js";
import { ACCOUNT_VAR, accountLabel } from "../utils/agent-home.js";
import { getKarajanHome } from "../utils/paths.js";

/** A month is long enough to stop paying for it, short enough to be wrong. */
export const DEAD_MODEL_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const storePath = () => join(getKarajanHome(), "dead-models.json");

/** HU-6329: the env of each claude account when kj has several; else []. */
function accountEnvs(provider) {
  const own = provider === "claude" ? readAccounts().accounts.filter((a) => a.provider === provider) : [];
  return own.length < 2 ? [] : own.map((a) => ({ [ACCOUNT_VAR[provider]]: a.dir }));
}

/** HU-6329: with several claude accounts in kj, the one of `env` (default: the one the next call runs on); else null. */
function accountOf(provider, env) {
  if (accountEnvs(provider).length === 0) return null;
  return accountLabel(provider, { env: env ?? accountFor(provider, { projectKey: projectKey() }).env });
}

const keyOf = (provider, model, env) => [provider, model, accountOf(provider, env)].filter(Boolean).join("::");

function load() {
  const file = storePath();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    // A corrupt store is not a reason to fail a run: kj forgets and relearns.
    return {};
  }
}

/** @returns {boolean} true when the record was written. */
export function recordDeadModel({ provider, model, reason = null, now = Date.now(), env }) {
  if (!provider || !model) return false;
  const store = load();
  store[keyOf(provider, model, env)] = { provider, model, reason, at: new Date(now).toISOString(), expiresAt: now + DEAD_MODEL_TTL_MS };
  try {
    const file = storePath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(store, null, 2));
    return true;
  } catch {
    // Remembering is an optimisation, never a gate: if the home is read-only
    // the run still works, it just pays the dead call again.
    return false;
  }
}

/**
 * Without `env` the call's account is not known: the model is gone only when every account has a live record of it.
 * @returns {null|{provider: string, model: string, reason: string|null, at: string}}
 */
export function deadModelRecord(provider, model, now = Date.now(), env = undefined) {
  if (!provider || !model) return null;
  const store = load();
  const envs = env ? [] : accountEnvs(provider);
  const hits = (envs.length > 0 ? envs : [env]).map((one) => store[keyOf(provider, model, one)]);
  return hits.every((hit) => hit?.expiresAt > now) ? hits[0] : null; // expired: try it again
}

/** HU-6104: the model the agent passes on, as BaseAgent.getRoleModel reads it: its default instead of one of another family or retired. */
export const modelUsed = (provider, model) => (model && isModelCompatible(provider, model) && !deadModelRecord(provider, model) ? model : null);

/** Live entries only, newest first — for `kj doctor` and friends. */
export function listDeadModels(now = Date.now()) {
  return Object.values(load())
    .filter((e) => e.expiresAt > now)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
