// HU-5614: a retry of a PHP project red-checks in the copy of the base with a mirrored vendor/: vendor/bin/phpunit is there, and vendor/composer is a real copy, so Composer's autoloader loads the copy's classes, never the working tree's.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

const [CARD_ID, TEST, CONTRACT, OLD_TEST] = ["HU-9", "tests/STest.php", ".karajan/harness/test-contract/HU-9.json", "<?php // OLD\n"];
const LOCK = JSON.stringify({ packages: [{ name: "phpunit/phpunit", version: "10.5.2" }] }); // committed with the base, so the base copy and the working tree lock the same packages
const card = { huId: CARD_ID, title: "t", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Then x" }] };
let repo, extraDir, exitBefore;
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const vitestReport = (args, file) => writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: file, status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
const retry = async (see, dumpAutoload = () => ({ status: 0, stderr: "" }), test = TEST) => { // kj test --retry whose test run calls see(copy): [the result, what see returned, the warnings]
  let seen = null;
  const runTestFiles = ({ command, args, cwd }) => {
    seen = see({ command, cwd });
    if (command === "npx") vitestReport(args, join(cwd, test));
    else writeFileSync(args[2], `<testsuite><testcase name="t" file="${join(cwd, test)}"><failure type="PHPUnit\\Framework\\ExpectationFailedException">x</failure></testcase></testsuite>`);
    return { exitCode: 1, output: "" };
  };
  const runTask = async () => { put(test, test === TEST ? "<?php // NEW\n" : "// NEW\n"); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; };
  const deps = { resolveCardContext: async () => card, assertAgentsAvailable: vi.fn(), resolveRagContext: async () => null, pinnedCommands: async () => ({}), runTestFiles, takeCard: vi.fn(), createAgent: () => ({ runTask }), dumpAutoload };
  const config = { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } };
  const logger = createNoopLoggerWithContext();
  const result = await testAuthorCommand({ config, logger, flags: { card: CARD_ID, retry: true, taskFile: join(extraDir, "findings.md") }, deps });
  return [result, seen, logger.warn.mock.calls];
};
beforeEach(() => {
  exitBefore = process.exitCode;
  [repo, extraDir] = [mkdtempSync(join(tmpdir(), "kj-retry-vendor-")), mkdtempSync(join(tmpdir(), "kj-retry-vendor-ext-"))];
  git("init", "-q");
  put("composer.json", JSON.stringify({ "require-dev": { "phpunit/phpunit": "^10.5" } }));
  put("composer.lock", LOCK);
  put(".gitignore", "vendor/\n.karajan/\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  put("vendor/autoload.php", "<?php require_once __DIR__ . '/composer/autoload_real.php';\n");
  put("vendor/composer/autoload_real.php", "<?php // AUTOLOAD_REAL\n");
  put("vendor/composer/installed.json", LOCK); // Composer 2's shape: the same packages the lock names
  put("vendor/bin/phpunit", "<?php include __DIR__ . '/..'.'/phpunit/phpunit/phpunit';\n");
  put("vendor/phpunit/phpunit/phpunit", "<?php // PHPUNIT\n");
  put(TEST, OLD_TEST);
  put(CONTRACT, JSON.stringify({ card: CARD_ID, files: [{ path: TEST, sha256: createHash("sha256").update(OLD_TEST).digest("hex") }], red: "verified" }));
  put("src/Coder.php", "<?php // CODER\n"); // HU-6024: the coder's change, outside the tester's files, keeps the red check in the base copy
  writeFileSync(join(extraDir, "findings.md"), "finding\n");
});
afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); rmSync(extraDir, { recursive: true, force: true }); });

