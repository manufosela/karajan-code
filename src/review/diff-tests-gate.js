// HU-4870 (KJC-TSK-1761): kj review --staged runs the diff's own test files before the reviewer;
// a red one ends the review in a rejection without calling the model.
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { runCommand } from "../utils/process.js";
import { playwrightMatcher } from "./playwright-specs.js";
import { detectTestFramework, TEST_PATTERNS_BY_LANGUAGE } from "../utils/project-detect.js";

const TAIL_LINES = 40;
const MAX_OUTPUT_CHARS = 3000;
const TEST_PATTERNS = [...new Set(Object.values(TEST_PATTERNS_BY_LANGUAGE).flat())].filter((p) => !p.startsWith("#["));
const DATA_OR_DOC = new Set(
  ".json .jsonc .json5 .yml .yaml .toml .xml .md .mdx .txt .csv .tsv .snap .html .htm .css .png .jpg .jpeg .gif .svg .webp .ico .pdf .zip .har .log".split(" "),
);

/** The files of the diff that are tests, in their order. */
export function diffTestFiles(files) {
  return files.filter((file) => {
    const rooted = `/${file}`;
    // Under e2e/, data and docs are no tests, whatever their name.
    if (rooted.includes("/e2e/") && DATA_OR_DOC.has(path.extname(file).toLowerCase())) return false;
    return TEST_PATTERNS.some((pattern) => rooted.includes(pattern));
  });
}

function runnerFor({ framework, language }) {
  if (framework === "vitest") return { name: "vitest", command: "npx", args: ["vitest", "run"], listArgs: ["vitest", "list", "--filesOnly"] };
  if (framework === "jest") return { name: "jest", command: "npx", args: ["jest"], listArgs: ["jest", "--listTests"] };
  if (framework === "pytest" || language === "python") return { name: "pytest", command: "python", args: ["-m", "pytest"] };
  return null;
}

// vitest prefixes each listed path with "[project] " when the config declares projects.
const PROJECT_LABEL = /^\[[^\]]*\]\s+/;

/** The absolute path with symlinks resolved: jest lists real paths. */
function canonical(dir, file) {
  const absolute = path.resolve(dir, file);
  return existsSync(absolute) ? realpathSync(absolute) : absolute;
}

/**
 * Which files the runner's default config includes, asked before running: no test can fake it (HU-5084).
 * With no listing, or a failed one, every file counts as included; a failed one is said.
 */
async function inclusionFilter({ name, command, listArgs }, { dir, files }, run) {
  const everyFile = () => true;
  if (!listArgs) return { isIncluded: everyFile };
  const asked = await run(command, [...listArgs, ...files], { cwd: dir });
  if (asked.exitCode !== 0) return { isIncluded: everyFile, listingFailure: listingFailureNote(name, asked) };
  const lines = (asked.stdout ?? "").split("\n").map((line) => line.trim().replace(PROJECT_LABEL, ""));
  const listed = new Set(lines.filter(Boolean).map((line) => canonical(dir, line)));
  return { isIncluded: (file) => listed.has(canonical(dir, file)) };
}

const joinedOutput = ({ stdout = "", stderr = "" }) => `${stdout}\n${stderr}`.trim();

function listingFailureNote(runnerName, output) {
  const [firstLine] = joinedOutput(output).split("\n");
  return `could not ask ${runnerName} which files its config includes (${firstLine.trim() || "no output"}): ran them all`;
}

function outputTail(output) {
  const tail = joinedOutput(output).split("\n").slice(-TAIL_LINES).join("\n");
  return tail.length > MAX_OUTPUT_CHARS ? tail.slice(-MAX_OUTPUT_CHARS) : tail;
}

const PACKAGE_MARKERS = ["package.json", "pyproject.toml"];

/** The repo-relative dir (posix, "" for the root) of the nearest package holding the file, not past the root. */
function packagePrefix(projectDir, file) {
  const segments = path.posix.dirname(file).split("/").filter((s) => s && s !== ".");
  if (segments.includes("..")) return "";
  for (let i = segments.length; i > 0; i -= 1) {
    const prefix = segments.slice(0, i).join("/");
    if (PACKAGE_MARKERS.some((marker) => existsSync(path.join(projectDir, prefix, marker)))) return prefix;
  }
  return "";
}

