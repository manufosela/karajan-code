/**
 * HU-6246: kj go and kj bootstrap read .karajan/review-gate as "the whole setup ran". kj init writes
 * that marker too, so when it does it also leaves this local file, which git ignores, until kj env
 * install finishes. A project set up before HU-6246, or a clone of a team repo, has the marker and
 * not this file: it stays prepared.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { excludeLocalArtifacts } from "../review/gate-gitignore.js";

export const ENV_PENDING_FILE = ".karajan/env-install-pending";
const NOTE = "kj init wrote the review gate and kj env install has not run yet: kj go and kj bootstrap run it, and it removes this file when it finishes.\n";

/** kj env install is still to run; the file never reaches git (.git/info/exclude). */
export async function markEnvPending(projectDir) {
  writeFileSync(join(projectDir, ENV_PENDING_FILE), NOTE);
  await excludeLocalArtifacts(projectDir, undefined, [ENV_PENDING_FILE]);
}

/** kj env install finished: nothing of the setup is pending. */
export const clearEnvPending = (projectDir) => rmSync(join(projectDir, ENV_PENDING_FILE), { force: true });

/** The whole setup ran: the review gate marker is there and kj env install is not pending. */
export const projectPrepared = (projectDir) =>
  existsSync(join(projectDir, ".karajan", "review-gate")) && !existsSync(join(projectDir, ENV_PENDING_FILE));
