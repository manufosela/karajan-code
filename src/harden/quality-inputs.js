/**
 * quality-inputs — what the Quality workflow assumes about the repo
 * (KJC-BUG-0529, issue #3661): the Node version, the test script and the PHP version.
 * Decided here from the files; the template only renders what it is given.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const VERSION_LITERAL = /^[0-9][0-9.x]*$/;
const NODE_VERSION_LINE = /^\s*node-version:\s*['"]?([^'"\s#]+)['"]?\s*(?:#.*)?$/gm;

function readJsonFile(dir, name) {
  try {
    return JSON.parse(readFileSync(join(dir, name), "utf8"));
  } catch {
    return null;
  }
}

const readPackageJson = (dir) => readJsonFile(dir, "package.json");

function readTextFile(dir, name) {
  try {
    return readFileSync(join(dir, name), "utf8");
  } catch {
    return null;
  }
}

// node-version values the repo's own workflows use, kj's managed ones skipped.
function workflowVersions(projectDir) {
  const dir = join(projectDir, ".github", "workflows");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f) && !f.startsWith("kj-"))
    .flatMap((f) => [...readFileSync(join(dir, f), "utf8").matchAll(NODE_VERSION_LINE)].map((m) => m[1]));
}

/** `{ file }` | `{ version }` for setup-node, or null when nothing usable is found. */
export function detectNodeVersion({ projectDir, appDir, root = "." }) {
  const prefix = root === "." || root === "" ? "" : `${root}/`;
  const pkg = readPackageJson(appDir);
  const file = [".nvmrc", ".node-version"].find((name) => existsSync(join(appDir, name)));
  if (file) return { file: `${prefix}${file}` };
  // KJC-BUG-0533 (#3679): engines.node is a range, and setup-node would install the newest Node it allows,
  // whose npm may reject the repo's lockfile. Its lowest major is the one the repo surely supports.
  const enginesMajor = lowestNodeMajor(pkg?.engines?.node);
  if (enginesMajor) return { version: enginesMajor };
  const found = new Set(workflowVersions(projectDir));
  const [only] = found;
  return found.size === 1 && VERSION_LITERAL.test(only) ? { version: only } : null;
}

// HU-6336: tools that need a browser, a device, a server or emulators: a plain runner cannot pass them. A bare name counts anywhere but
// as an option's value; one with a path, only from a `bin` or `.bin` folder or where a command starts (not `vitest run tests/playwright`).
const END_TO_END = /^(?:(?:[^=]*\/)?\.?bin\/)?(?:playwright|cypress|start-server-and-test|wdio|detox|nightwatch)(?=@|$)/;
const EMULATORS = /\bfirebase\b[^&|;]*\bemulators:exec\b/;
// A script's words, without their quotes. A separator is one too: what follows it starts a command, it is no option's value.
const WORD = /[^\s;&|()`"']+|[;&|()`\n]/g;
const BEFORE_COMMAND = /^(?:[;&|()`\n]|npx|pnpx|bunx|exec|x|env|cross-env)?$/; // the word a command follows; none before the first one
// Right after one of these options, a tool's name is its value. The limit: an argument after any other is taken for a run; kj harden says so.
const TAKES_VALUE = /^--(?:exclude|project|ignore|dir|grep|testNamePattern|testPathIgnorePatterns)=?$/; // they surely take a value
// npm, pnpm, yarn and bun run one script, by its name (`bun test` is bun's own runner); the other three several, by patterns.
const SCRIPT_RUNNER = /\b(?:(npm|pnpm|yarn|bun(?! test(?!\S)))|npm-run-all|run-s|run-p)(?=\s([^;&|()`]+))/g;

// A segment of a script's name is no path: it is compared whole, and "*" is any text inside it. The pieces around each "*" come
// one after another; the ":" at both ends, which no segment contains, keeps the first and the last one in their place.
const matchesSegment = (part, segment) => `:${part}:`.split("*").reduce((rest, piece) => {
  const at = rest === null ? -1 : rest.indexOf(piece);
  return at === -1 ? null : rest.slice(at + piece.length); // null: a piece is missing
}, `:${segment}:`) !== null;

