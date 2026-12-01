// ai-trash detection + Claude Code hook install (KJC-TSK-0391).
// `kj-trash` is the binary shipped by the @karajan/ai-trash workspace.
// detectAiTrash() probes the binary; installAiTrashHook() invokes
// `kj-trash install --claude-code`, which idempotently registers the
// PreToolUse hook in the project's .claude/settings.local.json.

import { migrateGlobalHook } from "../../packages/ai-trash/src/install.js";
import { runCommand } from "./process.js";

/**
 * @returns {Promise<{ available: boolean, version: string|null }>}
 */
export async function detectAiTrash() {
  try {
    const res = await runCommand("kj-trash", ["--help"]);
    if (res.exitCode === 0 || res.exitCode === 2) {
      return { available: true, version: "0.0.0" };
    }
    return { available: false, version: null };
  } catch {
    return { available: false, version: null };
  }
}

/**
 * Register the kj-trash PreToolUse hook in the project's local settings.
 * Idempotent: second run reports "already installed" without rewriting.
 *
 * @param {object} logger - logger with info/warn methods
 * @param {string} projectDir
 * @returns {Promise<{ ok: boolean, mutated: boolean, error: string|null }>}
 */
export async function installAiTrashHook(logger, projectDir = process.cwd()) {
  logger.info("Registering ai-trash Claude Code hook...");
  try {
    const res = await runCommand("kj-trash", ["install", "--claude-code"], { timeout: 30_000, cwd: projectDir });
    if (res.exitCode !== 0) {
      const error = (res.stderr || "").trim() || `exit code ${res.exitCode}`;
      logger.warn(`ai-trash hook install failed: ${error}`);
      return { ok: false, mutated: false, error };
    }
    const mutated = !(res.stdout || "").includes("already installed");
    logger.info(mutated ? "ai-trash hook installed." : "ai-trash hook already installed.");
    return { ok: true, mutated, error: null };
  } catch (err) {
    const error = err.message || String(err);
    logger.warn(`ai-trash hook install failed: ${error}`);
    return { ok: false, mutated: false, error };
  }
}

/** A global hook an older kj installed stops blocking every project (HU-5206); it is never removed. */
async function migrateOldGlobalHook(logger) {
  try {
    const { mutated, path } = await migrateGlobalHook();
    if (mutated) logger.info(`ai-trash: the global hook in ${path} no longer blocks when kj-trash is missing.`);
  } catch (err) {
    logger.warn(`ai-trash: the global hook could not be checked: ${err.message}`);
  }
}

/** HU-5206: opt-in. `--ai-trash`, or a yes in the wizard, installs the hook in the project. */
export async function setupAiTrash({ flags = {}, interactive, confirm, logger, projectDir }) {
  await migrateOldGlobalHook(logger);
  const asked = flags.aiTrash === undefined && interactive;
  const wanted = asked ? await confirm("Install ai-trash in this project? It keeps a copy of what a destructive command would delete") : flags.aiTrash;
  if (wanted === true) return installAiTrashHook(logger, projectDir);
  logger.info("ai-trash not installed (opt-in): kj init --ai-trash, or kj-trash install --claude-code in the project.");
  return { ok: true, mutated: false, error: null };
}
