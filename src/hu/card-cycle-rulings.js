// HU-5923 (ADR 0090, ADR 0087): what kj review and kj solomon launch next by their verdict (kj test and kj code: card-cycle-steps.js).
// kj review → commit, kj test --retry, kj code --retry or, after 3 cycles, kj solomon; kj solomon follows its ruling or stops for a human.
import { resolveRole } from "../config/role-resolver.js";
import { latestOfBranch, loopOfBranch, SOLOMON_AFTER_REJECTIONS } from "../review/correction-rounds.js";
import { sectionPaths } from "../review/diff-facts.js";
import { GATE_REVIEWERS } from "../review/gate-reviewers.js";
import { diffHash } from "../review/verdict-store.js";
import { printable } from "../trust/sensitive.js";
import { stagedDiffWith, stagedPaths, unstagedPaths } from "../usage/tree-lines.js";
import { readCardEvents } from "./card-events.js";
import { redTestsRoute } from "./card-cycle-red-tests.js";
import { anomaly, contractPaths, CYCLE_COMMANDS, cycleHop, human, stageByName, stagedDiff, stepOrAnomaly, unstageByName, waitingPaths } from "./card-cycle.js";
import { codeIn } from "./card-cycle-steps.js";

const OFF_CYCLE = { lane: "--lane", range: "--range", check: "--check", installGate: "--install-gate", prune: "--prune", thirdParty: "--third-party", publishPr: "--publish-pr", verifyPr: "--verify-pr" };
/** --cycle goes on from the staged diff of the card's own lane, whose events and next step it writes: refused with a flag that runs anything else, and in kj review without --staged, before the flags pick what runs. */
export function assertCycleOnStaged(command, flags = {}) {
  if (!flags.cycle) return;
  const other = Object.keys(OFF_CYCLE).find((flag) => flags[flag]);
  if (other) throw new Error(`${command} --cycle takes no ${OFF_CYCLE[other]}: run it from the card's own lane, on its staged diff`);
  if (command === "kj review" && !flags.staged) throw new Error("kj review --cycle needs --staged: it goes on from the review of the card's staged diff");
}

/** The coder's dispute the last hop took to Solomon and no ruling answered yet, or null. */
export const pendingDispute = (events) => {
  const last = events.at(-1);
  return last?.dispute && !last.stop ? last.dispute : null;
};

const findingKey = (issue) => `${issue.file ?? ""}\n${String(issue.description ?? "").trim()}`;

/**
 * The retry the deciding findings call for, the tester's before the coder's. The hop records in `coderPending` the staged diff the coder
 * still has findings on (a new approach is its whole task), so that kj test --retry goes on to the coder before the review; null with none.
 */
function retryRoute(projectDir, cardId, record, deciding) {
  const tests = new Set(contractPaths(projectDir, cardId));
  const forCoder = record.arbitration?.ruling === "new_approach" || (record.issues ?? []).some((i) => !tests.has(i.file));
  const next = deciding.some((i) => tests.has(i.file)) ? "test_retry" : "code_retry";
  return { next, extra: { coderPending: forCoder ? diffHash(stagedDiff(projectDir)) : null } };
}

/** Where a rejected review goes: a human on a finding Solomon already ruled on for the reviewer, Solomon after 3 cycles, else a retry. */
async function afterRejection(projectDir, cardId, record) {
  const issues = record.issues ?? [];
  const ruled = new Set(readCardEvents(projectDir, cardId).flatMap((e) => e.ruledForReviewer ?? []));
  const again = issues.find((i) => ruled.has(findingKey(i)));
  if (again) return { stop: human(`the reviewer rejects again the finding Solomon ruled on: ${again.description}`) };
  const { loop } = await loopOfBranch(projectDir);
  return loop.length >= SOLOMON_AFTER_REJECTIONS ? { next: "solomon" } : retryRoute(projectDir, cardId, record, issues);
}

