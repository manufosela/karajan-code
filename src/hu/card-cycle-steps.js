// HU-5923 (ADR 0090, ADR 0087): what kj test and kj code launch next by their outcome (kj review and kj solomon: card-cycle-rulings.js).
// kj test → kj code, or the review when the tree holds the card's code (kj code --retry first, while a rejection has findings left for the
// coder); kj code → kj review --staged of the files it changed, kj test --retry on an export gap, or kj solomon on a dispute.
import { readGap } from "../commands/export-gap.js";
import { resolveRole, resolveTester } from "../config/role-resolver.js";
import { checkCardFirst } from "../review/card-first.js";
import { branchOf } from "../review/correction-rounds.js";
import { agentAnswerText, parseMaybeJsonString } from "../review/parser.js";
import { diffHash } from "../review/verdict-store.js";
import { readContract, testFiles, workingTreeFiles } from "../test/contract.js";
import { stagedPaths, treeChanges, unstagedPaths } from "../usage/tree-lines.js";
import { readCardEvents } from "./card-events.js";
import { assertStep } from "./step-gate.js";
import { takeTestRequests } from "./card-cycle-test-requests.js";
import { anomaly, changedSince, contractPaths, CYCLE_COMMANDS, cycleHop, fewerAssertions, stageByName, stagedDiff, stepArgs, stepOrAnomaly, treeSnapshot } from "./card-cycle.js";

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

/** Solomon's ruling on a test dispute, for the side that applies it (the tester on a retry, the coder after), or null; a chain's start does not hide it. */
export function rulingNote(projectDir, cardId) {
  const ruling = readCardEvents(projectDir, cardId).findLast((e) => !e.start)?.testRuling;
  return ruling ? `## Solomon's ruling on the coder's dispute of ${ruling.target ?? "the tests"}\n${ruling.outcome}: ${ruling.reasoning}` : null;
}

/** Whether a change is a note, a text file git does not track: nobody's work until someone stages it (a new JSON is no note, it may be config). */
const isNote = ({ status, path }, staged) => status === "A" && !staged.has(path) && /\.(?:md|txt|rst|adoc)$/i.test(path);