/** The test files grouped by package, groups and files in order of first appearance. */
function groupByPackage(projectDir, files) {
  const groups = new Map();
  for (const file of files) {
    const prefix = packagePrefix(projectDir, file);
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(file);
  }
  return [...groups].map(([prefix, repoFiles]) => ({
    dir: prefix ? path.join(projectDir, prefix) : projectDir,
    repoFiles,
    files: prefix ? repoFiles.map((file) => file.slice(prefix.length + 1)) : repoFiles,
  }));
}

/** detect() for one gate run: a package with no runner falls back to the root, detected once at most. */
function detectorFor(projectDir, detect) {
  let root;
  const detectRoot = () => {
    root ??= detect(projectDir);
    return root;
  };
  return async (dir) => (dir === projectDir ? detectRoot() : (await detect(dir)) ?? detectRoot());
}

/** The group with only the files that pass `keep`. */
function narrow({ dir, files, repoFiles }, keep) {
  const kept = files.map((file) => keep(file));
  return { dir, files: files.filter((_, i) => kept[i]), repoFiles: repoFiles.filter((_, i) => kept[i]) };
}

/** The group without Playwright's files (e2e needs browsers and a web server), and how many those were. */
function withoutPlaywright(whole) {
  const isPlaywright = playwrightMatcher(whole.dir);
  const group = narrow(whole, (file) => !isPlaywright(file));
  return { group, playwright: whole.files.length - group.files.length };
}

async function runGroup(whole, detectGroup, run) {
  const { group, playwright } = withoutPlaywright(whole);
  if (group.files.length === 0) return { group, playwright };
  const detected = await detectGroup(group.dir);
  const runner = runnerFor(detected ?? {});
  if (!runner) return { group, playwright, skipped: detected?.framework || "this project" };
  const { isIncluded, listingFailure } = await inclusionFilter(runner, group, run);
  const included = narrow(group, isIncluded);
  const unincluded = narrow(group, (file) => !isIncluded(file)).repoFiles;
  if (included.files.length === 0) return { group: included, playwright, unincluded };
  const result = await run(runner.command, [...runner.args, ...included.files], { cwd: group.dir });
  return { group: included, playwright, unincluded, listingFailure, runner, result };
}

const listingFailures = (outcomes) => outcomes.map((outcome) => outcome.listingFailure).filter(Boolean);

const runnerNames = (outcomes) => [...new Set(outcomes.map((outcome) => outcome.runner.name))].join(", ");

function failure(reds) {
  const files = reds.flatMap((red) => red.group.repoFiles);
  const summary = `${files.length} test file(s) of the diff fail with ${runnerNames(reds)}: ${files.join(", ")}`;
  const description = [...listingFailures(reds), summary,...reds.map((red) => outputTail(red.result))].join("\n");
  return { rejection: { verdict: "rejected", reviewer: "diff-tests", issues: [{ severity: "high", description }] }, note: null };
}

function successNote(outcomes) {
  const ran = outcomes.filter((outcome) => outcome.runner);
  const notes = [];
  if (ran.length > 0) {
    const count = ran.reduce((sum, outcome) => sum + outcome.group.files.length, 0);
    notes.push(`${count} test file(s) of the diff passed with ${runnerNames(ran)}`);
  }
  notes.push(...listingFailures(outcomes));
  for (const { group, skipped }of outcomes.filter((outcome) => outcome.skipped)) {
    notes.push(`${group.files.length} test file(s) in the diff not run: no runner kj knows for ${skipped}`);
  }
  const unincluded = outcomes.flatMap((outcome) => outcome.unincluded ?? []);
  if (unincluded.length > 0) {
    notes.push(`${unincluded.length} test file(s) in the diff not run: not included by the runner's default config: ${unincluded.join(", ")}`);
  }
  const e2e = outcomes.reduce((sum, outcome) => sum + outcome.playwright, 0);
  if (e2e > 0) notes.push(`${e2e} Playwright test file(s) in the diff not run: their own CI runs them`);
  return notes.join("; ");
}

/** Runs the diff's test files from their own package: red rejects, green or unknown runner goes on with a note. */
export async function diffTestsGate({ projectDir, liveFiles, detect = detectTestFramework, run = runCommand }) {
  const files = diffTestFiles(liveFiles);
  if (files.length === 0) return { rejection: null, note: null };
  const detectGroup = detectorFor(projectDir, detect);
  const outcomes = [];
  for (const group of groupByPackage(projectDir, files)) outcomes.push(await runGroup(group, detectGroup, run));
  const reds = outcomes.filter((outcome) => outcome.runner && outcome.result.exitCode !== 0);
  if (reds.length > 0) return failure(reds);
  return { rejection: null, note: successNote(outcomes) };
}
