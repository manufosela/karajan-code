/**
 * `kj review --staged | --check | --range` (ENV-B1, KJC-TSK-0637) — the v4
 * cross-AI review gate. Unlike the legacy task-review mode, this reviews a
 * raw git diff with an AI DIFFERENT from the host agent and records the
 * verdict tied to the exact diff (verdict-store), so the pre-commit hook
 * (ENV-C) can verify it. Exit code 0 = approved, 1 = rejected/stale, 2 = --check could not finish.
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { runCommand } from "../utils/process.js";
import { checkVerdict, diffHash, heldSolomonRuling, loadVerdict, pruneVerdicts, saveVerdict, saveVerdictAt } from "../review/verdict-store.js";
import { runOneShotReview } from "../review/one-shot-review.js";
import { projectReviewRules } from "../review/project-review-rules.js";
import { arbitrateTestDispute, runSolomonArbitration } from "../review/solomon-arbitration.js";
import { assertCycleOnStaged, cycleReview, cycleSolomon } from "../hu/card-cycle-rulings.js";
import { ensureGateTrackable } from "../review/gate-gitignore.js";
import { runSonarPregate, formatSonarFinding, addedLinesByFile } from "../review/sonar-pregate.js";
import { addedAreCommentsOnly } from "../review/comment-only.js";
import { readBaseSonarLayout } from "../review/sonar-layout.js";
import { checkSonarRequirement, verdictSonarProof, LIVE_FILTER, SONAR_RULE_ID } from "../review/sonar-requirement.js";
import { checkRagRequirement, checkRagVerdict, ragBlock, RAG_RULE_ID } from "../review/rag-requirement.js";
import { checkUiEvidence, uiBlock } from "../review/ui-evidence.js";
import { readRagLedger } from "../review/rag-ledger.js";
import { keepCardQueriesOrWarn, startCardQueriesOrWarn } from "../review/rag-card-ledger.js";
import { runMutationPregate, formatSurvivor } from "../review/mutation-pregate.js";
import { diffTestsGate } from "../review/diff-tests-gate.js";
import { checkCardFirst, takeIfPending } from "../review/card-first.js";
import { contractCardFirstExemption, KJ_CONTRACT } from "../review/contract-card-first.js";
import { checkReleaseBump } from "../review/release-bump.js";
import { liftSealedSupervisorViolations } from "../policy/supervisor-verify.js";
import { sealBase } from "../harden/critical-seal.js";
import { SIGNERS_FILE, verifyRosterChange } from "../harden/roster.js";
import { checkTestsWithCode } from "../review/tests-with-code.js";
import { generatedFiles, generatedForPrompt } from "../review/linguist-generated.js";
import { baseDiffReader } from "../review/base-diff.js";
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { summarizeGeneratedFiles } from "../review/prompt-diff.js";
import { loadPrivacyList, scanText } from "../privacy/scan.js";
import { isGeneratedPath, splitAddedByFile } from "../privacy/diff-scope.js";
import { rangeBlocks, withholdBlocked } from "./privacy.js";
import { annotateBudgetViolations, budgetNote } from "../review/language-budget.js";
import { weighedNet, movedLines, parseNumstat, showSpec, biggestFiles, fileBudgets } from "../review/loc-budget.js";
import { splitProposal } from "../review/commit-split.js";
import { fitsPrompts, partFits, promptsNeeded, sectionsByFile } from "../review/prompt-split.js";
import { MAX_REVIEW_BATCHES } from "../review/diff-batches.js";
import { printableQuote } from "../hu/next-command.js";
import { printable } from "../trust/sensitive.js";
import { checkStagedDiff, loadPolicy } from "../policy/engine.js";
import { commitSizeLimit } from "../review/commit-budget.js";
import { laterChanges } from "../review/later-changes.js";
import { baselineBindingHolds, baselineRunner, commitBaseline, mergeBinding, mergeBindingHolds, parentsInRemoteBase, rangeBaseline, rangeResolution } from "../review/merge-scope.js";
import { mergeBaselineTree, pinnedRange, rangeCommits } from "../review/range-commits.js";
import { stewardBlocking } from "../steward/gate.js";
import { traceMethod } from "../review/method-trace.js";
import { loadStandingExceptions, recordPolicyException } from "../policy/exceptions.js";
import { policyFileHash, recordGateDecision } from "../policy/decisions.js";
import { evaluatePolicyGate } from "../review/policy-gate.js";
import { correctionNote, loopOfBranch, reviewCorrectionRounds, SOLOMON_AFTER_REJECTIONS } from "../review/correction-rounds.js";
import { reviewRefusal, solomonRefusal } from "../review/card-step.js";
import { syncStep } from "../hu/board-sync.js";
import { cooldownAdvisories, cooldownGate, DEFAULT_COOLDOWN_HOURS, formatCooldown } from "../review/dep-cooldown.js";
import { branchOverlaps, formatOverlaps } from "../review/branch-overlap.js";
import { gateHookStatus } from "../review/gate-hook.js";
import { isPersonalMode } from "../harden/personal-mode.js";
import { unstagedTracked, unstagedTrackedNote } from "../git/pr-branch.js";
import { baseBranchFrom } from "../config/base-branch.js";
import { findBoardHu } from "../hu/board-lookup.js";
import { tierOfHu } from "../hu/hu-tier.js";
import { coderRuns } from "../hu/coder-runs.js";
import { reviewerModelForTier } from "../utils/model-selector.js";
import { resolveRole } from "../config/role-resolver.js";
import { contractMark, proposeOutsideFindings, reviewContractNote } from "../review/notebook-review.js";
import { handedThreads, threadsToSolve } from "../review/retry-brief.js";

/** The branch's card as card-first resolves it, read only (HU-5497: kj solomon reads its acceptance criteria). */
async function branchCard({ config, projectDir }) {
  const branchRes = await runCommand("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  return checkCardFirst({ config, projectDir, branch: branchRes.stdout?.trim() || "HEAD" });
}

/** HU-5834 (ADR 0087): after a review or a ruling, the branch's card follows its table on its board, never failing the command. */
async function syncBranchCard({ config, logger, projectDir, resolved = null }) {
  const log = logger ?? console;
  try {
    const card = resolved ?? await branchCard({ config, projectDir });
    const cardId = card.huId ?? card.ref;
    if (card.ok && cardId) await syncStep({ config, projectDir, logger: log, cardId });
  } catch (err) {
    log.warn(`the branch's card was not moved on its board: kj could not read it (${err.message})`);
  }
}

// KJC-TSK-0686 (MG-A): card-first is a gate, not a habit. Runs on --staged
// (before spending sonar/reviewer effort) AND on --check — the pre-commit
// hook already calls --check, so existing projects gain the gate with a
// simple package update, no hook regeneration.
async function enforceCardFirst({ config, projectDir, flags = {}, diff = "" }) {
  // HU-6269: kj's setup commit (the marker's, or the contract kj just generated) holds no card's code.
  const contract = await contractCardFirstExemption({ projectDir, flags, diff });
  if (contract) {
    console.log(`ℹ card-first: skipped, ${contract.reason}`);
    return contract;
  }
  const checked = await branchCard({ config, projectDir });
  // KJC-TSK-1885 (ADR 0073): a pending card is taken here, or the gate blocks.
  const card = await takeIfPending({ config: { ...config, projectDir }, card: checked });
  if (card.mode === "warn") console.log(`⚠ card-first: ${card.reason}`);
  // KJC-TSK-0732: the verification LEVEL is part of the verdict — a pass on
  // branch-ref alone must never read as a tracker-verified pass.
  if (card.note) console.log(`⚠ card-first: ${card.note}`);
  if (!card.ok) {
    console.log(`✗ card-first gate: ${card.reason}`);
    process.exitCode = 1;
  }
  return card;
}

// HU-5414: the reviewer model follows the card's tier; a hand-set model (roles.reviewer.model or
// reviewer_options.model, read through resolveRole like the agent) wins; HU-5451: then the config's
// reviewer_model_by_tier, then kj's table.
// Never mutates the caller's config; without a tier kj maps it keeps the CLI's default, saying why.
export async function reviewerModelFromCard({ config, projectDir, card, find = findBoardHu }) {
  const reviewer = config?.roles?.reviewer;
  const { provider, model: pinned } = resolveRole(config, "reviewer");
  if (pinned || !provider) return config;
  const lookup = card?.ref ? await tierOfCard({ projectDir, card, find }) : null;
  const model = reviewerModelForTier({ provider, tier: lookup?.tier, byTier: config?.reviewer_model_by_tier });
  if (!model) {
    console.log(`ℹ reviewer model: the CLI's default (${defaultModelWhy(card?.ref, lookup)})`);
    return config;
  }
  console.log(`ℹ reviewer model: ${model} (card ${card.ref} is ${lookup.tier})`);
  return { ...config, roles: { ...config.roles, reviewer: { ...reviewer, provider, model } } };
}

// card-first hands on the tier of the HU it matched by any of its refs (null: it has none);
// a ref it matched no HU for (a tracker card) is looked up on the board.
async function tierOfCard({ projectDir, card, find }) {
  if (card.tier !== undefined) return { found: true, tier: card.tier };
  try {
    return { found: true, tier: tierOfHu(await find(projectDir, card.ref)) };
  } catch (err) {
    return { found: false, tier: null, error: err.message };
  }
}

function defaultModelWhy(ref, lookup) {
  if (!ref) return "no card";
  if (!lookup.found) return `card ${ref} not found on the board: ${lookup.error}`;
  return lookup.tier ? `card ${ref} is ${lookup.tier}, a tier kj does not map` : `card ${ref} has no tier`;
}

// Raw git always — never a wrapped/compressing runner (KJC-BUG-0115).
async function rawGit(args) {
  const res = await runCommand("git", args);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr?.trim() || `git ${args.join(" ")} failed`);
  }
  return res.stdout;
}

async function rawDiff(range, extraArgs = []) {
  return rawGit(range ? ["diff", SUBMODULE_DIFF_ARG, range, ...extraArgs] : ["diff", SUBMODULE_DIFF_ARG, "--cached", ...extraArgs]);
}

/** The file as the reviewed diff leaves it. */
async function resultingContent(range, file, projectDir) {
  const show = async (spec) => {
    const res = await runCommand("git", ["show", spec]);
    return res.exitCode === 0 ? res.stdout : null;
  };
  // Staged review: the INDEX, never the working tree (unstaged edits are not reviewed).
  if (!range) return show(`:${file}`);
  // `a..b` / `a...b`: the right side (HEAD when omitted).
  if (/\.\./.test(range)) return show(`${range.split(/\.\.\.?/)[1] || "HEAD"}:${file}`);
  // `git diff <ref>` compares the ref with the working tree, so that is the result.
  try { return readFileSync(join(projectDir, file), "utf8"); } catch { return null; }
}

/**
 * KJC-BUG-0235: mark the files whose added lines are all comments, so a
 * cleanup that corrects the comments it left lying is not taken for new code.
 * Anything unreadable or of unknown syntax stays unmarked (counts as code).
 */
export async function markCommentOnlyAdditions(numstat, { range, projectDir, read = (extra) => rawDiff(range, extra) }) {
  const touched = numstat.filter((n) => n.added > 0);
  if (touched.length === 0) return;
  const added = addedLinesByFile(await read(["--unified=0"]));
  for (const n of touched) {
    const lines = added.get(n.file);
    const content = lines ? await resultingContent(range, n.file, projectDir) : null;
    n.commentOnly = content !== null && addedAreCommentsOnly(content, lines, n.file);
  }
}

// KJC-TSK-0838: a grant is the ONLY way past the sonar requirement, so it is
// said with who gave it, its scope and until when.
const formatSonarGrant = (g) => {
  const scope = g.origin === "global" ? " GLOBAL" : "";
  const who = g.who?.git ?? "?";
  return `⚠ sonar requirement lifted by a HUMAN grant [${SONAR_RULE_ID}]${scope} until ${g.expiresAt} — ${who}: ${g.justification || "sin justificación"}`;
};

// KJC-TSK-0849 (ADR 0010): same for the rag requirement.
const formatRagGrant = (g) => {
  const scope = g.origin === "global" ? " GLOBAL" : "";
  const who = g.who?.git ?? "?";
  return `⚠ rag requirement lifted by a HUMAN grant [${RAG_RULE_ID}]${scope} until ${g.expiresAt} — ${who}: ${g.justification || "sin justificación"}`;
};

// KJC-TSK-0813 (AC3): la exención dice su PROCEDENCIA — un standing global
// (concedido para toda la máquina) no pasa por uno del proyecto. El texto
// de las de proyecto queda EXACTAMENTE como estaba.
export const formatExempted = (e) => (e.standing
  ? `⚠ policy standing [${e.rule_id}] — excepción permanente${e.standing.origin === "global" ? " GLOBAL" : ""} viva hasta ${e.standing.expiresAt} (${e.standing.justification || "sin justificación"})`
  : `⚠ policy exempt [${e.rule_id}] — excepción registrada en .karajan/policy-exceptions.jsonl (${e.justification})`);

