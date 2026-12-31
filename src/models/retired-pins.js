// HU-6297: which models pinned in the kj configs are retired. It only reads files on disk:
// no provider call, no process, no config file changed.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { readAccounts } from "../accounts/store.js";
import { deadModelRecord } from "../agents/dead-models.js";
import { codexHome } from "../utils/agent-home.js";
import { configPins } from "./config-pins.js";

/** One home's notice.model_migrations: { table } or, when its config.toml is there and unusable, { note }. */
function migrationsOf(home) {
  const file = path.join(home, "config.toml");
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    return err.code === "ENOENT" ? {} : { note: `${file} cannot be read (${err.code ?? err.name})` };
  }
  try {
    return { table: parseToml(text).notice?.model_migrations };
  } catch {
    return { note: `${file} is not valid TOML` }; // never the parser's words: they may quote a secret
  }
}

/** The homes codex may run on, the one it runs on now first. */
function codexHomes() {
  const accounts = readAccounts().accounts.filter((a) => a.provider === "codex").map((a) => a.dir);
  return [...new Set([codexHome(), ...accounts].map((dir) => path.resolve(dir)))];
}

/** The end of a model's chain: undefined when not migrated, null when the chain is a circle. */
function replacementIn(table, model) {
  const seen = new Set();
  let current = model;
  while (Object.hasOwn(table, current) && typeof table[current] === "string") {
    if (seen.has(current)) return null;
    seen.add(current);
    current = table[current];
  }
  return seen.size === 0 ? undefined : current;
}

/** [] for a current pin; else the pin with its replacement and the reason kj remembers. */
function judge(pin, tables) {
  const record = deadModelRecord(pin.agent, pin.model);
  const found = pin.agent === "codex" ? tables.map((t) => replacementIn(t, pin.model)).filter((r) => r !== undefined) : [];
  if (!record && found.length === 0) return [];
  return [{ ...pin, replacement: found.find(Boolean) ?? null, reason: record?.reason ?? null }];
}

/** @returns {Promise<{pins: object[], notes: string[]}>} the retired pins of configPins, each once, on its first `agent` that retired it, with `replacement` and `reason`. */
export async function retiredModelPins(projectDir = process.cwd()) {
  const homes = codexHomes().map(migrationsOf);
  const tables = homes.map((home) => home.table).filter(Boolean);
  const pins = (await configPins(projectDir))
    .flatMap(({ agents, ...pin }) => agents.flatMap((agent) => judge({ ...pin, agent }, tables)).slice(0, 1));
  return { pins, notes: homes.map((home) => home.note).filter(Boolean) };
}

/** The line that says one retired pin to a person. */
export function retiredPinLine({ file, key, model, agent, replacement, reason }) {
  const start = `${file}: ${key} pins ${model}, which`;
  if (replacement) return `${start} ${agent} replaces with ${replacement}`;
  const why = reason && !/^(model )?(is )?retired\.?$/i.test(reason) ? ` (${reason})` : "";
  return `${start} is retired${why}; no replacement is known`;
}

/** The line that says the check itself failed: the error's first line only, as a parser's detail may quote a secret. */
export const uncheckedPinsLine = (err) => `Could not check the pinned models: ${String(err?.message ?? err).split("\n")[0]}`;
