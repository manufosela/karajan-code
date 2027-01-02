// HU-5923 (ADR 0090, ADR 0087): what kj test and kj code launch next by their outcome (kj review and kj solomon: card-cycle-rulings.js).
// kj test → kj code (kj test --retry on a test that cannot run, kj code --retry on one that fails, HU-6366), or the review when the tree holds the card's code (kj code --retry first, while a rejection has findings left for the
// coder); kj code → kj review --staged of the files it changed, kj test --retry on an export gap, or kj solomon on a dispute;
// kj commit (HU-5936) → kj code while the card's recorded tests fail, else the pull request.
import { readGap } from "../commands/export-gap.js";
import { resolveRole, resolveTester } from "../config/role-resolver.js";
import { checkCardFirst } from "../review/card-first.js";
import { diffTestsGate } from "../review/diff-tests-gate.js";
import { branchOf } from "../review/correction-rounds.js";
import { agentAnswerText, parseMaybeJsonString } from "../review/parser.js";
import { diffHash } from "../review/verdict-store.js";
import { contractFilesChangedSinceHead, readContract, recordContractHead, testFiles, workingTreeFiles } from "../test/contract.js";
import { stagedPaths, treeChanges, unstagedPaths } from "../usage/tree-lines.js";
import { withoutPendingSeal } from "../harden/pending-seal.js";
import { personOnlyChanges, personOnlyMark } from "../harden/person-only.js";
import { handOvers } from "../review/pr-threads.js";
import { fixedAnswers } from "./already-fixed.js";
import { cannotFixIn, cannotFixProblem } from "./cannot-fix.js";
import { readCardEvents } from "./card-events.js";
import { assertStep, prOf } from "./step-gate.js";
import { cardBranch } from "./card-branch.js";
import { HU_BOARD_ID } from "./board-lookup.js";
import { takeTestRequests } from "./card-cycle-test-requests.js";
import { cannotRun, redRoundRoute, splitRedTests, toTester } from "./card-cycle-red-tests.js";
import { COMMITER_ROLE } from "./commit-writer.js";
import { readPrState } from "./next-command.js";
import { anomaly, bitsChangedSince, changedSince, contractPaths, CYCLE_COMMANDS, cycleHop, fewerAssertions, headOf, human, stageByName, stageWithWaiting, stagedDiff, stepArgs, stepOrAnomaly, treeSnapshot, waitingPaths } from "./card-cycle.js";

/** The coder's rule in a cycle: it never edits a test; it disputes instead, and kj takes the dispute to Solomon. */
export const DISPUTE_RULE = [
  "## If you disagree with a test or a review finding",
  "Never edit a tester's test. Answer only with one JSON object, and change no file:",
  '{"dispute":{"against":"tester","target":"<test file>","position":"<why the test is wrong>"}} or',
  '{"dispute":{"against":"reviewer","finding":"<finding id>","position":"<why the finding is wrong>"}}',
  "## If an existing test has to change because of the card",
  "Do not edit it (kj undoes any edit to a test that is not the tester's of this card). Keep working on the implementation and edit no test.",
  "Then end your answer with one JSON object, after any prose, and kj takes it to the tester, who decides the change:",
  '{"tests":[{"file":"<path>","why":"<why>"}]}',
].join("\n");

/** The coder's dispute in its answer, or null: its position against the test or the finding it names. Naming none is no dispute: the ruling would cover them all. */
export function disputeIn(output) {
  const d = parseMaybeJsonString(agentAnswerText(String(output ?? "")))?.dispute;
  const [target, finding, position] = ["target", "finding", "position"].map((key) => (typeof d?.[key] === "string" ? d[key].trim() : ""));
  if (!position) return null;
  if (d.against === "tester" && target) return { against: "tester", target, position };
  return d.against === "reviewer" && finding ? { against: "reviewer", finding, position } : null;
}

/**
 * HU-5937: a dispute of a review thread handed over to a side goes to kj pr --cycle, whose settleThreads asks Solomon; any other, to kj solomon on the staged diff.
 * HU-6163 (codex on #6178): it carries who raised it, its CLI and, when kj recorded it, the model it ran (a backup on the coder's CLI is not the coder's model).
 */