/** Why kj cannot go on (`doing` says with what) while a staged file also has changes that are not staged, or null. */
function mixedReason(projectDir, doing) {
  const unstaged = new Set(unstagedPaths(projectDir));
  const mixed = stagedPaths(projectDir).filter((path) => unstaged.has(path));
  return mixed.length ? `kj cannot ${doing}: these staged files also have changes that are not staged, their index and working copy differ: ${mixed.map(printable).join(", ")}. Stage them whole or set those changes aside, then run kj review --staged --cycle` : null;
}

/**
 * HU-6259: a size refusal kj can split in whole files: once no staged path differs from its working copy, the rest leaves the index
 * by name (the working copy keeps it) and the first part goes to the review again; the hop records the paths that wait and, HU-6430,
 * the executable bits git would not stage again by itself.
 */
function splitRoute(projectDir, { first, rest }, why) {
  const mixed = mixedReason(projectDir, `split the staged diff refused for ${why}`);
  if (mixed) return { stop: anomaly(mixed) };
  const waitingBits = unstageByName(projectDir, rest);
  return { outcome: `refused for ${why}, split: ${first.map(printable).join(", ")} first`, next: "review", extra: { waiting: rest, ...(waitingBits.length && { waitingBits }) } };
}

/** The gates that propose a split in whole files, and what each refuses the diff for. */
const SPLIT_GATES = { "pr-size": "size", "prompt-size": "the reviewer prompts" };

/** Where a verdict goes: the commit when approved, a split when the size gate proposes one, red tests their own way, an anomaly when a gate refused before any reviewer read the diff, else its findings' way. */
async function afterReview(projectDir, cardId, record) {
  if (record.verdict === "approved") return { next: "commit" };
  if (Object.hasOwn(SPLIT_GATES, record.reviewer) && record.proposal) return splitRoute(projectDir, record.proposal, SPLIT_GATES[record.reviewer]);
  if (record.reviewer === "diff-tests") return redTestsRoute(projectDir, record);
  const byGate = GATE_REVIEWERS.has(record.reviewer) || record.reviewer === "card-flow";
  const why = [record.issues?.[0]?.description ?? "no reason given", ...(record.split ?? [])].join("; ");
  return byGate ? { stop: anomaly(`${record.reviewer} refused: ${why}`) } : afterRejection(projectDir, cardId, record);
}

const sectionsOf = (diff) => String(diff ?? "").split(/^(?=diff --git )/m).map((section) => section.trimEnd()).filter(Boolean);

/**
 * HU-6364: the files that staging `leftOut` would bring in other than as the rejected diff held them: each section it adds to the
 * staged diff has to be one of that diff's, byte for byte. A large generated file, summarized there, is proven only with the whole diff back.
 */
function notAsRejected(projectDir, leftOut, last) {
  const would = stagedDiffWith(projectDir, leftOut);
  if (diffHash(would) === last.diffHash) return [];
  const known = new Set([...sectionsOf(last.diff), ...sectionsOf(stagedDiff(projectDir))]);
  return [...new Set(sectionsOf(would).filter((section) => !known.has(section)).flatMap(sectionPaths))];
}

/**
 * HU-6364: a card whose last review left files out by the prompt limit, nothing split yet: the files of that diff that are not
 * staged are the card's and go back to the index, but only as that diff held them. Returns null, or why the chain stops with the index as it was.
 */
