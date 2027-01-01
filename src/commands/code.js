import { renameOldRefused } from "../test/refused-run.js";
import { createAgent } from "../agents/index.js";
import { callLimits } from "../agents/call-limits.js";
import { traceActivity } from "../agents/activity.js";
import { assertAgentsAvailable } from "../agents/availability.js";
import { modelUsed } from "../agents/dead-models.js";
import { buildCoderPrompt } from "../prompts/coder.js";
import { resolveCardContext } from "../prompts/card-context.js";
import { takeCard } from "../hu/take-card.js";
import { syncStep } from "../hu/board-sync.js";
import { assertStep } from "../hu/step-gate.js";
import { composeTask, ragQueryText, resolveMailContext, resolveRagContext } from "../prompts/session-context.js";
import { resolveRole } from "../config.js";
import { routedCoderConfig } from "../hu/coder-routing.js";
import { recordedCoderChain } from "../hu/coder-runs.js";
import { retryBrief } from "../review/retry-brief.js";
import { pinnedRetryRange } from "../review/retry-findings.js";
import { solomonDue } from "../review/correction-rounds.js";
// KJC-TSK-0859: the agents no longer substitute a dead model behind your back,
// so the command needs the declared chain, with the one-shot policy a command
// deserves (KJC-BUG-0194 moved it to its own module: audit needs the same).
import { withBrainRecovery } from "../brain/with-brain-recovery.js";
import { buildRoleFallbackChain } from "../brain/role-fallback-chain.js";
import { ONE_SHOT_POLICY } from "../brain/one-shot-policy.js";
import { sealPanel } from "../environment/panel.js";
import { withCliRunLog } from "../utils/cli-run-log.js";
import { createCliProgressReporter } from "../utils/cli-progress.js";
import { linesSince, treeLines, treeDiff } from "../usage/tree-lines.js";
import { unsealedNotice } from "../harden/pending-seal.js";
import { diffFacts, factLine } from "../review/diff-facts.js";
import { readCoderRules } from "../utils/coder-rules.js";
import { contractDrift, contractFilesChangedSinceHead, contractSection, roundSection, createdTestFiles, followContractRenames, readContract, workingTreeFiles } from "../test/contract.js";
import { followMergedContract } from "../test/merged-contract.js";
import { notebookContractSection } from "../test/notebook-contract.js";
import { recordGap } from "./export-gap.js";
import { packageManagerGuard } from "./package-manager-guard.js";
import { skeletonBaseline, skeletonTask, verifySkeleton } from "./code-skeleton.js";
import { cardBranch } from "../hu/card-branch.js";
import { cycleCode, DISPUTE_RULE, disputeIn, rulingNote } from "../hu/card-cycle-steps.js";
import { alreadyFixedIn } from "../hu/already-fixed.js";
import { cannotFixIn } from "../hu/cannot-fix.js";
import { leftUnchanged, treeMark } from "../hu/card-cycle.js";
import { testRequestsIn } from "../hu/card-cycle-test-requests.js";
import { assertLaneHooks } from "../hu/lane-hooks.js";
import { forgetCardsClosedOnBoard, keepCardQueriesOrWarn, startCardQueriesOrWarn } from "../review/rag-card-ledger.js";

/** HU-5923 (ADR 0090): with --cycle (and --card) the step writes its hop and launches the next one by its outcome. */
export async function codeCommand({ task, config, logger, flags = {}, deps = {} }) {
  if (flags.skeleton && (!flags.card || flags.retry || flags.cycle)) throw new Error("kj code --skeleton needs --card <id>, and takes neither --retry nor --cycle");
  assertLaneHooks(config?.projectDir || process.cwd()); // HU-6214: no code is written in a lane its hooks do not guard
  if (!flags.cycle) return runCode({ task, config, logger, flags, deps });
  if (!flags.card) throw new Error("kj code --cycle needs --card <id>: the cycle is the card's");
  return cycleCode({ config, flags, deps, run: () => runCode({ task, config, logger, flags }) });
}