function disputeRoute(projectDir, cardId, dispute, by, model) {
  const thread = dispute.against === "reviewer" && handOvers(readCardEvents(projectDir, cardId)).has(dispute.finding);
  const ran = model === undefined ? {} : { model };
  return { outcome: `dispute against the ${dispute.against}`, next: thread ? "pr" : "solomon", extra: { dispute: { ...dispute, by, ...ran } } };
}

/** HU-6393: a side that cannot fix a review thread: the hop records the thread, the side and its reason, and kj pr --cycle takes it to the other side or to Solomon. */
const cannotFixRoute = (side, { finding, reason }) => ({ outcome: `the ${side} cannot fix thread ${finding}: ${reason}`, next: "pr", extra: { cannotFix: { finding, side, reason } } });

/** Solomon's ruling on a test dispute or (HU-6366, no target) on the card's red tests, for the side that applies it (the tester on a retry, the coder after), or null; a chain's start does not hide it. */
export function rulingNote(projectDir, cardId) {
  const ruling = readCardEvents(projectDir, cardId).findLast((e) => !e.start)?.testRuling;
  const on = ruling?.target ? `the coder's dispute of ${ruling.target}` : "the card's red tests";
  return ruling ? `## Solomon's ruling on ${on}\n${ruling.outcome}: ${ruling.reasoning}` : null;
}

/** Whether a change is a note, a text file git does not track: nobody's work until someone stages it (a new JSON is no note, it may be config). */
const isNote = ({ status, path }, staged) => status === "A" && !staged.has(path) && /\.(?:md|txt|rst|adoc)$/i.test(path);

/** The implementation the tree changes or deletes (no note, and no test file by the rule kj code's checks use, HU-5953), and the part of it with changes that are not staged. */
export function codeIn(projectDir, cardId) {
  const staged = new Set(stagedPaths(projectDir));
  const changed = withoutPendingSeal(projectDir, treeChanges(projectDir, "HEAD").filter((c) => !isNote(c, staged)).map((c) => c.path)); // HU-6213
  const tests = new Set(testFiles([...workingTreeFiles(projectDir), ...changed], readContract(projectDir, cardId)));
  const code = changed.filter((path) => !tests.has(path));
  const outside = new Set(unstagedPaths(projectDir));
  return { code, unstaged: code.filter((path) => outside.has(path)) };
}

/** The next step or, while implementation changes are not staged, the stop that names them: the review would miss them. */
const unlessUnstaged = (cardId, next, unstaged, base) => (unstaged.length
  ? { stop: anomaly(`the review would miss implementation changes that are not staged: ${unstaged.join(", ")}. kj cannot tell whether they are the card's: stage the card's files by name, then run ${stepArgs(next, cardId, base).join(" ")}`) }
  : { next });

/** Why the branch is not the card's own (one per card, resolved as kj review --staged does) and what to do, or null when it is. */
async function foreignBranch({ projectDir, cardId, config, base }) {
  const branch = (await branchOf(projectDir)) ?? "HEAD";
  const refused = await cardBranch({ projectDir, cardId, config, base }); // HU-6251: another card's branch and the base branch, as kj test, code, commit, pr and next refuse them
  if (refused) return refused.reason;
  const { huId, reason, note } = await checkCardFirst({ config, projectDir, branch });
  if (HU_BOARD_ID.test(cardId) ? huId : huId?.toLowerCase() === cardId.toLowerCase()) return null; // a live HU card the branch names, cardBranch took it as this one's; any other id: the branch must be its own
  if (huId) return `the branch ${branch} is ${huId}'s, not ${cardId}'s. Go on from a branch named after ${cardId} that holds only its work`;
  return `the branch ${branch} has no card kj can follow (${reason ?? note}). Go on from a branch named after ${cardId} that holds only its work`;
}

/** Whether a rejection has findings left for the coder: the last hop that routed one recorded the staged diff they are on (null: none left), and the coder's delivery changes that diff. */
function coderPending(projectDir, cardId) {
  const routed = readCardEvents(projectDir, cardId).findLast((e) => e.coderPending !== undefined);
  return routed?.coderPending === diffHash(stagedDiff(projectDir));
}

