// HU-5803: kj review --staged runs real vitest and reaches the reviewer only on report
// evidence that every diff test file ran and passed; a skipped-only file (exit 0) rejects.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const reviewMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })),
}));
vi.mock("../../src/review/card-first.js", async (orig) => ({
  ...(await orig()), checkCardFirst: vi.fn().mockResolvedValue({ ok: true, mode: "pass" }),
}));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const REPO_NODE_MODULES = path.resolve("node_modules");
const cwd0 = process.cwd();
let dir;
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv() });
const stageTest = (name, code) => { fs.writeFileSync(path.join(dir, name), code); git("add", name); seedRagLedger(dir, [name]); };

beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = 0;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-rev-ev-")));
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module", devDependencies: { vitest: "1" } }));
  fs.symlinkSync(REPO_NODE_MODULES, path.join(dir, "node_modules"));
  git("add", ".gitignore", "package.json"); git("commit", "-qm", "base");
  process.chdir(dir);
  vi.spyOn(console, "log").mockImplementation(() => {});
  reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789" });
});
afterEach(() => { process.chdir(cwd0); process.exitCode = 0; vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("kj review --staged with real vitest report evidence (HU-5803)", () => {
  it("reaches the reviewer with an evidence note naming the file when a staged vitest file passes", async () => {
    stageTest("a.test.js", 'import { expect, it } from "vitest";\nit("passes", () => expect(1).toBe(1));\n');
    const r = await reviewGateCommand({ config: { projectDir: dir }, flags: { staged: true } });
    expect(r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(reviewMock.mock.calls[0][0].task).toContain("a.test.js");
    expect(reviewMock.mock.calls[0][0].task).toMatch(/passed/i);
    expect(reviewMock.mock.calls[0][0].task).toMatch(/evidence/i);
  });

  it("rejects without calling the reviewer when a staged vitest file only has skipped tests (exit 0)", async () => {
    stageTest("skip.test.js", 'import { it } from "vitest";\nit.skip("skipped", () => {});\n');
    const r = await reviewGateCommand({ config: { projectDir: dir }, flags: { staged: true } });
    expect(r).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(reviewMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    const { description } = r.issues[0];
    expect(description).toContain("skip.test.js");
    expect(description).toMatch(/insufficient evidence|not run/i);
    expect(description).not.toMatch(/skip\.test\.js[^\n]*\bpassed\b|\bpassed\b[^\n]*skip\.test\.js/i);
  });

  it("rejects without calling the reviewer when a staged vitest file has a failing assertion", async () => {
    stageTest("fail.test.js", 'import { expect, it } from "vitest";\nit("fails", () => expect(1).toBe(2));\n');
    const r = await reviewGateCommand({ config: { projectDir: dir }, flags: { staged: true } });
    expect(r).toMatchObject({ verdict: "rejected", reviewer: "diff-tests" });
    expect(reviewMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(r.issues[0].description).toContain("fail.test.js");
    expect(r.issues[0].description).toMatch(/fail/i);
  });
});