/** The implementation the tree changes or deletes (no note, and no test file by the rule kj code's checks use, HU-5953), and the part of it with changes that are not staged. */
function codeIn(projectDir, cardId) {
  const staged = new Set(stagedPaths(projectDir));
  const changed = treeChanges(projectDir, "HEAD").filter((c) => !isNote(c, staged)).map((c) => c.path);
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
async function foreignBranch({ projectDir, cardId, config }) {
  const branch = (await branchOf(projectDir)) ?? "HEAD";
  const { huId, reason, note } = await checkCardFirst({ config, projectDir, branch });
  if (huId?.toLowerCase() === cardId.toLowerCase()) return null;
  const whose = huId ? `is ${huId}'s` : `has no card kj can follow (${reason ?? note})`;
  return `the branch ${branch} ${whose}. Go on from a branch named after ${cardId} that holds only its work`;
}

/** Whether a rejection has findings left for the coder: the last hop that routed one recorded the staged diff they are on (null: none left), and the coder's delivery changes that diff. */
function coderPending(projectDir, cardId) {
  const routed = readCardEvents(projectDir, cardId).findLast((e) => e.coderPending !== undefined);
  return routed?.coderPending === diffHash(stagedDiff(projectDir));
}

/** An add-tests delivery that passes, with no code in the tree: on the card's own branch the tester's files are staged by name and go to the review. */
async function addTestsToReview({ projectDir, cardId, config, res }) {
  const foreign = await foreignBranch({ projectDir, cardId, config });
  if (foreign) return { stop: anomaly(`kj cannot attribute the tester's passing tests to ${cardId} nor launch their review: ${foreign}`) };
  stageByName(projectDir, [...res.files.map((f) => f.path), ...(res.retired ?? [])]);
  return { next: "review" };
}

/** Where the tester's delivery goes: the coder while a rejection has findings left for it; with no code in the tree, the coder on a verified red, or the review on an add-tests card's green; else the review of the card's code. */
async function afterTester({ projectDir, cardId, config, base, res }) {
  if (coderPending(projectDir, cardId)) return { next: "code_retry" }; // the tester's files stay unstaged: kj code --retry finds the rejection by the staged diff
  const { code, unstaged } = codeIn(projectDir, cardId);
  if (!code.length) {
    if (res.red === "green") return addTestsToReview({ projectDir, cardId, config, res }); // only an add-tests card records green: its passing tests are the delivery
    if (res.red !== "verified") return { stop: anomaly("kj could not verify that the tests fail: kj code takes only a proven red") };
    const { legal } = await assertStep({ projectDir, cardId, step: "code", base, config });
    return { next: legal ? "code" : "code_retry" }; // over code already delivered (a later round, an open PR) the card's table takes a retry
  }
  const foreign = await foreignBranch({ projectDir, cardId, config });
  if (foreign) return { stop: anomaly(`kj cannot attribute the repository's implementation changes (${code.join(", ")}) to ${cardId} nor launch their review: ${foreign}`) };
  stageByName(projectDir, [...res.files.map((f) => f.path), ...(res.retired ?? [])]); // kj recorded them as the card's: staged even when unstaged code stops the chain
  return unlessUnstaged(cardId, "review", unstaged);
}

export async function cycleTest({ config, flags, deps = {}, run }) {
  const [projectDir, cardId] = [config?.projectDir || process.cwd(), flags.card];
  const { provider: agent, model = null } = resolveTester(config);
  const hop = { command: CYCLE_COMMANDS[flags.retry ? "test_retry" : "test"](cardId), agent, model, base: flags.base ?? null };
  return stepOrAnomaly({ projectDir, cardId, hop, run: async () => {
    const res = await run();
    const route = res.ok ? await afterTester({ projectDir, cardId, config, base: flags.base, res }) : { stop: anomaly(res.error) };
    const outcome = res.ok ? `tests written, red ${res.red}` : "failed";
    return { ...res, cycle: await cycleHop({ projectDir, cardId, launch: deps.launch, worked: res, hop: { ...hop, outcome }, ...route }) };
  } });
}

/** Where the coder's answer goes: Solomon on a dispute (an anomaly when it changed files), else its files are staged with the tester's for the review, or for the tester on an export gap (an anomaly while other code stays unstaged). */
function afterCoder({ projectDir, cardId, agent, base, res, before }) {
  if (!res.ok) return { outcome: "failed", stop: anomaly(res.error) };
  const dispute = disputeIn(res.output);
  const changed = changedSince(projectDir, before);
  if (dispute && changed.length) return { outcome: "failed", stop: anomaly(`the coder's dispute against the ${dispute.against} came with file changes, and a dispute changes no file: ${changed.join(", ")}`) };
  if (dispute) return { outcome: `dispute against the ${dispute.against}`, next: "solomon", extra: { dispute: { ...dispute, by: res.ranBy ?? agent } } };
  const asked = takeTestRequests({ projectDir, cardId, changed, output: res.output, dirty: new Set(before.keys()) }); // HU-6026: a test it had to change goes to the tester, never to the review
  if (asked?.failed) return { outcome: "failed", stop: anomaly(asked.failed) };
  if (asked?.dirty) return { outcome: "failed", stop: anomaly(`the coder edited tests that already had changes, and kj undid nothing: ${asked.dirty.join(", ")}. Commit or set aside their changes, then run the step again`) };
  if (!changed.length && !asked) return { outcome: "no change", stop: anomaly("kj code left the card's state unchanged: the coder changed no file") };
  const kept = asked ? asked.kept : changed;
  const weakened = fewerAssertions(projectDir, kept, cardId);
  if (weakened.length) return { outcome: "failed", stop: anomaly(`the coder weakened existing tests, they lost assertions: ${weakened.join(", ")}`) };
  stageByName(projectDir, [...new Set([...kept, ...contractPaths(projectDir, cardId)])]);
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
    const foreign = await foreignBranch({ projectDir, cardId, config });
    const before = treeSnapshot(projectDir);
    const res = foreign ? { ok: false, error: `kj did not run ${cardId}'s coder: ${foreign}` } : await run();
    const { outcome, ...route } = afterCoder({ projectDir, cardId, agent, base: flags.base, res, before });
    return { ...res, ok: outcome !== "failed", cycle: await cycleHop({ projectDir, cardId, launch: deps.launch, worked: res, hop: { ...hop, outcome }, ...route }) };
  } });
}