/** The paths of the tester's delivery: its files, the tests it retired and, HU-6423, the files a confirmed correction dropped that the index still has, so the review takes them as gone beside their replacement. */
const deliveredPaths = (projectDir, res) => [...res.files.map((f) => f.path), ...(res.retired ?? []), ...unstagedPaths(projectDir).filter((path) => res.correction?.dropped?.includes(path))];

/** An add-tests delivery that passes, with no code in the tree: on the card's own branch the tester's files are staged by name and go to the review. */
async function addTestsToReview({ projectDir, cardId, config, base, res }) {
  const foreign = await foreignBranch({ projectDir, cardId, config, base });
  if (foreign) return { stop: anomaly(`kj cannot attribute the tester's passing tests to ${cardId} nor launch their review: ${foreign}`) };
  stageByName(projectDir, deliveredPaths(projectDir, res));
  return { next: "review" };
}

/** HU-5937: a verified red the tester wrote over delivered code hands the tester's review threads to the coder, whose retry makes it pass. */
function testerThreadsToCoder(projectDir, cardId) {
  const threads = [...handOvers(readCardEvents(projectDir, cardId))].filter(([, hand]) => hand.side === "tester").map(([id]) => ({ id, side: "coder" }));
  return threads.length ? { extra: { threads, head: headOf(projectDir) } } : {};
}

/** HU-6262: whether review threads were handed over at the present HEAD, so no commit answered them yet: the coder's retry takes them. A hand-over a commit followed is no reason. */
function handedAtHead(projectDir, cardId) {
  const head = headOf(projectDir);
  return [...handOvers(readCardEvents(projectDir, cardId)).values()].some((hand) => hand.head === head);
}

/** Where the tester's delivery goes: the coder while a rejection has findings left for it; with no code in the tree, the coder on a verified red, or the review on an add-tests card's green or on a red whose tests pass on the present code (HU-6262); else the review of the card's code. */
async function afterTester({ projectDir, cardId, config, base, res, diffTests = diffTestsGate, runTests }) {
  if (coderPending(projectDir, cardId)) return { next: "code_retry" }; // the tester's files stay unstaged: kj code --retry finds the rejection by the staged diff
  const { code } = codeIn(projectDir, cardId);
  if (!code.length) {
    if (res.red === "green") return addTestsToReview({ projectDir, cardId, config, base, res }); // green is recorded by an add-tests card (its passing tests are the delivery), by a retry that only renames values (HU-6127) or by a card already met, in its first round or a retry after a rejection of its tests (HU-6237)
    if (res.correction) return addTestsToReview({ projectDir, cardId, config, base, res }); // HU-6423: another AI confirmed it and it passes on the committed code: nothing for a coder
    if (res.red !== "verified") return { stop: anomaly("kj could not verify that the tests fail: kj code takes only a proven red") };
    if (readContract(projectDir, cardId)?.passesNow) return addTestsToReview({ projectDir, cardId, config, base, res }); // HU-6262: red only without the card's code, they pass on the present code (or kj could not run them there): nothing for a coder
    const { legal } = await assertStep({ projectDir, cardId, step: "code", base, config });
    return legal && !handedAtHead(projectDir, cardId) ? { next: "code" } : { next: "code_retry", ...testerThreadsToCoder(projectDir, cardId) }; // threads handed over at this HEAD, or a table that refuses kj code (an open rejection), take the coder's retry
  }
  const foreign = await foreignBranch({ projectDir, cardId, config, base });
  if (foreign) return { stop: anomaly(`kj cannot attribute the repository's implementation changes (${code.join(", ")}) to ${cardId} nor launch their review: ${foreign}`) };
  stageWithWaiting(projectDir, cardId, deliveredPaths(projectDir, res)); // kj recorded them as the card's: staged even when unstaged code stops the chain; HU-6259: with the parts of a split that wait
  const route = unlessUnstaged(cardId, "review", codeIn(projectDir, cardId).unstaged);
  if (route.stop) return route;
  // HU-6366: the code is in the tree, so the round's tests run here: red ones never wait for the review to refuse them.
  return (await redRoundRoute({ projectDir, files: res.files.map((f) => f.path), diffTests, runTests })) ?? route;
}

