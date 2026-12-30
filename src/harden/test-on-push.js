/**
 * Test-on-push policy (KJC-TSK-0647) — the full suite on every push is
 * redundant when CI already runs it per PR, and a source of false reds
 * (suites unstable under local parallelism). Field-reproduced.
 *
 * Policy: a CI workflow that runs tests ⇒ pre-push drops its test command
 * (identity guard and chaining stay). Repos can force it back with
 * `"kj": { "harden": { "test_on_push": true } }` in package.json. Repos
 * without CI keep tests on push — there it IS the last safety net.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

// HU-5885: make/docker/other runners count too. The new names must end the word
// (no `make test-data`). `pytest-cov` still matches: that is the original `\b` behaviour.
// HU-6336: a package manager's run of a unit test script, with `run` or options before the name; no other
// suffix counts there. npm's `-w` always takes a value, pnpm's never: one read both ways backtracks for ever.
const NPM_OPTIONS = String.raw`(?:(?:-s|--silent|(?:-w|--workspace)[= ][\w@./][\w@./-]*) )*`;
const PM_OPTIONS = String.raw`(?:(?:-s|--silent|-w|--filter[= ][\w@./-]+) )*`;
const PM_UNIT_TEST = String.raw`(?:npm ${NPM_OPTIONS}(?:run ${NPM_OPTIONS})?|(?:pnpm|yarn|bun) ${PM_OPTIONS}(?:run ${PM_OPTIONS})?)test(?::(?:unit|ci|cov|coverage))?(?![\w:-])`;

const TEST_STEP = new RegExp(
  String.raw`^(npm (run )?test|vitest|jest|pytest|go test|phpunit|cargo test)\b`
  + String.raw`|^(make (tests?|check)|(composer|pnpm|yarn|bun|mix|swift|dotnet) test|mvn (test|verify)`
  + String.raw`|gradle test|gradlew test|pest|rspec|ctest|tox|nox)(?![\w-])`
  + `|^${PM_UNIT_TEST}`,
);

// HU-6336: without `run`, pnpm, yarn and bun count every other suffix (`pnpm test:integration`) but these,
// which surely are no unit run: an end to end script, `test:watch`, `test:ui`. npm keeps what it always counted.
const NO_UNIT_SCRIPT = /^(?:pnpm|yarn|bun) test:(?:(?:[\w:-]+:)?(?:e2e|end-to-end)\b|(?:watch|ui)(?![\w:-]))/;

// A package install line names a runner without running it (`pip install nox`).
const INSTALL_LINE = new RegExp(
  String.raw`\b(pip3? install|pipx install|uv (pip|tool) install|poetry add|npm (install|i|ci)|pnpm (add|install)`
  + String.raw`|yarn add|gem install|bundle add|composer (require|install)|go install|cargo install`
  + String.raw`|dotnet tool install|apt-get install|brew install)\b`,
);

// A line is several shell commands: only the install segments are ignored.
const SHELL_SEPARATOR = /&&|\|\||[;|]/;

// A comment runs nothing (`pip install pytest # then; run pytest`): it goes before the split. As in
// YAML and sh it opens at a `#` that starts the line or follows a blank or a shell metacharacter
// (`|&;()<>`), up to the end of the line; a `#` inside a word (`issue#3`, a URL) stays. No quotes.
const COMMENT = /(?:^|[\s|&;()<>])#.*/;

// A runner counts only in COMMAND POSITION: `rm -rf .tox` or `echo pytest` name one as an argument.
// Each pass strips env assignments, then known wrappers, then the command's path prefix
// (`./vendor/bin/pest`, by its basename). Missing a real test step is the safe direction (kj keeps
// its pre-push tests and quality workflow); counting a non-test command is the unsafe one.
const ENV_ASSIGNMENT = /^\w+=\S*\s+/;
const WRAPPER = new RegExp(
  String.raw`^(sudo|env|time|npx|bunx|php|python3?\s+-m|pnpm\s+(exec|dlx)|yarn\s+dlx|bundle\s+exec`
  + String.raw`|poetry\s+run|uv\s+run|pipenv\s+run|hatch\s+run|docker\s+compose\s+(run|exec)\s+(-\S+\s+)*\S+)\s+`,
);
// Only a first token without `=` is a command path: `FOO=/tmp/pytest` is an assignment, not `pytest`.
const COMMAND_DIRS = /^(?!\S*=)\S*\//;