async function takeLeftOut(projectDir, cardId) {
  if (waitingPaths(projectDir, cardId).length) return null;
  const last = await latestOfBranch(projectDir);
  // The review of a committed range says nothing of what was staged.
  if (last?.verdict !== "rejected" || last.range || !Object.values(last.coverage?.unreviewedReasons ?? {}).includes("batch-cap")) return null;
  const reviewed = new Set(sectionsOf(last.diff).flatMap(sectionPaths));
  const stray = codeIn(projectDir, cardId).unstaged.filter((path) => !reviewed.has(path));
  if (stray.length) return `the review would miss implementation changes that are not staged and were not in the rejected diff: ${stray.map(printable).join(", ")}. Stage the card's files by name, then run kj review --staged --cycle`;
  const whole = new Set(stagedPaths(projectDir)).difference(new Set(unstagedPaths(projectDir)));
  const leftOut = waitingPaths(projectDir, cardId, [...reviewed]).filter((path) => !whole.has(path));
  if (!leftOut.length) return null;
  const doing = "stage the rest of the rejected diff again";
  const mixed = mixedReason(projectDir, doing);
  if (mixed) return mixed;
  const changed = notAsRejected(projectDir, leftOut, last);
  if (changed.length) return `kj cannot ${doing}: these files changed after that review, or kj cannot prove they did not: ${changed.map(printable).join(", ")}. Stage by name what the card takes or set it aside, then run kj review --staged --cycle`;
  stageByName(projectDir, leftOut, { force: true });
  return null;
}

export async function cycleReview({ config, deps = {}, cardId, run }) {
  const projectDir = config?.projectDir || process.cwd();
  const { provider: agent, model } = resolveRole(config, "reviewer");
  const hop = { command: CYCLE_COMMANDS.review(cardId), agent, model };
  return stepOrAnomaly({ projectDir, cardId, hop, run: async () => {
    const why = await takeLeftOut(projectDir, cardId);
    if (why) return { verdict: "rejected", reason: why, cycle: await cycleHop({ projectDir, cardId, launch: deps.launch, hop: { ...hop, outcome: "failed" }, stop: anomaly(why) }) };
    const record = await run();
    const { outcome = record.verdict, ...route } = await afterReview(projectDir, cardId, record);
    const worked = { ranBy: record.reviewer, ranModel: record.model };
    return { ...record, cycle: await cycleHop({ projectDir, cardId, launch: deps.launch, worked, hop: { ...hop, outcome }, ...route }) };
  } });
}

/** The position Solomon hears: the coder's dispute or, with none, the cycles it answered, for him to rule on the reviewer's findings. */
async function positionOf(projectDir, cardId, dispute) {
  if (dispute) return `The coder (${dispute.by}) disputes the reviewer's finding ${dispute.finding ?? ""}: ${dispute.position}`;
  const { loop } = await loopOfBranch(projectDir);
  return `kj's card cycle on ${cardId}: the coder answered ${loop.length} rejected review(s); its delivery is its position against the reviewer's findings. Rule for one side, or ask for human review with your recommendation.`;
}

/**
 * The route when the tester already answered and its files wait unstaged for the coder's: its findings are not sent to it again
 * and, with none left for the coder, its answer is staged for the review, never left out of the commit. It answered when the open
 * chain holds a kj test --retry hop after its last kj review hop: any other unstaged edit of its files leaves the route as it was.
 */
function withTesterAnswer(projectDir, cardId, route) {
  const [review, retry] = [CYCLE_COMMANDS.review(cardId), CYCLE_COMMANDS.test_retry(cardId)];
  const last = readCardEvents(projectDir, cardId).findLast((e) => e.stop || (!e.start && [review, retry].includes(e.command)));
  const answered = last?.command === retry && !last.stop;
  const tests = new Set(contractPaths(projectDir, cardId));
  const answer = unstagedPaths(projectDir).filter((path) => tests.has(path));
  if (!answered || !answer.length || route.next === "code_retry") return route;
  if (route.extra?.coderPending) return { ...route, next: "code_retry" };
  stageByName(projectDir, answer);
  return { ...route, next: "review" };
}

const TEST_RULINGS = { approve: "the coder is right, the tester fixes the test", reject: "the test stands, the coder makes it pass" };

/** His ruling on tests as the hop keeps it, for the side that applies it (rulingNote). */
const testRuling = (res, target = null) => ({ testRuling: { target, outcome: TEST_RULINGS[res.ruling], reasoning: res.reasoning, ...(res.same_ai ? { same_ai: res.same_ai } : {}) } });

