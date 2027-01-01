// HU-5329: kj test --card: the tester (by default Solomon's agent, never the coder) writes the card's failing tests, kj records only those.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { createAgent } from "../agents/index.js";
import { assertAgentsAvailable } from "../agents/availability.js";
import { resolveCardContext } from "../prompts/card-context.js";
import { takeCard } from "../hu/take-card.js";
import { assertStep, gateBase } from "../hu/step-gate.js";
import { commitsAheadOf, countingRef, onlyTestsAlreadyMet } from "../hu/card-flow.js";
import { syncStep } from "../hu/board-sync.js";
import { ragQueryText, resolveRagContext } from "../prompts/session-context.js";
import { buildTesterPrompt } from "../prompts/tester.js";
import { resolveRole, resolveTester } from "../config/role-resolver.js";
import { repeatedAi } from "../config/same-ai.js";
import { coderRuns } from "../hu/coder-runs.js";
import { MAX_CHAIN_LINKS, orderedChain, withRoleModel } from "../brain/role-fallback-chain.js";
import { takesOver } from "../review/reviewer-backups.js";
import { countsAsCode } from "../review/third-party-size.js";
import { isContract } from "../environment/contract-commit.js";
import { callLimits } from "../agents/call-limits.js";
import { judgedError, withOwnError } from "../review/reviewer-fallback.js";
import { AccountsExhaustedError } from "../accounts/exhausted.js";
import { createCliProgressReporter } from "../utils/cli-progress.js";
import { headCommit, treeChanges as allTreeChanges, treeIsClean } from "../usage/tree-lines.js";
import { unsealedNotice, withoutPendingSeal } from "../harden/pending-seal.js";
import { pinnedCommands } from "../harden/pinned-commands.js";
import { chooseRunner, classifyRound, lastLines, packageRunner, readsEachTest, testHome } from "../test/red-check.js";
import { changedFrom, putBackRefused, renameOldRefused, stateOf } from "../test/refused-run.js";
import { noTestProject, testProject } from "../test/trx-report.js";
import { unrunNote } from "../test/unrun-files.js";
import { contractDrift, followContractRenames, insideProject, readContract, testFiles, workingTreeFiles } from "../test/contract.js";
import { answeredBy, confirmCorrection, correctedFiles } from "../test/green-correction.js";
import { isRename, lostLines } from "../test/same-behaviour.js";
import { isConventionalTest, testDirsAbove } from "../test/test-paths.js";
import { followMergedContract } from "../test/merged-contract.js";
import { splitSupport } from "../test/support-files.js";
import { driftSection, followCopy, writeContractCopy } from "../test/contract-copy.js";
import { requestedFiles } from "../hu/card-cycle-test-requests.js";
import { notebookContractSection } from "../test/notebook-contract.js";
import { gapSection, narrowGap, readGap } from "./export-gap.js";
import { rejectedReview } from "../review/retry-findings.js";
import { mirrorVendor } from "./vendor-mirror.js";
import { packageManagerGuard } from "./package-manager-guard.js";
import { cycleTest, disputeIn, rulingNote } from "../hu/card-cycle-steps.js";
import { cannotFixIn, cannotFixProblem } from "../hu/cannot-fix.js";
import { headOf } from "../hu/card-cycle.js";
import { redTestsNote } from "../hu/card-cycle-red-tests.js";
import { sideFindings } from "../review/retry-brief.js";
import { requestNote } from "../hu/card-cycle-test-requests.js";
import { knownTaskType, taskTypeOf } from "../hu/card-task-type.js";
import { assertLaneHooks } from "../hu/lane-hooks.js";
import { forgetCardsClosedOnBoard, keepCardQueriesOrWarn, startCardQueriesOrWarn } from "../review/rag-card-ledger.js";