const commandPosition = (segment) => {
  let rest = segment.trim();
  for (let previous = ""; previous !== rest;) {
    previous = rest;
    rest = rest.replace(ENV_ASSIGNMENT, "").replace(WRAPPER, "").replace(COMMAND_DIRS, "");
  }
  return rest;
};

// A runner in a mode that runs no tests never counts. `-l` is also pytest's --showlocals: excluding
// it only misses a real run, the safe direction. The option ends at a blank, the end or an `=` that
// attaches its value (`go test -list=Test`, `pytest --co=x`).
const NON_EXECUTION_OPTION = /(?:^|\s)(?:--notest|--collect-only|--co|--listTests|--list-tests|-list|--help|-h|--version|-l|--list\S*)(?=[\s=]|$)/;

const countsAsTestStep = (segment) => {
  const command = commandPosition(segment);
  if (INSTALL_LINE.test(segment) || NO_UNIT_SCRIPT.test(command)) return false;
  return TEST_STEP.test(command) && !NON_EXECUTION_OPTION.test(command);
};

const lineRunsTests = (line) => line.replace(COMMENT, "").split(SHELL_SEPARATOR).some(countsAsTestStep);

// A trailing backslash continues the command on the next line (`pip install \` + `pytest`
// is one install): the shell drops the pair. Trailing blanks and CRLF are tolerated.
export const LINE_CONTINUATION = /\\[ \t]*\r?\n/g;

const isMapping = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Only the `run` of a job step is a shell command: `with: path: .tox` or `name: run pytest` are not.
const stepCommands = (workflow) => Object.values(isMapping(workflow.jobs) ? workflow.jobs : {})
  .flatMap((job) => (Array.isArray(job?.steps) ? job.steps : []))
  .map((step) => step?.run)
  .filter((run) => typeof run === "string");

// kj reads only PLAIN commands: letters, digits, blanks, `_ . / = : @ % + , -` and the separators
// `& | ;`. Any other character (quotes, `$`, backslash, `<`, `>`, brackets, globs, `!`, `~`, `^`)
// means quoting, substitution, redirection, a heredoc or a subshell that kj does not parse, so the
// step does not count. Missing a real test step keeps kj's pre-push tests and quality workflow (safe).
// A `#` left after the comments are dropped sits inside a word (`issue#3`), so it is plain too.
const PLAIN_LINE = /^[\w\s./=:@%+,&|;#-]*$/;

const textRunsTests = (text) => {
  const lines = text.replaceAll(LINE_CONTINUATION, "").split("\n").map((line) => line.replace(COMMENT, ""));
  return lines.every((line) => PLAIN_LINE.test(line)) && lines.some(lineRunsTests);
};

/**
 * Whether a workflow's text runs the tests: per shell command, install commands do not count.
 * A workflow mapping is read through its jobs' `run` steps; plain shell text (no mapping) as is;
 * a text that does not parse never counts, so kj keeps its own safety nets.
 */
export const runsTests = (body) => {
  if (typeof body !== "string") return false;
  let doc;
  try {
    doc = parseYaml(body);
  } catch {
    return false;
  }
  return isMapping(doc) ? stepCommands(doc).some(textRunsTests) : textRunsTests(body);
};

export function ciRunsTests(projectDir) {
  const dir = join(projectDir, ".github", "workflows");
  if (!existsSync(dir)) return false;
  try {
    return readdirSync(dir)
      .filter((f) => /\.ya?ml$/.test(f))
      .some((f) => runsTests(readFileSync(join(dir, f), "utf8")));
  } catch {
    return false;
  }
}

/** HU-4621 (ADR 0065): the repo's own workflow (not a kj-* one) that runs the tests, or null. */
export function ownTestWorkflow(projectDir) {
  const dir = join(projectDir, ".github", "workflows");
  if (!existsSync(dir)) return null;
  const own = readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f) && !f.startsWith("kj-"))
    .toSorted();
  return own.find((f) => runsTests(readFileSync(join(dir, f), "utf8"))) ?? null;
}

// KJC-BUG-0611: `installsCiTests`, the CI the same kj harden run installs runs the tests.
export function resolveTestOnPush({ projectDir, repoCfg = {}, testCmd = null, installsCiTests = false }) {
  if (!testCmd) return { testCmd: null, reason: null };
  if (repoCfg.test_on_push === true) return { testCmd, reason: null };
  if (installsCiTests || ciRunsTests(projectDir)) {
    return {
      testCmd: null,
      reason: "CI already runs the suite per PR — pre-push keeps only the identity guard (opt back in with kj.harden.test_on_push: true in package.json)",
    };
  }
  return { testCmd, reason: null };
}
