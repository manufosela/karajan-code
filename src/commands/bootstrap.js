/**
 * BOOT-A (KJC-TSK-0857, epic KJC-PCS-0088) — `kj bootstrap`: from an empty
 * directory to a project under the method, in one command.
 *
 * It invents nothing. The pieces already existed; what was missing was the
 * ORDER and somebody imposing it. The field report that opened the cold-start
 * ADR found nine walls on that path, and several of them fired precisely
 * because the repository had been raised by hand, in the wrong sequence.
 *
 * Rules this command obeys:
 *  - Idempotent. What is already there is reported as `already`, never redone.
 *  - Fail loud, never half. A step that needs the person's hands STOPS the
 *    sequence and says which one; nothing downstream pretends it ran.
 *  - No guarantees without git: the gates live in git hooks, so the repo comes
 *    first and a git that cannot run is the end of the line, not a warning.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { ensureGitRepo } from "./init.js";
import { initCommand } from "./init.js";
import { envInstallCommand } from "./env.js";
import { commitContractReviewed, contractChanges } from "../environment/contract-commit.js";
import { personsChanges, recordOwned, writeJournal } from "../environment/contract-ownership.js";
import { reviewContractCommit } from "../harden/contract-review.js";
import { runStartScript, START_SCRIPT_CONTRACT } from "../start/project-script.js";
import { isPersonalMode } from "../harden/personal-mode.js";
import { baseBranchFrom } from "../config/base-branch.js";
import { projectPrepared } from "../environment/env-pending.js";

const STEP_LABEL = {
  git: "repositorio",
  config: "configuración del proyecto",
  method: "método activo (harness, gate y RAG)",
  contract: "commit del contrato",
  start: "arranque del proyecto",
};

/**
 * HU-6389: the contract files kj init wrote and left uncommitted are recorded as kj's, as kj env install records its
 * own, so `kj bootstrap` again on another branch commits them. A record that fails only warns, as there; in personal
 * mode there is no contract to record.
 */
async function recordLeft({ projectDir, journal, logger }) {
  try {
    if (!(await isPersonalMode(projectDir))) await recordOwned(projectDir, journal.stillWritten(), journal.written);
  } catch (err) {
    logger.warn?.(`⚠ kj could not record the contract files kj init left (${err.message}): the next kj bootstrap reads them as yours`);
  }
}

/**
 * @returns {Promise<{ok: boolean, pending: string|null, steps: Array<{name: string, status: "done"|"already"|"pending"}>}>}
 */
export async function bootstrapCommand({ config = {}, logger = console, flags = {}, deps = {} } = {}) {
  const projectDir = config.projectDir || process.cwd();
  const steps = [];
  const say = (name, status, detail) => {
    steps.push({ name, status });
    const mark = status === "already" ? "·" : "✓";
    logger.info?.(`${mark} ${STEP_LABEL[name]}${detail ? ` — ${detail}` : ""}`);
  };
  const stop = (name, why) => {
    steps.push({ name, status: "pending" });
    logger.error?.(`✗ ${STEP_LABEL[name]} — ${why}`);
    return { ok: false, pending: name, steps };
  };

  // 1. The repository. Without it there are no hooks, and without hooks there
  //    are no guarantees: this is the one step that cannot be skipped.
  const hadRepo = existsSync(join(projectDir, ".git"));
  if (!ensureGitRepo({ projectDir, logger: { info() {}, warn() {} }, gitFn: deps.gitFn })) {
    return stop("git", "git no está disponible y las garantías de Karajan viven en sus hooks");
  }
  say("git", hadRepo ? "already" : "done", hadRepo ? "ya existía" : "creado, sin commit todavía");
  // What is dirty NOW is the person's: kj commits only what it generates below.
  // HU-6277: except what a stopped kj env install wrote and nobody has changed since (by content).
  const changes = contractChanges(projectDir);
  const before = personsChanges(projectDir, changes);

  // 2. The project's own configuration.
  const hasConfig = existsSync(join(projectDir, ".karajan", "kj.config.yml"));
  if (hasConfig) say("config", "already", "ya estaba");
  else {
    const journal = writeJournal(projectDir, changes);
    const init = await journal.step(() => (deps.init ?? initCommand)({ logger, flags: { ...flags, noInteractive: true }, rerun: "kj bootstrap" }))
      .finally(() => recordLeft({ projectDir, journal, logger }));
    if (init?.exitCode) return stop("config", "queda algo que solo puedes hacer tú, lo tienes arriba");
    say("config", "done");
  }

  // 3. The method itself: harness, verdict gate, playbook and RAG index. This
  //    is the step that turns an installed kj into an enforced one. HU-6246: kj init (step 2)
  //    writes the gate marker too, so the marker alone does not say env install ran.
  if (projectPrepared(projectDir)) say("method", "already", "ya estaba activo");
  else {
    const env = await (deps.env ?? envInstallCommand)({ config, logger, flags: { yes: true }, rerun: "kj bootstrap" });
    if (env?.exitCode) return stop("method", "queda algo que solo puedes hacer tú, lo tienes arriba");
    say("method", "done");
  }

  // 4. The contract commit. project-new.md asked the USER for it, and it was
  //    the commit their own freshly installed gates rejected: the branch guard (KJC-BUG-0186)
  //    exempts it, and kj reviews it first as kj harden does, since kj init commits the gate's
  //    marker (HU-6246, KJC-BUG-0165): kj makes it itself (src/environment/contract-commit.js). Only what
  //    kj generated, never the person's own code, never on the base branch
  //    once there is history (KJC-BUG-0273). This is NOT the supervisor seal,
  //    which stays a human act with its own four layers (ADR 0009).
  const personal = await isPersonalMode(projectDir);
  const reviewStaged = ({ indexFile }) => reviewContractCommit({ projectDir, indexFile, say: (line) => logger.info?.(line) });
  const contract = await commitContractReviewed({ projectDir, before, baseBranch: baseBranchFrom({ config, projectDir, label: "kj bootstrap" }), personal, reviewStaged, rerun: "kj bootstrap" });
  if (contract.committed) say("contract", "done", `${contract.files.length} ruta(s) del contrato`);
  else if (personal) say("contract", "already", contract.reason);
  else if (contract.reason.startsWith("nothing")) say("contract", "already", "no hay contrato que commitear");
  // HU-6269: kj init made the first commit with the gate's marker; on the base branch the rest waits for a branch, named here.
  else if (contract.onBase && contract.gateOn) say("contract", "already", contract.reason);
  // Lo más probable: la identidad del clon (KJC-BUG-0188), la rama base o la revisión que lo rechazó.
  else return stop("contract", contract.reason);
  if (contract.review?.command) logger.info?.(`  el commit del contrato aún no tiene veredicto; revísalo luego: ${contract.review.command}`);

  // 5. Does the project actually run? kj verified the method; nobody verified
  //    the application (BOOT-C, KJC-TSK-0862). It REPORTS, never blocks: a
  //    start script written badly must not stop work over something unrelated,
  //    and a tree that was already broken has to be said BEFORE implementing.
  const start = await (deps.start ?? runStartScript)({ projectDir, config });
  if (start.status === "absent") say("start", "already", `sin guion de arranque — ${START_SCRIPT_CONTRACT}`);
  else if (start.status === "ok") say("start", "done", "el proyecto arranca y su humo pasa");
  else say("start", "already", `el árbol YA venía roto (${start.status}) — no lo ha causado este trabajo`);

  return { ok: true, pending: null, steps };
}
