// HU-6333: once a day, in the background, asks the claude CLI whether the next version of each family exists.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { isSea } from "node:sea";
import { pickOutput } from "../agents/claude-agent.js";
import { resolveBin } from "../agents/resolve-bin.js";
import { getKarajanHome } from "../utils/paths.js";
import { runCommand } from "../utils/process.js";
import { CLAUDE_NEWEST } from "./claude-newest.js";

const [RECORD_FILE, STAMP_FILE, LOCK_FILE] = ["claude-probe.json", "claude-probe-stamp.json", "claude-probe.lock"];
const [DAY_MS, LOCK_MS, CALL_MS] = [24 * 60 * 60 * 1000, 60 * 1000, 60 * 1000];
const NOT_OFFERED = "It may not exist or you may not have access to it";

const parseJson = (text) => { try { return JSON.parse(text); } catch { return null; } };
const readJson = (file) => { try { return parseJson(fs.readFileSync(file, "utf8")); } catch { return null; } };
/** The record's models, { id: { offered, date } }; empty when the file is missing or broken. */
export const readModels = (home) => {
  const models = readJson(path.join(home, RECORD_FILE))?.models;
  return models && typeof models === "object" && !Array.isArray(models) ? models : {};
};

/** [major, minor] of `id` when it names a version of the family `prefix`; null for an alias or any other model. */
export const versionOf = (prefix, id) => {
  const match = id.startsWith(`${prefix}-`) ? /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(id.slice(prefix.length + 1)) : null;
  return match ? [Number(match[1]), Number(match[2] ?? 0)] : null;
};

/** The ids the record holds as offered. */
export const offeredIds = (models) => Object.keys(models).filter((id) => models[id]?.offered === true);

/** The next minor and the next major (in its two names) after the newest id of each family kj knows. */
export function candidates(models = {}) {
  const offered = offeredIds(models);
  return Object.entries(CLAUDE_NEWEST).flatMap(([family, newest]) => {
    const prefix = `claude-${family}`;
    const versions = [newest, ...offered].map((id) => versionOf(prefix, id)).filter(Boolean);
    const [major, minor] = versions.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]).at(-1);
    return [`${prefix}-${major}-${minor + 1}`, `${prefix}-${major + 1}`, `${prefix}-${major + 1}-0`];
  });
}

/** true: offered; false: not offered; null: the answer proves neither. */
export function readAnswer(output, model) {
  // The answer is the whole output (the last of an array of events when the user has claude on verbose), or else one of
  // its lines: claude may write others, like `[claude-code:unrecognized_model] {...}`
  const texts = parseJson(output) === null ? output.split("\n") : [output];
  const answer = texts.flatMap((text) => parseJson(text) ?? []).findLast((json) => typeof json?.is_error === "boolean");
  if (answer?.is_error === true) return String(answer.result).includes(NOT_OFFERED) ? false : null;
  return answer?.is_error === false && Object.hasOwn(answer.modelUsage ?? {}, model) ? true : null;
}

function record(home, model, offered, now) {
  const models = { ...readModels(home), [model]: { offered, date: new Date(now).toISOString().slice(0, 10) } };
  const file = path.join(home, RECORD_FILE);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(temporary, JSON.stringify({ models }, null, 2));
  fs.renameSync(temporary, file);
}

/** One call, with no tools, MCP servers or project context, outside any Claude session and leaving none saved. */
async function askClaude(model, cwd) {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  const args = ["-p", "ok", "--model", model, "--output-format", "json", "--max-turns", "1", "--tools", "none", "--strict-mcp-config", "--permission-prompts", "none", "--no-session-persistence"];
  const result = await runCommand(resolveBin("claude"), args, { cwd, env, extendEnv: false, timeout: CALL_MS });
  return readAnswer(pickOutput(result), model);
}

export async function probeClaudeModels({ home = getKarajanHome(), now = Date.now(), ask = askClaude } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kj-claude-probe-"));
  try {
    for (const model of candidates(readModels(home))) {
      const offered = await ask(model, cwd).catch(() => null); // a failed request proves nothing: asked again another day
      if (offered !== null) record(home, model, offered, now);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

/** True for the one command that may start today's probe; stamps it before anything runs. */
function claimStart(home, now) {
  const lock = path.join(home, LOCK_FILE);
  fs.mkdirSync(home, { recursive: true });
  try { fs.writeFileSync(lock, "", { flag: "wx" }); } catch {
    if (now - fs.statSync(lock).mtimeMs > LOCK_MS) fs.rmSync(lock, { force: true }); // left by a killed command
    return false;
  }
  try {
    const age = now - readJson(path.join(home, STAMP_FILE))?.startedAt;
    if (age >= 0 && age < DAY_MS) return false; // a stamp from the future does not silence it
    fs.writeFileSync(path.join(home, STAMP_FILE), JSON.stringify({ startedAt: now }));
    return true;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Starts `kj models probe` detached, at most once a day. Never waits, prints or throws. */
export function startClaudeProbe({ home = getKarajanHome(), env = process.env, argv = process.argv, now = Date.now(), spawnFn = spawn, sea = isSea() } = {}) {
  try {
    if (env.KJ_NO_UPDATE_CHECK === "1" || env.CI || env.VITEST) return; // KJC-BUG-0122: a test suite never calls a real CLI
    if (argv[2] === "models" && argv[3] === "probe") return;
    if (!claimStart(home, now)) return;
    // The child says nothing, so it must not spend the daily notices of the next command.
    const childEnv = { ...env, KARAJAN_HOME: path.resolve(home), KJ_NO_UPDATE_CHECK: "1" };
    const script = sea ? [] : [path.resolve(argv[1])]; // a single-file kj has no script: it repeats its own path as argv[1]
    const child = spawnFn(process.execPath, [...script, "models", "probe"], { cwd: os.tmpdir(), env: childEnv, detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => { /* background only: never fail the command */ });
    child.unref();
  } catch { /* background only: never fail the command */ }
}
