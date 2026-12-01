/** HU-5245: the sensitive values of a project config (sensitive.js) are not used until its repo is approved. */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { getKarajanHome } from "../utils/paths.js";
import { printableKey, sensitiveEntries } from "./sensitive.js";
import { trustState } from "./store.js";
export const WITHHELD = Symbol.for("kj.withheld"); // on a loaded config, non-enumerable: its withheld `{path, value}`
const USED = new Set(["trusted", "nothing-sensitive"]);

const changedAt = (node, [key, ...rest], change) => { // a copy; what the path does not cross stays shared (a YAML alias is one object)
  const copy = Array.isArray(node) ? [...node] : { ...node };
  if (rest.length > 0) copy[key] = changedAt(copy[key], rest, change);
  else change(copy, key);
  return copy;
};
let said = false; // cli.js loads the config before any command, kj trust included, which shows the keys itself
const notice = (entries) => {
  if (said || process.argv[2] === "trust") return;
  said = true;
  const keys = entries.map(({ path }) => printableKey(path.join("."))).toSorted().join(", ");
  process.stderr.write(`kj: this repo's config is not approved, so kj does not use its ${keys}. kj trust shows them; a person approves them: kj trust --approve\n`);
};

/** What kj may use and what it withholds. A governed repo without a config is asked about too: one a pull brings later is a change. */
export async function withheld(projectDir, projectConfig) {
  const asIs = { config: projectConfig, entries: [] };
  const dir = resolve(projectDir, ".karajan"); // kj's own home holds the global file: the user's
  if (process.env.CI || dir === resolve(getKarajanHome()) || (!projectConfig && !existsSync(join(dir, "hooks")))) return asIs;
  if (USED.has(await trustState({ projectDir, projectConfig }))) return asIs;
  const entries = sensitiveEntries(projectConfig);
  notice(entries);
  return { config: entries.reduce((config, { path }) => changedAt(config, path, (parent, key) => { delete parent[key]; }), projectConfig), entries };
}

export const putBack = (config, entries = []) => // what a write to the project file must carry: the withheld values, as they were
  entries.reduce((whole, { path, value }) => changedAt(whole, path, (parent, key) => { parent[key] = value; }), config);
