/**
 * HU-5147: a fake tool on a stack project's PATH. Logs its call (name, argv, cwd, whether stdin is a
 * TTY) as a JSON line in KJ_FAKE_LOG. `docker` refuses an exec that needs a TTY it does not have, as
 * the real one does. ruff and pytest pass. npx stands for vitest: it lists the files it is asked about
 * and fails on a Playwright spec. Asked for a JSON report (HU-5803), it writes one as vitest does: each
 * file run passed, its test skipped when the file holds `it.skip(`. Any other name is PHP on the host,
 * which no stack must run: it fails.
 */
import fs from "node:fs";
import path from "node:path";

const [name, ...argv] = process.argv.slice(2);
const tty = Boolean(process.stdin.isTTY);
const VALUE_OPTIONS = new Set(["-e", "-u", "-w", "--env", "--user", "--workdir", "--index"]);

/** The options of the exec call: what comes before the service or container name. */
function execOptions(args) {
  const options = [];
  for (let i = 0; args[i]?.startsWith("-"); i += VALUE_OPTIONS.has(args[i]) ? 2 : 1) options.push(args[i]);
  return options;
}

// `-T`, or a letter of a cluster such as `-iT`.
const hasShort = (options, letter) => options.some((o) => /^-[a-zA-Z]+$/.test(o) && o.includes(letter));

/** Whether this docker call allocates a TTY: compose exec unless told not to, plain exec only if asked. */
function wantsTty() {
  const at = argv.indexOf("exec");
  if (at === -1) return false;
  const options = execOptions(argv.slice(at + 1));
  if (name === "docker" && argv[0] !== "compose") return hasShort(options, "t") || options.includes("--tty");
  return !hasShort(options, "T") && !options.includes("--no-TTY");
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

fs.appendFileSync(process.env.KJ_FAKE_LOG, `${JSON.stringify({ name, argv, cwd: process.cwd(), tty })}\n`);
const REPORT_FLAG = "--outputFile.json=";

/** A file's test as vitest reports it: skipped when the file holds `it.skip(`, else passed. */
const testStatus = (file) => (fs.readFileSync(file, "utf8").includes("it.skip(") ? "skipped" : "passed");

/** The report vitest writes when asked: one entry per file after "run", "passed" as vitest marks a file no test failed. */
function writeReport() {
  const flag = argv.find((arg) => arg.startsWith(REPORT_FLAG));
  if (!flag) return;
  const files = argv.slice(argv.indexOf("run") + 1).filter((arg) => !arg.startsWith("-"));
  const testResults = files.map((file) => path.resolve(process.cwd(), file))
    .map((file) => ({ name: file, status: "passed", assertionResults: [{ status: testStatus(file) }] }));
  fs.writeFileSync(flag.slice(REPORT_FLAG.length), JSON.stringify({ testResults }));
}

function vitest() {
  if (argv[1] === "list") console.log(argv.slice(3).join("\n"));
  else if (argv.some((arg) => arg.startsWith("e2e/"))) fail("vitest cannot run a Playwright spec");
  else writeReport();
}

if (name === "npx") vitest();
else if (name !== "ruff" && name !== "pytest" && !name.startsWith("docker")) fail(`HOST PHP CALLED: ${name}`);
else if (wantsTty() && !tty) fail("the input device is not a TTY");
