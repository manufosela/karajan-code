// HU-6366 (ADR 0090): red tests of the staged diff are work of the card's cycle, never its end. A test that cannot run
// goes back to the tester; one that runs and fails goes to the coder's retry, and counts as a rejection of the branch.
import { stripVTControlCharacters } from "node:util";
import { branchOf, latestOfBranch, loopOfBranch, SOLOMON_AFTER_REJECTIONS } from "../review/correction-rounds.js";
import { diffTestFiles, groupByPackage } from "../review/diff-tests-gate.js";
import { diffHash, loadVerdict, saveVerdict } from "../review/verdict-store.js";
import { unprovenIn } from "../review/vitest-evidence.js";
import { splitSupport } from "../test/support-files.js";
import { human, stagedDiff } from "./card-cycle.js";
import { readCardEvents } from "./card-events.js";

// The line that opens a test file's part of the output: "<file>: …", " FAIL  <file> …", "<file> > <test>" (that test ran), pytest's "ERROR <file>". A frame ("<file>:5:18") or an indented line opens none.
const FILE_HEADER = /^ ?(?:(FAIL|✗|×|❯|(?:_+ )?ERROR(?: collecting)?)\s+)?(?:\|[^|]*\|\s+)?([^\s:|]+\.(?:[cm]?[jt]sx?|py|go|rb|php|java|kt|rs|cs|dart|swift))(?=$|[\s[(]|:\s)( > )?/;
// How jest and pytest say that no test ran, read only in an output that names no file.
const NO_TEST_RAN = /^(?:Tests: +0 total|=+ no tests ran in |ImportError while loading conftest )/m;
// The error that stopped a file comes under vitest's FAIL (a failed hook's does too) or jest's "Test suite failed to run", after the file's name, the report's "failed to run" and the error's class. An assertion's class or detail is no such error.
const ABOVE_ERROR = /^(?:(?:.*\n)*? {2}● Test suite failed to run\s+| ?FAIL .*\n\s*)/;
const BEFORE_ERROR = /^(?:failed to run: |(?!AssertionError|Expected|Received|SyntaxError|ImportError|ModuleNotFoundError)[^\s:]+: )*/;
const MISSING = /^(?:Cannot find (?:module|package) |Failed to (?:load|resolve) |(?:ImportError|ModuleNotFoundError):)/;
const SYNTAX = /^(?:SyntaxError:|Failed to parse |Parse failure:|Transform failed|Jest encountered an unexpected token|(?=\S*(?:test|spec))\S+ - error TS)/;
const NOT_RUN = /^(?:not run:|insufficient evidence|the tester's tests do not run|No test suite found|Your test suite must contain)/;

/** Whether a part says that its file did not load: a missing module, a syntax error or no test in it. Any other error is a failure, and so is what a test that ran prints. */
function didNotLoad({ file, mark, test, header, lines }) {
  if (test) return false;
  const said = mark === "FAIL" ? lines.join("\n") : header; // what follows any other header may be the cut end of another test's output
  const error = said.replace(ABOVE_ERROR, "").replace(BEFORE_ERROR, "");
  return /^ERROR \S+$/.test(said) || (!file && NO_TEST_RAN.test(said)) || [MISSING, SYNTAX, NOT_RUN].some((kind) => kind.test(error)); // pytest's summary line ends at the file only for an import or a syntax error
}

const sameFile = (a, b) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
/**
 * The test file a name in the output is, or undefined for one with no part in it. A finding names its red files above the output, from the project's root, and only they have a part
 * in it: what a test prints of another run (its files, its gate's lines) is that test's. The runner names them from their package: of two that end alike, it is the closest in length.
 */
function fileOf(name, named) {
  if (!named.length) return diffTestFiles([name])[0];
  const far = (file) => Math.abs(file.length - name.length);
  return named.filter((file) => sameFile(file, name)).toSorted((a, b) => far(a) - far(b))[0];
}

/** The gate's output cut by the test file each part is about, which its first line names from the project's root; a text that names none is one part, read whole. */
function blocksOf(description) {
  const text = stripVTControlCharacters(String(description ?? ""));
  const blocks = [{ file: "", mark: "FAIL", lines: [] }];
  for (const line of text.split("\n")) {
    const unproven = text.endsWith(line) && unprovenIn(line); // the gate says it last
    const [, mark, name, test] = FILE_HEADER.exec(line) ?? [];
    const file = name && fileOf(name, diffTestFiles(blocks[0].lines.join(" ").split(/,? /)));
    const header = file ? line.replace(name, () => file) : line;
    if (unproven) blocks.push(...unproven.map((u) => ({ file: u.file, header: u.state, lines: [`${u.file}: ${u.state}`] })));
    else if (file) blocks.push({ file, mark, test, header, lines: [header] });
    else blocks.at(-1).lines.push(line);
  }
  return blocks.length > 1 ? blocks.slice(1) : blocks;
}

const textOf = (blocks) => blocks.map((block) => block.lines.join("\n")).join("\n") || null;

/** The output of the tests that cannot run (`unrun`, null with none) and of the ones that run and fail (`failing`). */
export function splitRedTests(description) {
  const blocks = blocksOf(description);
  const broken = blocks.filter(didNotLoad);
  const isBroken = ({ file, test }) => !test && broken.some((other) => file === other.file);
  return { unrun: textOf(blocks.filter(isBroken)), failing: textOf(blocks.filter((block) => !isBroken(block))) };
}

/** Whether an error says a test cannot run: a missing module, a syntax error, a run that ran none of its files. */
export const cannotRun = (error) => splitRedTests(error).unrun !== null;

/** To the tester, with the output of what cannot run; what fails waits and is run again once the tester answers. */
export const toTester = ({ unrun, failing }) => ({ next: "test_retry", extra: { coderPending: null, redTests: { tester: unrun, ...(failing && { coder: failing }) } } });

/** The rejection of the staged diff, kept as the branch's own, so the return to the coder counts towards Solomon. With its category, no word of the output reads as a security finding of the loop. */
async function countReturn(projectDir, diff, issues) {
  const held = (await loadVerdict(projectDir, diffHash(diff)))?.heldRuling;
  const red = issues.map((issue) => ({ category: "correctness", ...issue }));
  const rejection = { verdict: "rejected", reviewer: "diff-tests", issues: red, unanchored: [], branch: await branchOf(projectDir) };
  await saveVerdict(projectDir, diff, { ...rejection, ...(held && { heldRuling: held }) });
}

/** The findings' red tests, each finding split on its own: a run names its files from its package, and two packages may have a test at the same path. With `ran`, its runner's report says that every file ran: nothing to look for. */
function splitIssues(issues) {
  const parts = issues.map(({ ran, description }) => (ran ? { unrun: null, failing: description } : splitRedTests(description)));
  const joined = (side) => parts.map((part) => part[side]).filter(Boolean).join("\n") || null;
  return { unrun: joined("unrun"), failing: joined("failing") };
}

const filesOf = (issues) => new Set(issues.flatMap(({ description }) => blocksOf(description).map((block) => block.file)));

/** Whether the branch's last word is Solomon's, that the coder makes one of these tests pass: he answered, and it is red again. */
async function ruledForTests(projectDir, issues) {
  const last = await latestOfBranch(projectDir);
  const { ruling, solomon, reports } = last?.arbitration ?? {};
  const stand = last?.reviewer === "diff-tests" && ruling === "reject" && solomon && !reports; // with the loop's reports a person already decided
  return Boolean(stand) && !filesOf(last.issues).isDisjointFrom(filesOf(issues));
}

/**
 * Where the diff-tests gate's rejection goes: the tester, else the coder's retry or, at the third rejection, Solomon; a person on a test he already ruled on for the tests,
 * as on a reviewer's finding. Nothing waits for the coder (coderPending): a tester's round in between runs the tests again.
 */
export async function redTestsRoute(projectDir, { issues }) {
  const output = issues.map((issue) => issue.description).join("\n");
  const split = splitIssues(issues);
  if (split.unrun) return toTester(split.failing ? split : { unrun: output }); // whole when nothing fails: a runner may give the error above the line that names the file
  const ruled = await ruledForTests(projectDir, issues); // read before this return is counted
  await countReturn(projectDir, stagedDiff(projectDir), issues);
  const extra = { coderPending: null, redTests: { coder: output } };
  if (ruled) {
    const named = issues.map((issue) => issue.description.split("\n")[0]).join("; "); // each finding's first line names its files
    return { stop: human(`the tests are red again after Solomon ruled that the coder must make them pass: ${named}`), extra };
  }
  const { loop } = await loopOfBranch(projectDir);
  return { next: loop.length >= SOLOMON_AFTER_REJECTIONS ? "solomon" : "code_retry", extra };
}

// How a runner of kj test's says that a test file did not load. A build that fails says no such thing: it may be the code's, or the machine's.
const NOT_LOADED = /failed to load|does not exist yet or is not installed/;

/**
 * One package's tests the gate did not run, run as kj test runs them: one finding that names them first, as the gate's do, with a line per file, which all share the run;
 * none while they pass or kj cannot tell. With one that does not run, the gate's note goes along: it says why the gate left it out.
 */
async function packageIssues({ projectDir, paths, note, runTests }) {
  const { status, reason, error = NOT_LOADED.test(reason) ? reason : null, output } = await runTests({ projectDir, paths });
  if (!error && status !== "verified") return [];
  const [verb, state] = error ? ["do not run", `insufficient evidence: ${error}`] : ["fail", "its run has failed tests"];
  const summary = `${paths.length} test file(s) of the diff ${verb} with kj test: ${paths.join(", ")}`;
  return [{ severity: "high", ran: !error, description: [summary, ...paths.map((file) => `${file}: ${state}`), error && note, output].filter(Boolean).join("\n") }];
}

/** Each package's tests in a run of their own, as the gate does: asked together, kj test gives the verdict of the packages whose files ran, and one that ran none is lost in it (HU-6250). */
async function unrunIssues({ projectDir, unrun, ...rest }) {
  if (!unrun.length) return [];
  const issues = [];
  for (const { repoFiles } of groupByPackage(projectDir, unrun)) issues.push(...await packageIssues({ projectDir, paths: repoFiles, ...rest }));
  return issues;
}

const cannotTell = async () => ({ status: "unverified" }); // the kj test command passes its runner; a caller with none cannot tell

/**
 * Where a tester's round over the card's code goes while one of its tests is red, or null with none. The gate runs them, and kj test's own runner, which
 * knows more languages, the ones the gate did not run: one that does not run there either goes to the tester with the reason, one that fails to the coder.
 * When kj cannot tell (no runner, a build that fails), the review goes on as before: the gate's note tells its reviewer, and the run after the commit stops for a person.
 */
export async function redRoundRoute({ projectDir, files, diffTests, runTests = cannotTell }) {
  const { rejection, note, unrun = [] } = await diffTests({ projectDir, liveFiles: splitSupport(projectDir, files).tests, withUnrun: true });
  const issues = [...(rejection?.issues ?? []), ...await unrunIssues({ projectDir, unrun, note, runTests })];
  return issues.length ? redTestsRoute(projectDir, { issues }) : null;
}

/** The red tests that are the tester's findings, or null: the ones that cannot run or, with a ruling of Solomon's, the ones that fail and he says are wrong. */
export function redTestsNote(projectDir, cardId) {
  const { redTests, testRuling } = readCardEvents(projectDir, cardId).findLast((e) => !e.start) ?? {};
  const why = testRuling ? "fail, and Solomon ruled that the tests are wrong" : "cannot run";
  return redTests?.tester ? `## These tests of the card ${why}: fix them\n${redTests.tester}` : null;
}
