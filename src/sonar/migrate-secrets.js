// HU-5570 (ADR 0077, 0078): the kj ymls' Sonar secrets go to the Karajan home as writeConfig sends them, cutting only their lines.
import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, parse, parseDocument } from "yaml";
import { readIfPresent, writeFileAtomic } from "../../packages/ai-trash/src/atomic-write.js";
import { SECRET_PATHS } from "../config/secrets.js";
import { getConfigPath, getLocalConfigPath, getProjectConfigPath, parseYamlOrThrow } from "../config/loader.js";
import { keepSonarSecrets } from "./keep-secrets.js";
import { keepSonarcloudToken } from "./sonarcloud.js";

const HOME_KEYS = { "sonarqube.token": "token", "sonarqube.admin_password": "admin_password" }; // the ones the home's credentials keep
const CLOUD_KEY = "sonarcloud.token"; // HU-5656: kept in the home's sonarcloud.token
const byName = (secrets) => Object.fromEntries(secrets.map(({ name, value }) => [name, value]));
const sonarOf = (values) => Object.fromEntries(Object.entries(HOME_KEYS).filter(([name]) => values[name]).map(([name, field]) => [field, values[name]]));
const setsKey = (loaded, name) => { const [section, key] = name.split("."); return Object.hasOwn(Object(loaded[section] ?? {}), key); };
const orNull = (read) => { try { return read(); } catch { return null; } };

/** The global kj.config.yml. @returns {Promise<string[]>} one line per file changed or kept (file and key, never a value) */
export const migrateHomeSecrets = async () => migrate([getConfigPath()], { replace: true });

/** A repo's project and local kj ymls, the project one first as the local one outranks it (ADR 0078). @returns {Promise<string[]>} */
export const migrateProjectSecrets = async (projectDir) => migrate([getProjectConfigPath(projectDir), getLocalConfigPath(projectDir)], { replace: false });

// Every secret is kept in the home before any yml is written, so a home that cannot keep one leaves every yml as it was.
async function migrate(paths, { replace }) {
  const files = (await Promise.all(paths.map(readYml))).filter(Boolean);
  if (!files.some((file) => file.unparseable || file.secrets.length)) return [];
  const outranking = replace ? {} : byName(remaining(await readYml(getConfigPath()))); // the global yml's, in effect above a repo one
  const plans = [];
  for (const [i, file] of files.entries()) plans.push(file.unparseable ? file : await plan(file, { replace, outranking, under: [...plans], over: files.slice(i + 1) }));
  for (const { path, text, cut } of plans) if (typeof cut === "string") await writeFileAtomic(path, cut, text); // a temp renamed over it, refused if it changed since read
  return plans.map(report).filter(Boolean);
}

async function readYml(path) {
  const text = await readIfPresent(path);
  if (text === null) return null;
  const [data, loaded] = [readData(text), orNull(() => parseYamlOrThrow(text, path))]; // the structure, and the values as kj's loader reads them
  return data === null || loaded === null ? { path, unparseable: true } : { path, text, loaded, secrets: SECRET_PATHS.map((secretPath) => findSecret(secretPath, loaded, data)).filter(Boolean) };
}

// The data as the parser locating each secret reads it (aliases, merge keys) or null: a duplicated key could hide a secret, a lost anchor or bad merge breaks it.
const readData = (text) => orNull(() => parse(text, { merge: true, logLevel: "error" }) ?? {}); // it throws on an error, toJS on the alias and the merge ones

// Its value as kj's loader reads it, a falsy one no secret as for the resolver; one the locating parser reads otherwise (`%YAML 1.1`'s `on`) is ambiguous, never moved.
function findSecret([section, key], loaded, data) {
  const raw = loaded[section]?.[key], [value, located] = [raw, data[section]?.[key]].map((found) => (!found || typeof found === "object" ? null : String(found)));
  return !raw || (value ?? located) === null ? null : { name: `${section}.${key}`, value: value ?? located, ambiguous: value !== located };
}

// A yml kj cannot parse can tell no Sonar secret in effect; the secrets one holds once migrated are all of one not rewritten (ADR 0078).
const parsed = (file) => { if (file?.unparseable) throw new Error(`kj cannot parse ${file.path} to tell which Sonar secret is in effect; fix it, the repo kj ymls are left as they were`); return file; };
const remaining = (file) => (typeof parsed(file)?.cut === "string" ? file.secrets.filter(({ name }) => !file.moved.includes(name)) : (file?.secrets ?? []));

