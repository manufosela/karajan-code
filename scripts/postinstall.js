#!/usr/bin/env node
/**
 * postinstall hook – registers karajan-mcp in Claude Code and Codex
 * automatically after `npm install`.
 *
 * - Non-interactive, silent on success.
 * - Idempotent: safe to run many times.
 * - Never fails hard (exits 0 even on error) so `npm install` is not blocked: static imports
 *   are Node's standard library only, everything else is loaded inside `main()`.
 */
import { existsSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const MANUAL_COMMAND = `KJ_REGISTER_MCP=1 node ${path.join(__dirname, "postinstall.js")}`;
const REGISTRY_PATH = path.join(os.homedir(), ".karajan", "instances.json");

async function readJson(file) {
  const raw = await fs.readFile(file, "utf8");
  return JSON.parse(raw);
}

const CLAUDE_JSON_PATH = path.join(os.homedir(), ".claude.json");

// KJC-BUG-0179 (#1730): a home INSIDE the npm package is the old default
// this script wrote itself — wiped on every reinstall, never where `kj init`
// stores kj.config.yml. Such a value is stale, not a user choice.
// KJC-BUG-0181: in a linked install (npm link, source tree) the package does
// not live under node_modules, so THIS package's own `.karajan` is the same
// stale default under another path — compared as a path, not a pattern.
const isPackageDirHome = (home) => /node_modules[\\/]karajan-code[\\/]\.karajan[\\/]?$/.test(home)
  || path.resolve(home) === path.join(ROOT_DIR, ".karajan");

// KJC-BUG-0404: the .karajan of a git working tree is a project's own state (ADR 0032). Taken as
// the home, every project's home data (audits, stories, board) landed in that repo.
function isProjectKarajanDir(home) {
  const dir = path.resolve(home);
  if (path.basename(dir) !== ".karajan" || path.dirname(dir) === os.homedir()) return false;
  if (!existsSync(path.join(path.dirname(dir), ".git"))) return false;
  process.stderr.write(`karajan-mcp: ${dir} is a project's .karajan, not a Karajan home; ignoring it\n`);
  return true;
}

const usableHome = (home) => Boolean(home) && !isPackageDirHome(home) && !isProjectKarajanDir(home);

/** The home a previous registration carried, if the user (not this script) set it. */
function homeFromExistingEntry(entry) {
  const previous = entry?.env?.KARAJAN_HOME || entry?.env?.KJ_HOME;
  return usableHome(previous) ? previous : null;
}

/**
 * Precedence: KARAJAN_HOME → KJ_HOME (deprecated) → the existing entry's home
 * → the instances registry → kj's own default (`~/.karajan` where the CLI defaults, KJC-BUG-0179;
 * an isolated home under vitest), so the registrations and the install pass name one home (HU-5558).
 */
async function resolveKjHome(getKarajanHome, existingEntry) {
  if (process.env.KARAJAN_HOME) return process.env.KARAJAN_HOME;
  if (process.env.KJ_HOME) return process.env.KJ_HOME;
  const previous = homeFromExistingEntry(existingEntry);
  if (previous) return previous;
  try {
    const registry = await readJson(REGISTRY_PATH);
    const names = Object.keys(registry.instances || {});
    if (names.length > 0) {
      const first = registry.instances[names.includes("default") ? "default" : names[0]];
      if (usableHome(first?.kjHome)) return first.kjHome;
    }
  } catch {
    // No registry yet — use default
  }
  return getKarajanHome();
}

const isPlainObject = (value) => Object.prototype.toString.call(value) === "[object Object]";

function parseClaudeConfig(text) {
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    throw new Error("not valid JSON"); // the parser's message quotes the file, which holds secrets
  }
  if (!isPlainObject(config)) throw new Error("not a JSON object");
  if (config.mcpServers !== undefined && !isPlainObject(config.mcpServers)) throw new Error("mcpServers is not an object");
  return config;
}

/** ~/.claude.json as read, and the home resolved with its entry before anything is written (HU-5558). */
async function readClaudeConfig({ readIfPresent, getKarajanHome }) {
  const text = await readIfPresent(CLAUDE_JSON_PATH);
  const config = text === null ? {} : parseClaudeConfig(text);
  return { text, config, kjHome: await resolveKjHome(getKarajanHome, config.mcpServers?.["karajan-mcp"]) };
}

async function registerClaudeMcp({ text, config }, kjHome, { writeFileAtomic }) {
  setClaudeEntry(config, kjHome);
  await writeFileAtomic(CLAUDE_JSON_PATH, `${JSON.stringify(config, null, 2)}\n`, text);
  return true;
}

/** A file that cannot be updated stays as it is, said in one line, and the other still registers. */
async function leaveUntouchedOnError(file, register) {
  try {
    return await register();
  } catch (error) {
    process.stderr.write(`karajan-mcp: ${file} left untouched (${String(error?.message).split("\n")[0]}); fix it, then run \`${MANUAL_COMMAND}\`\n`);
    return null;
  }
}

function setClaudeEntry(config, kjHome) {
  config.mcpServers = config.mcpServers || {};
  // Keep every env key the user added to the entry; only the home is ours,
  // and it is written under the current name (KJ_HOME is deprecated).
  const { KJ_HOME: _stale, ...userEnv } = config.mcpServers["karajan-mcp"]?.env || {};
  config.mcpServers["karajan-mcp"] = {
    type: "stdio",
    command: "node",
    args: [path.join(ROOT_DIR, "src", "mcp", "server.js")],
    cwd: ROOT_DIR,
    env: { ...userEnv, KARAJAN_HOME: kjHome }
  };
}