/** HU-6366: where his ruling on red tests goes: the tester fixes them, shown their output, or the coder makes them pass or takes the new approach, which the verdict carries. Never the commit: their gate stays closed until they pass. */
function afterRedTestsRuling(res) {
  if (res.ruling !== "approve") return { next: "code_retry", extra: TEST_RULINGS[res.ruling] ? testRuling(res) : {} };
  const output = res.record.issues.map((issue) => issue.description).join("\n");
  return { next: "test_retry", extra: { coderPending: null, redTests: { tester: output }, ...testRuling(res) } };
}

/** Where Solomon's ruling on a review goes: the commit or a review of the staged diff, a retry of the side that must answer, or a human. */
function afterReviewRuling(projectDir, cardId, res, finding) {
  if (res.reports) return { stop: human(res.reasoning) };
  if (!res.record) return { stop: anomaly(res.reasoning) };
  if (res.ruling === "human") return { stop: human(res.reasoning, res.recommendation) };
  if (res.record.reviewer === "diff-tests") return afterRedTestsRuling(res);
  if (res.ruling === "approve" && !res.remaining?.length) return withTesterAnswer(projectDir, cardId, { next: res.record.diffHash === res.stagedHash ? "commit" : "review" });
  // A partial approval dismisses the disputed finding: only the ones that remain are open, and they choose the retry. Any other ruling keeps them all open, and the disputed one chooses.
  const open = (res.record.issues ?? []).filter((i) => res.ruling !== "approve" || res.remaining.includes(i.id));
  const deciding = open.filter((i) => res.ruling === "approve" || !finding || i.id === finding);
  const { next, extra } = retryRoute(projectDir, cardId, { ...res.record, issues: open }, deciding);
  const ruled = res.ruling === "reject" ? { ruledForReviewer: deciding.map(findingKey) } : {};
  return withTesterAnswer(projectDir, cardId, { next, extra: { ...extra, ...ruled } });
}

/** Where his ruling on a test goes: the tester fixes it, or the coder's step that disputed it runs again; a human on any other. */
function afterTestRuling(cardId, { command, dispute }, res) {
  if (!TEST_RULINGS[res.ruling]) return { stop: human(res.reasoning, res.recommendation) };
  const again = command === CYCLE_COMMANDS.code(cardId) ? "code" : "code_retry";
  return { next: res.ruling === "approve" ? "test_retry" : again, extra: testRuling(res, dispute.target) };
}

/**
 * Solomon's outcome with what he rules on, the finding's id or the tester's file as its contract names it (never in the
 * coder's own words): the outcome is part of the card's state, and rulings on two findings are not the same state.
 */
function rulingOutcome(projectDir, cardId, ruling, dispute, finding) {
  const on = dispute?.against === "tester" ? contractPaths(projectDir, cardId).find((path) => path === dispute.target) : finding;
  return on ? `ruling ${ruling} on ${on}` : `ruling ${ruling}`;
}

export async function cycleSolomon({ config, flags, deps = {}, cardId, run, testDispute }) {
  const projectDir = config?.projectDir || process.cwd();
  const { provider: agent, model } = resolveRole(config, "solomon");
  const hop = { command: CYCLE_COMMANDS.solomon(cardId), agent, model };
  const events = readCardEvents(projectDir, cardId);
  const dispute = pendingDispute(events);
  const onTester = dispute?.against === "tester";
  const finding = dispute?.finding ?? flags.finding; // the one he rules on (none: the whole review), the same id for the arbitration, the event and the route
  return stepOrAnomaly({ projectDir, cardId, hop, run: async () => {
    const res = onTester ? await testDispute(dispute) : await run({ ...flags, position: await positionOf(projectDir, cardId, dispute), finding });
    const route = onTester ? afterTestRuling(cardId, events.at(-1), res) : afterReviewRuling(projectDir, cardId, res, finding);
    const outcome = rulingOutcome(projectDir, cardId, res.ruling, dispute, finding);
    return { ...res, cycle: await cycleHop({ projectDir, cardId, launch: deps.launch, worked: { ranBy: res.solomon }, hop: { ...hop, outcome }, ...route }) };
  } });
}
