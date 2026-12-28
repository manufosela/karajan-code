import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { reviewGateState } from "../../src/commands/init-review-gate.js";

let root, dir;
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
const write = (file, value) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), value); };
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-gate-command-")); dir = path.join(root, "repo"); fs.mkdirSync(dir);
  git("init", "-q", "-b", "main"); git("config", "core.hooksPath", ".git/hooks"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.test");
  write("README.md", "initial\n"); git("add", "README.md"); git("commit", "-qm", "chore: initial"); git("checkout", "-qb", "work");
  write(".karajan/review-gate", "enabled\n"); write("AGENTS.md", "MARKER_CONTRACT_HU6246\n");
  write(".git/hooks/pre-commit", "#!/bin/sh\nkj review --check || exit\n"); fs.chmodSync(path.join(dir, ".git/hooks/pre-commit"), 0o755);
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "bin/kj"), "#!/bin/sh\n[ \"$MARKER_REVIEW\" = approved ]\n", { mode: 0o755 });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it.each([true, false])("reports the committed gate with hook enforcement %s when harden is skipped", (enforced) => {
  git("add", ".karajan/review-gate");
  git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "chore: declare gate");
  if (!enforced) fs.unlinkSync(path.join(dir, ".git/hooks/pre-commit"));
  const state = reviewGateState({ projectDir: dir, harden: "skipped", personal: false, installed: false });
  expect(state.on).toBe(enforced);
  expect(state.declared).toBe(true);
  if (!enforced) expect(state.reason).toMatch(/hook/i);
});

it.each(["staged", "rejected", "approved"])("the suggested activation command handles %s", (scenario) => {
  if (scenario === "staged") { write("other.js", "MARKER_OTHER_HU6246\n"); git("add", "other.js"); }
  const before = git("status", "--porcelain"); const head = git("rev-parse", "HEAD");
  const state = reviewGateState({ projectDir: dir, harden: "done", personal: false, installed: true, contract: { committed: false, files: ["AGENTS.md"] } });
  const result = spawnSync("sh", ["-c", state.command], { cwd: dir, env: { ...process.env, PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`, MARKER_REVIEW: scenario === "rejected" ? "rejected" : "approved" }, encoding: "utf8" });
  expect(state.on).toBe(false);
  expect(result.status === 0).toBe(scenario === "approved");
  expect(git("rev-parse", "HEAD") !== head).toBe(scenario === "approved");
  if (scenario === "staged") expect(git("status", "--porcelain")).toBe(before);
  if (scenario === "approved") expect(git("show", "--format=", "--name-only", "HEAD").trim().split("\n").sort()).toEqual([".karajan/review-gate", "AGENTS.md"]);
});