async function runCode({ task, config, logger, flags, deps = {} }) {
  // KJC-BUG-0512: a config without projectDir is the project kj runs in, as for every other command.
  const projectDir = config?.projectDir || process.cwd();
  renameOldRefused(projectDir, logger); // HU-6264
  // HU-6251: another card's branch or the base branch refuses before the run log, an agent or the board is touched.
  const foreign = flags.card ? await cardBranch({ projectDir, cardId: flags.card.trim(), config, base: flags.base }) : null;
  if (foreign) {
    logger.error(`${flags.card}: ${foreign.reason}`);
    process.exitCode = 1;
    return { ok: false, provider: null, card: flags.card, error: foreign.reason };
  }
  return withCliRunLog("code", { projectDir, logger }, async ({ runLog }) => {
    const coderRole = resolveRole(config, "coder");
    // KJC-TSK-0864: no quota, not authenticated or simply absent? This THROWS
    // with the agent named. The one thing it never does is quietly fall back
    // to whoever happens to be reachable.
    await assertAgentsAvailable([coderRole.provider]);
    const card = await resolveCardContext({ projectDir, ref: flags.card || null });
    // HU-5985: kj code --card, with or without --retry, follows a pure rename of the tester's tests before the step gate reads
    // the card's state, so the legal step is judged on the followed contract; never a rename made by the coder while it runs.
    if (flags.card && card && !card.external) followContractRenames(projectDir, card.huId, { logger });
    if (flags.card && flags.retry && card && !card.external) await followMergedContract(projectDir, card.huId, { base: flags.base, config, logger }); // HU-6108
    // HU-5937: --range read once (pinnedRetryRange): the step gate and the brief judge the same two commits, wherever a branch moves meanwhile.
    const range = flags.retry && flags.range ? await pinnedRetryRange({ projectDir, range: flags.range }) : null;
    // HU-5830 (ADR 0087): with --card, only a step legal from the card's state runs; a refusal names the next one.
    const gate = flags.card && card && !card.external
      ? await assertStep({ projectDir, cardId: card.huId, step: codeStep(flags), base: flags.base, config, range })
      : null;
    // HU-5492: without the card's table (HU-5831 absorbs it there), 3 rejections since the branch's last approval or ruling call Solomon first.
    const solomon = flags.retry && !gate ? await solomonDue(projectDir) : null;
    if (solomon) return failCoder({ logger, runLog, provider: coderRole.provider, card: null, message: solomon });
    if (gate && !gate.legal) return failCoder({ logger, runLog, provider: coderRole.provider, card, message: gate.reason });
    if (gate?.warning) logger.warn(`${card.huId}: ${gate.warning}; going on, the step does not depend on the PR`);
    const unsealed = unsealedNotice(projectDir); // HU-6213: said once; the files kj wrote are not the card's
    if (unsealed) logger.info(unsealed);
    // KJC-TSK-1880 (ADR 0073): the card is in progress before the coder works it; a throw stops here.
    await takeCard({ config: { ...config, projectDir }, card, logger });
    if (card) startCardQueriesOrWarn(projectDir, card.huId, logger); // HU-6054: what is asked from here on is kept for the card
    if (card) await forgetCardsClosedOnBoard(projectDir, logger); // HU-6054
    if (card?.external) logger.warn(`card ${card.huId} lives on a board kj cannot read — passing the reference, not its text`);
    else if (card) logger.info(`Card ${card.huId}: ${card.title}`);
    // HU-3533: a retry carries the review's findings and climbs to the most capable model.
    // HU-5521: a --task-file is a review of its own (a pair design review), so no rejected verdict is needed.
    // HU-5832: the findings come from the recorded rejection and the PR; a --task-file only adds the agent's note.
    const own = flags.cycle && card && !card.external ? { cardId: card.huId, side: "coder" } : {}; // HU-5937: in the cycle, only the threads handed to the coder
    const brief = flags.retry ? await retryBrief({ projectDir, note: flags.agentNote ?? null, logger, range, config, ...own }) : null;
    if (brief?.refusal) return failCoder({ logger, runLog, provider: coderRole.provider, card, message: brief.refusal });
    const review = brief?.review ?? null;
    // HU-5497: Solomon's new approach is the retry's task, over a written task or the card's title; card and findings stay context.
    const effectiveTask = review?.approach ?? taskOrCardTitle(task, card) ?? (brief ? RETRY_TASK : null);
    if (!effectiveTask) throw new Error("No task provided. Pass a task argument or --task-file <path>.");
    const contract = card && !card.external ? testerContract(projectDir, card.huId, logger) : null;
    if (contract?.error) return failCoder({ logger, runLog, provider: coderRole.provider, card, message: contract.error, extra: { contractDrift: contract.drift } });
    if (flags.skeleton && !contract) return failCoder({ logger, runLog, provider: coderRole.provider, card, message: "kj code --skeleton needs the card's tester contract on a board kj reads: run kj test --card first" });
    const notebook = notebookContractSection({ projectDir, card, logger }); // HU-5705: the no-notebook hint is said once per card, by whichever of kj test and kj code comes first
    const cycle = flags.cycle && card && !card.external ? [rulingNote(projectDir, card.huId), DISPUTE_RULE] : []; // HU-5923: disputes, never test edits
    // HU-3533: the card's tier picks the coder's model, as kj run's coder stage did.
    if (review) logger.info(`Retry: ${review.count} finding(s) of ${review.reviewer}'s rejection reach the coder`);
    const routed = routedCoderConfig({ config, card, attempt: flags.retry ? 2 : 1 });
    logger.info(`Coder (${coderRole.provider}) starting... model: ${routed.reason}`);
    runLog.logText(`[coder] provider=${coderRole.provider} model=${routed.route?.model ?? "declared"}`);
    const coder = traceActivity(createAgent(coderRole.provider, routed.config, logger), { name: coderRole.provider, role: "coder", projectDir, logger, config: routed.config });
    const coderRules = await readCoderRules(config, logger);
    // The method's first invariant is that the RAG answers before you assume.
    // The session asks on the coder's behalf: a subprocess coder cannot run
    // `kj rag query` itself, so it used to guess the codebase instead.
    const rag = await resolveRagContext({ task: ragQueryText({ task, card, review }), config, logger });
    const mail = await resolveMailContext({ projectDir, config, logger });
    // The pipeline always passed projectDir (it arms the directory-boundary
    // rule and the skills section) and the provider. `kj code` did not, so the
    // declared coder got a weaker prompt from the session than from `kj run`.
    const guard = packageManagerGuard(projectDir); // HU-5983: taken before the coder runs
    const prompt = await buildCoderPrompt({
      task: composeTask(flags.skeleton ? skeletonTask(contract) : effectiveTask, [card?.section, notebook, contract ? contractSection(contract) : null, contract && gate?.state === "red_again" ? roundSection(card.huId, contractFilesChangedSinceHead(projectDir, contract)) : null, review?.section, brief?.pr.section, brief?.noteSection, rag?.section, guard.section, mail, ...cycle]),
      coderRules,
      methodology: config.development?.methodology || "tdd",
      projectDir,
      provider: coderRole.provider,
      huId: card?.huId ?? null,
      acceptanceTests: card?.acceptanceTests ?? null,
      serenaEnabled: Boolean(config.serena?.enabled),
      rtkAvailable: Boolean(config.rtk?.available),
    });
    // HU-3533: --brief is for the agent that orchestrates: no live stream, only the end of the answer.
    const progress = createCliProgressReporter({ role: "coder", quiet: Boolean(flags.brief) });
    let run;
    // HU-5768: what the tree had already lost before the coder ran is not the coder's.
    const baseline = weakenedBaseline(projectDir, contract);
    const filesBefore = contract ? new Set(workingTreeFiles(projectDir)) : null; // HU-5949
    const found = flags.skeleton ? skeletonBaseline(projectDir) : null; // HU-6134: put back when the skeleton verifies nothing
    const treeBefore = treeMark(projectDir); // HU-6233: null when git cannot read the tree: kj cannot compare
    // HU-6104: kj review judges its reviewer against each agent and model the card's coder ran on: a backup, a failed run too.
    // HU-6163 (codex on #6178): the model it passes on as it starts (a pin retired by then runs its default, null), so the hop and a dispute never claim the pin.
    const chain = recordedCoderChain({ projectDir, cardId: card && !card.external ? card.huId : null, logger,
      agent: { runTask: (args) => coder.runTask(args), provider: coderRole.provider, model: modelUsed(coderRole.provider, routed.route?.model ?? coderRole.model) },
      fallback: buildRoleFallbackChain({ config, role: "coder", logger }) });
    try {
      run = await guard.watch(() => withBrainRecovery({
        agent: chain.agent,
        taskArgs: { prompt, onOutput: progress.onOutput, role: "coder", ...callLimits(config, { author: true }), measureLines: coderLinesMeasure(projectDir, logger), ...(card ? { env: { KJ_POLICY_ROLE: "coder", KJ_CARD: card.huId } } : {}) }, // HU-6091: the branch may carry the id of another tracker, so the stop gate is told the card
        role: "coder",
        provider: coderRole.provider,
        logger,
        policy: ONE_SHOT_POLICY,
        fallback: chain.fallback,
      }));
      progress.finish(run.result?.ok && !run.violation ? "done" : "failed");
    } catch (err) { progress.finish("failed"); throw err; }
    finally { if (card) keepCardQueriesOrWarn(projectDir, card.huId, logger, config); } // HU-6054: whatever the run's result
    const { result, violation } = run;
    const ranBy = result?.provider || coderRole.provider; // no result: the coder threw, and the violation tells its error
    const who = { ranBy, ranModel: result?.ranModel }; // HU-5923: the card's hop names who wrote, a backup with its own model
    if (violation) {
      const message = `The coder failed: ${violation} Then run: kj code${card ? ` --card ${card.huId}` : ""} --retry`;
      return failCoder({ logger, runLog, provider: coderRole.provider, card, message, extra: who });
    }
    reportCoderResult(result, { brief: Boolean(flags.brief), logger });
    // KJC-TSK-0873: aqui es donde el panel SE CUMPLE — el coder declarado ha
    // escrito. Queda asentado junto a las desviaciones para que el recuento de
    // kj report signifique algo: casi siempre y casi nunca no se ven igual.
    // Solo cuenta como cumplido si el coder declarado TERMINO bien: ni una
    // salida distinta de cero ni una caida al fallback son "escribio el coder
    // que elegiste" (dos catches de la review). Si escribio otro, se asienta
    // como desviacion nombrandolo.
    if (result.exitCode === 0) {
      try { sealPanel({ projectDir, coder: coderRole.provider, host: ranBy, honoured: ranBy === coderRole.provider }); }
      catch (err) { logger.warn(`panel: no se pudo sellar quién escribió (${err.message}) — el trabajo del coder no se toca`); }
    }
    if (leftUnchanged(projectDir, treeBefore) && !answersWithoutFiles(result.output, flags.cycle && card && !card.external)) { // HU-6233: the work is not in the tree
      const again = `kj code${card ? ` --card ${card.huId}` : ""}${flags.retry ? " --retry" : ""}`;
      return failCoder({ logger, runLog, provider: coderRole.provider, card, message: `The coder changed no file, so the card's state stays unchanged. Run: ${again}`, extra: who });
    }
    // HU-6026: in a cycle afterCoder holds back every change to an existing test (it goes to the tester) and runs fewerAssertions on the rest.
    const weakened = flags.cycle ? [] : weakenedByCoder({ projectDir, logger, contract, baseline });
    if (weakened.length > 0) {
      const listed = weakened.map((f) => `  ${factLine(f)}`).join("\n");
      const cardFlag = card ? ` --card ${card.huId}` : "";
      logger.error(`The coder failed: it weakened an existing test instead of fixing the code.\n${listed}\nRestore the assertion and run: kj code${cardFlag} --retry`);
      runLog.logText(`[coder] weakened ${weakened.length} assertion(s)`);
      process.exitCode = 1;
      return { ok: false, provider: coderRole.provider, ...who, card: card?.huId ?? null, weakened, error: `the coder weakened an existing test instead of fixing the code:\n${listed}` };
    }
    const changedTests = contract ? contractDrift(projectDir, contract) : [];
    if (changedTests.length > 0) {
      const message = `The coder failed: the coder changed the tester's tests: ${changedTests.join(", ")}. ${DRIFT_WAY_OUT(card.huId)}`; // HU-6158
      return failCoder({ logger, runLog, provider: coderRole.provider, card, message, extra: { ...who, contractDrift: changedTests } });
    }
    const created = contract ? createdTestFiles(projectDir, filesBefore, contract) : [];
    if (created.length > 0) {
      const message = `The coder failed: it created test files, and tests are the tester's: ${created.join(", ")}. Remove them, have the tester write what they covered (kj test --card ${card.huId} --retry --task-file <what to cover>) and then run kj code --card ${card.huId} --retry`;
      return failCoder({ logger, runLog, provider: coderRole.provider, card, message, extra: { ...who, createdTests: created } });
    }
    if (flags.skeleton) {
      const checked = await verifySkeleton({ projectDir, cardId: card.huId, contract, found, logger, runTests: deps.runTests });
      if (!checked.ok) return failCoder({ logger, runLog, provider: coderRole.provider, card, message: checked.error, extra: who });
      await syncStep({ config, projectDir, logger, cardId: card.huId, base: flags.base });
      return { ok: true, provider: coderRole.provider, ...who, card: card.huId, skeleton: checked.skeleton, output: result.output };
    }
    // The work is in the tree, not committed: the gate is the next step and a
    // DIFFERENT AI runs it. Saying so here is what keeps the panel honest.
    const gap = contract ? recordGap({ projectDir, contract, logger }) : ""; // HU-5953
    logger.info(`${gap}The work is in the tree. Review it before committing: kj review --staged (a different AI than ${coderRole.provider}).`);
    runLog.logText(`[coder] finished (exit=${result.exitCode})`);
    if (card) await syncStep({ config, projectDir, logger, cardId: card.huId, base: flags.base }); // HU-5834: the card follows its table
    const route = routed.route ? { model: routed.route.model, effort: routed.route.effort } : null;
    return { ok: true, provider: coderRole.provider, ...who, card: card?.huId ?? null, route, ragSources: rag?.sources ?? [], output: result.output, handed: brief?.pr.handed ?? [] }; // HU-6393: the review threads its brief held
  });
}