// A secret that differs from one staying in a repo yml it outranks stays too, never sent home: removing it hands over to that one.
async function plan(file, { replace, outranking, under, over }) {
  const judged = file.secrets.filter(({ ambiguous }) => !ambiguous);
  const shadowed = judged.filter(({ name }) => over.some((above) => setsKey(parsed(above).loaded, name))).map(({ name }) => name); // a key a yml above sets, empty too, is that one's in kj's loader: this one is not in effect here
  const sure = judged.filter(({ name }) => !shadowed.includes(name)), below = sure.length ? byName(under.flatMap(remaining)) : {};
  const pinned = sure.filter(({ name, value }) => (below[name] ?? value) !== value).map(({ name }) => name);
  const sent = byName(sure.filter(({ name }) => !pinned.includes(name)));
  const home = [ // each throws naming its home file, never a value
    ...await keepSonarSecrets(sonarOf(sent), { replace, outranking: sonarOf(outranking) }),
    ...await keepSonarcloudToken(sent[CLOUD_KEY], { replace, outranking: outranking[CLOUD_KEY] }),
  ];
  const kept = replace ? [] : [...pinned, ...home]; // as writeConfig: the global yml drops each one, a repo yml keeps one that differs
  const moved = sure.map(({ name }) => name).filter((name) => !kept.includes(name));
  return { ...file, moved, kept, shadowed, cut: moved.length ? cutSecrets(file.text, moved) : null };
}

// A file kj cannot cut cleanly is left as it is; its secret is already where it goes, so the person removes it by hand.
function report({ path, unparseable, secrets = [], moved = [], kept = [], shadowed = [], cut }) {
  if (unparseable) return `${path}: not valid YAML, left as it is`;
  const byHand = moved.length > 0 && cut === null, ambiguous = secrets.filter((secret) => secret.ambiguous).map(({ name }) => name);
  const parts = [
    moved.length && `${moved.join(", ")} ${byHand ? "kept in" : "moved to"} the Karajan home`,
    byHand && "remove it from this file by hand, kj cannot cut it out keeping every other line as it is",
    kept.length && `${kept.join(", ")} stays, it differs from the one in effect (ADR 0078)`,
    shadowed.length && `${shadowed.join(", ")} stays, not in effect here as the local yml sets it: remove it by hand`,
    ambiguous.length && `${ambiguous.join(", ")} stays, two YAML parsers read its value differently: move it by hand`,
  ].filter(Boolean);
  return parts.length ? `${path}: ${parts.join("; ")}` : null;
}

// Each secret's own whole lines go; a cut that changes anything but those keys (flow mapping, anchor, alias, merge) returns null.
function cutSecrets(text, names) {
  const out = names.reduce((current, name) => cutLines(current, name.split(".")), text);
  const expected = readData(text); // each section is replaced by a copy, never changed in place: a setting aliasing it shares the object
  for (const [section, key] of names.map((name) => name.split("."))) expected[section] = Object.fromEntries(Object.entries(expected[section]).filter(([name]) => name !== key));
  return isDeepStrictEqual(readData(out), expected) ? out : null;
}

// A section left empty becomes `{}`, since an empty one would read as null over the defaults.
function cutLines(text, [section, key]) {
  const owner = parseDocument(text).contents?.items?.find((item) => isScalar(item.key) && item.key.value === section);
  const pair = isMap(owner?.value) ? owner.value.items.find((item) => isScalar(item.key) && item.key.value === key) : null;
  if (!pair?.value?.range) return text; // nothing of its own to cut: the check in cutSecrets leaves the file as it is
  const start = text.lastIndexOf("\n", pair.key.range[0] - 1) + 1, newline = text.indexOf("\n", pair.value.range[1] - 1);
  const out = text.slice(0, start) + (newline === -1 ? "" : text.slice(newline + 1));
  if (owner.value.items.length > 1) return out;
  const colon = out.indexOf(":", owner.key.range[1]) + 1;
  return `${out.slice(0, colon)} {}${out.slice(colon)}`;
}
