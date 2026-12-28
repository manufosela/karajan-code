import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_PENDING_FILE, markEnvPending, clearEnvPending, projectPrepared } from "../../src/environment/env-pending.js";

let projectDir;
beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-env-pending-"));
  execFileSync("git", ["init", "-q", projectDir]);
  fs.mkdirSync(path.join(projectDir, ".karajan"));
});
afterEach(() => fs.rmSync(projectDir, { recursive: true, force: true }));

describe("HU-6246 pending environment installation", () => {
  it("stores the pending marker at the public local path and excludes it from git", async () => {
    fs.writeFileSync(path.join(projectDir, ".gitignore"), "# MARKER_GITIGNORE_HU6246\n");
    await markEnvPending(projectDir);
    expect(ENV_PENDING_FILE).toBe(".karajan/env-install-pending");
    expect(fs.readFileSync(path.join(projectDir, ENV_PENDING_FILE), "utf8")).toMatch(/env install/i);
    expect(execFileSync("git", ["-C", projectDir, "check-ignore", ENV_PENDING_FILE], { encoding: "utf8" }).trim()).toBe(ENV_PENDING_FILE);
    expect(fs.readFileSync(path.join(projectDir, ".gitignore"), "utf8")).toBe("# MARKER_GITIGNORE_HU6246\n");
  });

  it("marks a project unprepared until the pending installation is cleared", async () => {
    fs.writeFileSync(path.join(projectDir, ".karajan/review-gate"), "MARKER_GATE_HU6246\n");
    expect(projectPrepared(projectDir)).toBe(true);
    await markEnvPending(projectDir);
    expect(projectPrepared(projectDir)).toBe(false);
    clearEnvPending(projectDir);
    expect(fs.existsSync(path.join(projectDir, ENV_PENDING_FILE))).toBe(false);
    expect(projectPrepared(projectDir)).toBe(true);
    expect(fs.readFileSync(path.join(projectDir, ".karajan/review-gate"), "utf8")).toBe("MARKER_GATE_HU6246\n");
  });

  it("does not consider a project prepared without a review gate", () => {
    clearEnvPending(projectDir);
    expect(projectPrepared(projectDir)).toBe(false);
    expect(fs.existsSync(path.join(projectDir, ENV_PENDING_FILE))).toBe(false);
  });
});