describe("kj test --retry Composer vendor in the base copy (HU-5614)", () => {
  it("reaches the runner with vendor/bin/phpunit in the copy and a vendor/composer that is no link", async () => {
    const see = ({ command, cwd }) => ({ command, copy: cwd !== repo, phpunit: existsSync(join(cwd, "vendor/bin/phpunit")), composerIsLink: lstatSync(join(cwd, "vendor/composer")).isSymbolicLink() });
    const [result, seen, warns] = await retry(see);
    expect(seen).toEqual({ command: "vendor/bin/phpunit", copy: true, phpunit: true, composerIsLink: false });
    expect(result).toEqual(expect.objectContaining({ ok: true, red: "verified" }));
    expect(warns).toEqual([]);
  });
  it("stays unverified, running no test, when a Composer path repository links into the project", async () => {
    put("packages/lib/src/Lib.php", "<?php // LIB\n"); mkdirSync(join(repo, "vendor/acme"), { recursive: true }); symlinkSync("../../packages/lib", join(repo, "vendor/acme/lib"));
    const [result, seen, warns] = await retry(() => "ran");
    expect(seen).toBeNull();
    expect(result).toEqual(expect.objectContaining({ red: "unverified" }));
    expect(warns.flat().join("\n")).toContain("the Composer package acme/lib is a path repository in the project (packages/lib)");
  });
  it("stays unverified, running no test, when a Composer package links to the project root", async () => {
    mkdirSync(join(repo, "vendor/acme"), { recursive: true }); symlinkSync("../..", join(repo, "vendor/acme/app"));
    const [result, seen, warns] = await retry(() => "ran");
    expect(seen).toBeNull();
    expect(result).toEqual(expect.objectContaining({ red: "unverified" }));
    expect(warns.flat().join("\n")).toContain("the Composer package acme/app is a path repository in the project (.)");
  });
  it("regenerates the autoloader in the copy, so an autoload.files entry only the working tree has never reaches the run", async () => {
    put("composer.json", JSON.stringify({ "require-dev": { "phpunit/phpunit": "^10.5" }, autoload: { files: ["src/helpers.php"] } })); put("src/helpers.php", "<?php // HELPERS\n");
    put("vendor/composer/autoload_files.php", "<?php\n$vendorDir = dirname(__DIR__);\n$baseDir = dirname($vendorDir);\nreturn array('h' => $baseDir . '/src/helpers.php');\n");
    const dump = vi.fn((cwd) => { rmSync(join(cwd, "vendor/composer/autoload_files.php")); return { status: 0, stderr: "" }; }); // the base's composer.json has no autoload.files
    const [result, seen, warns] = await retry(({ cwd }) => ({ copy: cwd !== repo, files: existsSync(join(cwd, "vendor/composer/autoload_files.php")) }), dump);
    expect(dump).toHaveBeenCalledTimes(1);
    expect(seen).toEqual({ copy: true, files: false });
    expect(existsSync(join(repo, "vendor/composer/autoload_files.php"))).toBe(true);
    expect(result).toEqual(expect.objectContaining({ ok: true, red: "verified" }));
    expect(warns).toEqual([]);
  });
  it("stays unverified, running no test, when composer dump-autoload fails in the copy", async () => {
    const [result, seen, warns] = await retry(() => "ran", () => ({ error: Object.assign(new Error("spawnSync composer ENOENT"), { code: "ENOENT" }), status: null }));
    expect(seen).toBeNull();
    expect(result).toEqual(expect.objectContaining({ red: "unverified" }));
    expect(warns.flat().join("\n")).toContain("composer dump-autoload failed in the base copy: composer is not installed or not on the PATH");
  });
  it("leaves Composer alone on a JavaScript retry, even with no composer.lock beside an installed vendor/", async () => {
    const [js, old, dump] = ["tests/s.test.js", "// OLD\n", vi.fn(() => ({ status: 0, stderr: "" }))];
    git("rm", "-q", "composer.lock"); put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } })); git("add", "package.json"); git("commit", "-qm", "js");
    put(js, old); put(CONTRACT, JSON.stringify({ card: CARD_ID, files: [{ path: js, sha256: createHash("sha256").update(old).digest("hex") }], red: "verified" }));
    const [result, seen, warns] = await retry(({ command, cwd }) => ({ command, copy: cwd !== repo }), dump, js);
    expect([dump.mock.calls, seen]).toEqual([[], { command: "npx", copy: true }]);
    expect(result).toEqual(expect.objectContaining({ ok: true, red: "verified" }));
    expect(warns.flat().join("\n")).not.toMatch(/composer/i);
  });
});
