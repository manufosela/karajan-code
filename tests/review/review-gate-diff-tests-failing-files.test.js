// HU-5950: given a staged diff with five test files where one fails, kj review --staged
// rejects naming only the one failing file and its error, not the five.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const reviewMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()),
  runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })),
}));
vi.mock("../../src/review/card-first.js", async (orig) => ({
  ...(await orig()),
  checkCardFirst: vi.fn().mockResolvedValue({ ok: true, mode: "pass" }),
}));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const REPO_NODE_MODULES = path.resolve("node_modules");
const PASSING = 'import { expect, it } from "vitest";\nit("passes", () => expect(1).toBe(1));\n';
const cwd0 = process.cwd();
let dir;
let logSpy;
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv() });
const stageTests = (files) => {
  for (const [name, code] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), code);
  const names = Object.keys(files);
  git("add", ...names);
  seedRagLedger(dir, names);
};

beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = 0;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-rev-fail-")));
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module", devDependencies: { vitest: "1" } }));
  fs.symlinkSync(REPO_NODE_MODULES, path.join(dir, "node_modules"));
  git("add", ".gitignore", "package.json");
  git("commit", "-qm", "base");
  process.chdir(dir);
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789" });
});
afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = 0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("kj review --staged names only failing diff test files (HU-5950)", () => {
  it("names only the one failing file and its error when one of five staged vitest files fails", async () => {
    stageTests({
      "one.test.js": PASSING,
      "two.test.js": PASSING,
      "three.test.js": 'import { expect, it } from "vitest";\nit("fails", () => expect("MARKER_ACTUAL_HU5950").toBe("MARKER_EXPECTED_HU5950"));\n',
      "four.test.js": PASSING,
      "five.test.js": PASSING,
    });
    const r = await reviewGateCommand({ config: { projectDir: dir }, flags: { staged: true } });
    expect(r).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(reviewMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    const { description } = r.issues[0];
    const [headline] = description.split("\n");
    const printed = logSpy.mock.calls.map((args) => args.join(" ")).find((line) => line.includes("diff-tests")) ?? "";
    expect(headline).toMatch(/1 test file\(s\)/);
    expect(headline).not.toMatch(/5 test file\(s\)/);
    expect(headline).toContain("three.test.js");
    expect(description).toContain("three.test.js");
    expect(description).toContain("MARKER_ACTUAL_HU5950");
    expect(description).toContain("MARKER_EXPECTED_HU5950");
    expect(description).not.toContain("one.test.js");
    expect(description).not.toContain("two.test.js");
    expect(description).not.toContain("four.test.js");
    expect(description).not.toContain("five.test.js");
    expect(printed).toContain("three.test.js");
    expect(printed).not.toMatch(/5 test file\(s\)/);
    expect(printed).not.toContain("one.test.js");
    expect(printed).not.toContain("two.test.js");
    expect(printed).not.toContain("four.test.js");
    expect(printed).not.toContain("five.test.js");
  });

  it("names only the failing file and its error when one of five staged vitest files fails to load", async () => {
    stageTests({
      "one.test.js": PASSING,
      "two.test.js": PASSING,
      "three.test.js": 'import { missing } from "./MARKER_MISSING_HU5950.js";\nconsole.log(missing);\n',
      "four.test.js": PASSING,
      "five.test.js": PASSING,
    });
    const r = await reviewGateCommand({ config: { projectDir: dir }, flags: { staged: true } });
    expect(r).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(reviewMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    const { description } = r.issues[0];
    const [headline] = description.split("\n");
    expect(headline).toMatch(/1 test file\(s\)/);
    expect(headline).not.toMatch(/5 test file\(s\)/);
    expect(headline).toContain("three.test.js");
    expect(description).toContain("three.test.js");
    expect(description).toContain("MARKER_MISSING_HU5950");
    expect(description).not.toContain("one.test.js");
    expect(description).not.toContain("two.test.js");
    expect(description).not.toContain("four.test.js");
    expect(description).not.toContain("five.test.js");
  });
});