/** HU-6233: in a card cycle a dispute (as DISPUTE_RULE asks it), a request for tests, (HU-6393) a thread the coder cannot fix and (HU-6351) the ones already fixed are answers that change no file. */
const answersWithoutFiles = (output, inCycle) => Boolean(inCycle && (disputeIn(output) || testRequestsIn(output).length || cannotFixIn(output) || alreadyFixedIn(output)));

// HU-6158: kj test --retry is legal from tests_written, code_written and pr_open, and shows the tester what changed
const DRIFT_WAY_OUT = (cardId) => `Run kj test --card ${cardId} --retry: the tester sees what changed and keeps it or puts it back, then kj code --card ${cardId} --retry`;
/** HU-5339: the card's tester contract, unchanged since kj test wrote it; an error naming the drifted files otherwise. */
function testerContract(projectDir, cardId, logger) {
  const contract = readContract(projectDir, cardId);
  if (!contract) {
    logger.info(`no tester contract for ${cardId}: run kj test --card ${cardId} first to have another model write the tests`);
    return null;
  }
  const drift = contractDrift(projectDir, contract);
  if (drift.length) return { error: `the tests of ${cardId} changed since kj test wrote them: ${drift.join(", ")}. ${DRIFT_WAY_OUT(cardId)}`, drift };
  const red = contract.red === "verified" ? "" : " (red was not verified: kj did not see them fail)";
  logger.info(`Tester's contract for ${cardId}: ${contract.files.length} test file(s) the coder may not change${red}`);
  return contract;
}