// HU-4841 (KJC-TSK-1731): the verdict as printed lines. Findings that do not anchor are set apart
// in their own block with their reason; a rejection made only of them points to kj solomon.
const issueWhere = (issue) => (issue.file ? ` [${issue.file}${issue.line ? `:${issue.line}` : ""}]` : "");

const blockingLines = (issue) => {
  const marked = issue.unanchored ? ` (not anchored: ${issue.unanchored})` : "";
  const lines = [`  - (${issue.severity || "high"})${issueWhere(issue)} ${issue.description || issue.id}${contractMark(issue)}${marked}`]; // HU-5708: inside or outside a signed contract
  if (issue.unchecked) lines.push(`    ⚠ it could not be checked against the final state of the range, so it keeps blocking: ${issue.unchecked}`); // HU-6401
  if (issue.suggested_fix) lines.push(`    fix: ${issue.suggested_fix}`);
  return lines;
};

const unanchoredLines = (unanchored = []) => (unanchored.length === 0 ? [] : [
  "  not anchored (kept apart, not blocking):",
  ...unanchored.map((f) => `  - (${f.severity || "high"})${issueWhere(f)} ${f.description || f.id} — ${f.reason}`),
]);

const solomonHint = (record) => (record.reason === "unanchored-only"
  ? ["Only findings that do not anchor: `kj solomon --position \"<why>\"` is the way on, or cite the real file and line."]
  : []);

const rejectionLines = (record) => [
  `✗ REJECTED by ${record.reviewer} — ${record.issues.length} blocking issue(s):`,
  ...record.issues.flatMap(blockingLines),
  ...unanchoredLines(record.unanchored),
  ...solomonHint(record),
  "Fix the issues and run `kj review --staged` again — the verdict is tied to the exact diff.",
];

// HU-5945 (ADR 0090): a verdict given by an AI that also wrote the work says so.
const sameAiLines = (record) => (record.same_ai ? [`⚠ same AI: ${record.same_ai}; this verdict is marked as bias`] : []);

export function verdictLines(record, rounds = 0) {
  return [...verdictBody(record, rounds), ...sameAiLines(record)];
}

function verdictBody(record, rounds) {
  if (record.verdict !== "approved") return rejectionLines(record);
  const ws = record.workspace ? ` [${record.workspace}]` : "";
  const lines = [`✓ APPROVED by ${record.reviewer} (diff ${record.diffHash.slice(0, 12)})${ws}`];
  if (record.summary) lines.push(`  ${record.summary}`);
  if (rounds > 0) lines.push(`  ${correctionNote(rounds)}`);
  return lines;
}

function printVerdict(record, rounds = 0) {
  for (const line of verdictLines(record, rounds)) console.log(line);
}

/**
 * `kj solomon --position "<why>"` (AB-E, KJC-TSK-0651) — the brain asks a
 * third AI to arbitrate a rejected verdict it disagrees with. Exit 0 =
 * Solomon ruled for the brain: the gate opens when the ruling is on the
 * staged diff's own review; on the loop's last rejection (HU-5497) it
 * restarts the loop, and the staged diff still needs `kj review --staged`.
 * Exit 1 = reject (obey the reviewer and fix) or new_approach (HU-5497:
 * the next kj code --retry implements it).
 */
export async function solomonCommand({ config, logger = null, flags = {}, deps = {} }) {
  assertCycleOnStaged("kj solomon", flags);
  if (!flags.cycle) return arbitrateCommand({ config, logger, flags });
  // HU-5923 (ADR 0090): in the card's cycle kj writes the position (the coder's dispute, or the cycles it answered).
  const projectDir = config?.projectDir || process.cwd();
  const card = await branchCard({ config, projectDir });
  if (!card.huId) throw new Error(`kj solomon --cycle: the branch has no card kj can follow (${card.reason ?? "none found"})`);
  const testDispute = (dispute) => arbitrateTestDispute({ config, logger, projectDir, card, dispute });
  return cycleSolomon({ config, flags, deps, cardId: card.huId, testDispute, run: (cycleFlags) => arbitrateCommand({ config, logger, flags: cycleFlags }) });
}

async function arbitrateCommand({ config, logger, flags }) {
  const projectDir = config?.projectDir || process.cwd();
  // KJC-BUG-0260: a position is prose with blanks and slashes; from a file it
  // needs no quoting the lane guard has to tell apart from a path.
  const position = flags.positionFile ? readFileSync(flags.positionFile, "utf8").trim() : flags.position;
  if (!position) {
    console.log("✗ kj solomon: give the brain's position with --position <text> or --position-file <path>");
    process.exitCode = 1;
    return { ruling: "reject", reasoning: "no position given" };
  }
  const card = await branchCard({ config, projectDir });
  const diff = await rawDiff(flags.range);
  // HU-5831 (ADR 0087): on a card's branch kj solomon refuses only with nothing to arbitrate; --range works as it did.
  const refusal = flags.range ? null : await solomonRefusal({ config, projectDir, card, diff, logger });
  if (refusal) {
    console.log(`✗ kj solomon: ${refusal}`);
    process.exitCode = 1;
    return { ruling: "reject", reasoning: refusal };
  }
  // KJC-TSK-0734 (PL-B): un hallazgo de policy de clase seguridad no es
  // arbitrable — solomon se niega antes de gastar un token. Y una policy
  // inválida cierra el arbitraje en vez de abrirlo (fail closed, catch de
  // codex: un `sec` vacío por error de carga NO puede significar "adelante").
  const files = (await rawDiff(flags.range, ["--name-only"])).split("\n").map((f) => f.trim()).filter(Boolean);
  const pol = loadPolicy({ projectDir });
  if (pol.errors.length > 0) {
    for (const e of pol.errors) console.log(`✗ ${e}`);
    console.log("⚖ Solomon no arbitra con policy.yml inválida — corrígela primero: una regla que miente es peor que ninguna.");
    process.exitCode = 1;
    return { ruling: "reject", reasoning: "invalid policy.yml — arbitration refused (fail closed)" };
  }
  const sec = checkStagedDiff(pol.policy, { files, netLinesAdded: 0 }).filter((v) => v.class === "security" && v.enforcement === "deny");
  if (sec.length > 0) {
    for (const v of sec) {
      const where = v.file ? ` (${v.file})` : "";
      console.log(`✗ policy [${v.rule_id}] ${v.reason}${where}`);
    }
    console.log("⚖ Solomon no arbitra hallazgos de clase seguridad — resuélvelos; la regla no es negociable.");
    process.exitCode = 1;
    return { ruling: "reject", reasoning: "security-class policy denial — not arbitrable" };
  }
  const res = await arbitrateDiff({ config, logger, projectDir, flags, diff, files, position, card });
  printRuling(res, { finding: flags.finding, stagedHash: diffHash(diff) });
  process.exitCode = res.ruling === "approve" ? 0 : 1;
  await syncBranchCard({ config, logger, projectDir, resolved: card });
  return { ...res, stagedHash: diffHash(diff) };
}

/**
 * HU-5497: Solomon never sits in the reviewer's seat. A ruling that can open the gate for this diff (its own
 * rejection) first passes the deterministic gates no ruling skips; one without a review gets no ruling at all.
 * HU-6366: the card's cycle takes its loop's red tests to him; that ruling opens no gate, so none is asked first.
 */
async function arbitrateDiff({ config, logger, projectDir, flags, diff, files, position, card }) {
  const own = await loadVerdict(projectDir, diffHash(diff));
  const ruleOnRedTests = Boolean(flags.cycle) && !flags.finding;
  const gate = own?.verdict === "rejected" && !(ruleOnRedTests && own.reviewer === "diff-tests")
    ? await bindingGates({ config, projectDir, range: flags.range, changedFiles: files })
    : null;
  if (gate) return refuseByGate({ projectDir, own, gate, position });
  return runSolomonArbitration({ diff, position, config, logger, projectDir, findingId: flags.finding || null, card, ruleOnRedTests });
}

/**
 * HU-5537: at the 3-rejection gate the refusal is recorded on the disputed review as a rejecting arbitration, with
 * the gate's finding: the loop restarts and kj code --retry gets it. Below the gate nothing is recorded.
 */
async function refuseByGate({ projectDir, own, gate, position }) {
  const refusal = gateRefusal(gate);
  const { loop } = await loopOfBranch(projectDir);
  if (loop.length < SOLOMON_AFTER_REJECTIONS) return refusal;
  const record = await saveVerdictAt(projectDir, own.diffHash, {
    ...own,
    issues: [...gate.issues, ...(own.issues ?? [])],
    unanchored: own.unanchored ?? [],
    arbitration: { position, ruling: refusal.ruling, reasoning: refusal.reasoning, solomon: null },
  });
  return { ...refusal, record };
}

/** The line of a gate's finding that kj prints: its first one, which says what is refused. */
const headline = (issue) => String(issue.description).split("\n")[0];

/** HU-5497: a deterministic gate's rejection, as kj solomon's answer: no ruling skips it. HU-6366: diff-tests has a finding per package, all said. */
const gateRefusal = (gate) => ({
  ruling: "reject",
  solomon: null,
  reasoning: `${gate.reviewer} rejects the diff deterministically, and no ruling skips it: ${gate.issues.map(headline).join("; ")}`,
});

/** HU-5722: the loop stopped on a card with a signed notebook: the three reports, shown to the person as they are kept. */
function printLoopReports(res) {
  console.log(`⚖ The review loop stops here: Solomon, the coder and the reviewer report (kept in ${res.reportsFile}):`);
  for (const { role, provider, text } of res.reports) console.log(`\n## ${role} (${provider})\n${text}`);
}

/** What kj solomon says of a ruling; one recorded on the loop's last rejection opens no gate for the staged diff (HU-5497). */
function printRuling(res, { finding, stagedHash }) {
  if (res.reports) return printLoopReports(res);
  const who = res.solomon ? ` (${res.solomon})` : "";
  const onStaged = !res.record || res.record.diffHash === stagedHash;
  if (res.ruling === "approve" && finding && res.remaining?.length > 0) {
    // KJC-TSK-1379: one finding arbitrated; the rest still block the gate.
    console.log(`⚖ Solomon${who} rules for the brain on ${finding}; still blocking: ${res.remaining.join(", ")}.`);
  } else if (res.ruling === "approve" && res.record?.reviewer === "diff-tests") {
    console.log(`⚖ Solomon${who} rules for the code: the tester fixes the tests, and their gate stays closed until they pass.`); // HU-6366
  } else if (res.ruling === "approve" && onStaged) {
    console.log(`⚖ Solomon${who} rules for the brain — verdict recorded, the gate is open.`);
  } else if (res.ruling === "approve") {
    console.log(`⚖ Solomon${who} rules for the brain on the loop's last rejected review; the staged diff has no review yet: run kj review --staged.`);
  } else if (res.ruling === "human") {
    console.log(`⚖ Solomon${who} asks for human review${res.recommendation ? `; his recommendation: ${res.recommendation}` : ""}`);
  } else if (res.ruling === "new_approach") {
    console.log(`⚖ Solomon${who} rules a new approach that answers both sides; the next kj code --retry gets it as its task:\n  ${res.approach}`);
  } else {
    console.log(`⚖ Solomon${who} rules for the reviewer — obey and fix:`);
  }
  if (res.reasoning) console.log(`  ${res.reasoning}`);
  if (res.same_ai) console.log(`  ${sameAiLines({ same_ai: res.same_ai })[0]}`);
}

async function installGateAction(projectDir) {
  const fs = await import("node:fs/promises");
  const marker = join(projectDir, ".karajan", "review-gate");
  await fs.mkdir(join(projectDir, ".karajan"), { recursive: true });
  // HU-6246: an existing marker is the team's: kept byte for byte, so running this again changes no file.
  await fs.writeFile(marker, "# Cross-AI review gate enabled (ENV-C1). Commit this file so the whole team inherits the gate.\n", { flag: "wx" })
    .catch((err) => { if (err.code !== "EEXIST") throw err; });
  // KJC-BUG-0447 (#2655): the marker declares the gate; only a pre-commit that runs it enforces it.
  // HU-6246: the lines go back to the caller, which prints them (kj init says the gate once, at its close).
  const hook = gateHookStatus(projectDir);
  const lines = [hook.enforced
    ? "✓ review gate enabled — commits now require an approved cross-AI verdict (kj review --staged)"
    : `✗ review gate declared (.karajan/review-gate) but NOT enforced: ${hook.reason} — run \`kj harden\` so the pre-commit hook runs it`];
  // KJC-TSK-0646: a `.karajan/` dir-exclude would silently keep the
  // contract out of git: rewrite it so the team inherits it (HU-5202: not in personal mode).
  const gi = (await isPersonalMode(projectDir)) ? { changed: false } : await ensureGateTrackable(projectDir);
  if (gi.changed) lines.push("✓ .gitignore adjusted: the gate contract (.karajan/review-gate, hooks) is now trackable — commit it");
  return { installed: true, enforced: hook.enforced, lines };
}