/** HU-6366: a tester's retry refused because its tests cannot run goes back to the tester with that error; any other refusal stops. */
const refusedRound = (flags, error) => (flags.retry && cannotRun(error) ? toTester(splitRedTests(error)) : { stop: anomaly(error) });

export async function cycleTest({ config, flags, deps = {}, run }) {
  const [projectDir, cardId] = [config?.projectDir || process.cwd(), flags.card];
  const { provider: agent, model = null } = resolveTester(config);
  const hop = { command: CYCLE_COMMANDS[flags.retry ? "test_retry" : "test"](cardId), agent, model, base: flags.base ?? null };
  return stepOrAnomaly({ projectDir, cardId, hop, run: async () => {
    const res = await run();
    const disputed = res.ok && res.dispute ? disputeRoute(projectDir, cardId, res.dispute, res.ranBy ?? agent, res.ranModel) : null; // HU-5937: the tester disputes a thread as the coder does
    const refused = res.ok && res.cannotFix ? cannotFixRoute("tester", res.cannotFix) : null;
    const { outcome: said, ...route } = disputed ?? refused ?? (res.ok ? await afterTester({ projectDir, cardId, config, base: flags.base, res, diffTests: deps.diffTests, runTests: deps.runTests }) : refusedRound(flags, res.error));
    const written = res.greenFromStart ? "tests written, they pass from the start: the code already meets the card" : `tests written, red ${res.red}`; // HU-6237
    const outcome = said ?? (res.ok ? written : "failed");
    return { ...res, cycle: await cycleHop({ projectDir, cardId, launch: deps.launch, worked: res, hop: { ...hop, outcome }, ...route }) };
  } });
}

/** HU-6233: no path changed and no test was asked for: the coder committed its work itself or changed no file. In a cycle kj commit makes the commits after the review, so the way out sets the commit aside. */
const noFileChanged = () => anomaly("the coder changed no file in the tree: it may have committed its work itself, and in a cycle kj commit makes the commits after the review. Undo that commit with git reset --soft to the commit there was before the run, then run the review");

/** HU-6393: the coder's answer that it cannot fix a thread its brief held (`handed`), on its way to kj pr, or the anomaly that says why kj refuses it. A commit of its own is a change too. */
function coderCannotFix({ projectDir, said, handed, changed, head }) {
  const moved = headOf(projectDir) === head ? [] : ["a commit it made itself"];
  const problem = cannotFixProblem(said, { side: "coder", handed: new Set(handed), changed: [...changed, ...moved] });
  return problem ? { outcome: "failed", stop: anomaly(problem) } : cannotFixRoute("coder", said);
}

const fixedOutcome = ({ alreadyFixed = [], refusedFixed = [] }) => `${alreadyFixed.length} thread(s) answered as already fixed${refusedFixed.length ? `, ${refusedFixed.length} answer(s) refused` : ""}`;

/** HU-6351: the coder's route, whose hop carries the threads it answered as already fixed, whatever else the run did; with nothing else, they go to kj pr, where the reviewer checks them. */
function coderRoute({ config, ...ctx }) {
  const { projectDir, base, res, personOnly } = ctx;
  const sealed = personOnlyChanges(projectDir, personOnly); // HU-6430: whatever else the run did, nothing is staged nor launched
  const failedToo = res.ok ? "" : `. The run failed too: ${res.error}`;
  if (sealed.length) return { outcome: "failed", stop: anomaly(`the coder changed files that only a person may seal or approve: ${sealed.join(", ")}. kj staged nothing: undo those changes, also where the coder staged or committed them, or have the person seal or approve them${failedToo}`) };
  const fixed = res.ok ? fixedAnswers({ projectDir, output: res.output, handed: res.handed, base, config }) : null;
  const route = afterCoder({ ...ctx, fixed });
  return fixed ? { ...route, extra: { ...route.extra, ...fixed } } : route;
}

