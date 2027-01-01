// HU-5437 (ADR 0074): accept writes a proposal to the personal config, dismiss hides it (KARAJAN_HOME), a daily notice.
import fs from "node:fs";
import path from "node:path";
import { isAlias, parse, parseDocument, visit } from "yaml";
import { getConfigPath, getLocalConfigPath, getProjectConfigPath, loadConfig } from "../config.js";
import { getKarajanHome } from "../utils/paths.js";
import { effectiveRoleTables, modelRadar, readClaudeModels, readCodexModels } from "./radar.js";
const [DISMISSED_FILE, NOTICE_FILE, DAY_MS] = ["models-dismissed.json", "models-notice.json", 24 * 60 * 60 * 1000];
const ROLE_KEYS = { coder: ["model_routing", "by_provider"], reviewer: ["reviewer_model_by_tier"] };
const sameChoice = (a, b) => a.agent === b.agent && a.role === b.role && a.proposed === b.proposed;
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const writeEnsuringDir = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const writeHomeJson = (home, file, data) => writeEnsuringDir(path.join(home, file), JSON.stringify(data, null, 2));
export const readDismissed = (home = getKarajanHome()) => readJson(path.join(home, DISMISSED_FILE), []);
/** The radar result without the proposals the user dismissed (a newer model is still proposed). */
export const withoutDismissed = (result, dismissed = readDismissed()) => ({ ...result, proposals: result.proposals.filter((p) => !dismissed.some((d) => sameChoice(d, p))) });
const validateChoice = (choice) => { if (!choice.agent || !Object.hasOwn(ROLE_KEYS, choice.role) || !choice.proposed) { throw new Error("usage: kj models accept|dismiss <agent> <coder|reviewer> <model>"); } return choice; };
/** Of the [file, config] layers above the personal config (local, then project), the first setting one of `levels` for the agent. */
export const overridingLayer = (layers, { agent, role }, levels) =>
  layers.find(([, config]) => Object.keys([...ROLE_KEYS[role], agent].reduce((node, key) => node?.[key], config) ?? {}).some((level) => levels.includes(level)))?.[0];
/** YAML `source` with `model` at each of `levels` under `keys`; its comments, layout and other entries stay as written. */
export const withModelLevels = (source, keys, levels, model) => { const doc = parseDocument(source); levels.forEach((level) => doc.setIn([...keys, level], model)); return doc.toString({ lineWidth: 0 }); };
/** The anchor names some alias in `doc` points to. */
const aliasedAnchors = (doc) => {
  const anchors = new Set();
  visit(doc, { Alias: (_, alias) => { anchors.add(alias.source); } });
  return anchors;
};
/**
 * True when writing `levels` under `keys` would change another entry too: a node on the way (the root, each map above
 * `keys`, the map at `keys`) is an alias or carries an anchor some alias points to, or a written level's model carries one.
 * An alias at a level is not shared: the write replaces it and leaves the anchored model as is.
 */
export const sharedThroughAnchor = (source, keys, levels = []) => {
  const doc = parseDocument(source);
  const aliased = aliasedAnchors(doc);
  const carriesAliasedAnchor = (node) => aliased.has(node?.anchor);
  const onTheWay = Array.from({ length: keys.length + 1 }, (_, depth) => doc.getIn(keys.slice(0, depth), true));
  return onTheWay.some((node) => isAlias(node) || carriesAliasedAnchor(node)) || levels.some((level) => carriesAliasedAnchor(doc.getIn([...keys, level], true)));
};
/** Writes `proposed` for every level of the role's effective table holding the model it replaces; refused when a higher config sets one. */
export async function acceptProposal(choice, { cwd = process.cwd(), radar = modelRadar, file = getConfigPath() } = {}) {
  const { agent, role, proposed } = validateChoice(choice);
  const tables = effectiveRoleTables((await loadConfig(cwd)).config);
  const currents = withoutDismissed(radar({ tables })).proposals.filter((p) => sameChoice(p, choice)).map((p) => p.current);
  if (!currents.length) throw new Error(`${proposed} is not a current ${role} proposal for ${agent}; see kj models`);
  const levels = Object.entries(tables[role][agent] ?? {}).filter(([, model]) => currents.includes(model)).map(([level]) => level);
  const overriding = overridingLayer([getLocalConfigPath(cwd), getProjectConfigPath(cwd)].map((layer) => [layer, parse(readText(layer), { merge: true }) ?? {}]), choice, levels);
  if (overriding) throw new Error(`${overriding} sets ${[...ROLE_KEYS[role], agent].join(".")}, which takes precedence over the personal config: change it there`);
  const roleKeys = [...ROLE_KEYS[role], agent];
  if (sharedThroughAnchor(readText(file), roleKeys, levels)) throw new Error(`${file} shares ${roleKeys.join(".")} or one of its models with another entry through a YAML anchor: split it by hand before accepting`);
  writeEnsuringDir(file, withModelLevels(readText(file), roleKeys, levels, proposed)); // a fresh install has no personal config dir yet
  return `kj models: ${agent} ${role} now uses ${proposed} (${levels.join(", ")}) in ${file}`;
}
export function dismissProposal(choice, { home = getKarajanHome() } = {}) {
  const { agent, role, proposed } = validateChoice(choice);
  writeHomeJson(home, DISMISSED_FILE, [...readDismissed(home).filter((d) => !sameChoice(d, choice)), { agent, role, proposed }]);
  return `kj models: ${proposed} is no longer proposed for ${agent} ${role}`;
}
export const noticeRadar = (config) => modelRadar({ readers: { codex: () => readCodexModels(), claude: () => readClaudeModels() }, tables: effectiveRoleTables(config) }); // never agy: its list takes a process, which can stall
/** At most once a day, on stderr: pending proposals and retired models. Never throws. */
export async function printModelsNotice({ home = getKarajanHome(), env = process.env, now = Date.now(), write = (s) => process.stderr.write(s) } = {}) {
  try {
    if (env.KJ_NO_UPDATE_CHECK === "1") return;
    const age = now - readJson(path.join(home, NOTICE_FILE), {})?.shownAt;
    if (age >= 0 && age < DAY_MS) return; // a stamp from the future (clock moved back) does not silence it
    writeHomeJson(home, NOTICE_FILE, { shownAt: now }); // first: a radar that fails or stalls is tried once a day, not on every command
    const [{ config }, { radarWithPins }] = await Promise.all([loadConfig(process.cwd()), import("../commands/models.js")]);
    const { proposals, retired } = withoutDismissed(await radarWithPins({ radar: () => noticeRadar(config) }), readDismissed(home));
    if (proposals.length || retired.length) write(`kj models: ${proposals.length} model proposal(s), ${retired.length} retired model(s) pending; see kj models\n`);
  } catch { /* Reminder only: never fail the command because of it. */ }
}