// KJC-BUG-0173: manual GC of the verdict store. Opportunistic pruning runs
// on every saved verdict; this lets a human sweep on demand, with --dry-run
// to see what would go without deleting.
async function pruneAction(projectDir, flags) {
  const dryRun = Boolean(flags.dryRun || flags.checkOnly);
  const days = Number(flags.pruneDays);
  const res = await pruneVerdicts({ projectDir, dryRun, ...(Number.isFinite(days) && days > 0 ? { maxAgeDays: days } : {}) });
  console.log(
    dryRun
      ? `kj review --prune (dry run): ${res.expired.length} of ${res.scanned} verdict(s) older than ${res.maxAgeDays}d would be removed`
      : `kj review --prune: removed ${res.removed} verdict(s) older than ${res.maxAgeDays}d (${res.scanned - res.removed} kept)`,
  );
  return { pruned: res.removed, dryRun };
}

// KJC-BUG-0544: what the repo marks linguist-generated leaves Sonar and the budget.
// HU-5201: the attributes are the base's (the range's, when given), so the diff cannot exempt or hide its
// own files: `read` is what the gates read; the raw diff stays what the verdict hash binds to.
async function diffContext({ config, projectDir, range, changedFiles, scopeRange = range, base = baseBranchFrom({ config, projectDir, announce: false }) }) {
  const baseRef = `origin/${base}`;
  const attrBase = range ? (await sealBase(rawGit, range)) ?? "" : baseRef;
  const { read, generated } = await diffReading({ projectDir, range: scopeRange, attrBase, changedFiles });
  const liveFiles = (await rawDiff(scopeRange, ["--name-only", LIVE_FILTER])).split("\n").map((f) => f.trim()).filter(Boolean);
  return { baseRef, attrBase, read, generated, liveFiles };
}

/** A diff as the gates read it: with the attributes of `attrBase`, never the diff's own. */
async function diffReading({ projectDir, range, attrBase, changedFiles }) {
  const read = await baseDiffReader({ base: attrBase, range, git: rawGit });
  // KJC-BUG-0612: the configs kj harden writes are generated too.
  const generated = await generatedFiles(changedFiles, { cwd: projectDir, source: attrBase, textOf: (file) => resultingContent(range, file, projectDir) });
  return { read, generated };
}

// HU-6401: asked for as security, the category a finding keeps blocking in when its code is in no final file (anchorFinding) and that no check lifts (settleHistory).
const HISTORY_HARM = "What does harm by being in the history once pushed (a credential, personal data, malicious code or anything else that stays exposed) still blocks, although a later commit removes it: report it with the category security.";

const UNSEEN_FINAL_STATE = "When this prompt shows only some files of the net diff and you cannot tell whether the final state still has a defect of the earlier commit, report it as blocking: kj checks it against the final state. A security one is not checked, it always blocks.";

// HU-6401: the range is judged on its final state; what an earlier commit broke and a later one fixed is a note.
const OWN_DIFF = [
  "## The commit this range starts with, on its own",
  "The net diff of this range, under \"Git diff:\" below, is its final state: what this commit (or a merge of the base solved by hand) brings with the commits on top of it. This review stands for that final state, and a defect it still has blocks, whichever commit brought it.",
  "What follows here is only an earlier commit's own diff, not the final state. A defect of it that the final state no longer has, because a later commit fixed or undid it, is at most a note in non_blocking_suggestions, never a blocking issue.",
  HISTORY_HARM,
  UNSEEN_FINAL_STATE,
].join("\n");

/**
 * HU-5937: a bound `A..B`'s approval stands for its commits whose parent is A (approvedVerdictOf, `starts`); with more than one commit in it, those go to
 * the reviewer each with its own diff, `from`..`sha`. HU-6379: with `scope` (rangeResolution) the base's commits are not counted, and of the ones whose
 * parent is A only a merge that adds nothing by hand (`automatic`) stays out. The merges solved by hand go wherever they are, each from git's automatic
 * merge of its parents.
 */
async function ownCommits(binding, scope) {
  if (!binding) return [];
  const all = await rangeCommits(rawGit, `${binding.from}..${binding.to}`);
  const commits = scope ? all.filter((c) => scope.work.has(c.sha)) : all;
  const starts = (c) => commits.length > 1 && c.parent === binding.from && !scope?.automatic.has(c.sha);
  return commits.filter((c) => scope?.solved.has(c.sha) || starts(c))
    .map((c) => ({ ...c, from: scope?.solved.get(c.sha) ?? c.parent }));
}

const OWN_DIFF_NET_EMPTY = [
  "## The commit this range starts with, on its own",
  "The net diff of this range is empty: what the commits on top of it bring undoes it entirely, so the final state holds nothing of this commit. Its own diff follows because it ships in the history.",
  "Only what does harm by being in the history blocks; any other defect of it is at most a note in non_blocking_suggestions.",
  HISTORY_HARM,
].join("\n");

// HU-6379: judged as OWN_DIFF is (HU-6401): on the final state, save what does harm by being in the history.
const SOLVED_MERGES = [
  "## The merges of the base in this range that were solved by hand, each on its own",
  "Each diff goes from git's automatic merge of its parents, conflict markers included, to what was committed. None of them is the final state of this range: that is its net diff, under \"Git diff:\" below (empty when later commits undo everything), and a defect it still has blocks, whichever commit brought it.",
  "A defect of a merge that the final state no longer has, because a later commit fixed or undid it, is at most a note in non_blocking_suggestions, never a blocking issue.",
  HISTORY_HARM,
  UNSEEN_FINAL_STATE,
].join("\n");

/** HU-6153: a bound range with an empty net diff has something to review only when a start commit has a diff of its own; else it is refused. */
async function assertOwnDiffToReview({ diff, own, binding }) {
  if (!binding || diff.trim()) return;
  const patches = await Promise.all(own.map((c) => rawDiff(`${c.from}..${c.sha}`)));
  if (!patches.some((patch) => patch.trim())) throw new Error("nothing to review: the range's net diff is empty and so is the own diff of its start commit");
}

/**
 * HU-6153: the files Sonar judges in a bound range: its live files, and those its start commits (ownCommits; HU-6379: the merges solved by hand too)
 * leave alive that the range's end still holds, read from git's trees. The range's approval stands for those commits, and publishing asks Sonar's proof of their files,
 * also of one a later commit puts back, which the net diff leaves out: that one ends as it was before the range, so an issue on it is a trend, never this range's veto. Which of them are generated is judged as for the others; git failing throws.
 */
async function sonarScopeOf({ projectDir, range, attrBase, own, binding, liveFiles, generated }) {
  const names = (diffRange, args) => rawDiff(diffRange, ["--name-only", ...args]).then(
    (out) => out.split("\n").map((f) => f.trim()).filter(Boolean),
    (err) => { throw new Error(`sonar: git cannot read the files of ${diffRange}: ${err.message}`, { cause: err }); },
  );
  const held = new Set();
  for (const c of own) {
    const gone = new Set(await names(`${c.sha}..${binding.to}`, ["--no-renames", "--diff-filter=D"]));
    for (const file of await names(`${c.from}..${c.sha}`, [LIVE_FILTER])) if (!gone.has(file)) held.add(file);
  }
  const added = [...held.difference(new Set(liveFiles))];
  if (added.length === 0) return { files: liveFiles, generated };
  const theirs = await generatedFiles(added, { cwd: projectDir, source: attrBase, textOf: (file) => resultingContent(range, file, projectDir) });
  return { files: [...liveFiles, ...added], generated: generated.union(theirs) };
}

/**
 * HU-5937: the `own` commits' (ownCommits) own diffs for the reviewer; ownDiffPrivacyGate read what each adds, and every line withholdBlocked blocks (a context line no author can take out of the history) is withheld; a failed scan refuses.
 * HU-6401: `history` is what a batch's findings are checked with (settleHistory); `later` is read only for that, under the same scan. HU-6379: with
 * `scope` (resolutionScope), `later` holds what the merges after each commit bring of the base only in the files related to it, and names the others (laterChanges).
 */
async function ownDiffNote({ projectDir, own, binding, scope, attrBase, generated, config, netEmpty = false }) {
  const read = async (range) => summarizeGeneratedFiles(await (await baseDiffReader({ base: attrBase, range, git: rawGit }))(), generated);
  const diffs = await Promise.all(own.map(async (c) => ({ c, patch: await read(`${c.from}..${c.sha}`) })));
  if (diffs.length === 0) return {};
  try {
    const list = loadPrivacyList();
    const shown = diffs.map(({ c, patch }) => ({ c, ...withholdBlocked(patch, { list, config }) }));
    for (const { c, withheld } of shown) for (const w of withheld) console.log(`⚠ privacy: [${w.type}] ${c.short}, line ${w.line} of its own diff, withheld from the reviewer → ${w.masked}`);
    const section = (heading, list) => (list.length > 0 ? [heading, ...list.map(({ c, text }) => `### ${c.short}\n${text}`)] : []);
    // HU-6379: a merge solved by hand goes under its own heading also when the range starts with it: its diff starts at git's automatic merge.
    const { true: merges = [], false: starts = [] } = Object.groupBy(shown, ({ c }) => scope?.solved.has(c.sha) ?? false);
    const laterStart = async (c) => (scope ? rangeBaseline(projectDir, { from: c.sha, to: binding.to }, `origin/${scope.base}`, runCommand) : c.sha);
    const laterOf = async ({ c, text }) => {
      const [start, net] = await Promise.all([laterStart(c), read(`${c.sha}..${binding.to}`)]);
      const later = start === c.sha ? net : laterChanges({ own: text, net, byHand: await read(`${start}..${binding.to}`), brought: await read(`${c.sha}..${start}`) });
      return withholdBlocked(later, { list, config }).text;
    };
    const history = { own: shown.map(({ text }) => text).join("\n"), later: async () => (await Promise.all(shown.map(laterOf))).join("\n") };
    return { note: [...section(netEmpty ? OWN_DIFF_NET_EMPTY : OWN_DIFF, starts), ...section(SOLVED_MERGES, merges)].join("\n"), history };
  } catch (err) {
    return { rejection: privacyGateError(err) }; // null in the build without the scanner: the note stays out, never sent unchecked
  }
}

/**
 * HU-5749 (ADR 0083): what the line budget judges. Staged, the diff is the commit. A range, commit by commit
 * against each one's parent, a merge against git's automatic merge of its parents (range-commits.js), named
 * by its short sha and read with the RANGE base's attributes (HU-5201): no commit of the range exempts the
 * files of another. HU-6379: with `work` (rangeResolution), the commits the range's merges bring of the base are left out, and a merge
 * is measured from the automatic one its reviewer is shown it from (commitBaseline), so the lines counted are the ones the reviewer gets.
 */
async function budgetedCommits({ projectDir, range, attrBase: stagedAttrBase, generated, read, work = null }) {
  if (!range) {
    const parents = await mergeInProgressParents(projectDir);
    if (!parents) return [{ range, generated, read, label: "" }];
    return [await mergeResolution({ projectDir, parents, attrBase: stagedAttrBase })];
  }
  const attrBase = (await sealBase(rawGit, range)) ?? "";
  const commits = [];
  for (const { sha, short, parent, merge } of await rangeCommits(rawGit, range)) {
    if (work && !work.has(sha)) continue;
    const own = `${merge ? (await commitBaseline(projectDir, sha, runCommand)).from : parent}..${sha}`;
    const changedFiles = (await rawDiff(own, ["--name-only"])).split("\n").map((f) => f.trim()).filter(Boolean);
    commits.push({ range: own, label: `commit ${short}: `, ...(await diffReading({ projectDir, range: own, attrBase, changedFiles })) });
  }
  return commits;
}

/**
 * HU-5981: a merge in progress, staged, measured as a range measures its merge commit: the staged tree against
 * git's automatic merge of HEAD and the MERGE_HEAD parents, so what the base brings counts 0. Read with the
 * staged diff's attributes; git failing to give either tree throws its reason. HU-6379: that merge is the one
 * kj review --range redoes once this one is committed: a conflict this machine's settings solved is reviewed too.
 */
async function mergeResolution({ projectDir, parents, attrBase }) {
  const staged = (await rawGit(["write-tree"])).trim();
  const merging = baselineRunner(runCommand, "HEAD");
  const baseline = await mergeBaselineTree((args) => merging("git", args), "the merge in progress", ["HEAD", ...parents]);
  const own = `${baseline}..${staged}`;
  const changedFiles = (await rawDiff(own, ["--name-only"])).split("\n").map((f) => f.trim()).filter(Boolean);
  return { range: own, label: "", ...(await diffReading({ projectDir, range: own, attrBase, changedFiles })) };
}

