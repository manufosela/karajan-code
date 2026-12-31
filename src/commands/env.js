/**
 * `kj env install` (ENV-A1/E1, KJC-TSK-0639/0640) — install/refresh the
 * Karajan Environment playbook as a managed block in the host agents' rule
 * files (CLAUDE.md, AGENTS.md), and make its step 1 real: when the project
 * has no RAG index yet, build it (default ON, `--no-rag` opts out).
 */
import { installPlaybook, renderPlaybook } from "../environment/playbook.js";
import { renderBrief, listBriefs } from "../environment/briefs.js";
import { existsSync } from "node:fs";
import { projectSlug, getLastIndexedCommit } from "../rag/vec-store.js";
import { ragIndexCommand } from "./rag.js";
import { renderPendingBlock, PENDING_EXIT_CODE } from "../utils/pending-user-action.js";
import { onnxConfig, persistOnnxChoice, resetEmptyStore } from "../rag/onnx-fallback.js";
import { verifyBoardAccess } from "../environment/board-access.js";
import { pickStateBackend } from "../environment/board-select.js";
import { ensurePrivacyList } from "../privacy/onboarding.js";
import { baseBranchFrom, baseBranchSource } from "../config/base-branch.js";
import { installProjectMcp } from "../environment/mcp-wiring.js";
import { createWizard } from "../utils/wizard.js";
import { hardenCommand } from "./harden.js";
import { reviewGateCommand } from "./review-gate.js";
import { join } from "node:path";
import { openProjectStore, projectDbPath } from "../rag/project-store.js";
import { maybeRulesyncGenerate } from "../utils/rulesync.js";
import { commitContractReviewed, contractChanges, handCommitOf, repoHasCommits } from "../environment/contract-commit.js";
import { withoutKjRules } from "../environment/contract-generated.js";
import { personsChanges, recordOwned, writeJournal } from "../environment/contract-ownership.js";
import { reviewContractCommit } from "../harden/contract-review.js";
import { migrationLine } from "../environment/agents-md.js";
import { isPersonalMode, PERSONAL_ENV_NOTICE } from "../harden/personal-mode.js";
import { clearEnvPending } from "../environment/env-pending.js";

function hasRagIndex(config, projectDir) {
  // KJC-BUG-0128: probing must never CREATE the store — openVecStore runs
  // the DDL, and a table born at the default dim (768) breaks the ONNX
  // fallback (384) later. No file → no index, without side effects.
  if (!existsSync(projectDbPath(projectDir))) return false;
  const db = openProjectStore({ projectDir, dim: config?.rag?.embedder?.dim || 768 });
  try { return Boolean(getLastIndexedCommit(db, projectSlug(projectDir))); }
  finally { db.close(); }
}

/**
 * `kj brief [role]` (AB-C, KJC-TSK-0652) — the distilled method of a role,
 * for the brain to execute or delegate. No role → list them.
 */
export function briefCommand({ config = null, flags = {}, role = null }) {
  if (!role) {
    const list = listBriefs();
    if (flags.json) { console.log(JSON.stringify(list, null, 2)); return list; }
    console.log("Available role briefs (kj brief <role>):");
    for (const { role: r, purpose } of list) console.log(`  ${r.padEnd(11)} ${purpose}`);
    return list;
  }
  const text = renderBrief(role, config || {});
  if (flags.json) { console.log(JSON.stringify({ role, brief: text })); return { role, brief: text }; }
  console.log(text);
  return { role, brief: text };
}

/**
 * KJC-TSK-0709 — the board is chosen BEFORE the playbook renders (its
 * tracking line depends on the backend): interactive installs ask when
 * alternatives are reachable, headless installs name the default. The
 * choice persists so it is only ever asked once.
 * @returns {Promise<object>} the config with the effective backend
 */
async function withChosenBoard(config, projectDir) {
  try {
    const wizard = process.stdin.isTTY && process.stdout.isTTY ? createWizard() : null;
    const sel = await pickStateBackend({ projectDir, wizard, isTTY: Boolean(wizard), logger: console });
    wizard?.close();
    // The effective backend feeds the render on EVERY non-error path —
    // chosen, declared-in-file or default — so the playbook never falls
    // back to hu-board while the selection said otherwise.
    return { ...config, state_backend: sel.backend, board: sel.boardName ? { ...config?.board, name: sel.boardName } : config?.board };
  } catch (err) {
    console.log(`⚠ board selection failed (${err.message}) — continuing with the configured default`);
    return config;
  }
}

/** Stops the install with a pending block (exit 3): the playbook stays installed. */
function pend(result, items, opts) {
  result.exitCode = PENDING_EXIT_CODE;
  const block = renderPendingBlock(items, opts);
  console.log(block);
  return block;
}