const runTestFiles = ({ command, args, cwd, env }) => { // argv, no shell: a file name is never interpolated
  const r = spawnSync(command, args, { cwd, env: { ...process.env, ...env }, timeout: 5 * 60 * 1000, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const spawnError = r.error ? `\n${r.error.message}` : "";
  return { exitCode: r.status, errorCode: r.error?.code, output: `${r.stdout ?? ""}${r.stderr ?? ""}${spawnError}` };
};
const DEFAULT_DEPS = { resolveCardContext, assertAgentsAvailable, createAgent, resolveRagContext, pinnedCommands, runTestFiles, takeCard, taskTypeOf };
// HU-6213: the tree's changes that can be the tester's: the seal-only files kj harden wrote and nobody committed left out.
// The fingerprint keeps them (allTreeChanges), so a run that touches one of them is still seen.
const treeChanges = (dir, base) => withoutPendingSeal(dir, allTreeChanges(dir, base));
// HU-6267: the tester may touch a conventional test or anything under a test directory, by the shared classifier.
const isTestFile = (path) => isConventionalTest(path) || testDirsAbove(path).length > 0;

/** HU-5923 (ADR 0090): with --cycle the step writes its hop and launches the next one by its outcome. */
export async function testAuthorCommand(args) {
  assertLaneHooks(args.config?.projectDir || process.cwd()); // HU-6214: no tests are written in a lane its hooks do not guard
  return args.flags?.cycle ? cycleTest({ ...args, deps: { runTests: roundRunner(args), ...args.deps }, run: () => runTestAuthor(args) }) : runTestAuthor(args);
}
async function runTestAuthor({ config, logger, flags = {}, deps = {} }) {
  const d = { ...DEFAULT_DEPS, ...deps };
  const projectDir = config?.projectDir || process.cwd();
  renameOldRefused(projectDir, logger); // HU-6264
  const card = await d.resolveCardContext({ projectDir, ref: flags.card || null });
  if (!/^[\w-]+$/.test(card?.huId ?? "")) return refuse(logger, `not a card id kj can name a file after: ${card?.huId}`);
  // HU-6014: only an add-tests card may record tests that already pass. Its type as kj next reads it (taskTypeOf): a board
  // card's comes in its context, an external ref's from the plan that holds it. HU-6078: a type kj does not know is said, read as none.
  const taskType = card.external ? await d.taskTypeOf(projectDir, card.huId, { logger }) : knownTaskType(card.huId, card.task_type, logger);
  d.allowGreen = taskType === "add-tests";
  const drop = [...new Set([flags.drop ?? []].flat())]; // HU-5916: one path, or the several of a repeated --drop; HU-5986: each path counts once
  if (drop.length && !flags.retry) return refuse(logger, "--drop only works with --retry: it drops a contract file that moves to another card");
  const retire = [...new Set([flags.retire ?? []].flat())]; // HU-6029: the tests the card retires, which the tester may delete
  const invalid = unretirable(projectDir, retire, card.huId);
  if (invalid.length) return refuse(logger, `--retire names files that are not tests of the base commit, or lie outside the project: ${invalid.join(", ")}`);
  if (flags.cycle && flags.retry) retire.push(...requestedRetirements(projectDir, card.huId, retire, logger)); // a coder's request the tester decides may end in a deletion
  // HU-6251: a retry refuses a branch of another card, or the base, before it moves the card's contract (the same refusal assertStep gives).
  if (flags.retry) {
    const branchGate = await assertStep({ projectDir, cardId: card.huId, step: "test_retry", base: flags.base, config, branchOnly: true });
    if (!branchGate.legal) return refuse(logger, branchGate.reason);
  }
  // HU-5985: a retry follows a pure rename of the contract's tests before the card's state is read; a dropped path is leaving it.
  if (flags.retry) followContractRenames(projectDir, card.huId, { leaving: drop, logger });
  if (flags.retry) followCopy({ projectDir, cardId: card.huId, merged: await followMergedContract(projectDir, card.huId, { base: flags.base, config, leaving: drop, logger }) }); // HU-6108; HU-6158: the copy keeps the merged content
  // HU-5830 (ADR 0087): only a step legal from the card's state runs; a refusal names the next one.
  const gate = await assertStep({ projectDir, cardId: card.huId, step: flags.retry ? "test_retry" : "test", base: flags.base, config });
  if (!gate.legal) return refuse(logger, gate.reason);
  if (gate.warning) logger.warn(`${card.huId}: ${gate.warning}; going on, the step does not depend on the PR`);
  const unsealed = unsealedNotice(projectDir); // HU-6213: said once; the files kj wrote are not the card's
  if (unsealed) logger.info(unsealed);
  if (!flags.retry && !treeIsClean(projectDir) && treeChanges(projectDir, "HEAD").length) return refuse(logger, "kj test needs a clean tree: commit or set aside your changes first"); // HU-5466: a retry works on the coder's dirty tree
  if (!card.acceptanceTests?.length) return refuse(logger, "the card has no acceptance criteria: write them first");
  const threads = flags.cycle && flags.retry ? await testerThreads(projectDir, card.huId, config) : null; // HU-5937: the PR's threads handed to the tester
  if (threads?.refusal) return refuse(logger, threads.refusal);
  const note = flags.cycle ? [rulingNote(projectDir, card.huId), requestNote(projectDir, card.huId), redTestsNote(projectDir, card.huId), threads?.note].filter(Boolean).join("\n\n") || null : null; // HU-5923: Solomon's ruling on a test dispute is the tester's findings
  const prior = flags.retry ? await retryInput({ projectDir, cardId: card.huId, taskFile: flags.taskFile, drop, note }) : null;
  if (prior?.error) return refuse(logger, prior.error);
  const first = flags.retry ? { text: null } : readFirstNote(flags.taskFile); // HU-6006: on a first run --task-file is the orchestrating agent's note for the tester
  if (first.error) return refuse(logger, first.error);
  const tester = resolveTester(config);
  if (tester.refused) return refuse(logger, `${tester.refused}: set roles.tester.provider (and model) to an agent other than the coder`);
  const { coders, error: unread } = codersOf(config, projectDir, card.huId);
  if (unread) return refuse(logger, unread);
  await d.assertAgentsAvailable([tester.provider]);
  // KJC-TSK-1880 (ADR 0073): the card is in progress before the tester works it.
  await d.takeCard({ config: { ...config, projectDir }, card, logger });
  startCardQueriesOrWarn(projectDir, card.huId, logger); // HU-6054: what is asked from here on is kept for the card
  await forgetCardsClosedOnBoard(projectDir, logger); // HU-6054
  const notebook = notebookContractSection({ projectDir, card, logger }); // HU-5705: read once, before the tester can touch the tree
  let [recorded, found] = [null, null]; // the tester runs outside the sandbox (kj test *): from here on only a contract kj writes survives
  try {
    const base = headCommit(projectDir); // clean tree, or a retry's fingerprint: every change from here on is the tester's, even one it commits
    const guard = packageManagerGuard(projectDir); // HU-5983: taken before the tester runs, checked before the red check
    found = { base, ...stateOf(projectDir, base) }; // HU-6122: the tree just before the tester runs, put back when the run records nothing
    const [run, changed] = await watching(projectDir, base, () => guard.watch(() => runTesterWithBackups({ config, flags, card: { ...card, task_type: taskType }, tester, coders, logger, deps: d, findings: prior?.findings, orchestratorNote: retireNote(first.text, retire), notebook, packages: guard.section, projectDir, base })))
      .finally(() => keepCardQueriesOrWarn(projectDir, card.huId, logger, config)); // HU-6054: whatever the run's result
    const { result, violation } = run;
    const ranBy = result?.provider ?? tester.provider; // no result: the tester threw, and the violation tells its error
    const who = { ranBy, ranModel: result?.ranModel }; // HU-5923: the card's hop names who ran, a backup with its own model, also when kj refuses its work
    if (violation) return refuse(logger, `The tester failed: ${violation}`, who);
    if (!result.ok) return refuse(logger, result.error || `the tester failed (exit ${result.exitCode})`, who);
    const dispute = flags.cycle ? disputeIn(result.output) : null; // HU-5937: read as the coder's; a dispute changes no file, and records nothing
    if (dispute?.against === "reviewer") return changed.length ? refuse(logger, `the tester's dispute of ${dispute.finding} came with file changes, and a dispute changes no file: ${changed.join(", ")}`, who) : { ok: true, dispute, ...who };
    const cannotFix = flags.cycle ? cannotFixIn(result.output) : null; // HU-6393: a thread it cannot fix changes no file either, and records no test
    const problem = cannotFix && cannotFixProblem(cannotFix, { side: "tester", handed: new Set(threads?.handed), changed }); // the threads this run's brief held (none without --retry), never those of an older hand-over
    if (cannotFix) return problem ? refuse(logger, problem, who) : { ok: true, cannotFix, ...who };
    const repeated = repeatedAi(ranBy, result.ranModel === undefined ? tester.model : result.ranModel, coders); // HU-6163: by its CLI and the model family it ran
    const sameAi = repeated ? { same_ai: `${ranBy} is also the ${repeated}` } : {}; // HU-5945: allowed (a declared backup, or a single-agent panel), never silent
    if (sameAi.same_ai && !result.backupOf) logger.warn(`${config?.panel?.single_agent === true ? "Single-agent panel: the" : "The"} tester ${sameAi.same_ai}; the contract is marked as the same AI.`); // a backup's is said as it is picked
    const asked = { note: correctionNote(prior, threads), card, tester: answeredBy(result, { provider: ranBy, model: result.ranModel === undefined ? tester.model : result.ranModel }), found }; // HU-6423: the tester's AI told as the confirmer's is, by the model its agent reports
    const ran = prior ? await retryRun({ projectDir, base, changed, contract: prior.contract, drifted: prior.drifted, drop, retire, logger, deps: d, cardBase: { branch: flags.base, config }, asked }) : await firstRun({ projectDir, base, retire, logger, deps: { ...d, greenFromStart: !d.allowGreen && noOwnCommits({ projectDir, branch: flags.base, config }) } });
    if (ran.error) return refuse(logger, ran.error, who);
    const head = headOf(projectDir); // HU-6279: the commit the round is written over; the card's commits after it are the coder's
    const writer = result.substituteModel && !result.backupOf ? { ...tester, model: result.substituteModel } : tester; // HU-6329: the declared tester, on the model that ran
    recorded = record({ projectDir, logger, backupOf: result.backupOf, manifest: { card: card.huId, tester: writer, ranBy, files: ran.files, red: ran.red, ...(head && { head }), ...(ran.unbuilt && { unbuilt: true }), ...(ran.passesNow && { passesNow: ran.passesNow }), ...(ran.correction && { correction: ran.correction }), ...(ran.greenFromStart && { greenFromStart: true }), ...(ran.retired?.length && { retired: ran.retired }), at: new Date().toISOString(), ...sameAi } });
    if (recorded.greenFromStart) logger.info(`The code there already meets the criteria of ${card.huId}: every test the tester wrote passes on it, so kj keeps them.`);
    if (prior) narrowGap({ projectDir, contract: recorded, logger }); // HU-5953
    await syncStep({ config, projectDir, logger, cardId: card.huId, base: flags.base }); // HU-5834: the card follows its table
    return { ...recorded, ...who };
  } finally {
    if (!recorded && !prior) fs.rmSync(contractFile(projectDir, card.huId), { force: true }); // a failed retry keeps the contract it started from
    if (!recorded && found) putBackRefused({ projectDir, found, cardId: card.huId, logger }); // HU-6122: a refusal or a throw, whatever its reason
  }
}
// HU-6029: a retired path is a test file (or a fixture under a test folder) the base commit has, inside the project; a folder is no file
const unretirable = (projectDir, paths, cardId) => {
  if (!paths.length) return [];
  const tests = new Set(testFiles([...new Set([...workingTreeFiles(projectDir), ...paths.filter(insideProject)])], readContract(projectDir, cardId))); // the shared classifier reads the tree's evidence
  return paths.filter((p) => !insideProject(p) || !tests.has(p) || gitObjectType(projectDir, p) !== "blob");
};
const gitObjectType = (projectDir, p) => spawnSync("git", ["cat-file", "-t", `HEAD:./${p}`], { cwd: projectDir, encoding: "utf8" }).stdout?.trim();
function requestedRetirements(projectDir, cardId, retire, logger) { // HU-6029: the paths of the coder's pending request pass --retire's checks too; one that fails them is left out, and said
  const requested = requestedFiles(projectDir, cardId).filter((p) => !retire.includes(p));
  const invalid = unretirable(projectDir, requested, cardId);
  if (invalid.length) logger.warn(`The coder's request names files the tester may not delete, as they are not tests of the base commit or lie outside the project: ${invalid.join(", ")}`);
  return requested.filter((p) => !invalid.includes(p));
}
const THREAD_DISPUTE = 'If you disagree with one of them, change no file and answer only with {"dispute":{"against":"reviewer","finding":"<thread id>","position":"<why the thread is wrong>"}}.';
async function testerThreads(projectDir, cardId, config) { // HU-5937: the review threads kj pr --cycle handed to the tester, as data, and how to dispute one; a failed read is the refusal
  const { section, handed, refusal } = await sideFindings({ projectDir, cardId, side: "tester", config });
  if (refusal) return { refusal };
  return section ? { note: `${section}\n${THREAD_DISPUTE}`, handed } : null;
}
const retireNote = (text, retire) => [text, retire.length ? `The card retires these test files: you may delete ${retire.join(", ")}, and no other test.` : null].filter(Boolean).join("\n\n") || null;
// HU-6423: what asks for a correction: the --task-file's text the tester was given, else the review threads handed to it; null when neither says anything
const correctionNote = (prior, threads) => (prior?.taskText ?? threads?.note ?? "").trim() || null;
function readFirstNote(taskFile) { // HU-6006: no file, no note; an unreadable one is refused naming the path as given
  if (!taskFile) return { text: null };
  try { return { text: fs.readFileSync(taskFile, "utf8") }; } catch (err) { return { error: `cannot read --task-file ${taskFile}: ${err.code ?? err.message}` }; }
}
async function retryInput({ projectDir, cardId, taskFile, drop = [], note = null }) { // HU-5466: the contract as kj recorded it, with the last rejected review's findings on its files or the --task-file text; HU-5916: --drop paths leave the contract
  const contract = readContract(projectDir, cardId);
  if (!contract && !taskFile) return { error: `no tester contract for ${cardId}: run kj test --card ${cardId} first` };
  if (!contract) { // HU-6262: a committed card's next delivery starts from the task file
    const taskText = fs.readFileSync(taskFile, "utf8");
    return { contract: { card: cardId, files: [] }, drifted: [], findings: taskText, taskText };
  }
  const recorded = contract.files.map((f) => f.path);
  const unknown = drop.filter((p) => !recorded.includes(p));
  if (unknown.length) return { error: `--drop names files that are not in the tester's contract: ${unknown.join(", ")}` };
  const outside = drop.filter((p) => !insideProject(p)); // kj deletes the dropped files from its red-check copy too: never a path out of it
  if (outside.length) return { error: `--drop names paths outside the project: ${outside.join(", ")}` };
  const whole = drop.length > 0 && recorded.every((p) => drop.includes(p)); // HU-5986: dropping every file swaps the contract for the tests the tester writes instead
  const staying = contract.files.filter((f) => !drop.includes(f.path));
  const refused = refusedDrift(contract, contractDrift(projectDir, { ...contract, files: staying }));
  if (refused) return { error: refused };
  const drifted = contractDrift(projectDir, { ...contract, files: staying, retired: [] }); // HU-6158: changed tests are a finding of their own, shown first
  const changedText = drifted.length ? driftSection(projectDir, cardId, staying.filter((f) => drifted.includes(f.path))) : null;
  const replace = whole ? " Then write the new test files that replace them." : "";
  const instruction = drop.length ? `These files leave the contract of this card: delete ${drop.join(", ")}.${replace}` : null;
  const gap = gapSection(readGap(projectDir, cardId)); // HU-5953: exports no test names are findings of their own
  const withExtra = (text) => [changedText, text, gap, instruction].filter(Boolean).join("\n\n");
  const taskText = taskFile ? fs.readFileSync(taskFile, "utf8") : null; // HU-6423: its only read: who confirms a correction gets the text the tester got
  if (taskFile || note) return { contract, drifted, findings: withExtra(taskText ?? note), taskText }; // HU-5923: an explicit --task-file wins over Solomon's ruling
  const review = await rejectedReview({ projectDir, files: [...recorded, ...(contract.retired ?? [])] }).catch((err) => ({ count: 0, error: err.message }));
  if (review.count) return { contract, drifted, findings: withExtra(review.section) };
  if (changedText || gap || (instruction && !whole)) return { contract, drifted, findings: withExtra(null) }; // the drop alone says enough only when some files stay
  if (whole) return { error: "--drop names every file of the tester's contract and nothing says what to write instead: pass a --task-file with what the new tests must cover" };
  return { error: review.error ?? "the last rejected review has no findings on the tester's files: nothing to send back (or pass --task-file)" };
}
// HU-6158: a retired test back on disk, or a contract path outside the project, still refuses the retry
function refusedDrift(contract, drift) {
  const retired = new Set((contract.retired ?? []).map(String));
  const back = drift.filter((p) => retired.has(p));
  const outside = drift.filter((p) => !retired.has(p) && !insideProject(p));
  if (back.length) return `tests the card retired are back on disk: ${back.join(", ")}. Delete them, then run kj test --card ${contract.card} --retry`;
  return outside.length ? `the tester's contract names paths outside the project: ${outside.join(", ")}` : null;
}
async function retryRun({ projectDir, base, changed: byTester, contract, drifted = [], drop = [], retire = [], logger, deps, cardBase = {}, asked = {} }) { // only test files change; the red check runs in place while the tree holds only the tester's files (HU-6024), else in a throwaway copy of the commit the tester started from, never in the coder's tree; HU-6158: a drifted test's, see askRed
  const left = drop.filter((p) => fs.existsSync(join(projectDir, p)));
  if (left.length) return { error: `the tester did not delete the dropped files, nothing recorded: ${left.join(", ")}` };
  const changed = [...new Set([...byTester, ...drifted])]; // HU-6158: a drifted test counts as changed, also when the tester leaves it as it is
  const retired = [...new Set([...(contract.retired ?? []), ...retire])].filter((p) => !fs.existsSync(join(projectDir, p))).toSorted(); // HU-6029: the declared tests the tester deleted, with the ones already recorded
  const paths = [...new Set(contract.files.map((f) => f.path)).union(new Set(changed))].filter((p) => !drop.includes(p) && !retired.includes(p)).toSorted();
  const touched = touchedError({ projectDir, paths, contract });
  if (touched) return { error: touched };
  if (!paths.length) return { error: "the tester left no test file for the contract: nothing to record" }; // HU-5986: a whole --drop needs its replacement
  const worked = changed.length > 0 || drop.length > 0; // a validated drop is work: its files are gone, already checked, also when they were before the tester ran
  const testers = new Set([...paths, ...drop, ...retired]); // HU-6024: the contract's files, the ones the tester changed and the validated drops
  const inPlace = treeChanges(projectDir, base).every((c) => testers.has(c.path)); // the original is the commit plus them: the red is checked in place; any other change, a test helper or fixture too, is not in the commit and sends it to the copy
  const met = !deps.allowGreen && alreadyMet({ projectDir, contract, round: [...testers], ...cardBase }); // HU-6237: a green-from-start card whose whole diff is tests is judged as its first round
  const held = met ? contract.files.map((f) => f.path).filter((p) => !changed.includes(p)) : []; // its tests the round left as recorded pass by design
  const { failing, onlyValues, served } = retrySelection({ projectDir, base, paths, changed, drifted, leaving: [...drop, ...retire], held });
  if (!worked) return { error: "the tester changed no test, nothing recorded" };
  if (!splitSupport(projectDir, paths).tests.length) return { error: `no test ran: every file of the tester's contract is a support file (never given to a runner), nothing recorded: ${paths.join(", ")}` }; // HU-6249: the first round's rule
  const redOf = (only, more = {}) => askRed({ projectDir, base, paths, failing: only, drifted, cardBase, drop: [...drop, ...retired], logger, deps: redDeps(deps, { met, onlyValues, served }), inHeadCopy: !inPlace, ...more });
  const ran = await redOfTheRest({ ran: await redOf(failing), projectDir, paths, failing, ask: (rest) => redOf(rest, { drifted: [], setAside: true, deps: { ...deps, allowGreen: true, strictGreen: false, greenFromStart: false } }) });
  if (onlyValues && !met && ran.red === "green") logger.info("Recorded without a red: the tests only change values.");
  const confirmed = ran.green ? await greenCorrection({ projectDir, base, byTester, contract, drifted, drop, paths, cardBase, asked, logger, deps, redOf }) : null;
  if (confirmed) return confirmed.error ? confirmed : { ...confirmed, retired };
  return ran.green ? { error: `${ran.error} (${failing.join(", ")})${lostNote(projectDir, base, failing)}` } : { ...ran, retired, ...(met && ran.red === "green" && { greenFromStart: true }) }; // a retry names the files it asked red of
}
// HU-6423: a green retry that corrects the card's own contract tests over its committed code, every test of the contract passing on that
// commit: another AI confirms it ({ correction }) or kj refuses it ({ error }). Null: no such correction, refused as any green round.
// passesNow: nothing is left for a coder, the next step is the review.
async function greenCorrection({ projectDir, base, byTester, contract, drifted, drop, paths, cardBase, asked, logger, deps, redOf }) {
  if (!asked.note || drifted.length) return null;
  const { start } = cardStart({ projectDir, base, ...cardBase });
  if (!start || !codeCommitted({ projectDir, start, base, contract })) return null;
  const corrected = correctedFiles({ byTester, drop, contract, newInBranch: (p) => committed(projectDir, start, p) === null });
  if (!corrected?.every((p) => paths.includes(p))) return null; // a retired file is gone: it corrects nothing and replaces none
  const ran = await redOf(splitSupport(projectDir, paths).tests, { deps: { ...deps, allowGreen: true, strictGreen: false, everyTest: true, greenFromStart: false } });
  if (ran.error || ran.noneRan || ran.red !== "green") return null;
  const before = (p) => asked.found.files.get(p)?.data?.toString("utf8") ?? committed(projectDir, base, p); // as the round found it, else as the commit has it
  const { correction, error } = await confirmCorrection({ projectDir, base, card: asked.card, note: asked.note, tester: asked.tester, config: cardBase.config, corrected, drop, paths, before, logger, deps });
  return error ? { error } : { files: ran.files, red: "unverified", passesNow: true, correction };
}
function codeCommitted({ projectDir, start, base, contract }) { // HU-6423: the card's commits change its implementation: a test, a doc, a JSON or generated file, or one of kj's own contract is none
  const r = spawnSync("git", ["diff", "--name-only", "--relative", "-z", start, base], { cwd: projectDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const changed = r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
  const tests = new Set(testFiles(changed, contract));
  return changed.some((p) => countsAsCode(p) && !tests.has(p) && !isContract(p));
}
// HU-6250: the runner ran none of the files the round asked red of: as in a first round, the red is the files that ran, so the
// contract's other tests are asked (a green allowed, never refused); the round is red only when they still fail, else it stays as it was.
// An error that is no runner's refusal (the run changed files, or kj could not make the copy) refuses the retry, as in passesNow.
async function redOfTheRest({ ran, projectDir, paths, failing, ask }) {
  const rest = ran.noneRan ? splitSupport(projectDir, paths.filter((p) => !failing.includes(p))).tests : [];
  if (!rest.length) return ran;
  const again = await ask(rest);
  return again.red === "verified" || (again.error && typeof again.green !== "boolean") ? again : ran;
}
// HU-6127: a change that only renames values may record green, if every test of its files ran; an add-tests card's green stays as it is.
// HU-6237: a green-from-start card whose whole diff is tests keeps its green as its first round does, by the same strict proof.
// HU-6249: when its round is support files alone, the tests they serve are judged file by file, as an add-tests card's, by that strict proof: one that fails is a red.
function redDeps(deps, { met, onlyValues, served }) {
  if (met && served) return { ...deps, allowGreen: true, strictGreen: true };
  if (met) return { ...deps, greenFromStart: true };
  return onlyValues && !deps.allowGreen ? { ...deps, allowGreen: true, strictGreen: true } : deps;
}
// HU-6158: a drifted test that stays is asked red in a copy of the commit where the card's branch left its base, the code without the card's:
// with that code committed, the commit the tester started from holds it and a right test would be refused for passing. That run asks the
// other failing files too, which must fail without the card's code as well, and they are still asked as today: the contract is recorded
// only when both runs are red. When where the branch left its base is the commit the tester started from, one run, as before.
async function askRed({ projectDir, base, failing, drifted, cardBase, ...run }) {
  const { start = base, error } = failing.some((p) => drifted.includes(p)) ? cardStart({ projectDir, base, ...cardBase }) : {};
  if (error) return { error };
  const ask = (more) => redAndUnchanged({ ...run, projectDir, base, failing, ...more });
  if (start === base) return ask();
  const fromStart = await ask({ inHeadCopy: true, copyOf: start });
  if (refuses(fromStart)) return fromStart;
  const others = failing.filter((p) => !drifted.includes(p));
  const asToday = others.length ? await ask({ failing: others, deps: { ...run.deps, partOfRound: true } }) : null;
  if (asToday && refuses(asToday)) return asToday;
  const merged = oneSelection(run.logger, [fromStart, asToday].filter(Boolean));
  if (merged.error || (asToday && !asToday.noneRan && asToday.red !== "green")) return merged; // HU-6262: other tests of the round fail on the present code, or kj could not tell: the coder's work, passesNow is not asked
  const now = await passesNow({ ask, base, deps: run.deps, drifted: failing.filter((p) => drifted.includes(p)) });
  return now.error ? now : { ...merged, ...now };
}
// HU-6250: the two runs ask red of one selection: one that ran none of its files refuses nothing and is set aside, as a runner is in mergedRuns, and
// the selection ran none only when neither run ran a file (its first refusal, else its first verdict): only then are the contract's other tests asked.
const refuses = (ran) => Boolean(ran.error) && !ran.noneRan;
function oneSelection(logger, runs) {
  const ran = runs.filter((r) => !r.noneRan);
  if (!ran.length) return runs.find((r) => r.error) ?? runs[0];
  const red = mergedRed(ran.map((r) => r.red));
  return { ...ran.at(-1), red: red === "green" && ran.length < runs.length ? unverified(logger, NEVER_GREEN).status : red };
}
// HU-6262: the drifted tests asked once more on the present code, a copy of the commit the tester started from (a committed card's), never the tree, a green allowed.
// They pass: true; the runner could not judge the run (no runner, no report, a failure that is no assertion): "unjudged". Either way nothing for a coder.
// A runner's refusal says green by data (HU-6041); an error without it (the run changed files, or kj could not make the copy) is refused, as askRed's other runs are.
// HU-6250: a run that ran none of them (not collected on the present code) only says they are unjudged there, its refusal too: the red stands.
async function passesNow({ ask, base, deps, drifted }) {
  const now = await ask({ failing: drifted, inHeadCopy: true, copyOf: base, deps: { ...deps, allowGreen: true, strictGreen: false, greenFromStart: false, partOfRound: true } });
  if (now.noneRan) return { passesNow: "unjudged" };
  if (now.error && typeof now.green !== "boolean") return { error: now.error };
  return now.red === "verified" ? {} : { passesNow: now.red === "green" || "unjudged" };
}
// HU-6158: the merge base of the ref kj counts the card's commits from (countingRef) and the commit the tester started from
function cardStart({ projectDir, base, branch, config }) {
  const { ref, name } = gateBase({ projectDir, base: branch, config });
  const from = ref ? countingRef(projectDir, ref) : null;
  const found = from ? spawnSync("git", ["merge-base", from, base], { cwd: projectDir, encoding: "utf8" }) : null;
  return found?.status === 0 ? { start: found.stdout.trim() } : { error: `cannot tell where the card's branch left ${name}, so kj cannot check the changed tests against the code without the card's` };
}
function noOwnCommits({ projectDir, branch, config }) { // HU-6235: the card's branch has no commit of its own since its base, counted as the card's state counts them; uncountable: as today
  const { ref } = gateBase({ projectDir, base: branch, config });
  try { return Boolean(ref) && commitsAheadOf(projectDir, ref) === 0; } catch { return false; }
}
function alreadyMet({ projectDir, contract, round, branch, config }) { // HU-6237: the tests-only diff kj pr reads, from the base the card's state counts from (the step gate refused one that is not here)
  const { ref } = gateBase({ projectDir, base: branch, config });
  return Boolean(ref) && onlyTestsAlreadyMet(projectDir, contract, ref, round);
}
function committed(projectDir, base, p) { // the file as the commit has it, null when the commit lacks it
  const r = spawnSync("git", ["show", `${base}:./${p}`], { cwd: projectDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}
function renamedOnly(projectDir, base, p) { // HU-6127: a file the commit lacks is never a rename
  const old = committed(projectDir, base, p);
  return old !== null && isRename(old, fs.readFileSync(join(projectDir, p), "utf8"), p);
}
function lostIn(projectDir, base, p) { // HU-6127: the committed lines of p whose code has no counterpart left in the new file
  const old = committed(projectDir, base, p);
  return old === null ? [] : lostLines(old, fs.readFileSync(join(projectDir, p), "utf8"));
}
function lostNote(projectDir, base, files) {
  const lost = files.flatMap((p) => lostIn(projectDir, base, p));
  return lost.length ? `; the change lost these lines: ${lost.join(" | ")}` : "";
}
function mustFail({ projectDir, base, paths, changed, drifted = [], leaving = [], held = [] }) { // HU-6041: a test the commit already has passes by design, so a retry asks red of the files the commit lacks, else of the ones the tester changed, else (a --drop alone) of all; HU-6127: leaving, the tests a --drop or a --retire takes out; HU-6237: held, the ones a green from the start proved, pass by design too
  const missing = paths.filter((p) => !held.includes(p) && spawnSync("git", ["cat-file", "-e", `${base}:./${p}`], { cwd: projectDir }).status !== 0); // ./: git reads the path from projectDir, which may sit inside the repository, not from its root
  if (missing.length) return { failing: paths.filter((p) => missing.includes(p) || drifted.includes(p)) }; // HU-6158: each drifted test that stays is asked red too, the commit's copy of it says nothing
  const touched = paths.filter((p) => changed.includes(p));
  const real = touched.filter((p) => drifted.includes(p) || !renamedOnly(projectDir, base, p)); // HU-6127: red is asked of what is not a rename; HU-6158: base already holds a drifted test's change, the wrong base to call it one
  if (touched.length && !real.length && !leaving.length) return { failing: touched, onlyValues: true }; // a retry that takes a test out is never only values
  if (real.length) return { failing: real };
  return touched.length ? { failing: touched } : { failing: paths, untouched: true }; // untouched: the commit has every path and the round changed none
}
// HU-6249: a support file is never run, so a retry picks its red among the runnable tests first: the unchanged ones beside a new helper pass by design.
// Only a round that touched none of them asks red of every one, the tests its support files serve. A drifted support file stays in the selection, so
// askRed still asks red where HU-6158 does; and the round only changes values when every file it touched does, its support files too.
function retrySelection({ projectDir, paths, drifted = [], ...round }) {
  const { tests, support } = splitSupport(projectDir, paths);
  const own = mustFail({ ...round, projectDir, drifted, paths: tests });
  const all = mustFail({ ...round, projectDir, drifted, paths });
  if (!own.untouched) return { failing: [...own.failing, ...support.filter((p) => drifted.includes(p))], onlyValues: Boolean(own.onlyValues && all.onlyValues) };
  return all.failing.some((p) => tests.includes(p)) ? all : { ...all, failing: [...all.failing, ...tests], served: true }; // a round that changed nothing (a --drop alone) asks all of them already
}
function touchedError({ projectDir, paths, contract }) { // HU-5986: a contract file deleted without --drop is named apart, with the way to let it go
  const inContract = new Set(contract.files.map((f) => f.path));
  const gone = paths.filter((p) => inContract.has(p) && isTestFile(p) && !fs.existsSync(join(projectDir, p)));
  const refused = paths.filter((p) => !gone.includes(p) && (!isTestFile(p) || !fs.existsSync(join(projectDir, p))));
  const errors = [
    refused.length && `the tester touched non-test files or deleted tests, nothing recorded: ${refused.join(", ")}; a test the card retires is passed with --retire`,
    gone.length && `the tester deleted contract files, nothing recorded: ${gone.join(", ")}; pass them with --drop when they must leave the contract`,
  ].filter(Boolean);
  return errors.length ? errors.join(". ") : null;
}
async function firstRun({ projectDir, base, retire = [], logger, deps }) { // the tree was clean: every change since base is the tester's
  const changes = treeChanges(projectDir, base);
  const notTests = changes.filter((c) => !isTestFile(c.path)).map((c) => c.path);
  if (notTests.length) return { error: `the tester touched non-test files, nothing recorded: ${notTests.join(", ")}` };
  const deleted = changes.filter((c) => c.status === "D").map((c) => c.path);
  const undeclared = deleted.filter((p) => !retire.includes(p)); // HU-6029: a deletion nobody declared with --retire
  if (undeclared.length) return { error: `the tester deleted test files nobody retired, nothing recorded: ${undeclared.join(", ")}; pass them with --retire when the card retires them` };
  const written = changes.filter((c) => c.status !== "D").map((c) => c.path);
  if (!written.length) return { error: "the tester wrote no test, nothing recorded" };
  if (!splitSupport(projectDir, written).tests.length) return { error: `no test ran: every file the tester wrote is a support file (never given to a runner), nothing recorded: ${written.join(", ")}` }; // HU-6249
  const ran = await redAndUnchanged({ projectDir, base, paths: written, logger, deps });
  if (ran.error) return ran;
  return { ...ran, retired: deleted.toSorted(), ...(deps.greenFromStart && ran.red === "green" && { greenFromStart: true }) }; // HU-6235: only that path records green on a card that is not add-tests
}
async function redAndUnchanged({ projectDir, base, paths, failing = paths, drop = [], logger, deps, inHeadCopy = false, copyOf = base, setAside = false }) { // HU-5332: the red verdict is about the tests as the tester left them: a run that changes any path of the tree, or of the copy it ran in, records nothing; HU-6158: copyOf, the commit the copy is made of; HU-6250: setAside, a run whose refusal the caller sets aside (a retry's second run)
  const files = paths.map((path) => ({ path, sha256: sha256Of(join(projectDir, path)) })); // each file as it is on disk now, never an old hash
  const [red, changed] = await watching(projectDir, base, () => (inHeadCopy ? redInHeadCopy({ projectDir, base: copyOf, paths, failing, drop, logger, deps }) : checkRed({ projectDir, paths: failing, logger, deps })));
  const all = [...new Set([...(red.copyChanged ?? []), ...changed])].toSorted();
  if (red.error && !(all.length && (red.noneRan || setAside))) return red; // HU-6250: a refusal kj sets aside (no file ran, or a retry's second run) never hides the files its run changed; any other keeps its message
  return all.length ? { error: `the tests changed files while running: ${all.join(", ")}` } : { red: red.status, files, ...(red.noneRan && { noneRan: true }), ...(red.unbuilt && { unbuilt: true }) }; // HU-6134: unverified as the tests do not build
}
async function redInHeadCopy({ projectDir, base, paths, failing, drop, logger, deps }) { // HU-5466: in a throwaway worktree of the commit the tester started from (never one it made; HU-6158: or of where the card's branch left its base), with only its files copied over, always removed
  const [wt, git] = [fs.mkdtempSync(join(os.tmpdir(), "kj-red-head-")), (args) => spawnSync("git", args, { cwd: projectDir, encoding: "utf8" })];
  try {
    const added = git(["worktree", "add", "--detach", wt, base]);
    if (added.status !== 0) return { error: `could not make the temporary copy of ${base}: ${added.stderr}` };
    for (const p of drop) fs.rmSync(join(wt, p), { force: true }); // HU-5916: the copy matches the tree, so a dropped file the commit has is gone from it too
    for (const p of paths) { fs.mkdirSync(dirname(join(wt, p)), { recursive: true }); fs.copyFileSync(join(projectDir, p), join(wt, p)); }
    const why = linkModules({ projectDir, wt, homes: Object.keys(byTestHome(projectDir, paths)) });
    if (why) return unverified(logger, why);
    const vendor = paths.some((p) => p.endsWith(".php")) ? mirrorVendor({ projectDir, wt, dumpAutoload: deps.dumpAutoload }) : null; // HU-5614: Composer's vendor/, its autoloader resolving the copy's classes; only a retry with PHP tests needs it
    if (vendor) return unverified(logger, vendor);
    const [red, copyChanged] = await watching(wt, base, () => checkRed({ projectDir, cwd: wt, paths: failing, logger, deps })); // the copy as the run finds it: a copied test or a source file the run changes is refused
    return { ...red, copyChanged };
  } finally { git(["worktree", "remove", "--force", wt]); fs.rmSync(wt, { recursive: true, force: true }); git(["worktree", "prune"]); }
}

// HU-6163: who wrote the card's code, each "the coder": every agent and model kj code ran it on (on the model it ran, retired since or not: codex on #6178), else the declared coder; a record kj cannot read is the refusal
function codersOf(config, projectDir, cardId) {
  try {
    const ran = coderRuns(projectDir, cardId).map(({ provider, model }) => ({ provider, model, as: "coder", ran: true }));
    if (ran.length) return { coders: ran };
    const { provider, model } = resolveRole(config, "coder");
    return { coders: [{ provider, model, as: "coder" }] };
  } catch (err) { return { error: err.message }; }
}
function* usableBackups(link, coders, logger) { // HU-5672: roles.tester.fallback's links in order; HU-5945 (ADR 0090): the coder's agent too, said and marked as the same AI (HU-6163: its CLI, or its model family through another); at most MAX_CHAIN_LINKS in the whole command
  const { ordered, overflow } = orderedChain(link, (provider, model) => repeatedAi(provider, model, coders)); // the independent backups first
  for (const { link: backup, bias } of ordered) {
    if (bias) logger.warn(`The tester's backup ${backup.provider} is ${bias === "coder" ? "the coder's agent" : `also the ${bias}`}: it writes the tests, and the contract is marked as the same AI.`);
    yield backup;
  }
  if (overflow) logger.warn(`The tester's backups after the first ${MAX_CHAIN_LINKS} are ignored: a longer chain is a config smell, not a plan.`);
}
const outOfAccounts = (err) => { if (err instanceof AccountsExhaustedError) return { ok: false, error: err.message, accountsExhausted: true }; throw err; }; // HU-5672: every registered account of the agent out of its limit, no rescue key: its quota, told by its type; any other throw propagates
async function runTesterWithBackups({ tester, coders, config, logger, deps, projectDir, base, ...rest }) { // HU-5672: out of quota on a tree it left as it found it, the next configured backup runs in the same command; none left, or a tree it changed, and its error (with its reset time) stands
  const chain = config?.roles?.tester?.fallback;
  const backups = usableBackups(chain, coders, logger);
  let [current, backupOf] = [tester, null];
  for (;;) {
    const found = chain ? stateOf(projectDir, base) : null; // the tree as this attempt finds it: only a backup needs it
    const ran = await runTester({ ...rest, config, logger, deps, tester: current }).catch(outOfAccounts);
    const ranModel = ran.substituteModel ?? (backupOf ? current.model ?? ran.model ?? null : undefined); // HU-6329: the one that took over a refused one; HU-5923: else a backup's own model, null when kj does not know it; undefined is the declared tester's
    const result = { ...ran, provider: ran.provider ?? current.provider, ranModel, backupOf }; // who actually ran, as the agent reports it
    const backup = !result.ok && (result.accountsExhausted || takesOver(result)) ? backups.next().value : null;
    if (!backup) return result.timedOut ? { ...result, error: `${current.provider} did not answer: ${result.error}` } : result;
    const gone = result.timedOut ? "did not answer" : "hit its quota";
    const changed = changedFrom(projectDir, base, found); // a backup never works on, nor records, what a failed attempt left
    if (changed.length) return { ...result, error: `${result.error}\n${current.provider} ${gone} after changing the tree, so its backup ${backup.provider} did not run: ${changed.join(", ")}` };
    logger.warn(`The tester's agent ${current.provider} ${gone}${result.timedOut ? "" : " or rate limit"} (${judgedError(result).split("\n")[0].slice(0, 200)}): switching to its backup ${backup.provider}.`);
    await deps.assertAgentsAvailable([backup.provider]);
    backupOf ??= current.provider;
    current = { provider: backup.provider, model: backup.model ?? null, source: tester.source };
  }
}
async function runTester({ config, flags, card, tester, logger, deps, findings, orchestratorNote, notebook, packages }) { // one attempt; the backups are runTesterWithBackups', never the coder's agent
  const brief = buildTesterPrompt({ card, findings, orchestratorNote, notebook, rag: (await deps.resolveRagContext({ task: ragQueryText({ task: card.title, card }), config, logger }))?.section ?? null });
  const prompt = [brief, packages].filter(Boolean).join("\n\n");
  const agent = deps.createAgent(tester.provider, withRoleModel(config, "tester", tester.provider, tester.model), logger);
  const progress = createCliProgressReporter({ role: "tester", quiet: Boolean(flags.brief) });
  const result = await agent.runTask({ prompt, onOutput: progress.onOutput, role: "tester", ...callLimits(config, { author: true }) }).catch((err) => { progress.finish("failed"); throw err; });
  progress.finish(result.ok ? "done" : "failed");
  return withOwnError(result, prompt); // HU-6307: its quota is judged on its own error
}

const changedSince = (before, dir, base) => { const after = fingerprint(dir, base); return [...new Set(before.keys()).union(after)].filter((path) => before.get(path) !== after.get(path)).toSorted(); };
const watching = async (dir, base, run) => { const before = fingerprint(dir, base); return [await run(), changedSince(before, dir, base)]; }; // what run returns, and the paths of dir it changed
const fingerprint = (dir, base) => new Map(allTreeChanges(dir, base).map((c) => [c.path, c.status !== "D" && fs.statSync(join(dir, c.path)).isFile() ? sha256Of(join(dir, c.path)) : c.status])); // no file, no hash: a path gone ("D") or a directory, like a link in a node_modules mirror of the copy that no ignore rule covers
const modulesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).flatMap((name) => (name.startsWith("@") ? modulesIn(join(dir, name)) : [join(dir, name)])).filter((entry) => fs.existsSync(entry)); // node_modules' entries, those in its @scope dirs too; a dangling link is none
const isWorkspacePackage = (rel) => !rel.split(sep).some((s) => s === ".." || s === "node_modules"); // HU-5481: a workspace package's real path is in the project, outside node_modules
const manifestOf = (dir) => readReport(join(dir, "package.json")) ?? {}; // like a report, a missing or unreadable package.json reads as none: it names and declares nothing
const declaredBy = (pkg) => new Set(["dependencies", "optionalDependencies", "peerDependencies"].flatMap((field) => Object.keys(pkg[field] ?? {}))); // the packages a dependency may import
const isWorkspaceEntry = (root, entry) => isWorkspacePackage(relative(root, fs.realpathSync(entry))); // an installed entry whose real path is a workspace package
const exposesExecutables = (pkg) => pkg.bin !== undefined || pkg.directories?.bin !== undefined; // a package's executables reach a .bin, as a link or as a regular-file shim (pnpm), only if its manifest declares them
function linkModules({ projectDir, wt, homes }) { // HU-5481: why the red check is unverified, linking nothing, when a package installed in the project that is not a workspace one declares a workspace package (by its name or an installed link's), or a workspace package other than the root exposes executables: run from the original, it would use the working tree. Else null, and the copy's node_modules, the root's and each workspace package's, are real directories mirroring the working tree's: none links back whole
  const root = fs.realpathSync(projectDir);
  const found = new Set([root, ...homes.map((home) => fs.realpathSync(join(root, home)))]); // every package directory installed under the project, by real path; HU-5689: and the ones the tests run from, which the root may not link
  for (const dir of found) modulesDirsOf(dir).flatMap(modulesIn).forEach((entry) => found.add(fs.realpathSync(entry))); // the walk: a Set takes each path once and also visits those added while it is walked, so it reaches the whole installed graph, nested and transitive dependencies too, and a cycle of links ends
  const { workspace, kept = [] } = Object.groupBy(found, (dir) => (isWorkspacePackage(relative(root, dir)) ? "workspace" : "kept"));
  const aliases = [...found].flatMap(modulesDirsOf).flatMap(modulesIn).filter((entry) => isWorkspaceEntry(root, entry)).map((entry) => entry.split(`${sep}node_modules${sep}`).pop()); // a link to a workspace package names it too: the name it is imported by
  const names = new Set([...workspace.map((dir) => manifestOf(dir).name), ...aliases]); // also of a package the commit lacks: a kept one would still find it in the working tree
  if (kept.some((dir) => !names.isDisjointFrom(declaredBy(manifestOf(dir))))) return "a dependency imports a workspace package from the working tree (HU-5481)";
  if (workspace.some((dir) => dir !== root && exposesExecutables(manifestOf(dir)))) return "a workspace package exposes executables (HU-5481)"; // a .bin stays the original's, so its executables would run from the working tree
  workspace.filter((dir) => fs.existsSync(join(wt, relative(root, dir)))).forEach((dir) => mirrorModules(root, wt, dir)); // a workspace package the commit lacks gets nothing in the copy
  return null;
}
const modulesDirsOf = (dir) => [join(dir, "node_modules"), ...(basename(dir) === ".pnpm" ? fs.readdirSync(dir).map((name) => join(dir, name, "node_modules")) : [])]; // where a package's own dependencies are installed: its node_modules; pnpm's store (node_modules/.pnpm) also has one in each of its entries
const mirrorModules = (root, wt, dir) => modulesIn(join(dir, "node_modules")).forEach((entry) => linkEntry(root, wt, entry, join(wt, relative(root, entry)))); // each entry of a package's node_modules gets its link at the same place in the copy
function linkEntry(root, wt, entry, link) { // a workspace package links to the copy's own, anything else to the original entry
  const rel = relative(root, fs.realpathSync(entry));
  const target = isWorkspacePackage(rel) ? join(wt, rel) : entry;
  if (!fs.existsSync(target)) return; // a package the commit does not have: it must not resolve to the working tree
  fs.mkdirSync(dirname(link), { recursive: true });
  fs.symlinkSync(target, link, "dir");
}
const byTestHome = (projectDir, paths) => Object.groupBy(paths, (path) => testHome(path, { pkgAt: (dir) => readReport(join(projectDir, dir, "package.json")), has: (p) => fs.existsSync(join(projectDir, p)) })); // HU-5620: the test files by the directory whose runner runs them
async function checkRed({ projectDir, cwd = projectDir, paths: asked, logger, deps }) { // HU-5332: the new tests must fail before the code exists; tests that already pass pin nothing new.
  if ((await deps.pinnedCommands(projectDir)).test) return unverified(logger, "the pinned test command's output cannot be read reliably");
  const { tests: paths } = splitSupport(projectDir, asked); // HU-6249: a support file is never a runner argument
  if (!paths.length) return unverified(logger, "no test file to run: every file asked is a support file");
  const [runs, unrun] = [[], []];
  for (const [home, files] of Object.entries(byTestHome(projectDir, paths))) { // HU-5620: a workspace package's files run with its own runner (vitest, or node:test: HU-6060), from its directory, with paths relative to it
    const nameUnrun = (found) => unrun.push(...found.map((u) => ({ ...u, file: join(home, u.file) }))); // HU-6250: named from the project's root
    const red = await checkRedIn({ projectDir: join(projectDir, home), cwd: join(cwd, home), boundary: cwd, paths: files.map((f) => f.slice(home ? home.length + 1 : 0)), ownRunner: Boolean(home), nameUnrun, logger, deps });
    if (red.error && !red.noneRan) return withUnrunNote(logger, unrun, red); // HU-6250: a runner that ran none of its files refuses nothing before every runner has run
    runs.push(red);
  }
  return withUnrunNote(logger, unrun, mergedRuns(logger, runs), deps.partOfRound);
}
// HU-6250: as within one runner (classifyRound), the runners that ran a file give the round's verdict and one that ran none of its files is set
// aside, its files named; never for a green, as a file that never ran is never green. Only when no runner ran a file is the round noneRan.
function mergedRuns(logger, runs) {
  const ran = runs.filter((r) => !r.noneRan);
  if (!ran.length) return noneRanRound(logger, runs);
  const [status, aside] = [mergedRed(ran.map((r) => r.status)), ran.length < runs.length];
  const kept = ran.find((r) => r.refusal); // HU-6235: a green from the start holds only when every runner's files are green
  if (kept && (status !== "green" || aside)) return refused(logger, kept.refusal);
  const unbuilt = status === "unverified" && ran.some((r) => r.unbuilt); // HU-6134: unverified as the tests do not build
  return status === "green" && aside ? unverified(logger, NEVER_GREEN) : { status, reason: ran.find((r) => r.reason)?.reason, ...(unbuilt && { unbuilt }) };
}
const NEVER_GREEN = "some of the tester's files did not run, and a file that never ran is never green";
/** HU-6250: no runner ran any of its files: the first refusal, else the first runner's unverified verdict, said only now. */
function noneRanRound(logger, runs) {
  const first = runs.find((r) => r.error) ?? runs[0];
  return first.error ? refused(logger, first) : { ...unjudged(logger, first.reason), noneRan: true };
}
/** HU-6250: the files a runner did not run, named once for the round: "no test ran" only when no runner ran any of its files, never of a run that
 * asks only part of the round's (`part`: a retry's on the present code). */
const withUnrunNote = (logger, unrun, result, part = false) => { if (unrun.length) logger.warn(unrunNote(unrun, Boolean(result.noneRan) && !part)); return result; };
// HU-6014: unverified when a runner could not tell; green only when every runner's files pass (an add-tests card's tests:
// only it gets green); else verified: a runner saw a red, failing tests the card's code still owes, whatever passes beside them.
// HU-6158: a retry's two runs merge the same way.
function mergedRed(statuses) {
  if (statuses.includes("unverified")) return "unverified";
  return statuses.length > 0 && statuses.every((status) => status === "green") ? "green" : "verified";
}
/** HU-5936: the card's recorded tests run as kj test proves them red, a passing run read file by file: { status: green | verified (some fail) | unverified } or { error }. */
export const runRecordedTests = ({ projectDir, paths, logger }) => checkRed({ projectDir, paths, logger, deps: { ...DEFAULT_DEPS, allowGreen: true } });
/** HU-6366: the same run for the tester's step of a cycle, with the last lines it printed as `output`: the task of who has to fix those tests. */
const roundRunner = ({ logger, deps }) => async ({ projectDir, paths }) => {
  const [d, printed] = [{ ...DEFAULT_DEPS, ...deps, allowGreen: true }, []];
  const runTestFiles = (run) => { const ran = d.runTestFiles(run); printed.push(ran.output); return ran; };
  const res = await checkRed({ projectDir, paths, logger, deps: { ...d, runTestFiles } });
  return { ...res, output: lastLines(printed.join("\n"), 40) };
};
async function checkRedIn({ projectDir, cwd, boundary, paths, ownRunner, nameUnrun, logger, deps }) { // one runner's run over the files it runs, from cwd; a module the tests import and the card creates must be in boundary, the project's root (HU-5620); HU-6250: nameUnrun takes the files it did not run
  const dir = fs.mkdtempSync(join(os.tmpdir(), "kj-red-check-"));
  try {
    const reportFile = join(dir, "report");
    const has = (name) => fs.existsSync(join(projectDir, name));
    const source = (path) => readSource(join(projectDir, path));
    const list = (path) => listDir(join(projectDir, path));
    const pkg = readJson(join(projectDir, "package.json"));
    // HU-6060: a package's own runner, vitest or node:test, never one its other dependencies name (jest, mocha)
    const runner = ownRunner ? packageRunner(pkg, has, paths, reportFile) : chooseRunner({ pkg, python: readPython(projectDir), composer: readReport(join(projectDir, "composer.json")), has, source, list, reportFile }, paths);
    if (!runner) return unverified(logger, noRunner(paths, has, list));
    const since = touchedAt(join(dir, "started"));
    const { exitCode, errorCode, output } = deps.runTestFiles({ command: runner.command, args: runner.args, env: runner.env, cwd });
    if (errorCode === "ENOENT") return unverified(logger, `${runner.command} is not installed or not on the PATH`);
    const [root, edge] = [fs.realpathSync(cwd), fs.realpathSync(boundary)]; // HU-6122: a runner names files by their real path; a linked project or temporary folder must not hide them
    const report = runReport({ runner, reportFile, output, root, since, logger });
    const offline = output.includes("No connected devices") ? (runner.instrumented ?? []) : []; // HU-5605: those never ran; the other files are still judged
    if (offline.length) unverified(logger, "no Android device or emulator is connected, so the instrumented tests did not run");
    const files = paths.filter((path) => !offline.includes(path));
    if (!files.length) return { status: "unverified" };
    const allowGreen = deps.allowGreen && (!deps.strictGreen || readsEachTest(runner.name)); // HU-6127: a strict green is read test by test; with another runner the red is asked
    // HU-6014: an add-tests card's green is read from the report, file by file, for every runner: a file that never ran is never green
    const judge = (only, strict = {}) => classifyRound({ runner: runner.name, exitCode, report, output, files: only, root, boundary: edge, autoload: runner.autoload, classes: runner.classes, types: runner.types, tests: runner.tests, frameworks: runner.frameworks, proveGreen: allowGreen, everyTest: deps.strictGreen || deps.everyTest, ...strict }); // HU-6250: output, where a JVM build tells the module that failed
    const { verdict, reason, unrun, noneRan } = judge(files);
    if (unrun) nameUnrun(unrun); // HU-6250: the files that ran give the verdict, the others are named with their reason
    if (noneRan && !offline.length) return setAside({ verdict, reason, output }); // HU-6250: checkRed judges it once every runner has run; HU-5605: with no device, unverified
    if (verdict === "red") return { status: offline.length ? "unverified" : "verified" };
    if (verdict === "unverified") return { ...unjudged(logger, reason), ...(UNBUILT.test(reason) && { unbuilt: true }) };
    if (verdict === "green" && allowGreen) return offline.length ? { status: "unverified" } : addTestsRun(logger, files.map((file) => judge([file])), exitCode); // HU-6014: an add-tests card's tests may pin code that already works; one that never ran tells nothing
    const green = verdict === "green"; // HU-6041: said by data, so a retry can name the files it asked red of
    const refusal = { error: green ? `the tester's tests already pass, they encode nothing new: ${reason}` : `the tester's tests do not run: ${reason}`, green, output: lastLines(output) };
    return green && greenFromStart({ runner, exitCode, offline, files, judge, deps }) ? { status: "green", refusal } : refused(logger, refusal);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// HU-6250: a run none of whose files ran (its verdict is never a red nor a green): its refusal or its unverified verdict, unsaid until checkRed knows
// whether another runner ran a file
const setAside = ({ verdict, reason, output }) => (verdict === "unverified" ? { status: "unverified", reason, noneRan: true }
  : { error: `the tester's tests do not run: ${reason}`, green: false, output: lastLines(output), noneRan: true });
// HU-6235: a first round whose card has no commit of its own keeps its green only as HU-6127's strict one: read test by test, every file ran, none skipped
const greenFromStart = ({ runner, exitCode, offline, files, judge, deps }) =>
  Boolean(deps.greenFromStart) && readsEachTest(runner.name) && exitCode === 0 && !offline.length && files.every((file) => judge([file], { proveGreen: true, everyTest: true }).verdict === "green");
const refused = (logger, { output, ...refusal }) => { logger.error(output); return refusal; };
/** HU-6014: an add-tests card's run that classify calls green (a file passes, none errs), told file by file: green only when
 * every file passes; a file that fails beside them is a red, tests the card's code still owes; one kj cannot tell leaves it unverified. */
function addTestsRun(logger, verdicts, exitCode) { // green needs a successful exit too: a file nobody asked for may have failed
  if (verdicts.every((v) => v.verdict === "green")) return exitCode === 0 ? { status: "green" } : unverified(logger, `the runner exited unsuccessfully (exit ${exitCode}) although the requested files pass`);
  const untold = verdicts.find((v) => v.verdict !== "green" && v.verdict !== "red");
  return untold ? unjudged(logger, untold.reason) : { status: "verified" };
}
function noRunner(paths, has, list) {
  if (paths.every((p) => p.endsWith(".swift")) && !has("Package.swift")) return "an Xcode project needs macOS and xcodebuild, which kj does not run yet";
  if (paths.every((p) => p.endsWith(".cs"))) return noTestProject(paths[0], testProject(list, paths[0]).reason); // dotnet's runner is null only without it
  return "no test runner kj can read (vitest, jest, pytest, phpunit, maven, gradle, dart, flutter, swift, go, dotnet, mocha, node:test or rspec) in this project";
}
function runReport({ runner, reportFile, output, root, since, logger }) {
  if (runner.name === "go") return output; // HU-5608: the JSON events are on stdout
  if (runner.name === "swift") return { output, xunit: readText(`${reportFile}-swift-testing.xml`) || null }; // HU-5606: XCTest is only in the console
  if (runner.name === "dotnet") return trxReports(reportFile, output);
  return runner.reportDirs ?junitReports({ root, dirs: runner.reportDirs, since, logger }) : readReport(reportFile, runner.name);
}
function trxReports(reportFile, output) { // HU-5609: one <prefix>_<framework>_<stamp>.trx per target framework, in the run's own temporary directory; null when none
  const [dir, prefix] = [dirname(reportFile), `${basename(reportFile)}_`];
  const reports = listDir(dir).toSorted().flatMap((name) => {
    const framework = name.startsWith(prefix) ? /^(.+)_\d+\.trx$/.exec(name.slice(prefix.length))?.[1] : null;
    return framework ? [{ framework, text: readText(join(dir, name)) }] : [];
  });
  return reports.length ? { trx: reports, output } : null;
}
const touchedAt =(file) => { fs.writeFileSync(file, ""); return fs.statSync(file).mtimeMs; }; // the filesystem's own clock: Date.now() can be ahead of the mtime of a file written right after it
const junitReports = ({ dirs, ...at }) => Object.fromEntries(dirs.map((dir) => [dir, reportsIn({ ...at, dir }).join("\n") || null])); // HU-5604: the runner's report directories, the only places read: each one's reports joined, null when none
function reportsIn({ root, dir, since, logger }) { // the TEST-*.xml this run wrote in dir. A link's Dirent is no file: never followed
  try { // a module whose run wrote nothing has no directory; one kj cannot read holds none, said, and the others are still read
    const files = fs.readdirSync(join(root, dir), { withFileTypes: true }).filter((e) => e.isFile() && /^TEST-.*\.xml$/.test(e.name)).map((e) => join(root, dir, e.name));
    return files.filter((file) => fs.statSync(file).mtimeMs >= since).map((file) => fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") logger.warn(`The test reports in ${dir} cannot be read: ${err.code}.`);
    return [];
  }
}
const UNBUILT = /code the card has not written yet/; // HU-6134: the reasons classify gives a test file that does not build
const unverified = (logger, why) => { logger.warn(`The tests stay unverified: ${why}.`); return { status: "unverified" }; };
const unjudged = (logger, reason) => ({ ...unverified(logger, reason), reason }); // HU-6366: a run that proved nothing, with what its report says: the card's cycle reads whether a file did not load
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const readSource = (file) => { try { return readText(file); } catch { return ""; } }; // unreadable: no package to read
const listDir = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } }; // unreadable: no project to find
const readJson = (file) => { const text = readText(file); return text ? JSON.parse(text) : null; };
const readReport = (file, runner) => { // pytest's and phpunit's are XML text, dart's, flutter's and node-test's JSON lines; a truncated JSON reads as none
  if (["pytest", "phpunit", "dart","flutter", "node-test"].includes(runner)) {
    return readText(file) || null;
  }
  try {
    return readJson(file);
  } catch {
    return null;
  }
};
const readPython = (dir) => ["pyproject.toml", "requirements.txt", "requirements-dev.txt", "setup.cfg"].map((f) => readText(join(dir, f))).join("\n");

const redNote = ({ red, card, greenFromStart }) => (greenFromStart ? "checked that they pass on the current code from the start, not a verified red" : { // HU-6014: an add-tests card's tests that already pass go to the review, not to kj code; HU-6235: a green from the start is never called a red
  verified: `checked that they fail before kj code --card ${card}`,
  green: "checked that they pass on the current code, as an add-tests card's may: their review comes next (kj next)",
}[red] ?? `not yet checked that they fail: run them before kj code --card ${card}`);
function record({ projectDir, logger, manifest, backupOf }) {
  const file = contractFile(projectDir, manifest.card);
  fs.mkdirSync(dirname(file), { recursive: true });
  writeContractCopy({ projectDir, cardId: manifest.card, paths: manifest.files.map((f) => f.path) }); // HU-6158: what a retry diffs against; before the contract, so a copy that fails records nothing
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  const checked = manifest.correction ? `their red not verified, as they correct tests of code already committed: ${manifest.correction.confirmedBy.provider} confirmed the correction, and their review comes next (kj next)` : redNote(manifest); // HU-6423
  const why = backupOf ? `, the backup of ${backupOf}, which hit its quota or rate limit` : "";
  const { support } = splitSupport(projectDir, manifest.files.map((f) => f.path)); // HU-6249: recorded and hash-checked like the tests, never run
  const supportNote = support.length ? `; support files, not run: ${support.join(", ")}` : "";
  logger.info(`Tests written by ${manifest.ranBy} (${manifest.tester.source}${why}): ${manifest.files.length} file(s), ${checked} (the coder may not change them)${supportNote}.`);
  return { ok: true, ...manifest };
}

const contractFile = (projectDir, cardId) => join(projectDir, ".karajan", "harness", "test-contract", `${cardId}.json`);
const sha256Of = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const refuse = (logger, error, who) => { logger.error(error); process.exitCode = 1; return { ok: false, error, ...who }; };