/**
 * HU-6379: the base the change goes to, read once: what its merges bring of it, the project's review rules and the Sonar layout are all that branch's.
 * It is the project's or, when the range's pull request goes to another (`named`), the one --base says. As that branch's rules judge the range, the
 * approval counts only there (baselineBindingHolds): origin has to hold the branch here, and only a range between two commits records which one it was.
 */
async function targetBase({ config, projectDir, flags, binding }) {
  const configured = baseBranchFrom({ config, projectDir, announce: false });
  const base = flags.base ?? configured;
  if (base === configured) return { base, named: false };
  if (!binding) throw new Error(`kj review: --base ${base} needs --range A..B between two commits: the approval counts only for a pull request to ${base}, and no other range records that`);
  await rawGit(["show-ref", "--verify", `refs/remotes/origin/${base}`]);
  return { base, named: true };
}

/**
 * HU-6057: staged, with a merge in progress whose parents are all in the remote base, what is judged is
 * the resolution (the staged tree against git's automatic merge), with the merge's full parents, HEAD first;
 * null means the whole staged diff. Any doubt about the parents or the trees is null.
 * HU-6379: a committed range (its `binding`) that merges the base is judged the same way, by rangeResolution. `base` is targetBase's.
 */
async function resolutionScope({ projectDir, flags, binding, base }) {
  if (flags.range) {
    if (!binding) return null;
    const found = await rangeResolution({ projectDir, range: binding, base, run: runCommand });
    return found && { ...found, base, range: `${found.tree}..${binding.to}` };
  }
  try {
    const parents = await mergeInProgressParents(projectDir);
    if (!parents || !(await parentsInRemoteBase({ parents, base, run: (args) => runCommand("git", args) }))) return null;
    const head = (await rawGit(["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"])).trim();
    const { range } = await mergeResolution({ projectDir, parents, attrBase: `origin/${base}` });
    return { range, parents: [head, ...parents] };
  } catch { return null; }
}

/** HU-6057: a merge that adds nothing by hand has nothing to review; the approval is for that exact diff and merge (HU-6379: and `range`), no agent called. */
async function approveWithoutHand({ projectDir, diff, parents, range }) {
  console.log("✓ merge of the base: nothing added by hand, nothing to review; approved without calling a reviewer");
  const reason = "merge of the base with nothing added by hand";
  const record = await saveVerdict(projectDir, diff, { verdict: "approved", reviewer: "kj", issues: [], reason, ...(parents ? { merge: mergeBinding(parents) } : {}), ...(range ? { range } : {}) });
  process.exitCode = 0;
  return record;
}

/** HU-6057: why --check refuses a verdict given on the resolution of another merge than the one in progress, or of none. */
const OTHER_MERGE = "the verdict is of a merge that is not the one in progress (its review judged only that merge's resolution): run `kj review --staged`";

/** HU-6379: why --check refuses a verdict given on a range for another base, or without what its merges bring of the base: a staged diff is no such range; a range is another, or starts at another baseline now. */
const otherRange = (range) => (range
  ? "the verdict judged a range for another base, or without what its merges brought of the base and git does not give that same scope now: run `kj review --range` again"
  : "the verdict is of a committed range, judged for another base or without what its merges bring of the base: run `kj review --staged`");

const sizeBinding = (config) => ({ ...config, method_gates: { ...config?.method_gates, pr_size: "block", commit_size: "block" } });

/**
 * HU-5497: the deterministic gates no ruling that opens the gate for the staged (or range) diff skips: the line
 * limit (blocking, whatever pr_size says), tests with code, the diff's own tests.
 */
async function bindingGates({ config, projectDir, range, changedFiles }) {
  const { attrBase, read, generated, liveFiles } = await diffContext({ config, projectDir, range, changedFiles });
  return await prSizeGate({ projectDir, config: sizeBinding(config), range, attrBase, generated, read })
    ?? await testsWithCodeGate({ config, projectDir, range, changedFiles, generated, read })
    ?? (await diffTestsGate({ projectDir, liveFiles })).rejection;
}

/** A gate's rejection: said, exit 1, and the record the caller returns (KJC-TSK-1257). */
function rejected(reviewer, issues) {
  process.exitCode = 1;
  return { verdict: "rejected", reviewer, issues };
}

/** HU-5831: a refusal of kj review --staged (the card's table or HU-5492's gate), said; the store never records it. */
function refuseReview({ reviewer, reason }) {
  console.log(`✗ ${reason}`);
  return rejected(reviewer, [{ severity: "high", description: reason }]);
}

/**
 * KJC-TSK-0688 (MG-C) + KJC-TSK-0691 (MG-E): oversized-diff policy.
 * Field case: a 522-line PR sailed past the warning with a
 * rationalization — where the project wants teeth, pr_size: "block"
 * rejects deterministically with a NAMED escape. Default stays warn.
 * PL-C (KJC-TSK-0735), fuente única de umbrales: si la policy declara el
 * invariante net_lines_added, SU max es el umbral — el mismo número que
 * aplican kj policy check y el tier C de CI; method_gates queda de fallback.
 * KJC-BUG-0326 (#2085): two tiers. ~150 is the ideal (method_gates.pr_size_warn);
 * up to the limit (the policy's net_lines_added max, else method_gates.pr_size_max,
 * 200) is allowed without asking; above the limit, partition. KJC-TSK-1076: one
 * source, shared with the third-party PR checks. HU-5749 (ADR 0083): the budget binds each COMMIT
 * (method_gates.commit_size_max / commit_test_size_max, commit_size: block), see commit-budget.js;
 * a range is judged commit by commit (budgetedCommits). HU-6256: with `ci` (the staged diff) and no
 * commit_size written, a workflow that limits the size makes an oversized commit block.
 * @returns {Promise<object|null>} the rejection, or null to go on
 */
async function prSizeGate(args) {
  const refusal = await sizeRefusal(args);
  return refusal && refuseWithSplit("pr-size", refusal);
}

/** A refusal of the size, or of the prompts (HU-6364), said. HU-6259: the card cycle reads the split as data: the proposal when whole files fit, else the lines that say why not. */
function refuseWithSplit(reviewer, { reason, split, proposal }) {
  console.log(`✗ ${reviewer} gate: ${reason}`);
  for (const line of split) console.log(`  ${line}`);
  const record = rejected(reviewer, [{ severity: "high", description: reason }]);
  return { ...record, ...(split.length ? { split } : {}), ...(proposal ? { proposal } : {}) };
}

/** HU-6258: the one judge of the size; what it refuses it neither prints nor sets: {reason, split, proposal} or null. */
async function sizeRefusal({ projectDir, config, range, attrBase, generated, read, work, ci = false, say = console.log }) {
  const budget = commitSizeLimit({ projectDir, config, ci });
  if (budget.notice) say(budget.notice);
  if (budget.limit <= 0 && !budget.fromWorkflow) return null;
  const over = [];
  for (const commit of await budgetedCommits({ projectDir, range, attrBase, generated, read, work })) over.push(...(await commitOverage(budget, commit, { projectDir, attrBase }, say)));
  return over.length ? judgeOversize(budget, over, say) : null;
}

/**
 * HU-6258: what kj review --staged would refuse of the staged diff for its size, read the same way (ci: true), so kj commit
 * refuses the same whatever way the diff got its verdict. The reason and the lines of the split are the answer, said nowhere.
 * @returns {Promise<{reason: string, split: string[], proposal: {first: string[], rest: string[]}|null}|null>}
 */
export async function stagedSizeRefusal({ config, projectDir }) {
  const home = process.cwd();
  process.chdir(projectDir); // the readers run git in the cwd, as kj review does
  try {
    const changedFiles = (await rawDiff(undefined, ["--name-only"])).split("\n").map((f) => f.trim()).filter(Boolean);
    const { attrBase, read, generated } = await diffContext({ config, projectDir, changedFiles });
    return await sizeRefusal({ projectDir, config, attrBase, generated, read, ci: true, say: () => {} });
  } finally {
    process.chdir(home);
  }
}

/** One commit's net lines, raw and weighed by language (HU-5655): the reading both the size gate and the policy judge. HU-6364: `all` ends with the binary files, that have no lines and yet take room in the prompts. */
async function weighedLines({ range, generated, read }) {
  const numstat = await read(["-M", "--numstat", "-z"]);
  const linesOf = await movedLines(numstat, (path) => rawGit(["show", showSpec(range, path)]), generated);
  const binaries = parseNumstat(numstat).filter((r) => Number.isNaN(r.added)).map((r) => ({ file: r.to, from: r.from, code: 0, tests: 0, binary: true }));
  return { ...weighedNet(numstat, linesOf, generated), files: biggestFiles(numstat, linesOf, generated), all: [...fileBudgets(numstat, linesOf, generated), ...binaries] };
}

/** HU-6257: the paths to take out of the index for the rest: a rename brings its old path too, so its deletion goes with the rest. */
function restPaths(all, rest) {
  const oldPathOf = new Map(all.filter((f) => f.from && f.from !== f.file).map((f) => [f.file, f.from]));
  return rest.flatMap((file) => (oldPathOf.has(file) ? [oldPathOf.get(file), file] : [file]));
}

/** HU-6259: a proposal said (splitAdvice) and as data: the first commit's paths and the rest's, a rename with both; null when whole files do not split it. */
function splitOf(all, proposal) {
  const { first = [], rest = [] } = proposal;
  return { split: splitAdvice(all, proposal), proposal: first.length && rest.length ? { first, rest: restPaths(all, rest) } : null };
}

/** HU-6364: a staged diff as its reviewer would be shown it, with the base's attributes. */
const promptText = async (files, { projectDir, attrBase, read }) => summarizeGeneratedFiles(await read(), generatedForPrompt(files, { cwd: projectDir, base: attrBase }));

/** HU-6364: whether the files of a part fit the prompts together, each one's section read as promptText shows it. */
async function promptFitter(all, { projectDir, attrBase, read }) {
  const summarized = generatedForPrompt(all.map((f) => f.file), { cwd: projectDir, base: attrBase });
  return partFits(await sectionsByFile(all, { read, summarized }));
}

/** HU-6364: the split for the size, or the one for the prompts too when its first part, or a file even alone, does not fit them. */
async function sizeProposal(all, limits, view) {
  const proposal = splitProposal(all, limits);
  if (fitsPrompts(await promptText(all.map((f) => f.file), view))) return proposal;
  const promptFits = await promptFitter(all, view);
  const forPrompts = splitProposal(all, { ...limits, promptFits });
  return forPrompts.first && promptFits(proposal.first) ? proposal : forPrompts;
}

/** HU-6364: the split for the prompts, within the commit limits too; one that only warns never keeps a file out of a commit. */
function promptProposal(all, promptFits, { limit, testLimit, fromWorkflow, block }) {
  const unlimited = { limit: Infinity, testLimit: Infinity, promptFits };
  const proposal = splitProposal(all, limit > 0 || fromWorkflow ? { limit, testLimit, promptFits } : unlimited);
  return proposal.tooBig?.length && !block ? splitProposal(all, unlimited) : proposal;
}

/** HU-6364: why the prompts cannot take a staged diff, with its split: none when a file has to be split, nor for a merge, which is one commit. */
async function promptRefusal({ projectDir, config, attrBase, generated, read, text }) {
  const { all } = await weighedLines({ generated, read });
  const promptFits = await promptFitter(all, { projectDir, attrBase, read });
  const proposal = promptProposal(all, promptFits, commitSizeLimit({ projectDir, config, ci: true }));
  const said = splitOf(all, proposal);
  if (proposal.unread?.length) return { reason: said.split.join("; "), split: [] };
  const needs = `needs ${promptsNeeded(text)} reviewer prompts and a review has ${MAX_REVIEW_BATCHES}`;
  if (!(await mergeInProgressParents(projectDir))) return { reason: `the staged diff ${needs}`, ...said };
  return { reason: `the merge in progress ${needs}: it is one commit, so kj does not split it; leave in it only what the merge needs, or merge an earlier commit of the other branch first`, split: [] };
}

/** HU-6364: a staged diff the reviewer would not read whole is refused before any reviewer, with no verdict stored; null to go on. */
async function promptSizeGate(view) {
  const text = await promptText(view.changedFiles, view);
  return fitsPrompts(text) ? null : refuseWithSplit("prompt-size", await promptRefusal({ ...view, text }));
}

/** HU-6257: how to split a refused staged commit in whole files: the first commit and the way to take the rest out of the index, or the files that have to be split. */
function splitAdvice(all, proposal) {
  if (proposal.tooBig) return [
    ...proposal.tooBig.map((t) => `${printable(t.file)} has ${t.net} net lines, over the ${t.limit} limit by itself: it has to be split`),
    ...proposal.unread.map((file) => `${printable(file)} cannot be reviewed whole even alone, in ${MAX_REVIEW_BATCHES} reviewer prompts: its change has to be split`),
  ];
  if (!proposal.rest.length) return [];
  const paths = restPaths(all, proposal.rest);
  return [
    `a first commit within both limits: ${proposal.first.map(printable).join(", ")}`,
    `take the rest out of the index first: ${restoreCommand(paths)} ${paths.map(printableQuote).join(" ")}`,
    "then: kj review --staged for this part, and the rest goes in the next commit",
  ];
}