/** Whether an npm-run-all pattern takes a script, by the segments between ":": `*` stays in one, `**` is any number of them. */
function matchesPattern(pattern, name) {
  const segments = name.split(":");
  const counts = pattern.split(":").reduce((soFar, part) => { // how many segments the parts so far can take, the fewest first
    if (part === "**") return [...segments.keys(), segments.length].filter((count) => count >= soFar[0]);
    return soFar.filter((count) => count < segments.length && matchesSegment(part, segments[count])).map((count) => count + 1);
  }, [0]);
  return counts.includes(segments.length);
}

/** The names of the package.json scripts that a command runs: an option, or what follows `--`, is no name. */
function calledScripts(command, scripts) {
  return [...command.matchAll(SCRIPT_RUNNER)].flatMap(([, single, args]) => {
    const words = args.replace(/^\s*(?:-.*?\s)?run(?:-script)?\s/, "") // drops the manager's own `run` and the options before it
      .replaceAll(/(["'])([^\s"']+)\s.*?\1/g, "$2") // and the arguments in a quoted "unit -- --watch"
      .split(/\s--(?=\s|$)/)[0].split(/[\s"']+/).filter((word) => /^[^-]/.test(word));
    return Object.keys(scripts).filter((name) => (single ? name === words[0] : words.some((word) => matchesPattern(word, name))));
  });
}

// A script's commands: the text between its separators; one inside quotes does not count. What echo and printf print is no command.
const COMMAND = /(?:\\.|"(?:\\.|[^"\\])*"|'[^']*'|[^\\"';&|()`\n])+/g;
const PRINTS_ONLY = /^\s*(?:echo|printf)(?!\S)(?!.*(?:\$\(|`))/s; // with "$(" or a backtick inside its quotes, it runs something

/** Whether a command starts after these words: options ("--yes", a lone "--") and assignments ("CI=1") do not tell, the nearest other word does. */
const startsCommand = (before) => BEFORE_COMMAND.test(before.findLast((word) => !/^(?:-|\w+=)/.test(word)) ?? "");

/** Whether a word runs an end to end tool, by the words before it: where a command starts, the folder of the tool does not matter. */
const runsTool = (word, i, words) => !TAKES_VALUE.test(words[i - 1] ?? "")
  && END_TO_END.test(startsCommand(words.slice(0, i)) ? word.replace(/^[^=]*\//, "") : word); // with "=" it is an assignment, not a path

/** Whether a script calls an end to end tool itself or through the scripts it runs, followed to the end. */
function runsEndToEnd(name, scripts) {
  const reached = new Set([name]); // the loop also visits the names it adds, each one once: a cycle ends
  for (const script of reached) {
    const command = String(scripts[script]).replaceAll(COMMAND, (call) => (PRINTS_ONLY.test(call) ? "" : call));
    const words = command.match(WORD) ?? [];
    if (EMULATORS.test(command) || words.some(runsTool)) return true;
    for (const called of calledScripts(command, scripts)) reached.add(called);
  }
  return false;
}

/** `{ script: "test" | "test:unit" | null }` and why: the normal case, "test", as `info`; anything else as a `note`. */
function chooseTestScript(appDir) {
  const pkg = readPackageJson(appDir);
  if (!pkg) return { script: "test" }; // no package.json yet (fresh repo): today's behavior
  const scripts = pkg.scripts ?? {};
  const present = ["test", "test:unit"].filter((name) => scripts[name]);
  const script = present.find((name) => !runsEndToEnd(name, scripts)) ?? null;
  if (script === "test") return { script, info: 'kj-quality: runs the "test" script' };
  const endToEnd = present.find((name) => runsEndToEnd(name, scripts));
  const why = endToEnd ? `"${endToEnd}" runs end to end tests` : 'there is no "test" script';
  if (script) return { script, note: `kj-quality: runs "${script}" because ${why}` };
  if (!endToEnd) return { script, note: "kj-quality: no test or test:unit script; the workflow runs no tests" };
  return { script, note: `kj-quality: ${why}; the workflow runs no tests, add a "test:unit" script with the unit tests` };
}

/** "test" | "test:unit" | null, from the scripts of package.json. */
export const detectTestScript = (appDir) => chooseTestScript(appDir).script;

// KJC-BUG-0529 (#3661, part 2): the PHP version the PHP Quality workflow installs.
const PHP_VERSION = /^\d+\.\d+$/;
// Composer's OR: `||`, and the legacy single `|` it still accepts.
const OR_SEPARATOR = /\|\|?/;
// A term that sets a minimum: `^8.4`, `~8.4`, `>=8.4`, `>8.4`, `8.4`, `8.4.*`, `^8.4.1` → [8, 4]; `^8` → [8, 0].
// Read in two steps, each under Sonar's regex complexity limit: the operator it may start with, then its version.
const MINIMUM_OPERATOR = /^(?:\^|~|>=?|==?)/;
const MINIMUM_VERSION = /^(\d+)(?:\.(\d+))?(?:\.(?:\d+|\*))?$/;
// A term that only caps or excludes (`<9.0`, `<=8.4`, `!=8.3.1`, `<>8.3.1`): it never sets the minimum.
const CAP_OR_EXCLUSION = /^(?:<>|<=?|!=)/;

const comparePhp = ([aMajor, aMinor], [bMajor, bMinor]) => aMajor - bMajor || aMinor - bMinor;

/** The AND terms of one alternative: `>=8.4 <9.0`, `>=8.4,<9.0`, `>= 8.4`; a hyphen range keeps its lower end. */
function termsOf(alternative) {
  const tokens = alternative.replaceAll(/([<>=!^~])\s+/g, "$1").split(/[\s,]+/).filter(Boolean);
  // `8.1 - 8.4` → `8.1`: the upper end of a hyphen range never sets the minimum.
  return tokens.filter((token, i) => token !== "-" && tokens[i - 1] !== "-");
}

/** `[major, minor]` of a term that sets a minimum, or null when it cannot be read. */
function lowerBoundOf(term) {
  const match = MINIMUM_VERSION.exec(term.replace(MINIMUM_OPERATOR, ""));
  return match ? [Number(match[1]), Number(match[2] ?? 0)] : null;
}

/** The lowest `[major, minor]` one alternative allows (its highest lower bound), or null when it cannot tell. */
function lowestOfAlternative(alternative) {
  const bounds = termsOf(alternative).filter((term) => !CAP_OR_EXCLUSION.test(term)).map(lowerBoundOf);
  if (bounds.length === 0 || bounds.includes(null)) return null;
  return bounds.toSorted(comparePhp).at(-1);
}

/** "8.4" for the lowest PHP version composer.json `require.php` allows, or null when no minimum can be read. */
export function detectPhpVersion(appDir) {
  const constraint = readJsonFile(appDir, "composer.json")?.require?.php;
  if (typeof constraint !== "string") return null;
  const lowest = constraint.split(OR_SEPARATOR).map(lowestOfAlternative);
  if (lowest.includes(null)) return null;
  const version = lowest.toSorted(comparePhp)[0].join(".");
  return PHP_VERSION.test(version) ? version : null;
}

// KJC-BUG-0533: an engines.node alternative open from a minimum, where every release of its major qualifies:
// `>=22`, `>=22.5`, `^20.11.0`, `22`, `22.x`, `~22`. A bare `20.11.0` pins one release and `~20.11` bounds
// the minor, so they are not, and neither is major 0, where a caret bounds the minor (`^0.5.0` means `<0.6.0`).
const OPEN_FROM_MAJOR = /^(?:(?:>=|\^)([1-9]\d*)(?:\.\d+){0,2}|~?([1-9]\d*)(?:\.[xX*]){0,2})$/;
// The only cap allowed beside it: one that ends at a later major (`<23`, `<23.0.0`).
const NEXT_MAJOR_CAP = /^<(\d+)(?:\.0){0,2}$/;

/** The major of one alternative, or null when its range bounds the minor or patch (`>=20.11.0 <20.12.0`, `~20.11`). */
function majorOfAlternative(alternative) {
  // Every token kept, a hyphen range's upper end too (`20 - 20.5`), unlike PHP's termsOf.
  const tokens = alternative.replaceAll(/([<>=^~])\s+/g, "$1").split(/[\s,]+/).filter(Boolean);
  const [minimum = "", cap, ...rest] = tokens;
  const match = OPEN_FROM_MAJOR.exec(minimum);
  if (!match || rest.length > 0) return null;
  const major = Number(match[1] ?? match[2]);
  if (cap === undefined) return major;
  const capMajor = NEXT_MAJOR_CAP.exec(cap)?.[1];
  return capMajor && Number(capMajor) > major ? major : null;
}

/** "22" for the lowest Node major engines.node allows, or null when the range is not open across a whole major. */
function lowestNodeMajor(range) {
  if (typeof range !== "string") return null;
  const majors = range.split(OR_SEPARATOR).map(majorOfAlternative);
  return majors.includes(null) ? null : String(Math.min(...majors));
}

// HU-4827: the Python version a repo declares: .python-version first, then pyproject.toml requires-python.
const REQUIRES_PYTHON = /^\s*requires-python\s*=/m;

/** `.python-version` or `pyproject.toml` (under `root`) when the repo declares a Python version, else null. */
export function detectPythonVersionFile({ appDir, root = "." }) {
  const prefix = root === "." || root === "" ? "" : `${root}/`;
  if (existsSync(join(appDir, ".python-version"))) return `${prefix}.python-version`;
  if (REQUIRES_PYTHON.test(readTextFile(appDir, "pyproject.toml") ?? "")) return `${prefix}pyproject.toml`;
  return null;
}

// HU-4831: how the repo installs its own dependencies: uv.lock, poetry.lock, requirements files, an installable pyproject.
const PROJECT_TABLE = /^\s*\[project\]/m;

/** `{ tool: "uv" | "poetry" | "editable" | "requirements", requirements }`, or null when there is nothing to install. */
export function detectPythonInstall(appDir) {
  if (existsSync(join(appDir, "uv.lock"))) return { tool: "uv", requirements: [] };
  if (existsSync(join(appDir, "poetry.lock"))) return { tool: "poetry", requirements: [] };
  const requirements = ["requirements.txt", "requirements-dev.txt"].filter((name) => existsSync(join(appDir, name)));
  const installable = PROJECT_TABLE.test(readTextFile(appDir, "pyproject.toml") ?? "");
  if (!installable && requirements.length === 0) return null;
  return { tool: installable ? "editable" : "requirements", requirements };
}

/** The Python inputs for qualityWorkflowFor's options, plus the note when kj falls back to 3.12. */
export function pythonInputs({ appDir, root }) {
  const pythonFile = detectPythonVersionFile({ appDir, root });
  const note = pythonFile ? "" : "kj-quality: no Python version in .python-version or pyproject.toml requires-python; using 3.12";
  return { options: { pythonFile, pythonInstall: detectPythonInstall(appDir) }, note };
}

/** The PHP inputs for qualityWorkflowFor's options, plus the note when kj falls back to 8.3. */
export function phpInputs({ appDir }) {
  const phpVersion = detectPhpVersion(appDir);
  const note = phpVersion ? "" : "kj-quality: no minimum PHP version in composer.json require.php; using 8.3";
  return { options: { phpVersion }, note };
}

/** The inputs for qualityWorkflowFor's options plus the notes naming what kj assumed; `info` is no assumption, only told. */
export function qualityInputs({ projectDir, appDir, root }) {
  const nodeVersion = detectNodeVersion({ projectDir, appDir, root });
  const { script: testScript, note: testNote, info } = chooseTestScript(appDir);
  const notes = [];
  if (!nodeVersion) notes.push("kj-quality: no Node version found in .nvmrc, .node-version, engines or your workflows; using 22");
  if (testNote) notes.push(testNote);
  return { options: { nodeVersion, testScript }, note: notes.join("; "), info };
}
