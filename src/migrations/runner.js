// HU-5569 (ADR 0077): the Karajan home's migrations.json records the migrations run in each project,
// keyed by the realpath of its git common dir (every worktree of a repo shares it), else of its folder.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { writeJsonAtomicSync } from "karajan-core/atomic-write";
import { getKarajanHome } from "../utils/paths.js";
import { runCommand } from "../utils/process.js";
import { withHomeLock } from "./home-lock.js";
import { reportTrackedConfig } from "./report-tracked-config.js";
import { retireConfigReinclude } from "./retire-config-reinclude.js";
import { homeSonarSecrets, projectSonarSecrets } from "./sonar-secrets.js";

/** @typedef {{ id: string, run: (projectDir: string) => Promise<string[]> }} Migration */
/** @type {Migration[]} */
export const MIGRATIONS = [retireConfigReinclude, reportTrackedConfig, projectSonarSecrets];
/** Run once per Karajan home, before any project's, recorded under the ledger's `home`. @type {Migration[]} */
export const HOME_MIGRATIONS = [homeSonarSecrets];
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
  const isRecord = (value) => typeof value === "object" && value !== null;
  if (!isRecord(ledger) || !isRecord(ledger.projects) || (ledger.home !== undefined && !isRecord(ledger.home))) throw new Error("malformed ledger");
  return ledger;
}

/** Runs each migration `recorded` lacks into `result`; @returns {Record<string, string>} recorded plus the ones that completed */
async function runUnrecorded(target, label, migrations, recorded, result) {
  const done = { ...recorded };
  for (const migration of migrations) {
    if (Object.hasOwn(done, migration.id)) continue;
    try {
      result.reports.push(...await migration.run(target));
      done[migration.id] = new Date().toISOString();
    } catch {
      result.failures.push(`${label}: migration ${migration.id} did not complete; it runs again next time`);
    }
  }
  return done;
}

async function runPending(folder, key, { migrations, homeMigrations, home }, file) {
  const ledger = readLedger(file);
  const result = { reports: [], failures: [] };
  const homeDone = await runUnrecorded(undefined, home, homeMigrations, ledger.home, result);
  const done = await runUnrecorded(folder, folder, migrations, ledger.projects[key], result);
  const grew = (next, before) => Object.keys(next).length !== Object.keys(before ?? {}).length;
  const [homeGrew, projectGrew] = [grew(homeDone, ledger.home), grew(done, ledger.projects[key])];
  if (homeGrew) ledger.home = homeDone;
  if (projectGrew) ledger.projects[key] = done;
  if (homeGrew || projectGrew) writeJsonAtomicSync(file, ledger);
  return result;
}

/**
 * Runs, once per home, every home migration the ledger does not record yet, then, once per project, every
 * migration its ledger entry does not record yet, one pass per home at a time. Failures carry fixed messages
 * (never a file's content); a failed migration is not recorded.
 * @param {string} projectDir
 * @param {{ migrations?: Migration[], homeMigrations?: Migration[] }} [options]
 * @returns {Promise<{ reports: string[], failures: string[] }>}
 */
export async function runProjectMigrations(projectDir, { migrations = MIGRATIONS, homeMigrations = HOME_MIGRATIONS } = {}) {
  const folder = realpathOrNull(projectDir);
  if (folder === null) return failure(`${projectDir}: project folder not found; its migrations run when it exists`);
  const home = getKarajanHome();
  try {
    const key = await projectKey(folder);
    return await withHomeLock(home, () => runPending(folder, key, { migrations, homeMigrations, home }, path.join(home, LEDGER_FILE)));
  } catch {
    return failure(`${folder}: the migrations ledger in ${home} could not be read, locked or written`);
  }
}
