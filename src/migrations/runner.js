// HU-5569 (ADR 0077): the Karajan home's migrations.json records the migrations run in each project,
// keyed by the realpath of its git common dir (every worktree of a repo shares it), else of its folder.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { writeJsonAtomicSync } from "karajan-core/atomic-write";
import { getKarajanHome } from "../utils/paths.js";
import { runCommand } from "../utils/process.js";
import { withHomeLock } from "./home-lock.js";
import { retireConfigReinclude } from "./retire-config-reinclude.js";

/** @typedef {{ id: string, run: (projectDir: string) => Promise<string[]> }} Migration */
/** @type {Migration[]} */
export const MIGRATIONS = [retireConfigReinclude];
const LEDGER_FILE = "migrations.json";
const failure = (message) => ({ reports: [], failures: [message] });
const realpathOrNull = (dir) => { try { return realpathSync(dir); } catch { return null; } };

async function projectKey(folder) {
  const res = await runCommand("git", ["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const out = res?.exitCode === 0 ? res.stdout?.trim() : "";
  return out ? realpathSync(path.resolve(folder, out)) : folder;
}

function readLedger(file) {
  const ledger = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { projects: {} };
  if (!ledger || typeof ledger.projects !== "object" || ledger.projects === null) throw new Error("malformed ledger");
  return ledger;
}

async function runPending(folder, key, migrations, file) {
  const ledger = readLedger(file);
  const done = { ...ledger.projects[key] };
  const result = { reports: [], failures: [] };
  for (const migration of migrations) {
    if (Object.hasOwn(done, migration.id)) continue;
    try {
      result.reports.push(...await migration.run(folder));
      done[migration.id] = new Date().toISOString();
    } catch {
      result.failures.push(`${folder}: migration ${migration.id} did not complete; it runs again next time`);
    }
  }
  if (Object.keys(done).length !== Object.keys(ledger.projects[key] ?? {}).length) {
    ledger.projects[key] = done;
    writeJsonAtomicSync(file, ledger);
  }
  return result;
}

/**
 * Runs, once per project, every migration its ledger entry does not record yet, one pass per home
 * at a time. Failures carry fixed messages (never a file's content); a failed migration is not recorded.
 * @param {string} projectDir
 * @param {{ migrations?: Migration[] }} [options]
 * @returns {Promise<{ reports: string[], failures: string[] }>}
 */
export async function runProjectMigrations(projectDir, { migrations = MIGRATIONS } = {}) {
  const folder = realpathOrNull(projectDir);
  if (folder === null) return failure(`${projectDir}: project folder not found; its migrations run when it exists`);
  const home = getKarajanHome();
  try {
    const key = await projectKey(folder);
    return await withHomeLock(home, () => runPending(folder, key, migrations, path.join(home, LEDGER_FILE)));
  } catch {
    return failure(`${folder}: the migrations ledger in ${home} could not be read, locked or written`);
  }
}
