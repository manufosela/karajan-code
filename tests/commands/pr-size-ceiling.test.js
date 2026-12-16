// HU-5750 (ADR 0083): kj pr-size and the third-party PR checks judge a PR against
// method_gates.pr_size_ceiling (2000) and pr_test_size_ceiling (4000). Over the
// ceiling, pr_size: warn (default) says a PR is one purpose and exits 0;
// method_gates.pr_size: block exits 1 naming the ceiling and its source.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { prRequirementChecks } from "../../src/review/pr-requirements.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const KJ = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const codeLines = (n) => `${Array.from({ length: n }, (_, i) => `const MARKER_CODE_${i} = ${i};`).join("\n")}\n`;
const testLines = (n) => `${Array.from({ length: n }, (_, i) => `const MARKER_TEST_${i} = ${i};`).join("\n")}\n`;

const writeAt = (root, rel, content) => {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
};

describe("kj pr-size and third-party PR checks ceiling (HU-5750, ADR 0083)", () => {
  let dir;
  let home;

  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: isolatedGitEnv() });

  const initRepo = (projectConfig = null) => {
    dir = mkdtempSync(join(tmpdir(), "kj-pr-ceiling-"));
    home = mkdtempSync(join(tmpdir(), "kj-pr-ceiling-home-"));
    git("init", "-q", "-b", "main");
    writeAt(dir, ".gitignore", ".karajan/kj.config.yml\n");
    writeAt(dir, "seed.js", "const MARKER_SEED = 0;\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
    git("checkout", "-q", "-b", "feat/hu-5750");
    if (projectConfig !== null) {
      writeAt(home, "kj.config.yml", "{}\n");
      writeAt(dir, ".karajan/kj.config.yml", `${JSON.stringify(projectConfig, null, 2)}\n`);
    }
  };

  const runKj = (...args) => {
    const res = spawnSync(process.execPath, [KJ, "pr-size", ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, KARAJAN_HOME: home, KJ_NO_UPDATE_CHECK: "1" },
    });
    return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "", out: `${res.stdout || ""}\n${res.stderr || ""}` };
  };

  const runChecks = (numstat, config = {}) => prRequirementChecks({
    range: "main...pr",
    projectDir: dir,
    config,
    run: async (_d, args) => (args[0] === "diff" ? numstat : "abc123\x1ffeat: change\x1f\x1e"),
  });

  beforeEach(() => {
    dir = null;
    home = null;
  });

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it("judges a 900-line branch with no config via kj pr-size --json against 2000/4000 ceilings with over false", () => {
    initRepo();
    writeAt(dir, "src/feature.js", codeLines(900));

    const res = runKj("--json");
    expect(res.status).toBe(0);
    const data = JSON.parse(res.stdout);
    expect(data.codeNet).toBe(900);
    expect(data.over).toBe(false);
    expect(data.overCode).toBe(false);
    expect(data.overTests).toBe(false);
    expect(data.limit ?? data.ceiling).toBe(2000);
    expect(data.testLimit ?? data.testCeiling).toBe(4000);
  }, 70_000);

  it("judges third-party PR checks against method_gates.pr_size_ceiling (2000) and pr_test_size_ceiling (4000)", async () => {
    initRepo();

    const ok900 = (await runChecks("900\t0\tsrc/feature.js\0")).find((c) => c.id === "size");
    expect(ok900.ok).toBe(true);
    expect(ok900.detail).toMatch(/\b900\b/);
    expect(ok900.detail).toMatch(/\b2000\b/);
    expect(ok900.detail).toMatch(/\b4000\b/);

    const overDefaultCode = (await runChecks("2001\t0\tsrc/feature.js\0")).find((c) => c.id === "size");
    expect(overDefaultCode.ok).toBe(false);
    expect(overDefaultCode.detail).toMatch(/\b2001\b[\s\S]*\b2000\b/);

    const overDefaultTests = (await runChecks("10\t0\tsrc/feature.js\x004001\t0\ttests/feature.test.js\0")).find((c) => c.id === "size");
    expect(overDefaultTests.ok).toBe(false);
    expect(overDefaultTests.detail).toMatch(/\b4001\b[\s\S]*\b4000\b/);

    const customCfg = { method_gates: { pr_size_ceiling: 500, pr_test_size_ceiling: 800 } };
    const overCustomCode = (await runChecks("900\t0\tsrc/feature.js\0", customCfg)).find((c) => c.id === "size");
    expect(overCustomCode.ok).toBe(false);
    expect(overCustomCode.detail).toMatch(/\b900\b[\s\S]*\b500\b/);

    const overCustomTests = (await runChecks("10\t0\tsrc/feature.js\x00850\t0\ttests/feature.test.js\0", customCfg)).find((c) => c.id === "size");
    expect(overCustomTests.ok).toBe(false);
    expect(overCustomTests.detail).toMatch(/\b850\b[\s\S]*\b800\b/);
  });

  it("respects custom method_gates.pr_size_ceiling and pr_test_size_ceiling in kj pr-size --json", () => {
    initRepo({ method_gates: { pr_size_ceiling: 500, pr_test_size_ceiling: 800 } });
    writeAt(dir, "src/feature.js", codeLines(400));
    writeAt(dir, "tests/feature.test.js", testLines(700));

    const within = runKj("--json");
    expect(within.status).toBe(0);
    const withinData = JSON.parse(within.stdout);
    expect(withinData.over).toBe(false);
    expect(withinData.limit ?? withinData.ceiling).toBe(500);
    expect(withinData.testLimit ?? withinData.testCeiling).toBe(800);

    writeAt(dir, "src/feature.js", codeLines(600));
    const overCode = runKj("--json");
    expect(overCode.status).toBe(0);
    const overCodeData = JSON.parse(overCode.stdout);
    expect(overCodeData.over).toBe(true);
    expect(overCodeData.overCode).toBe(true);
    expect(overCodeData.overTests).toBe(false);

    writeAt(dir, "src/feature.js", codeLines(10));
    writeAt(dir, "tests/feature.test.js", testLines(850));
    const overTests = runKj("--json");
    expect(overTests.status).toBe(0);
    const overTestsData = JSON.parse(overTests.stdout);
    expect(overTestsData.over).toBe(true);
    expect(overTestsData.overCode).toBe(false);
    expect(overTestsData.overTests).toBe(true);
  }, 70_000);

  it("says a PR is one purpose and exits 0 when over the ceiling with pr_size warn (default and explicit)", () => {
    initRepo();
    writeAt(dir, "src/big.js", codeLines(2050));

    const defaultWarn = runKj();
    expect(defaultWarn.status).toBe(0);
    expect(defaultWarn.out).toMatch(/a PR is one purpose/i);
    expect(defaultWarn.out).toMatch(/\b2050\b/);
    expect(defaultWarn.out).toMatch(/\b2000\b/);

    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });

    initRepo({ method_gates: { pr_size: "warn", pr_size_ceiling: 300, pr_test_size_ceiling: 500 } });
    writeAt(dir, "src/big.js", codeLines(350));

    const explicitCodeWarn = runKj();
    expect(explicitCodeWarn.status).toBe(0);
    expect(explicitCodeWarn.out).toMatch(/a PR is one purpose/i);
    expect(explicitCodeWarn.out).toMatch(/\b350\b/);
    expect(explicitCodeWarn.out).toMatch(/\b300\b/);

    writeAt(dir, "src/big.js", codeLines(10));
    writeAt(dir, "tests/big.test.js", testLines(550));

    const explicitTestWarn = runKj();
    expect(explicitTestWarn.status).toBe(0);
    expect(explicitTestWarn.out).toMatch(/a PR is one purpose/i);
    expect(explicitTestWarn.out).toMatch(/\b550\b/);
    expect(explicitTestWarn.out).toMatch(/\b500\b/);
  }, 70_000);

  it("exits 1 naming the ceiling and its source when over the ceiling with method_gates.pr_size: block", () => {
    initRepo({ method_gates: { pr_size: "block" } });
    writeAt(dir, "src/feature.js", codeLines(900));

    const withinDefault = runKj();
    expect(withinDefault.status).toBe(0);

    writeAt(dir, "src/feature.js", codeLines(2050));
    const overDefault = runKj();
    expect(overDefault.status).toBe(1);
    expect(overDefault.out).toMatch(/\b2050\b/);
    expect(overDefault.out).toMatch(/\b2000\b/);
    expect(overDefault.out).toMatch(/ceiling/i);
    expect(overDefault.out).toMatch(/method_gates|pr_size_ceiling|default/i);

    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });

    initRepo({ method_gates: { pr_size: "block", pr_size_ceiling: 300, pr_test_size_ceiling: 500 } });
    writeAt(dir, "src/feature.js", codeLines(350));

    const overCustomCode = runKj();
    expect(overCustomCode.status).toBe(1);
    expect(overCustomCode.out).toMatch(/\b350\b/);
    expect(overCustomCode.out).toMatch(/\b300\b/);
    expect(overCustomCode.out).toMatch(/ceiling/i);
    expect(overCustomCode.out).toMatch(/method_gates|pr_size_ceiling|kj\.config/i);

    const overCustomJson = runKj("--json");
    expect(overCustomJson.status).toBe(1);
    const jsonData = JSON.parse(overCustomJson.stdout);
    expect(jsonData.over).toBe(true);
    expect(jsonData.overCode).toBe(true);
    expect(jsonData.limit ?? jsonData.ceiling).toBe(300);

    writeAt(dir, "src/feature.js", codeLines(10));
    writeAt(dir, "tests/feature.test.js", testLines(550));

    const overCustomTests = runKj();
    expect(overCustomTests.status).toBe(1);
    expect(overCustomTests.out).toMatch(/\b550\b/);
    expect(overCustomTests.out).toMatch(/\b500\b/);
    expect(overCustomTests.out).toMatch(/ceiling/i);
    expect(overCustomTests.out).toMatch(/method_gates|pr_test_size_ceiling|kj\.config/i);
  }, 70_000);
});