/**
 * KJC-TSK-0685 (user rule): Karajan does not run without a board — it is
 * what guarantees ordered, card-first work. Verify an OPERATIONAL access
 * path to the declared backend BEFORE anything else; no path → block
 * (exit 3) with the exact steps. The playbook stays installed.
 * @returns {boolean} true when the install must stop
 */
function boardBlocked(result, config, projectDir) {
  const access = verifyBoardAccess({ config, projectDir });
  if (access.ok) {
    if (access.backend !== "hu-board") console.log(`✓ board access verified: ${access.via}`);
    return false;
  }
  result.boardError = access.needed.join(" | ");
  pend(result,
    [{ tool: `${access.name || access.backend} board`, action: "needs-user", reason: `Karajan does not run without a board. To use ${access.name || access.backend}: ${access.needed.join(" ")}` }],
    { retry: "kj env install" });
  return true;
}

/**
 * KJC-BUG-0133 — installing IS activating. The setup flow used to order
 * harden + the verdict gate as TEXT steps the agent runs (or narrates);
 * a session that skipped them got a decorative method — field case
 * 2026-08-02: installed karajan, then wrote everything by hand with
 * nothing to stop it. env install now does them itself, idempotently.
 * @returns {Promise<boolean>} true when the install must stop
 */
async function enforcementBlocked(result, config, projectDir, journal, rerun) {
  if (!existsSync(join(projectDir, ".git"))) {
    pend(result,
      [{ tool: "git", action: "needs-user", reason: "the enforcement gates live in git hooks — run `git init` (Karajan's guarantees do not exist without git)" }],
      { retry: "kj env install" });
    return true;
  }
  try {
    // HU-6268: with no commit yet, harden leaves its files to the one first commit finishInstall makes.
    const leaveFirstCommit = !repoHasCommits(projectDir);
    const h = await hardenCommand({ projectDir, logger: console, leaveFirstCommit, rerun, onWriting: journal.begin, onWritten: journal.end }).finally(journal.end);
    if (h?.ok === false) throw new Error(h.error || "kj harden failed");
    // KJC-BUG-0188: a headless harden never binds an identity by itself, and
    // it must not. Blocking here beats the Sentinel denying every git and gh
    // call later, with nothing on screen tying that back to this install.
    if (h?.identityPending) {
      result.pendingBlock = pend(result,
        [{ tool: "identity", action: "needs-user", reason: h.identityPending, command: h.identityCommand }],
        { retry: "kj env install", why: "this clone has no declared identity, and kj never binds one on its own" });
      return true;
    }
    const gate = await journal.step(() => reviewGateCommand({ config, flags: { installGate: true } }));
    for (const line of gate?.lines ?? []) console.log(line); // HU-6246: the install's own lines, as before
    // KJC-BUG-0447: a gate no hook runs is decorative; never call it active.
    if (!gate?.enforced) throw new Error("the review gate is declared but no pre-commit hook runs it");
    console.log("✓ enforcement active: git hooks + cross-AI verdict gate — a commit outside the method is rejected, not narrated");
    return false;
  } catch (err) {
    pend(result,
      [{ tool: "enforcement", action: "needs-user", reason: `hooks/gate could not be installed: ${err.message} — without them the method is narratable` }],
      { retry: "kj env install" });
    return true;
  }
}

/**
 * KJC-TSK-0683: on limited machines (no Ollama, no Docker) the DEFAULT
 * provider falls back to the built-in ONNX embedder instead of blocking.
 * Only for the first index and only when the user didn't pick a provider
 * explicitly — the election is persisted (dims differ, it must stick).
 */
async function tryOnnxFallback({ config, projectDir, logger, why }) {
  if (config?.rag?.embedder?.provider) return false;
  console.log(`⚠ default embedder unavailable (${why}) — trying the built-in ONNX embedder (no install needed)…`);
  try {
    // KJC-BUG-0128: an empty store may carry a vec table at the wrong
    // dim (the old probe created it at 768) — reset it so ONNX (384)
    // can index. A store with data is never touched.
    if (!resetEmptyStore(projectDir)) {
      console.log("  the vector store already has data at another dimension — not switching automatically");
      return false;
    }
    const totals = await ragIndexCommand({ config: onnxConfig(config), logger, flags: { withSources: true } });
    if ((totals?.indexed ?? 0) > 0) {
      const p = await persistOnnxChoice(projectDir);
      console.log(`✓ RAG indexed with the built-in ONNX embedder — persisted in ${p}`);
      console.log("  To move to Ollama later: install it, remove the rag.embedder block from .karajan/kj.config.yml,");
      console.log("  delete the store (~/.karajan/rag.db) and run: kj rag index --with-sources");
      return true;
    }
  } catch (fallbackErr) {
    console.log(`  ONNX fallback also failed: ${fallbackErr.message}`);
  }
  return false;
}