function failCoder({ logger, runLog, provider, card, message, extra }) {
  logger.error(message);
  runLog.logText(`[coder] ${message}`);
  process.exitCode = 1;
  return { ok: false, provider, card: card?.huId ?? null, error: message, ...extra };
}

/** A failed coder throws with its error; a finished one prints its answer (its end with --brief). */
function reportCoderResult(result, { brief, logger }) {
  if (!result.ok) {
    if (result.error) logger.error(result.error);
    throw new Error(result.error || result.output || `Coder failed (exit ${result.exitCode})`);
  }
  if (result.output) {
    console.log(brief ? briefOf(result.output) : result.output);
  }
  if (result.error) {
    logger.warn(result.error);
  }
  logger.info(`Coder completed (exit ${result.exitCode})`);
}

/** HU-4619: counts the tree before the coder runs, so its call records only the lines it wrote. */
function coderLinesMeasure(projectDir, logger) {
  try {
    return linesSince(projectDir, treeLines(projectDir));
  } catch (err) {
    logger.warn(`usage: the coder's lines go unrecorded, git cannot count them here (${err.message.split("\n")[0]})`);
    return undefined;
  }
}

/** HU-4872: assertions existing tests lost, read off the tree against HEAD; throws when git cannot diff. */
function weakenedAssertions(projectDir, contract) {
  // HU-5422: the tester's contract files may drop assertions on purpose; contractDrift guards them.
  const contractFiles = new Set([...(contract?.files ?? []).map((f) => f.path), ...(contract?.retired ?? [])]);
  return diffFacts(treeDiff(projectDir)).filter((f) => f.kind === "test-weakened" && !contractFiles.has(f.file));
}