/** Where the coder's answer goes: Solomon on a dispute (an anomaly when it changed files), kj pr on a thread it cannot fix or with only `fixed` answers, else its files are staged with the tester's for the review, or for the tester on an export gap (an anomaly while other code stays unstaged). */
function afterCoder({ projectDir, cardId, agent, base, res, before, head, fixed }) {
  if (!res.ok) return { outcome: "failed", stop: anomaly(res.error) };
  const dispute = disputeIn(res.output);
  const changed = changedSince(projectDir, before);
  if (dispute && changed.length) return { outcome: "failed", stop: anomaly(`the coder's dispute against the ${dispute.against} came with file changes, and a dispute changes no file: ${changed.join(", ")}`) };
  if (dispute) return disputeRoute(projectDir, cardId, dispute, res.ranBy ?? agent, res.ranModel);
  const said = cannotFixIn(res.output);
  if (said) return coderCannotFix({ projectDir, said, handed: res.handed, changed, head });
  const asked = takeTestRequests({ projectDir, cardId, changed, output: res.output, dirty: new Set(before.keys()) }); // HU-6026: a test it had to change goes to the tester, never to the review
  if (asked?.failed) return { outcome: "failed", stop: anomaly(asked.failed) };
  if (asked?.dirty) return { outcome: "failed", stop: anomaly(`the coder edited tests that already had changes, and kj undid nothing: ${asked.dirty.join(", ")}. Commit or set aside their changes, then run the step again`) };
  if (!asked && !changed.length && fixed && headOf(projectDir) === head) return { outcome: fixedOutcome(fixed), next: "pr", ...(fixed.alreadyFixed && { extra: { answersOnly: true } }) }; // answersOnly: an outcome of its own, which stepOrAnomaly exits by
  if (!asked && !changed.length) return { outcome: "failed", stop: noFileChanged() };
  const kept = asked ? asked.kept : changed;
  const weakened = fewerAssertions(projectDir, kept, cardId);
  if (weakened.length) return { outcome: "failed", stop: anomaly(`the coder weakened existing tests, they lost assertions: ${weakened.join(", ")}`) };
  stageWithWaiting(projectDir, cardId, [...kept, ...contractPaths(projectDir, cardId)], bitsChangedSince(projectDir, before, kept)); // HU-6259: a rejected part's fix goes back with the parts that wait, and the review splits again
  if (asked) return { outcome: `${kept.length} file(s) changed, tests for the tester`, extra: { testRequest: asked.request }, ...unlessUnstaged(cardId, "test_retry", codeIn(projectDir, cardId).unstaged, base) };
  const gap = readGap(projectDir, cardId).length; // HU-5953: the tester covers the new exports before the review
  const untested = gap ? `, ${gap} new export(s) no test names` : "";
  return { outcome: `${changed.length} file(s) changed${untested}`, ...unlessUnstaged(cardId, gap ? "test_retry" : "review", codeIn(projectDir, cardId).unstaged, base) };
}

export async function cycleCode({ config, flags, deps = {}, run }) {
  const [projectDir, cardId] = [config?.projectDir || process.cwd(), flags.card];
  const { provider: agent, model } = resolveRole(config, "coder");
  const hop = { command: CYCLE_COMMANDS[flags.retry ? "code_retry" : "code"](cardId), agent, model, base: flags.base ?? null };
  return stepOrAnomaly({ projectDir, cardId, hop, run: async () => {
    const foreign = await foreignBranch({ projectDir, cardId, config, base: flags.base });
    const [before, head] = [treeSnapshot(projectDir), headOf(projectDir)];
    const personOnly = personOnlyMark(projectDir);
    const res = foreign ? { ok: false, error: `kj did not run ${cardId}'s coder: ${foreign}` } : await run();
    const { outcome, ...route } = coderRoute({ config, projectDir, cardId, agent, base: flags.base, res, before, head, personOnly });
    return { ...res, ok: outcome !== "failed", cycle: await cycleHop({ projectDir, cardId, launch: deps.launch, worked: res, hop: { ...hop, outcome }, ...route }) };
  } });
}

