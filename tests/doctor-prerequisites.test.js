import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { STATUS, STRATEGY } from "../src/checks/types.js";
import { runChecks } from "../src/checks/runner.js";
import { getSystemChecks } from "../src/checks/system.js";
import { getBinaryChecks } from "../src/checks/binaries.js";
import { __test } from "../src/commands/doctor.js";

// KJC-TSK-0599 — the binary bundles no toolchain, so `kj doctor` prints a
// Prerequisites block that separates what is required to run kj at all
// (git + at least one agent CLI) from what is optional. The verdict is
// derived from the checks already collected, not re-probed.

const { printHuman, printPrerequisites, buildChecks } = __test;

function makeReport(checks) {
  return { checks, overrides: {}, summary: {}, totalMs: 1 };
}

let logs;

beforeEach(() => {
  logs = [];
  vi.spyOn(console, "log").mockImplementation((...args) => { logs.push(args.join(" ")); });
});

afterEach(() => { vi.restoreAllMocks(); });

describe("printPrerequisites", () => {
  it("marks required OK when git and at least one agent are present", () => {
    printPrerequisites(makeReport([
      { name: "git", label: "git", status: STATUS.OK, strategy: STRATEGY.MANUAL, detail: "git 2.45", runMs: 1 },
      { name: "agent:codex", label: "Agent: codex", status: STATUS.WARN, strategy: STRATEGY.MANUAL, detail: "Not found", runMs: 1 },
      { name: "agent:claude", label: "Agent: claude", status: STATUS.OK, strategy: STRATEGY.MANUAL, detail: "2.0", runMs: 1 },
    ]));
    const out = logs.join("\n");
    expect(out).toContain("Required: git OK");
    expect(out).toContain("agent CLI OK (claude)");
    expect(out).toContain("Optional: Docker");
  });

  it("flags git and agent as MISSING when neither is present", () => {
    printPrerequisites(makeReport([
      { name: "git", label: "git", status: STATUS.FAIL, strategy: STRATEGY.MANUAL, detail: "Not found", runMs: 1 },
      { name: "agent:claude", label: "Agent: claude", status: STATUS.WARN, strategy: STRATEGY.MANUAL, detail: "Not found", runMs: 1 },
    ]));
    const out = logs.join("\n");
    expect(out).toContain("git MISSING");
    expect(out).toContain("agent CLI MISSING — install Claude Code, Codex or Antigravity (agy)");
  });

  // HU-5780: outside a git repository, the repo check must not shadow the git binary check.
  it("reports Required: git OK outside a git repository while Git repository still fails", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kj-doctor-prereq-"));
    const prevCwd = process.cwd();
    try {
      process.chdir(dir);
      const checks = [
        ...getSystemChecks().filter((c) => c.label === "Git repository"),
        ...getBinaryChecks().filter((c) => c.name === "git"),
      ];
      const report = await runChecks(checks, { config: {} }, { mode: "check-only" });
      printHuman(report, { verbose: false });
      const out = logs.join("\n");
      const repoCheck = report.checks.find((c) => c.label === "Git repository");
      const gitCheck = report.checks.find((c) => c.name === "git" && c.label === "git");
      expect(repoCheck.status).toBe(STATUS.FAIL);
      expect(repoCheck.detail).toBe("Not a git repository");
      expect(gitCheck.status).toBe(STATUS.OK);
      expect(gitCheck.detail).toMatch(/\d+\.\d+/);
      expect(out).toContain("Required: git OK");
    } finally {
      process.chdir(prevCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives every check in the doctor list a unique name", () => {
    const names = buildChecks({}).map((c) => c.name);
    const seen = new Set();
    const duplicates = names.filter((n) => (seen.has(n) ? true : (seen.add(n), false)));
    expect(duplicates).toEqual([]);
  });
});