/**
 * ENV-E1: RAG-first — the playbook orders "query the RAG before coding",
 * so installing the environment guarantees the index exists. KJC-TSK-0659
 * stop-on-sudo: an index that cannot be built is a BLOCKING condition —
 * "success" with 0 chunks would leave every future session running the
 * method against an empty RAG (field-reproduced: 0/727 without Ollama).
 * The playbook stays installed; the command exits 3 so the driving agent
 * stops, shows the block, and waits for the user.
 */
async function ensureRagIndex({ result, config, projectDir, logger }) {
  const provider = config?.rag?.embedder?.provider || "ollama";
  const blockRag = (why) => {
    result.ragError = why;
    const item = provider === "ollama"
      ? { tool: "ollama", action: "needs-user", reason: `the RAG cannot index: ${why}` }
      : { tool: `${provider} embedder`, action: "needs-user", reason: `the RAG cannot index: ${why} — check rag.embedder in kj config`, manualUrl: "kj config" };
    pend(result, [item], { retry: "kj rag index --with-sources   (then re-run: kj env install)" });
  };
  const fallbackOrBlock = async (why) => {
    if (!(await tryOnnxFallback({ config, projectDir, logger, why }))) blockRag(why);
  };
  try {
    if (hasRagIndex(config, projectDir)) {
      console.log("✓ RAG index present");
      return;
    }
    console.log("⏳ no RAG index for this project — building it (first time only)…");
    const totals = await ragIndexCommand({ config, logger, flags: { withSources: true } });
    if ((totals?.indexed ?? 0) === 0 && (totals?.files ?? 0) > 0) await fallbackOrBlock(`0 of ${totals.files} files indexed — is the embedder running?`);
  } catch (err) {
    await fallbackOrBlock(err.message);
  }
}

/** The playbook in the team's agent file, the migration of the old ones and, if opted in, rulesync's spread. */
async function writeTeamFiles({ config, projectDir, flags }) {
  const result = await installPlaybook({
    projectDir, target: flags.target || "all",
    stateBackend: config?.state_backend || "hu-board",
    boardName: config?.board?.name || null,
    config, // KJC-TSK-0865: the panel travels with the method
  });
  console.log(`✓ Karajan playbook installed in: ${result.files.join(", ")}`);
  for (const m of result.migrated ?? []) console.log(`${m.kept ? "⚠" : "✓"} ${migrationLine(m)}`);
  // KJC-TSK-0879: in a Rulesync repo, spread the rules only if the project opted in.
  maybeRulesyncGenerate({ projectDir, config, logger: console });
  return result;
}

/** HU-6389: this same install, with the flags that change what running it again does (every --target writes AGENTS.md). */
const sameInstall = (flags) =>
  ["kj env install", flags.rag === false && "--no-rag", flags.enforce === false && "--no-enforce"].filter(Boolean).join(" ");

export async function envInstallCommand({ config = null, logger = null, flags = {}, rerun = sameInstall(flags) }) {
  const projectDir = config?.projectDir || process.cwd();
  const personal = await isPersonalMode(projectDir); // HU-5202: read before anything is written
  // KJC-BUG-0273: what is dirty NOW is the person's; kj commits only what it generates below.
  // HU-6277: except what an earlier, stopped run wrote and nobody has changed since (by content).
  const changes = contractChanges(projectDir);
  const dirtyBefore = personsChanges(projectDir, changes);
  const journal = writeJournal(projectDir, changes); // HU-6277: only what kj's own steps write becomes kj's
  config = await withChosenBoard(config, projectDir);

  let finished = false; // HU-6277: what kj wrote is recorded also when a step throws, and that error reaches the caller unchanged
  try {
    const result = personal ? { files: [], target: flags.target || "all", migrated: [] } : await journal.step(() => writeTeamFiles({ config, projectDir, flags }));
    if (personal) console.log(PERSONAL_ENV_NOTICE);
    finished = await completeInstall({ result, config, projectDir, logger, flags, dirtyBefore, personal, journal, rerun });
    return result;
  } finally {
    if (!personal) await leaveOwnership({ config, projectDir, journal, finished, rerun }).catch((err) => console.log(`⚠ kj could not record the contract files it left (${err.message}): the next kj env install reads them as yours`));
  }
}

/**
 * HU-6277: what kj's steps wrote and left uncommitted, still as they left it, is recorded as kj's, so the next run
 * commits it and the first card leaves it out. A run stopped (exit 3) before its commit names those files and their commit
 * (HU-6389: on the base branch, this same install on another one).
 */