/** HU-5768: what the tests had already lost before the coder ran, or why git could not read it. */
function weakenedBaseline(projectDir, contract) {
  try { return { facts: weakenedAssertions(projectDir, contract) }; }
  catch (err) { return { error: err }; }
}

/** HU-4872: the assertions the coder removed; with no baseline (HU-5768), every one missing now, and it says so. */
function weakenedByCoder({ projectDir, logger, contract, baseline }) {
  let after;
  try { after = weakenedAssertions(projectDir, contract); }
  catch (err) {
    logger.warn(`test-weakened: the coder's change could not be checked, git cannot diff here (${err.message.split("\n")[0]})`);
    return [];
  }
  if (baseline.facts) return newSince(baseline.facts, after);
  if (after.length) logger.warn(`test-weakened: git could not read the tests before the coder ran (${baseline.error.message.split("\n")[0]}): every assertion missing now counts as the coder's, some may predate it`);
  return after;
}

/** HU-5768: facts not already there before, matched by file and assertion (lines shift), one for one. */
function newSince(before, after) {
  const key = (f) => `${f.file}\n${f.text}`;
  const known = Map.groupBy(before, key);
  return after.filter((f) => !known.get(key(f))?.pop());
}

/** The card's step this run takes (HU-6134: the skeleton, a retry, or the code). */
const codeStep = (flags) => (flags.skeleton ? "skeleton" : flags.retry ? "code_retry" : "code");

/** A written task wins; with --card and none, the card's title says what to do. */
const RETRY_TASK = "Answer the findings above and keep the rest of the work.";
function taskOrCardTitle(task, card) {
  const written = typeof task === "string" ? task.trim() : "";
  return written || card?.title || null;
}

const BRIEF_LINES = 30;
/** HU-3533: the end of the coder's answer, where it sums up, and how much was left out. */
function briefOf(output) {
  const lines = String(output).trimEnd().split("\n");
  if (lines.length <= BRIEF_LINES) return lines.join("\n");
  return [`(${lines.length - BRIEF_LINES} earlier line(s) left out: the full answer is in kj's run log)`, ...lines.slice(-BRIEF_LINES)].join("\n");
}