// HU-6282: git reads a name as a pattern when it starts with ":" or holds *, ?, [ or a backslash.
const PATHSPEC_MAGIC = /^:|[*?[\\]/;

/** HU-6282: the plain restore the Sentinel lets an agent run; literal pathspecs only for a name git would read as a pattern. */
const restoreCommand = (paths) => (paths.some((p) => PATHSPEC_MAGIC.test(p)) ? "git --literal-pathspecs restore --staged --" : "git restore --staged --");

/**
 * HU-5749 (ADR 0083): the code lines the policy's net_lines_added judges, raw and weighed: the largest commit's,
 * each one read as prSizeGate reads it (staged, the diff is the commit). A range with no commits adds no lines.
 * @returns {Promise<{raw: number, budget: number}>}
 */
async function largestCommitLines({ projectDir, range, attrBase, generated, read, work }) {
  let largest = null;
  for (const commit of await budgetedCommits({ projectDir, range, attrBase, generated, read, work })) {
    const { codeNet, codeBudget } = await weighedLines(commit);
    if (largest === null || codeBudget > largest.budget) largest = { raw: codeNet, budget: codeBudget };
  }
  return largest ?? { raw: 0, budget: 0 };
}

/** One commit's diff against the budget: what it says on the way and the limits it crosses, named by its label. */
async function commitOverage({ ideal: sizeIdeal, limit: sizeWarn, testLimit, source: sizeSource, testSource, block }, { range, generated, read, label }, base, say) {
  // HU-6257: the proposal is only for a staged commit; a range is not the person's to take apart.
  // KJC-BUG-0205: the budget caps CODE growth, so generated output and human
  // documentation are exempt — the same rule CI applies. Counting everything
  // here warned 234 lines on a doc-only PR that CI counted at 104, and two
  // implementations of one rule that disagree teach people to trust neither.
  // KJC-BUG-0434: measured NET, as CI and the policy's net_lines_added do — a rewrite in place is not growth.
  // HU-5525: code and tests apart, each against its own limit.
  // HU-5655: the limits judge the lines weighed by language; the message names both.
  const { codeNet, testNet, codeBudget, testBudget, exempt, files, all } = await weighedLines({ range, generated, read });
  const refused = block && !range && (codeBudget > sizeWarn || testBudget > testLimit);
  const { split, proposal } = refused ? splitOf(all, await sizeProposal(all, { limit: sizeWarn, testLimit }, { ...base, read })) : { split: [], proposal: null };
  // HU-6256: a refusal names both figures, both limits with their source and the biggest files, their control characters escaped.
  const biggest = files.map((f) => `${printable(f.file)} (${f.net})`).join(", ");
  const both = `${codeNet} net lines of code (limit ${sizeWarn}, source: ${sizeSource}) and ${testNet} net lines of tests (limit ${testLimit}, source: ${testSource})`;
  const sizes = `${label}${both}; biggest files: ${biggest}`;
  const code = `${label}${codeNet} net lines of code${budgetNote(codeNet, codeBudget)}`;
  // Said out loud: an exemption nobody sees is indistinguishable from a gate
  // that is not looking.
  if (exempt > 0) say(`ℓ pr-size: ${label}${exempt} line(s) exempt from the budget (generated output and human docs; AI-rule files always count)`);
  if (codeBudget > sizeIdeal && codeBudget <= sizeWarn) {
    say(`ℓ pr-size: ${code}, over the ~${sizeIdeal} ideal, within the ${sizeWarn} limit: allowed, nothing to ask`);
  }
  return [
    codeBudget > sizeWarn && {
      what: code, limit: `${sizeWarn}-line limit`, warn: `ideal ~${sizeIdeal}, source: ${sizeSource}`, sizes, split, proposal,
    },
    testBudget > testLimit && {
      what: `${label}${testNet} net lines of tests${budgetNote(testNet, testBudget)}`, limit: `${testLimit}-line test limit`,
      warn: `source: ${testSource}`, sizes, split, proposal,
    },
  ].filter(Boolean);
}

/** ADR 0015: no env escape. ADR 0083: an oversized commit is partitioned. */
function judgeOversize({ block, blockedBy }, over, say) {
  if (block) {
    const crossed = over.map((o) => `${o.what} is over the ${o.limit}`).join("; ");
    const sizes = [...new Set(over.map((o) => o.sizes))].join("; ");
    const reason = `${crossed}; ${sizes}; it blocks because ${blockedBy} — partition the commit (ADR 0083: the line budget binds each commit)`;
    return { reason, split: [...new Set(over.flatMap((o) => o.split))], proposal: over[0].proposal };
  }
  for (const o of over) say(`⚠ pr-size: ${o.what}, over the ${o.limit} (${o.warn}) — partition the commit (method_gates.commit_size: block to harden)`);
  return null;
}

/**
 * KJC-TSK-0705 (PV-B): the outbound privacy boundary at commit time.
 * Denylist data rejects with no escape (ADR 0015: false positives go in the allow list); generic PII
 * warns (privacy.generic: "block" hardens). Added lines only — deletions
 * don't publish. In the SEA binary the privacy module is stubbed and
 * throws: the gate degrades with a note instead of crashing.
 * @returns {object|null} the rejection, or null to go on
 */
function privacyGate({ diff, config }) {
  try {
    // KJC-BUG-0203: per file, so a finding can name where it lives and so
    // build output is judged as what it is. Generic heuristics are silenced
    // there (nobody typed a minified bundle); a denylist hit is not, because
    // the incident behind this scanner was personal data inside a build.
    const list = loadPrivacyList();
    const findings = splitAddedByFile(diff).flatMap(({ file, added }) => {
      const found = scanText(added, { list, source: file });
      return isGeneratedPath(file) ? found.filter((f) => f.severity === "block") : found;
    });
    const blocks = findings.filter((f) => f.severity === "block");
    const warns = findings.filter((f) => f.severity === "warn");
    for (const f of warns) console.log(`⚠ privacy: [${f.type}] ${f.source}:${f.line} → ${f.masked} — personal data? move it out before it ships`);
    const hardened = config?.privacy?.generic === "block" && warns.length > 0;
    if (blocks.length === 0 && !hardened) return null;
    for (const f of blocks) console.log(`✗ privacy: [${f.type}] ${f.source}:${f.line} → ${f.masked}`);
    const reason = `${blocks.length || warns.length} personal-data finding(s) in the staged diff — this must not reach the repo (a confirmed false positive goes in the allow list of ~/.karajan/privacy.yml)`;
    console.log(`✗ privacy gate: ${reason}`);
    return rejected("privacy", [{ severity: "high", description: reason }]);
  } catch (err) {
    return privacyGateError(err);
  }
}

/** A privacy gate that could not scan: the SEA stub's install-from-npm message is a known degradation; anything else fails CLOSED, as a silent skip would defeat the guarantee. */
function privacyGateError(err) {
  if (/standalone binary/i.test(err?.message || "")) {
    console.log("⚠ privacy gate unavailable in this build — skipping");
    return null;
  }
  const reason = `privacy gate error: ${err.message} — refusing to pass the boundary unchecked`;
  console.log(`✗ ${reason}`);
  return rejected("privacy", [{ severity: "high", description: reason }]);
}

/**
 * HU-5937: the privacy boundary over a bound range whose `own` commits (ownCommits) the reviewer is shown each with its own diff.
 * What one commit adds and a later one takes out is in no diff privacyGate reads, yet that own diff would carry it into the prompt.
 * rangeBlocks reads each commit of the range on its own, as kj pr's push does; its blocking hits stop the review before any diff is sent.
 * HU-6379: with `work` (rangeResolution) it always runs: without the base's commits a lone merge has no note of its own, and the diff
 * privacyGate reads says nothing of what a file git takes for binary holds.
 */
async function ownDiffPrivacyGate({ projectDir, binding, own, config, work }) {
  if (own.length === 0 && !work) return null;
  try {
    const blocks = await rangeBlocks(`${binding.from}..${binding.to}`, { cwd: projectDir, loadKjConfig: async () => config, only: work });
    if (blocks.length === 0) return null;
    for (const f of blocks) console.log(`✗ privacy: [${f.type}] ${f.source}:${f.line} in ${f.commit} → ${f.masked}`);
    const reason = `${blocks.length} personal-data or credential finding(s) in the range's commits, each read on its own: what a later commit takes out still ships in the history, so the review stops before any commit's own diff reaches the reviewer (a confirmed false positive goes in the allow list of ~/.karajan/privacy.yml; a credential shape's finding says how to declare it)`;
    console.log(`✗ privacy gate: ${reason}`);
    return rejected("privacy", [{ severity: "high", description: reason }]);
  } catch (err) {
    return privacyGateError(err);
  }
}

/**
 * KJC-TSK-0795 AC1: hand the gate the numbers so a delete-only diff is
 * exempt — deleting code adds no behavior to test.
 * @returns {Promise<object|null>} the rejection, or null to go on
 */
async function testsWithCodeGate({ config, projectDir, range, changedFiles, generated, read }) {
  const numstat = (await read(["--numstat"])).split("\n").map((l) => l.trim()).filter(Boolean)
    .map((l) => { const [a, r, ...f] = l.split(/\s+/); return { file: f.join(" "), added: a === "-" ? 1 : Number(a) || 0, removed: r === "-" ? 0 : Number(r) || 0 }; });
  await markCommentOnlyAdditions(numstat, { range, projectDir, read });
  const tests = checkTestsWithCode({ config, stagedFiles: changedFiles, numstat, generated });
  if (tests.mode === "delete-only") console.log(`⚠ tests-with-code: exempt — ${tests.reason}`);
  if (tests.mode === "warn") console.log(`⚠ tests-with-code: ${tests.reason}`);
  if (tests.mode === "exempt") console.log(`⚠ tests-with-code exempt: ${tests.reason}`);
  traceMethod(projectDir, { piece: "tdd", passed: tests.ok }); // KJC-TSK-1523: for kj stage
  if (tests.ok) return null;
  console.log(`✗ tests-with-code gate: ${tests.reason}`);
  return rejected("tests-with-code", [{ severity: "high", description: tests.reason }]);
}

const atFile = (v) => (v.file ? ` (${v.file})` : "");

/**
 * KJC-TSK-0734 (PL-B): la policy declarativa como gate determinista, en
 * --staged Y en --check — el pre-commit hereda los dientes sin regenerar
 * hooks. enforcement=warn avisa; deny cierra sin excepción por diff (ADR
 * 0015); class=security cierra además sin arbitraje.
 * @returns {Promise<{rejection: object|null, gate: object, seal: Function}>} `seal` records the chokepoint's decisions
 */
async function policyGate({ projectDir, diff, pol, changedFiles, std, range, check, attrBase, generated, read, work }) {
  // KJC-BUG-0208: el mismo modulo que decide el presupuesto decide el metrico
  // del invariante. Sumar aqui el numstat entero daba dos cifras para la misma
  // regla en dos lineas seguidas del mismo comando.
  // HU-5525: the policy's net_lines_added is the code budget.
  // HU-5655: the invariant judges the lines weighed by language; its reasons name both numbers.
  // HU-5749 (ADR 0083): on a range, the largest commit's, as the size gate judges each; the rest stays range-wide.
  const lines = await largestCommitLines({ projectDir, range, attrBase, generated, read, work });
  const gate = evaluatePolicyGate({
    policy: pol.policy, errors: pol.errors, files: changedFiles, netLinesAdded: lines.budget,
    diffHashValue: diffHash(diff),
    recordException: (entry) => recordPolicyException({ projectDir, entry }),
    standingExceptions: std.standing,
  });
  gate.denials = annotateBudgetViolations(gate.denials, pol.policy, lines);
  gate.warns = annotateBudgetViolations(gate.warns, pol.policy, lines);
  // ADR 0009 (KJC-BUG-0161): la exención ESTRUCTURAL del supervisor — un
  // diff de .karajan/hooks respaldado por la provenance sellada Y el render
  // canónico no es una edición: es la regeneración de kj harden --commit.
  // ADR 0060 (step 2c): judged against what the diff starts from.
  const lifted = liftSealedSupervisorViolations({ projectDir, violations: gate.denials, base: await sealBase(rawGit, range) });
  if (lifted.lifted > 0) {
    console.log(`✓ policy: ${lifted.lifted} fichero(s) de supervisor verificados contra la provenance sellada (ADR 0009) — regeneración, no edición`);
    gate.denials = lifted.violations;
    gate.ok = gate.denials.length === 0 && !gate.invalid;
  }
  for (const w of gate.warns) console.log(`⚠ policy [${w.rule_id}] ${w.reason}${atFile(w)}`);
  for (const e of gate.exempted) console.log(formatExempted(e));
  // GOV-C (KJC-TSK-0747): las decisiones de chokepoint dejan rastro
  // hash-encadenado — cada deny, cada excepción, y el allow del commit.
  const chokepoint = check ? "commit" : "review";
  const seal = (decision, extra = {}) =>
    recordGateDecision(projectDir, { decision, chokepoint, policy_hash: policyFileHash(projectDir), artifact_hash: diffHash(diff), ...extra });
  if (gate.exempted.length > 0) seal("exempt", { rule_ids: gate.exempted.map((e) => e.rule_id) });
  if (gate.ok) return { rejection: null, gate, seal };
  for (const d of gate.denials) {
    const sec = d.class === "security" ? " [security — sin escape ni arbitraje]" : "";
    console.log(`✗ policy [${d.rule_id}]${sec} ${d.reason}${atFile(d)}`);
  }
  seal("deny", { rule_ids: gate.denials.map((d) => d.rule_id) });
  const reason = gate.invalid
    ? "policy.yml inválida — una regla que miente es peor que ninguna: corrígela"
    : `${gate.denials.length} violación(es) de policy con enforcement=deny — el diff no entra`;
  console.log(`✗ policy gate: ${reason}`);
  const rejection = rejected("policy", gate.denials.map((d) => ({ severity: "high", file: d.file, description: `[${d.rule_id}] ${d.reason}` })));
  return { rejection, gate, seal };
}

/**
 * KJC-BUG-0132 (issue #1344): a PURE merge commit stages no content of
 * its own — everything it brings reached the parent branches already
 * reviewed, and there is no diff to bind a verdict to, so demanding one
 * deadlocks the merge. A merge WITH conflict resolutions stages real
 * content and still requires its verdict.
 */
async function isPureMerge({ projectDir, diff, range }) {
  if (range || diff.trim()) return false;
  return (await mergeHeadLines(projectDir)).length > 0;
}

/** HU-5981: the MERGE_HEAD lines, one per merged parent (an octopus, several), a linked worktree's too; none without one. */
async function mergeHeadLines(projectDir) {
  const pathRaw = (await runCommand("git", ["rev-parse", "--git-path", "MERGE_HEAD"])).stdout?.trim();
  const mergeHead = pathRaw && !isAbsolute(pathRaw) ? join(projectDir, pathRaw) : pathRaw;
  if (!mergeHead || !existsSync(mergeHead)) return [];
  return readFileSync(mergeHead, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
}

/**
 * HU-5981: the parents the staged commit concludes a merge with, as git resolves them; null with no merge in
 * progress, or when a MERGE_HEAD line names no commit (git commits no such merge, the staged diff is the commit).
 */
async function mergeInProgressParents(projectDir) {
  const lines = await mergeHeadLines(projectDir);
  if (lines.length === 0) return null;
  const parents = [];
  for (const line of lines) {
    const res = await runCommand("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${line}^{commit}`]);
    if (res.exitCode !== 0) return null;
    parents.push(res.stdout.trim());
  }
  return parents;
}

/** The verdict's sonar block as kj review --check reads it (KJC-TSK-0838); says nothing. */
const sonarProofOf = (verdict, { config, liveFiles, std, generated, layout }) =>
  verdictSonarProof({ verdict, config, files: liveFiles, standingExceptions: std.standing, generated, layout });

/** The verdict's rag block against the session's ledger, as kj review --check reads it (KJC-TSK-0849); says nothing. */
function ragProofOf(verdict, { config, liveFiles, std, projectDir, generated }) {
  // HU-6054: no card needed, only the harness state is read; the evidence is the verdict's own rag block, not the queries.
  const { harness, verified, notInstalled, mismatched, drift } = readRagLedger(projectDir);
  return checkRagVerdict({ config, stagedFiles: liveFiles, rag: verdict.rag, harness, verified, notInstalled, mismatched, drift, standingExceptions: std.standing, generated });
}

/**
 * KJC-TSK-0838: a reviewed diff with code enters only if the verdict's
 * sonar block proves the analysis ran and covered every staged source.
 * The headless pipeline stamps its verdict after its own sonar stage and
 * carries no block yet (step 3 of the card) — said, never assumed silent.
 */
function withSonarProof(res, ctx) {
  const req = sonarProofOf(res.verdict, ctx);
  if (!req.ok) return { ok: false, verdict: res.verdict, reason: req.reason };
  if (req.mode === "granted") console.log(formatSonarGrant(req.grant));
  return res;
}

/**
 * KJC-TSK-0849 (ADR 0010, RAG-C): the verdict's rag block is the evidence
 * that the session consulted the RAG about every staged source. The one
 * place the rule cannot be verified is a pipeline verdict: the headless
 * pipeline keeps no session ledger yet. It WARNS and the allow seals the
 * warn under the rule id, so the exception is auditable (kj policy report)
 * and gains teeth with data — never accepted in silence.
 */
function withRagProof(res, { warnIds, ...ctx }) {
  if (res.verdict.host === "kj-pipeline") {
    console.log(`⚠ rag [${RAG_RULE_ID}]: the pipeline verdict carries no session ledger — the headless pipeline does not consult the RAG yet; sealed as a warn`);
    if (!warnIds.includes(RAG_RULE_ID)) warnIds.push(RAG_RULE_ID);
    return res;
  }
  const rreq = ragProofOf(res.verdict, ctx);
  if (!rreq.ok) return { ok: false, verdict: res.verdict, reason: rreq.reason };
  if (rreq.mode === "granted" && rreq.grant) console.log(formatRagGrant(rreq.grant));
  return res;
}

/**
 * HU-5831: whether a ruling's own evidence still opens the commit, as kj review --check reads it. A lapsed Sonar or RAG
 * grant's does not: that ruling still has its evidence to refresh (HU-5835), so the table's refusal waits for it.
 */
const evidenceOpens = (ruling, ctx) => sonarProofOf(ruling, ctx).ok && ragProofOf(ruling, ctx).ok;

const gitShow = async (spec) => {
  const res = await runCommand("git", ["show", spec]);
  return res.exitCode === 0 ? res.stdout : null;
};

/** HU-3812 (#3763): the branch, when it is declared exempt and the staged change is only a version bump. */
async function releaseBumpBranch({ config, range }) {
  const prefixes = config.method_gates?.review_exempt_branches ?? [];
  if (!Array.isArray(prefixes)) throw new Error("method_gates.review_exempt_branches must be a list of branch prefixes");
  if (range || prefixes.length === 0) return null;
  const branch = (await runCommand("git", ["rev-parse", "--abbrev-ref", "HEAD"])).stdout?.trim() || "HEAD";
  if (!prefixes.some((p) => typeof p === "string" && p && branch.startsWith(p))) return null;
  const files = (await rawDiff(null, ["--name-only", "--no-renames"])).split("\n").map((f) => f.trim()).filter(Boolean);
  const bump = await checkReleaseBump(files, { readHead: (f) => gitShow(`HEAD:${f}`), readIndex: (f) => gitShow(`:${f}`) });
  return bump.bump ? branch : null;
}

const parseRoster = (text) => (text === null ? null : JSON.parse(text));

/** HU-4700 (#4661): the verified roster change, when the staged files are only the roster; else null (unparsable included). */
async function stagedRosterChange(range) {
  if (range) return null;
  const files = (await rawDiff(null, ["--name-only", "--no-renames"])).split("\n").map((f) => f.trim()).filter(Boolean);
  if (files.length !== 1 || files[0] !== SIGNERS_FILE) return null;
  try {
    const verified = verifyRosterChange({ before: parseRoster(await gitShow(`HEAD:${SIGNERS_FILE}`)), after: parseRoster(await gitShow(`:${SIGNERS_FILE}`)) });
    return verified.ok ? verified : null;
  } catch {
    return null;
  }
}

const NO_VERDICT_HINT = "kj: no approved cross-AI verdict for the staged diff — run `kj review --staged`";

/**
 * --check (the pre-commit): the staged diff enters only with an approved verdict that carries its proofs. HU-6057: one
 * given on a merge's resolution, only while that merge is in progress and judged so (`parents`, null for none). HU-6379: one
 * given on a range without what the base brings, only for that range judged so (`judged`, null for a staged diff), and with
 * Sonar's proof of the files its review asked it of (`scanned`, sonarScopeOf); one that names its base, only for `base`.
 */
async function checkPath({ projectDir, config, diff, range, liveFiles, scanned, std, gate, seal, generated, layout, parents, judged, base }) {
  if (await isPureMerge({ projectDir, diff, range })) {
    console.log("✓ pure merge commit — empty staged diff, parents already reviewed; gate passes with trail");
    process.exitCode = 0;
    return { ok: true, merge: true, reason: "pure merge commit (MERGE_HEAD, empty staged diff)" };
  }
  const branch = await releaseBumpBranch({ config, range });
  if (branch) {
    seal("allow", { exempt: "release-bump", branch }); // HU-4338: the trail first, so a pass is never said before it is kept
    console.log(`✓ release bump on ${branch} (version and changelog only) — exempt by method_gates.review_exempt_branches; gate passes with trail`);
    process.exitCode = 0;
    return { ok: true, exempt: "release-bump", branch, reason: "release bump on a declared branch" };
  }
  const roster = await stagedRosterChange(range);
  if (roster) {
    const bootstrap = roster.bootstrap === true;
    seal("allow", { exempt: "roster-change", bootstrap });
    console.log(`✓ signer roster change verified by its signatures (ADR 0018), no AI verdict needed; gate passes with trail${bootstrap ? " (first roster)" : ""}`);
    process.exitCode = 0;
    return { ok: true, exempt: "roster-change", reason: "roster change verified by the roster" };
  }
  let res = await checkVerdict(projectDir, diff);
  if (res.note) console.log(`ℹ ${res.note}`);
  if (res.ok && !mergeBindingHolds(res.verdict, parents)) res = { ok: false, verdict: res.verdict, reason: OTHER_MERGE };
  if (res.ok && !baselineBindingHolds(res.verdict, judged, base)) res = { ok: false, verdict: res.verdict, reason: otherRange(range) };
  if (res.ok) res = withSonarProof(res, { config, liveFiles: scanned.files, std, generated: scanned.generated, layout });
  const warnIds = gate.warns.map((w) => w.rule_id);
  if (res.ok) res = withRagProof(res, { config, liveFiles, std, projectDir, warnIds, generated });
  console.log(res.ok
    ? `✓ verdict ok — approved by ${res.verdict.reviewer} (diff ${res.verdict.diffHash.slice(0, 12)})`
    : `✗ ${res.reason}`);
  // HU-4338: only when no verdict was recorded at all; a rejected or unproven one says its own reason above.
  if (res.missing) console.log(NO_VERDICT_HINT);
  // GOV-C: el allow del chokepoint de COMMIT es evidencia — se sella. PL-E
  // (KJC-TSK-0767): con las reglas que AVISARON, para que "nace avisando y
  // gana dientes" se decida con datos (kj policy report), no a ciegas.
  if (res.ok) seal("allow", warnIds.length > 0 ? { warn_rule_ids: warnIds } : {});
  process.exitCode = res.ok ? 0 : 1;
  return res;
}

const DEFAULT_REVIEW_TASK = "Review the following diff for correctness, security and maintainability.";
/** HU-5937: the card's handed-over threads still open on its PR; a GitHub read that fails is said, and the review shows none (kj pr --cycle hands them over again). */
const threadsShown = (projectDir, cardId) => handedThreads({ projectDir, cardId }).catch((err) => {
  console.log(`⚠ could not read the PR's review threads, the review shows none: ${err.message}`);
  return [];
});
/** Appends a gate's finding for the reviewer to the task (the default task when there is none). */
const withNote = (task, note) => (note ? `${task || DEFAULT_REVIEW_TASK}\n\n${note}` : task);
const listed = (items) => `${items.slice(0, 5).join(", ")}${items.length > 5 ? "…" : ""}`;

/**
 * KJC-TSK-0676: deterministic pre-gate — sonar findings on the changed
 * files come back BEFORE any AI opinion. Blocking severities reject
 * without spending reviewer tokens; the rest travel with the task so
 * the cross-AI reviewer weighs them. Unavailable sonar degrades loudly.
 * KJC-TSK-0838: what sonar saw travels INSIDE the verdict (`record`), bound to the
 * diff hash — a reviewed diff and a reviewed AND analysed diff must be
 * distinguishable by --check and by the method report.
 */
async function sonarPregate({ config, logger, read, liveFiles, enabled, generated, layout }) {
  if (!enabled) return { record: { ran: false, reason: "--no-sonar: the pre-gate was skipped by flag" } };
  // KJC-TSK-0795 AC3: only issues on lines this diff ADDS may veto.
  const touchedLines = addedLinesByFile(await read(["--unified=0"]));
  // KJC-TSK-1871: say the scan starts, so kj stage lights the lane's Sonar while it analyses;
  // never when the config turns Sonar off (no scan starts).
  if (config?.review_gate?.sonar !== false) traceMethod(config?.projectDir || process.cwd(), { piece: "sonar", running: true });
  const pre = await runSonarPregate({ config, stagedFiles: liveFiles, touchedLines, logger, generated, layout });
  if (!pre.available) {
    // KJC-BUG-0156 (issue #1543): a scan that FAILED must not read like one
    // more config warning — it hid a dead quality gate for 8 straight PRs.
    // Still fail-open (a laptop without Docker still commits), but SAID.
    const chosen = /disabled in config/.test(pre.reason || "");
    console.log(chosen
      ? `⚠ sonar pre-gate skipped: ${pre.reason}`
      : `✗ sonar pre-gate UNAVAILABLE — the quality gate did NOT run on this diff: ${pre.reason}`);
    // KJC-TSK-1871: a scan that could not run closes its running line, so the stage never shows it running for good.
    traceMethod(config?.projectDir || process.cwd(), { piece: "sonar", skipped: true });
    return { record: { ran: false, reason: pre.reason } };
  }
  const record = {
    ran: true, projectKey: pre.projectKey, covered: pre.covered ?? [], uncovered: pre.uncovered ?? [],
    blocking: pre.blocking.length, advisory: pre.advisory.length,
  };
  printSonarPregate(pre, record);
  traceMethod(config?.projectDir || process.cwd(), { piece: "sonar", passed: pre.blocking.length === 0 }); // KJC-TSK-1523
  if (pre.blocking.length > 0) {
    console.log("✗ REJECTED by sonar (deterministic) — fix the blocking findings; the cross-AI reviewer was not invoked.");
    return { record, rejection: rejected("sonar", pre.blocking.map((i) => ({ severity: i.severity, file: undefined, description: formatSonarFinding(i) }))) };
  }
  const findings = pre.advisory.map((f) => `- ${formatSonarFinding(f)}`).join("\n");
  const note = pre.advisory.length > 0 ? `Deterministic Sonar findings on these files (fold them into your review):\n${findings}` : null;
  return { record, note };
}

function printSonarPregate(pre, record) {
  if (record.uncovered.length > 0) {
    console.log(`⚠ sonar coverage: ${record.uncovered.length} staged source(s) were NOT in the analysis (${listed(record.uncovered)}) — the scan did not see them`);
  }
  const found = [...pre.blocking, ...pre.advisory];
  if (found.length > 0) {
    console.log(`Sonar on the changed lines — ${pre.blocking.length} blocking, ${pre.advisory.length} advisory (project total: ${pre.totalProject}):`);
    for (const f of found) console.log(`  - ${formatSonarFinding(f)}`);
  }
  if ((pre.preexisting || []).length > 0) {
    console.log(`⚠ sonar trend: ${pre.preexisting.length} preexisting issue(s) on untouched lines of these files — not this PR's veto, but the debt is real`);
  }
}

/**
 * KJC-TSK-0838: fail-CLOSED for code. Sonar disabled, down, skipped by
 * flag, or blind to a staged source — the diff does not reach the reviewer.
 * Docs-only diffs pass; a live human grant on the rule is the only escape.
 * The verdict says on what grounds the requirement was met (proof, docs-only,
 * human grant): `record.mode`, read back by the method report.
 */
function sonarRequirementGate({ config, liveFiles, std, record, generated, layout }) {
  const req = checkSonarRequirement({ config, stagedFiles: liveFiles, sonar: record, standingExceptions: std.standing, generated, layout });
  if (!req.ok) {
    console.log(`✗ ${req.reason}`);
    return rejected("sonar", [{ severity: "high", file: undefined, description: req.reason }]);
  }
  if (req.mode === "granted") console.log(formatSonarGrant(req.grant));
  record.mode = req.mode;
  return null;
}

/**
 * KJC-TSK-0849 (ADR 0010, RAG-C): the session's RAG ledger must show the
 * RAG answered about every staged source (file or sibling), and the TWINS
 * it returned that the diff does not touch travel to the reviewer by name —
 * the 16-sep bugs were exactly the twin nobody touched.
 */
async function ragGate({ config, projectDir, range, liveFiles, std, generated, cardId }) {
  // HU-6054: the branch's card is the lane's active one and keeps what was asked since: its earlier rounds count, never another card's.
  if (cardId) { startCardQueriesOrWarn(projectDir, cardId, CONSOLE_SAY); keepCardQueriesOrWarn(projectDir, cardId, CONSOLE_SAY, config); }
  const ledger = readRagLedger(projectDir, { cardId, config });
  const newFiles = (await rawDiff(range, ["--name-only", "--diff-filter=A"])).split("\n").map((f) => f.trim()).filter(Boolean);
  const req = checkRagRequirement({ config, stagedFiles: liveFiles, newFiles, ledger, standingExceptions: std.standing, generated });
  if (!req.ok) {
    console.log(`✗ ${req.reason}`);
    return { rejection: rejected("rag-first", [{ severity: "high", file: undefined, description: req.reason }]) };
  }
  if (req.mode === "granted") console.log(formatRagGrant(req.grant));
  if (req.mode === "no-harness") console.log("⚠ rag: no Sentinel harness in this tree — no session ledger to check (kj harden installs it)");
  const record = ragBlock(req, ledger);
  if (record.excluded.length > 0) console.log(`ℹ rag: excluded from the index by rag.exclude: ${listed(record.excluded)}`);
  const twins = record.twinsUntouched;
  if (twins.length === 0) return { record };
  console.log(`ℹ rag twins: this session's queries also returned ${twins.length} file(s) the diff does not touch — ${listed(twins)}`);
  const note = "The session's RAG queries also returned these files, which the diff does NOT touch — the same concept may live there, so check the change is complete, not only correct:\n"
    + twins.map((t) => `- ${t}`).join("\n");
  return { record, note };
}

/**
 * BOOT-D (KJC-TSK-0863): green is not proof for what a person SEES. kj does
 * not drive the browser (the host has it); it demands the walkthrough and
 * records it in the verdict, bound to the diff like sonar and rag. It WARNS:
 * the last proof, never the only one, and a gate that fires often teaches
 * people to skip gates.
 */
function uiEvidence({ changedFiles, flags, std }) {
  const walked = Array.isArray(flags.walked) ? flags.walked : [];
  const uiReq = checkUiEvidence({
    stagedFiles: changedFiles,
    evidence: walked.length > 0 ? { walked, tool: flags.walkedWith ?? null } : null,
    standingExceptions: std.standing,
  });
  if (uiReq.warn) console.log(`⚠ ${uiReq.reason}`);
  return uiBlock(uiReq);
}

/**
 * MUT-A (KJC-TSK-0716): mutation pre-gate — opt-in (method_gates.mutation),
 * SOLO en --staged (jamás en pre-commit: cuesta minutos; y jamás en --range:
 * el scope es el ÍNDICE y anotaría trabajo ajeno — catch de codex). block
 * cierra ANTES de gastar reviewer; warn viaja como advisory en su task.
 */
async function mutationGate({ config, projectDir, flags }) {
  const mut = flags.staged && !flags.range ? await runMutationPregate({ config, projectDir }) : { enabled: false, ok: true };
  if (!mut.enabled) return {};
  if (mut.available === false) {
    console.log(`⚠ mutation pre-gate no disponible: ${mut.reason} — degradado avisando (method_gates.mutation)`);
    return {};
  }
  if (mut.survived.length === 0) return {};
  console.log(`Mutantes supervivientes en el diff — score ${mut.score ?? "n/a"}%:`);
  for (const m of mut.survived) console.log(`  ✗ ${formatSurvivor(m)}`);
  if (!mut.ok) {
    console.log("✗ mutation gate: la suite verde no PRUEBA el cambio — mata los supervivientes antes del review (method_gates.mutation: block).");
    return { rejection: rejected("mutation", mut.survived.map((m) => ({ severity: "high", file: m.file, description: formatSurvivor(m) }))) };
  }
  const survivors = mut.survived.map((m) => `- ${formatSurvivor(m)}`).join("\n");
  return { note: `Surviving mutants on the changed lines (weak asserts — fold into your review):\n${survivors}` };
}

/**
 * KJC-TSK-0722: a dependency published under the cooldown is said, and weighed by the reviewer.
 * KJC-TSK-1056: method_gates.dep_cooldown: block stops it here, before any reviewer token.
 */
async function cooldownStep({ diff, config, std }) {
  const cooldownHours = config?.supply_chain?.cooldown_hours ?? DEFAULT_COOLDOWN_HOURS;
  const cooldownResult = await cooldownAdvisories(diff, { thresholdHours: cooldownHours });
  const cooldown = formatCooldown(cooldownResult, cooldownHours);
  for (const line of cooldown.lines) console.log(line);
  const stop = cooldownGate({ result: cooldownResult, mode: config?.method_gates?.dep_cooldown, standingExceptions: std.standing });
  if (stop.grant) console.log(`⚠ dep_cooldown lifted by a HUMAN grant [method.dep_cooldown] until ${stop.grant.expiresAt}`);
  if (stop.block) {
    console.log(`✗ ${stop.reason}`);
    return { rejection: rejected("dep-cooldown", cooldownResult.young.map((p) => ({ severity: "high", description: `${p.name}@${p.version} published ${p.hours} h ago` }))) };
  }
  return { note: cooldown.note || null };
}

const WRITE_HINT_CODES = new Set(["EROFS", "EACCES"]);

/** HU-4338: the one-line real cause when --check could not finish (a write the shell refused, say). */
export function describeCheckFailure(err) {
  const message = err instanceof Error ? err.message : String(err);
  // A system error names its code, call and path in the message already; any other error gets its code.
  const detail = err?.code && !message.includes(err.code) ? `${err.code}: ${message}` : message;
  const hint = WRITE_HINT_CODES.has(err?.code)
    ? " (a sandboxed shell? commit from your own terminal or turn the sandbox off for this command)"
    : "";
  return `kj: review --check could not finish: ${detail}${hint}`;
}

// HU-5708: what the notebook reader says reaches the person even when no logger was handed in.
const CONSOLE_SAY = { info: (message) => console.log(`ℹ ${message}`), warn: (message) => console.log(`⚠ ${message}`) };

/** HU-5708: the findings outside the signed contract go to the card's notebook; what became of them is said, the verdict stands either way. */
function proposeToNotebook({ projectDir, card, record }) {
  const said = proposeOutsideFindings({ projectDir, card, issues: record.issues });
  if (said) console.log(said);
}

/** HU-5826: what saveVerdictAt stamps on every save: a ruling given back is stamped anew, as a later event. */
const STAMPED_FIELDS = new Set(["kj", "diffHash", "timestamp", "eventId", "seq"]);
/** HU-5826: the gates' evidence, by the names a review record gives it (one-shot-review.js). */
const EVIDENCE_FIELDS = ["sonar", "rag", "ui"];

/** HU-5826: the gates' evidence as a review record carries it: a field only where its gate produced one. */
const gateEvidence = ({ sonar, rag, ui }) => ({ ...(sonar ? { sonar } : {}), ...(rag ? { rag } : {}), ...(ui ? { ui } : {}) });

/** Sorts every object's keys, so the same evidence stringifies the same whatever order it was written in. */
const sortedKeys = (_key, value) => (value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).toSorted().map((key) => [key, value[key]]))
  : value);
/** HU-5826: a record's gate evidence as stable text, a block it lacks as null. */
const evidenceOf = (record) => JSON.stringify(EVIDENCE_FIELDS.map((field) => record[field] ?? null), sortedKeys);

/**
 * HU-5826: every gate passed on a diff Solomon approved, so the ruling stands and no reviewer is called. It carries the
 * evidence those gates just produced in place of its own (a lapsed grant's would keep `kj review --check` closed), and
 * it is saved when a gate's rejection replaced it in the store (holding it) or that evidence changed; otherwise nothing is.
 */
async function settledBySolomon({ projectDir, stored, ruling, evidence }) {
  const kept = Object.entries(ruling).filter(([field]) => !STAMPED_FIELDS.has(field) && !EVIDENCE_FIELDS.includes(field));
  const record = stored.eventId === ruling.eventId && evidenceOf(ruling) === evidenceOf(evidence)
    ? ruling
    : await saveVerdictAt(projectDir, ruling.diffHash, { ...Object.fromEntries(kept), ...evidence });
  console.log(`✓ settled by Solomon (${record.reviewer.slice("solomon:".length)}) for this exact diff (${record.diffHash.slice(0, 12)}): no new review; the ruling stands`);
  process.exitCode = 0;
  return record;
}

/** --check exits 1 when a gate refuses the diff (each one says why) and 2 when it could not finish (the cause on stderr). */
export async function reviewGateCommand(args) {
  assertCycleOnStaged("kj review", args.flags);
  if (!args.flags?.check) {
    const projectDir = args.config?.projectDir || process.cwd();
    const run = async () => {
      const record = await runReviewGate(args);
      if (args.flags?.staged) await syncBranchCard({ config: args.config, logger: args.logger, projectDir });
      return record;
    };
    if (!args.flags?.cycle) return run();
    // HU-5923 (ADR 0090): in the card's cycle the verdict launches the next step.
    const card = await branchCard({ config: args.config, projectDir });
    if (!card.huId) throw new Error(`kj review --cycle: the branch has no card kj can follow (${card.reason ?? "none found"})`);
    return cycleReview({ config: args.config, deps: args.deps, cardId: card.huId, run });
  }
  try {
    return await runReviewGate(args);
  } catch (err) {
    const reason = describeCheckFailure(err);
    console.error(reason);
    process.exitCode = 2;
    return { ok: false, reason };
  }
}

async function runReviewGate({ config, logger = null, flags: given = {} }) {
  const projectDir = config?.projectDir || process.cwd();
  if (given.installGate) return installGateAction(projectDir);
  if (given.prune) return pruneAction(projectDir, given);
  // HU-5937: the range read once (pinnedRange): the diff, every gate and the commits its verdict is bound to are that one reading.
  const { range: pinned, binding } = await pinnedRange(rawGit, given.range);
  const flags = { ...given, range: pinned };
  const { base, named } = await targetBase({ config, projectDir, flags, binding });

  const diff = await rawDiff(flags.range);

  // HU-6430: named before any gate can reject and the reviewer is launched, the files that wait for the person's seal too.
  const leftOut = flags.staged && !flags.range && !flags.check ? unstagedTrackedNote(await unstagedTracked(projectDir)) : null;
  if (leftOut) console.log(leftOut);

  const card = await enforceCardFirst({ config, projectDir, flags, diff });
  if (!card.ok) return { verdict: "rejected", reviewer: "card-first", issues: [{ severity: "high", description: card.reason }] };

  // HU-6057: a merge of the base in progress is judged by its resolution (null: the whole diff). HU-6379: so is a range that merges the base, of which `work` are its own commits.
  const scope = await resolutionScope({ projectDir, flags, binding, base });
  const work = scope?.work ?? null;
  // The binding of a range judged without the base's part names the tree it was judged from (baselineBindingHolds), also when it is one merge, bound
  // to its parents too: with the same parents and diff, a machine with other local attributes or merge drivers gets another tree, one that shows what
  // was not reviewed. The verdict stays under the hash of the whole `diff`, the one kj pr, publish-pr and verify-pr read again from the commits.
  // It names its base too, and so does the binding of any range judged for another base than the project's (targetBase).
  const judgedRange = work || named ? { ...binding, base, ...(work && { baseline: scope.tree }) } : binding;
  // HU-5826: a Solomon approval of this exact diff, kept or held by a gate's rejection: every gate still runs, the reviewer does not.
  // HU-6057: one given on another merge's resolution, or on one when none is judged, is no ruling here. HU-6379: nor is one of a committed range
  // judged without the base's part, or for another base, which --check refuses for a staged diff.
  const stored = flags.staged && !flags.range && !flags.check ? await loadVerdict(projectDir, diffHash(diff)) : null;
  const storedRuling = heldSolomonRuling(stored);
  const ruling = mergeBindingHolds(storedRuling, scope?.parents ?? null) && baselineBindingHolds(storedRuling, judgedRange, base) ? storedRuling : null;

  // HU-5831 (ADR 0087): the card's table says whether a review is legal (rejected_3: kj solomon; settled_by_solomon: git
  // commit); a branch without a card keeps HU-5492's gate, 3 rejections since its last approval or ruling call Solomon.
  // A settled diff (Solomon's ruling in the store) is refused below, where kj review --check would read that ruling.
  const refusal = flags.staged && !flags.range && !flags.check ? await reviewRefusal({ config, projectDir, card, logger }) : null;
  if (refusal && !(refusal.settled && storedRuling)) return refuseReview(refusal);

  // KJC-TSK-1086: the Steward's block at commit too, not only where Edit starts work.
  const steward = stewardBlocking({ projectDir, config });
  traceMethod(projectDir, { piece: "steward", passed: !steward }); // KJC-TSK-1523: for kj stage
  if (steward) {
    console.log(`✗ ${steward.reason}`);
    process.exitCode = 1;
    return { verdict: "rejected", reviewer: "steward", issues: [{ severity: "high", description: steward.reason }] };
  }

  // KJC-TSK-0687 (MG-B): the verifiable half of TDD — sources without a
  // single test change warn (block via method_gates.tests_with_code).
  const scopeRange = scope?.range ?? flags.range;
  const changedFiles = (await rawDiff(scopeRange, ["--name-only"])).split("\n").map((f) => f.trim()).filter(Boolean);
  if (scope && !flags.check) console.log(`ℹ ${work ? "the range merges the base: what the base brings unchanged is not reviewed again" : "merge of the base in progress: only what the merge adds by hand is reviewed"} (${changedFiles.length} file(s))`);
  // KJC-BUG-0229: un fichero BORRADO no es una fuente que el scan pueda indexar
  // ni sobre la que el RAG pueda responder, asi que exigirlo era pedir lo
  // imposible: una PR que retiraba 45 ficheros se paro dos veces y acumulo tres
  // excepciones por la misma causa mecanica. Los requisitos de Sonar y de RAG
  // se evaluan sobre lo que sigue VIVO tras el cambio (A, C, M, R y T, HU-4046); policy, LOC
  // y tests-with-code siguen viendo el diff entero, porque ahi un borrado si
  // cuenta. El borrado danino lo cubre la review cruzada, que lee todo el diff.
  const { baseRef, attrBase, read, generated, liveFiles } = await diffContext({ projectDir, range: flags.range, changedFiles, scopeRange, base });
  const rendered = await read();
  const pol = loadPolicy({ projectDir });
  // HU-5937: the commits of a bound range the reviewer is shown each with its own diff (ownDiffNote); --check shows a reviewer none.
  // HU-6379: with `work` it reads them too, for the files its review asked Sonar's proof of (sonarScopeOf).
  const own = flags.check && !work ? [] : await ownCommits(binding, scope);
  // HU-6379: with `work`, rangeResolution already says there is something to show or nothing done by hand, also when the whole diff is empty.
  if (!flags.check && !work) await assertOwnDiffToReview({ diff, own, binding });
  // KJC-TSK-1257: the pre-gates in their order; the first rejection ends the review.
  const preRejection = await prSizeGate({ projectDir, config, range: flags.range, attrBase, generated, read, work, ci: !flags.range })
    ?? privacyGate({ diff: rendered, config })
    ?? await ownDiffPrivacyGate({ projectDir, binding, own, config, work })
    ?? await testsWithCodeGate({ config, projectDir, range: scopeRange, changedFiles, generated, read });
  if (preRejection) return preRejection;

  // GOV-B (KJC-TSK-0746): las permanentes concedidas (kj policy grant)
  // eximen su regla mientras viven; el descarte de líneas corruptas se dice.
  const std = loadStandingExceptions(projectDir);
  if (std.discarded > 0) console.log(`⚠ policy: ${std.discarded} línea(s) corruptas descartadas en policy-exceptions.jsonl — revísalo`);
  const { rejection: policyRejection, gate, seal } = await policyGate({ projectDir, diff, pol, changedFiles, std, range: flags.range, check: flags.check, attrBase, generated, read, work });
  if (policyRejection) return policyRejection;
  // HU-4746: the Sonar layout of the BASE branch, read once (never the staged or working copy).
  const layout = await readBaseSonarLayout({ cwd: projectDir, base: baseRef });
  const scanned = await sonarScopeOf({ projectDir, range: flags.range, attrBase, own, binding, liveFiles, generated });
  if (flags.check) return checkPath({ projectDir, config, diff, range: flags.range, liveFiles, scanned, std, gate, seal, generated, layout, parents: scope?.parents ?? null, judged: judgedRange, base });
  // HU-5831: the ruling's evidence still opens the commit, so there is nothing to refresh: refused naming the commit. Else
  // the gates below rerun and settledBySolomon gives the ruling back with their evidence, a lapsed grant's replaced (HU-5835).
  // HU-6057: a ruling of another merge opens nothing, so the diff is reviewed.
  if (refusal && ruling && evidenceOpens(ruling, { config, projectDir, liveFiles, std, generated, layout })) return refuseReview(refusal);
  // HU-6364: no reviewer is asked about a staged diff, or a merge's resolution, that needs more prompts than a review has; a ruling asks none.
  const promptRejection = flags.staged && !flags.range && !ruling ? await promptSizeGate({ projectDir, config, attrBase, generated, read, changedFiles }) : null;
  if (promptRejection) return promptRejection;

  // KJC-TSK-1257: the review path's gates in their order; each may reject, and what they found
  // that does not reject travels to the reviewer inside the task. KJC-BUG-0423 (#2665): --check
  // does not run these, so their rejection is recorded for the diff, replacing an earlier APPROVED.
  // HU-5826: one that replaces a Solomon ruling holds it, so the ruling comes back once the gate passes.
  const recorded = (rejection) => saveVerdict(projectDir, diff, storedRuling ? { ...rejection, heldRuling: storedRuling } : rejection).then(() => rejection);
  if (scope && (scope.clean ?? changedFiles.length === 0)) return approveWithoutHand({ projectDir, diff, parents: scope.parents, range: judgedRange });
  const sonar = await sonarPregate({ config, logger, read, liveFiles: scanned.files, enabled: flags.sonar !== false, generated: scanned.generated, layout });
  if (sonar.rejection) return recorded(sonar.rejection);
  const sonarRejection = sonarRequirementGate({ config, liveFiles: scanned.files, std, record: sonar.record, generated: scanned.generated, layout });
  if (sonarRejection) return recorded(sonarRejection);
  const rag = await ragGate({ config, projectDir, range: scopeRange, liveFiles, std, generated, cardId: card.huId });
  if (rag.rejection) return recorded(rag.rejection);
  const uiRecord = uiEvidence({ changedFiles, flags, std });
  const mutation = await mutationGate({ config, projectDir, flags });
  if (mutation.rejection) return recorded(mutation.rejection);
  // HU-4870: the diff's own test files run before the reviewer; a red one rejects without the model.
  const diffTests = await diffTestsGate({ projectDir, liveFiles });
  if (diffTests.rejection) {
    for (const issue of diffTests.rejection.issues) console.log(`✗ diff-tests: ${headline(issue)}`);
    process.exitCode = 1;
    return recorded(diffTests.rejection);
  }
  // KJC-TSK-1052 (TEAM-F): another branch in progress touching the same files is said, never blocks.
  if (flags.staged && !flags.range) {
    for (const line of formatOverlaps(await branchOverlaps({ projectDir, stagedFiles: changedFiles, base: baseBranchFrom({ config, projectDir }) }))) console.log(line);
  }
  const cooldown = await cooldownStep({ diff: rendered, config, std });
  if (cooldown.rejection) return recorded(cooldown.rejection);
  if (ruling) return settledBySolomon({ projectDir, stored, ruling, evidence: gateEvidence({ sonar: sonar.record, rag: rag.record, ui: uiRecord }) });
  const summarized = generatedForPrompt(changedFiles, { cwd: projectDir, base: baseRef });
  const ownNote = await ownDiffNote({ projectDir, own, binding, scope, attrBase, generated: summarized, config, netEmpty: !(work ? rendered : diff).trim() });
  if (ownNote.rejection) return ownNote.rejection;
  const task = [sonar.note, rag.note, mutation.note, diffTests.note, cooldown.note, ownNote.note].reduce(withNote, flags.task);

  const reviewConfig = await reviewerModelFromCard({ config, projectDir, card });
  const contract = reviewContractNote({ projectDir, card, logger: logger ?? CONSOLE_SAY });
  // HU-6057: the verdict of a merge's resolution is born bound to that merge, so it counts for that merge alone.
  const merge = scope?.parents ? mergeBinding(scope.parents) : null;
  const threads = flags.staged && !flags.range && card.huId ? await threadsShown(projectDir, card.huId) : []; // HU-5937: shown in every review while unsettled
  const shownThreads = threads.map((thread) => thread.id);
  const coders = coderRuns(projectDir, card.huId); // HU-6104: what kj code ran the card's coder on; a record kj cannot read stops the review
  // HU-6296: the project's rules from the base branch, for a range too: a commit of the branch never loosens the next one's.
  const projectRules = await projectReviewRules({ projectDir, config, base: baseRef, range: flags.range ? scopeRange : null, say: console.log });
  const record = await runOneShotReview({ projectRules, diff, rendered, task: withNote(withNote(task, contract), threads.length ? threadsToSolve(threads) : null), config: reviewConfig, logger, projectDir, sonar: sonar.record, rag: rag.record, ui: uiRecord, generated: summarized, contract: contract !== null, merge, range: judgedRange, shownThreads, ownDiffShown: own.length > 0 || work !== null, history: ownNote.history ?? null, coders, cardFirst: card.contractCommit ? KJ_CONTRACT : null });
  printVerdict(record, record.verdict === "approved" ? await reviewCorrectionRounds(projectDir, record) : 0);
  if (contract) proposeToNotebook({ projectDir, card, record });
  process.exitCode = record.verdict === "approved" ? 0 : 1;
  return record;
}
