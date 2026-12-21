// HU-5950: the rejection of a red vitest run names the files its report does not prove passed, and keeps
// vitest's output minus only the pass lines of the files proven passed: failures and stack traces stay.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diffTestsGate } from "../../src/review/diff-tests-gate.js";
import { fakeRunner } from "./_fake-runner.js";

let root;
const vitest = async () => ({ framework: "vitest", language: "javascript" });
const ONE_FAILS = { "tests/one.test.js": "passed", "tests/two.test.js": "failed" };

/** The rejection of a vitest run that exits 1 printing this output, its report giving each file one assertion in that state. */
async function rejectionOf(states, stdout, stderr = "") {
  const testResults = Object.entries(states).map(([file, state]) =>
    ({ name: resolve(root, file), status: state === "failed" ? state : "passed", assertionResults: [{ status: state }] }));
  const run = fakeRunner(async (_command, args) => {
    const flag = args.find((arg) => arg.startsWith("--outputFile.json="));
    writeFileSync(flag.slice(flag.indexOf("=") + 1), JSON.stringify({ testResults }));
    return { exitCode: 1, stdout, stderr };
  });
  const out = await diffTestsGate({ projectDir: root, liveFiles: Object.keys(states), detect: vitest, run });
  return out.rejection.issues[0].description;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-diff-tests-red-")));
  writeFileSync(join(root, "package.json"), "{}");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the rejection of a red vitest run (HU-5950)", () => {
  it("names every file when its report proves no failure, even with one skipped and the others passed", async () => {
    const states = { "tests/one.test.js": "passed", "tests/two.test.js": "skipped", "tests/three.test.js": "passed" };
    const description = await rejectionOf(states, "", "Error: MARKER_NOFAIL_HU5950");
    expect(description.split("\n")[0]).toBe("3 test file(s) of the diff fail with vitest: tests/one.test.js, tests/two.test.js, tests/three.test.js");
    expect(description).toContain("MARKER_NOFAIL_HU5950");
  });

  it("keeps a stack trace line that names a passing file and drops that file's own pass line", async () => {
    const stdout = " ✓ tests/one.test.js (1 test) 2ms\n ❯ tests/two.test.js (1 test | 1 failed) 4ms";
    const stderr = "FAIL tests/two.test.js > uses a helper\nAssertionError: MARKER_STACK_HU5950\n ❯ helper tests/one.test.js:4:11";
    const description = await rejectionOf(ONE_FAILS, stdout, stderr);
    expect(description).toContain("AssertionError: MARKER_STACK_HU5950\n ❯ helper tests/one.test.js:4:11");
    expect(description).not.toContain("✓ tests/one.test.js");
  });

  it("drops a passing file's pass line printed with a project label or in colors", async () => {
    const colored = " \x1b[32m✓\x1b[39m \x1b[30m\x1b[43m e2e \x1b[49m\x1b[39m tests/one.test.js \x1b[2m(2 tests)\x1b[22m 3ms";
    const description = await rejectionOf(ONE_FAILS, ` ✓ |unit| tests/one.test.js (1 test) 2ms\n${colored}`, "Error: MARKER_LABEL_HU5950");
    expect(description).toContain("MARKER_LABEL_HU5950");
    expect(description).not.toContain("tests/one.test.js");
  });
});