async function leaveOwnership({ config, projectDir, journal, finished, rerun }) {
  const left = journal.stillWritten();
  const hand = finished ? null : handCommitOf(projectDir, left, { baseBranch: baseBranchSource({ config, projectDir }).branch, rerun });
  // HU-6268: with no commit yet, a commit by hand would leave the hooks and workflows out of the first one.
  if (hand && !repoHasCommits(projectDir)) console.log("⚠ the contract kj wrote is NOT committed yet: kj env install makes the first commit with all of it once it finishes");
  else if (hand) console.log(`⚠ the contract kj wrote is NOT committed yet: ${hand.files.join(", ")}. kj env install commits it once it finishes, off the base branch. ${hand.command}`);
  await recordOwned(projectDir, left, journal.written);
}

/** @returns {Promise<boolean>} true when the install reached its contract commit (finishInstall) */
async function completeInstall({ result, config, projectDir, logger, flags, dirtyBefore, personal, journal, rerun }) {
  // KJC-TSK-0711 — RAG as a native tool: agents use what is in their
  // toolbox, so the official path must be cheaper than the grep shortcut.
  try {
    await journal.step(() => installProjectMcp({ projectDir, logger: console, personal }));
  } catch (err) {
    console.log(`⚠ could not wire kj-rag-mcp: ${err.message}`);
  }

  if (boardBlocked(result, config, projectDir)) return false;
  if (flags.enforce !== false && await enforcementBlocked(result, config, projectDir, journal, rerun)) return false;
  if (flags.rag !== false) await ensureRagIndex({ result, config, projectDir, logger });
  if (result.exitCode === PENDING_EXIT_CODE) return false;
  await finishInstall({ result, config, projectDir, dirtyBefore, personal, journal, rerun });
  return true;
}

/** Privacy onboarding, the contract commit and the method printed into the running session. */
async function finishInstall({ result, config, projectDir, dirtyBefore, personal, journal, rerun }) {
  // KJC-TSK-0707 (PV-D) — privacy onboarding rides the install: kj asks,
  // kj writes the denylist. Best-effort (stubbed in the SEA binary).
  try {
    const wizard = process.stdin.isTTY && process.stdout.isTTY ? createWizard() : null;
    await ensurePrivacyList({ wizard, logger: console, isTTY: Boolean(wizard) });
    wizard?.close();
  } catch { /* privacy onboarding is best-effort */ }
  console.log("  The host agent now follows the method: RAG first, TDD, cross-AI review before commit.");
  // KJC-BUG-0273: the contract is kj's to commit. Left to the agent, its own
  // PR-size rules forbid a 1200-line commit of generated files and it stops.
  // HU-6246: reviewed before its commit, as kj harden's: the hook gates it once kj init committed the marker.
  // HU-6277: out too, what no longer holds the bytes kj's steps left (edited during the RAG index, say); prettier's reformat is kj's step, up to the review.
  const reviewStaged = ({ indexFile }) => { journal.end(); return reviewContractCommit({ projectDir, indexFile, say: (line) => console.log(line) }); };
  // HU-6294: and the rules files an earlier kj left loose and untouched are kj's; the person's are named, left out.
  const rules = await withoutKjRules(projectDir, dirtyBefore.union(contractChanges(projectDir).difference(new Set(journal.stillWritten()))));
  for (const line of rules.leftOut) console.log(`⚠ kj env: ${line}`);
  const before = rules.dirty;
  const contract = await journal.step(() => commitContractReviewed({ projectDir, before, baseBranch: baseBranchFrom({ config, projectDir, label: "kj env" }), personal, reviewStaged, rerun }));
  if (contract.committed) console.log(`✓ contract committed by kj: ${contract.files.length} generated file(s), nothing for the agent to commit`);
  // The reason names the way to commit them: on the base branch, `rerun` again on another one (HU-6277, HU-6389).
  else if (!personal && !contract.reason.startsWith("nothing")) {
    console.log(`⚠ the contract kj generated is NOT committed (${contract.reason})`);
    // HU-6246: not a success, so kj bootstrap stops at its step 3. HU-6269: on the base branch with the
    // gate's marker already in HEAD the method holds; the files wait for a branch, named above.
    if (!(contract.onBase && contract.gateOn)) result.exitCode = PENDING_EXIT_CODE;
  }
  if (contract.review?.command) console.log(`  the contract commit has no verdict yet. Run later: ${contract.review.command}`);
  // KJC-BUG-0133 (part 2): a mid-session install lands the playbook in
  // CLAUDE.md, but the running session loaded its context BEFORE — nobody
  // re-reads it. Print the method so it enters THIS conversation now.
  console.log("\n— The Karajan method below is IN EFFECT from this very message. If your session started before this install, apply it from now on:\n");
  console.log(renderPlaybook({ stateBackend: config?.state_backend || "hu-board", boardName: config?.board?.name || null, config }));
  clearEnvPending(projectDir); // HU-6246: kj go and kj bootstrap now read the project as prepared
}