/** HU-5936: the card's recorded tests after its commit, run as kj test proves them red; kj cannot tell when the run errs. */
async function recordedTestsRun(projectDir, cardId, runTests) {
  const paths = (readContract(projectDir, cardId)?.files ?? []).map((f) => f.path);
  if (!paths.length) return { status: "none", paths };
  const res = await runTests({ projectDir, paths });
  return { ...res, status: res.error ? "unverified" : res.status, paths };
}

const unrun = ({ error }) => {
  const why = error ? ` (${error})` : ", it says why above";
  return `kj could not run the card's recorded tests${why}`;
};

// HU-6279: the tests of a round written over a recorded head that the commit left in the tree: the rest of a split round.
function roundRest(projectDir, cardId) {
  const contract = readContract(projectDir, cardId);
  return contract?.head ? contractFilesChangedSinceHead(projectDir, contract) : [];
}

/** HU-6259: whether the card's last split has no path left to commit while its recorded list still names some: the hop then records it empty, once. */
const splitDone = (projectDir, cardId) => Boolean(readCardEvents(projectDir, cardId).findLast((e) => e.waiting)?.waiting.length) && !waitingPaths(projectDir, cardId).length;

/** What follows the commit, and the end of a split with nothing left to commit, so that a later commit never stages an old split's paths. */
async function afterCommit({ projectDir, cardId, ...rest }) {
  const done = splitDone(projectDir, cardId);
  const route = await routeAfterCommit({ projectDir, cardId, ...rest });
  return done ? { ...route, extra: { ...route.extra, waiting: [] } } : route;
}

/** What follows the commit: failing recorded tests leave the card another delivery (kj code; a human once its PR is open, kj code --retry needs a note of what is left), else the PR. */
async function routeAfterCommit({ projectDir, cardId, sha, runTests }) {
  const tests = await recordedTestsRun(projectDir, cardId, runTests);
  const waiting = waitingPaths(projectDir, cardId); // HU-6259: the next part of a split goes to the review, whatever a partial commit's tests say
  if (waiting.length) { stageWithWaiting(projectDir, cardId, []); return { next: "review" }; }
  const { pr, warning } = await prOf(projectDir, readPrState);
  const open = pr?.state === "open";
  if (tests.status === "verified") {
    if (open || warning) return { stop: human(`commit ${sha} is made, but the card's recorded tests do not all pass (${tests.paths.join(", ")}) and ${open ? `its PR #${pr.number} is open` : warning}: kj code --retry needs a note of what is left`) };
    if (roundRest(projectDir, cardId).length) recordContractHead(projectDir, cardId, headOf(projectDir)); // HU-6279: the round's red is proven over this commit
    return { next: "code" };
  }
  if (tests.status === "unverified") return { stop: human(`commit ${sha} is made, but ${unrun(tests)}: run the card's recorded tests (${tests.paths.join(", ")}) before the pull request`) };
  if (warning) return { stop: human(`commit ${sha} is made, but the state of the PR is unknown (${warning}): find out whether one is open before the pull request`) };
  const rest = roundRest(projectDir, cardId);
  if (rest.length) { stageByName(projectDir, rest); return { next: "review" }; } // HU-6279: the rest of a split round goes to review before the PR
  return { next: "pr" }; // HU-5937: kj pr opens the pull request, or brings the open one up to date, and tends its review threads
}

/** kj commit --card <id> --cycle: its hop names the commiter that ran and the commit it made, then launches what follows the commit. */
export async function cycleCommit({ config, flags, deps = {}, run }) {
  const [projectDir, cardId] = [config?.projectDir || process.cwd(), flags.card];
  const { provider: agent, model = null } = resolveRole(config, COMMITER_ROLE);
  const hop = { command: CYCLE_COMMANDS.commit(cardId), agent, model, base: flags.base ?? null };
  return stepOrAnomaly({ projectDir, cardId, hop, run: async () => {
    const res = await run();
    const route = await afterCommit({ projectDir, cardId, sha: res.sha, runTests: deps.runTests });
    const worked = { ranBy: res.writtenBy.agent, ranModel: res.writtenBy.model };
    return { ...res, cycle: await cycleHop({ projectDir, cardId, launch: deps.launch, worked, hop: { ...hop, outcome: `committed ${res.sha}` }, ...route }) };
  } });
}