/** All that registering needs beyond Node, loaded before anything is written. */
async function loadTools() {
  const [{ tomlPath }, codex, { parse }, files, { getKarajanHome }] = await Promise.all([
    import("./toml-value.js"),
    import("./codex-mcp-block.js"),
    import("smol-toml"),
    import("../packages/ai-trash/src/atomic-write.js"),
    import("karajan-core/paths")
  ]);
  return { ...codex, ...files, tomlPath, parse, getKarajanHome };
}

async function setupCodexMcp(configPath, kjHome, { tomlPath, markedCodexBlock, upsertCodexMcpBlock, parse, readIfPresent, writeFileAtomic }) {
  const text = await readIfPresent(configPath);
  const block = [
    '[mcp_servers."karajan-mcp"]',
    'command = "node"',
    `args = [${tomlPath(path.join(ROOT_DIR, "src", "mcp", "server.js"))}]`,
    `cwd = ${tomlPath(ROOT_DIR)}`,
    '[mcp_servers."karajan-mcp".env]',
    `KARAJAN_HOME = ${tomlPath(kjHome)}`
  ].join("\n");

  const updated = upsertCodexMcpBlock(text ?? "", block, parse);
  if (updated === null) {
    process.stderr.write(`karajan-mcp: ~/.codex/config.toml has a karajan-mcp entry kj did not write (or a broken one): not touching it; remove it and run \`${MANUAL_COMMAND}\`, or add the block by hand:\n${markedCodexBlock(block)}\n`);
    return false;
  }
  await writeFileAtomic(configPath, updated, text);
  return true;
}

// KJC-BUG-0474 (#3128): a git worktree (a kj lane) has a `.git` FILE. `npm ci` there runs this
// script, and registering would point every session of the machine at the lane's server.
function insideLinkedWorktree(dir = ROOT_DIR) {
  try {
    return statSync(path.join(dir, ".git")).isFile();
  } catch {
    return false;
  }
}

const isGlobalInstall = () => process.env.npm_config_global === "true" || process.env.KJ_REGISTER_MCP === "1";

// HU-6166: install.sh / install.ps1 run npm in a staging folder they then rename; they pass
// KJ_REGISTER_MCP=0 so only this registration waits for the final path (dependency scripts still run).
const registrationTurnedOff = () => process.env.KJ_REGISTER_MCP === "0";

async function main() {
  if (insideLinkedWorktree()) {
    process.stderr.write("karajan-mcp: not registered from a git worktree (a lane); the global MCP keeps pointing at the installed kj\n");
    return;
  }
  if (registrationTurnedOff()) {
    process.stderr.write("karajan-mcp: not registered (KJ_REGISTER_MCP=0)\n");
    return;
  }
  // HU-5142: a clone or a temp dir (the stable-kj sync runs `npm ci` in one, then renames it) must
  // not register itself: the entry would outlive the directory it points at.
  if (!isGlobalInstall()) {
    process.stderr.write("karajan-mcp: not registered (not a global install; set KJ_REGISTER_MCP=1 to register this copy)\n");
    return;
  }
  const tools = await loadTools();
  // The home comes from ~/.claude.json as read, never from its write: a failed write keeps it; an unreadable file names none.
  const claude = await leaveUntouchedOnError(CLAUDE_JSON_PATH, () => readClaudeConfig(tools));
  const kjHome = claude?.kjHome ?? await resolveKjHome(tools.getKarajanHome); // the one home both registrations name and the install pass migrates
  const inClaude = claude !== null && await leaveUntouchedOnError(CLAUDE_JSON_PATH, () => registerClaudeMcp(claude, kjHome, tools));
  const codexPath = path.join(os.homedir(), ".codex", "config.toml");
  const inCodex = await leaveUntouchedOnError(codexPath, async () => setupCodexMcp(codexPath, kjHome, tools));

  const registered = [inClaude && "Claude Code", inCodex && "Codex"].filter(Boolean).join(" and ");
  if (registered) console.log(`karajan-mcp registered in ${registered}.`);
  await migrateGoverned(kjHome);
}

// HU-5558: the home and every project it governs are migrated; a failure is said in one line, never fails npm.
// A copy of this script without kj's sources (only the registration's files) has no migrations to run.
// It runs on the one home the registrations resolved, so it never migrates a home they do not name.
const GOVERNED_MIGRATIONS = path.join(ROOT_DIR, "src", "migrations", "governed.js");
async function migrateGoverned(home) {
  if (!existsSync(GOVERNED_MIGRATIONS)) return;
  try {
    const [{ migrateGoverned: migrate }, { withKarajanHome }] = await Promise.all([import("../src/migrations/governed.js"), import("../src/utils/paths.js")]);
    await withKarajanHome(home, migrate);
  } catch (error) {
    process.stderr.write(`karajan: migrations not run (${String(error?.message).split("\n")[0]}); each project migrates on its first kj command\n`);
  }
}

// Never block npm install: say why in one line and exit 0.
main().catch((error) => {
  process.stderr.write(`karajan-mcp: registration failed: ${String(error?.message).split("\n")[0]}\n`);
});
