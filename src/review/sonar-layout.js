/**
 * Sonar test layout (HU-4730, slice 1 of #4729). Pure: reads the four keys
 * that say what Sonar counts as test or excluded from properties TEXT and
 * matches repo-relative files against them. No file, no git, no dependency.
 */
import { runCommand } from "../utils/process.js";

const KEYS = {
  "sonar.tests": "tests",
  "sonar.test.inclusions": "testInclusions",
  "sonar.test.exclusions": "testExclusions",
  "sonar.exclusions": "exclusions",
};
const NEVER = /$^/;

const emptyLayout = () => ({ tests: [], testInclusions: [], testExclusions: [], exclusions: [] });

// An odd run of backslashes at the end means the last one is not escaped.
function endsWithOddBackslashes(s) {
  let count = 0;
  for (let i = s.length - 1; i >= 0 && s[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

// Properties logical lines: drop comments, join trailing-backslash continuations.
function logicalLines(text) {
  const out = [];
  let pending = null;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trimStart();
    if (pending === null && /^[#!]/.test(line)) continue;
    const joined = (pending ?? "") + line;
    if (endsWithOddBackslashes(joined)) { pending = joined.slice(0, -1); continue; }
    pending = null;
    out.push(joined);
  }
  if (pending !== null) out.push(pending);
  return out;
}

const splitList = (value) => value.split(",").map((item) => item.trim()).filter(Boolean);

const keyValue = (line) => /^([^\s=:]+)\s*[=:]\s*(.*)$/.exec(line);

export function parseSonarLayout(text) {
  const layout = emptyLayout();
  for (const line of logicalLines(text)) {
    const match = keyValue(line);
    const field = match && KEYS[match[1]];
    if (field) layout[field] = splitList(match[2]);
  }
  return layout;
}

/** A list property of the file, its last declaration; null when it is not declared. */
export function sonarListProperty(text, key) {
  const match = logicalLines(text).map(keyValue).findLast((m) => m?.[1] === key);
  return match ? splitList(match[2]) : null;
}

const defaultRun = async (args, cwd) => {
  const res = await runCommand("git", args, { cwd });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  return res.stdout;
};

/**
 * HU-4737: the layout as COMMITTED at `base` (git show), never the working tree
 * or the index: a commit must not declare its own code as tests in the same diff.
 * No base, no file at that ref or a git error: the empty layout, never a throw.
 * @param {{cwd?: string, base?: string, run?: (args: string[], cwd?: string) => Promise<string>}} opts
 */
export async function readBaseSonarLayout({ cwd, base, run = defaultRun } = {}) {
  if (typeof base !== "string" || base.trim() === "") return emptyLayout();
  try {
    return parseSonarLayout(await run(["show", `${base}:sonar-project.properties`], cwd));
  } catch {
    return emptyLayout();
  }
}

const escapeLiteral = (s) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

function globSource(glob) {
  let rest = glob.replace(/^(\.\/)+/, "");
  if (rest.endsWith("/")) rest += "**";
  let source = "";
  for (let i = 0; i < rest.length; i++) {
    if (rest.startsWith("**/", i)) { source += "(?:.*/)?"; i += 2; }
    else if (rest.startsWith("**", i)) { source += ".*"; i += 1; }
    else if (rest[i] === "*") source += "[^/]*";
    else if (rest[i] === "?") source += "[^/]";
    else source += escapeLiteral(rest[i]);
  }
  return `^${source}$`;
}

/** Sonar glob to an anchored RegExp; a pattern that cannot compile matches nothing. */
export function globToRegExp(glob) {
  try {
    // Single construction point: every piece of `glob` is regex-escaped or
    // replaced by a fixed fragment in globSource, so no user text is live regex.
    // eslint-disable-next-line security/detect-non-literal-regexp
    return new RegExp(globSource(String(glob)));
  } catch {
    return NEVER;
  }
}

const matchesAny = (patterns, file) => patterns.some((p) => globToRegExp(p).test(file));
const underEntry = (entry, file) =>
  globToRegExp(entry).test(file) || globToRegExp(`${entry.replace(/\/+$/, "")}/`).test(file);

/** "excluded" | "test" | null (null: the caller keeps its own judgement). */
export function classifyBySonar(layout, file) {
  const { tests = [], testInclusions = [], testExclusions = [], exclusions = [] } = layout ?? {};
  if (matchesAny(exclusions, file)) return "excluded";
  // Sonar applies test inclusions over the sources when no test directory is declared.
  if (tests.length === 0) return testInclusions.length > 0 && matchesAny(testInclusions, file) && !matchesAny(testExclusions, file) ? "test" : null;
  if (!tests.some((entry) => underEntry(entry, file))) return null;
  if (testInclusions.length > 0 && !matchesAny(testInclusions, file)) return null;
  return matchesAny(testExclusions, file) ? null : "test";
}
