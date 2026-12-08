/** HU-5198: ~/.karajan/trusted-repos.json, the repos whose sensitive config (sensitive.js) this user accepted. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readIfPresent, writeFileAtomic } from "../../packages/ai-trash/src/atomic-write.js";
import { gitOrNull, mainCheckout } from "../utils/main-checkout.js";
import { getKarajanHome } from "../utils/paths.js";
import { sensitiveOf } from "./sensitive.js";
const sortedKeys = (_key, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).toSorted().map((k) => [k, v[k]])) : v);
const digestOf = (projectConfig) => createHash("sha256").update(JSON.stringify(sensitiveOf(projectConfig), sortedKeys)).digest("hex");
/** The git common dir, which every worktree of the repo shares; outside git, the folder. */
const repoKey = (projectDir) => fs.realpathSync(gitOrNull(["rev-parse", "--path-format=absolute", "--git-common-dir"], projectDir) ?? projectDir);
/** HU-5558: where an entry was asked from, the repo's main checkout, which a separate git dir's key cannot name; none when kj cannot tell. */
const askedFrom = (projectDir) => { try { return fs.realpathSync(mainCheckout(projectDir)); } catch { return undefined; } };
export const trustStorePath = (home = getKarajanHome()) => path.join(home, "trusted-repos.json");

/** Its creation time is set the first time it is written. Throws on a store it cannot read. */
async function readStore(home, now) {
  const file = trustStorePath(home);
  const text = await readIfPresent(file);
  let repos = { createdAt: now.toISOString() };
  try { if (text !== null) repos = JSON.parse(text); } catch { repos = null; }
  if (Number.isNaN(Date.parse(repos?.createdAt))) throw new Error(`${file} is not a store kj can read: fix it or move it away`);
  return { file, text, repos };
}
const record = async ({ file, text, repos }, key, entry) => {
  await writeFileAtomic(file, `${JSON.stringify({ ...repos, [key]: entry }, null, 2)}\n`, text);
  return entry;
};
/** Cloned before the store existed (the local reflog, which no clone brings) and already on kj's hooks. */
function wasGoverned(commonDir, projectDir, createdAt) {
  const reflog = path.join(commonDir, "logs", "HEAD");
  const first = fs.existsSync(reflog) && />\s(\d+) [+-]\d{4}/.exec(fs.readFileSync(reflog, "utf8").split("\n")[0]);
  if (!first || Number(first[1]) * 1000 >= Date.parse(createdAt)) return false;
  return gitOrNull(["config", "--local", "--default", "", "core.hooksPath"], projectDir)?.replaceAll("\\", "/") === ".karajan/hooks";
}
/** The first ask is recorded whatever it answers, so a repo counts as existing once and never later. */
async function entryOf(projectDir, digest, { home, now }) {
  const key = repoKey(projectDir);
  const store = await readStore(home, now);
  if (Object.hasOwn(store.repos, key)) return store.repos[key];
  const existing = wasGoverned(key, projectDir, store.repos.createdAt);
  return record(store, key, { digest: existing ? digest : null, at: now.toISOString(), how: existing ? "existing" : "asked", dir: askedFrom(projectDir) });
}
/** @returns {Promise<"nothing-sensitive"|"trusted"|"untrusted"|"changed">} what cannot be read or recorded is not trusted */
export async function trustState({ projectDir, projectConfig, home = getKarajanHome(), now = new Date() }) {
  const digest = digestOf(projectConfig);
  const ask = () => entryOf(projectDir, digest, { home, now });
  // Asked again: of two first asks at once, one finds the store just changed.
  const entry = await ask().catch(ask).catch(() => null);
  if (sensitiveOf(projectConfig).length === 0) return "nothing-sensitive";
  if (!entry?.digest) return "untrusted";
  return entry.digest === digest ? "trusted" : "changed";
}
const decide = async (projectDir, digest, how, home, now = new Date()) =>
  record(await readStore(home, now), repoKey(projectDir), { digest, at: now.toISOString(), how, dir: askedFrom(projectDir) });
export const approveTrust = ({ projectDir, projectConfig, home = getKarajanHome() }) => decide(projectDir, digestOf(projectConfig), "approved", home);
/** The entry stays without a digest: a forgotten repo is not taken for an existing one. */
export const revokeTrust = ({ projectDir, home = getKarajanHome() }) => decide(projectDir, null, "revoked", home);
