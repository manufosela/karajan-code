import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitCommand } from "../../src/commands/commit.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

let repo, plans, output;
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" });
const put = (path, data) => { const p = join(repo, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, data); };
const preset = (rules = {}) => JSON.stringify({ extends: ["@commitlint/config-conventional"], rules });
const role = (...headers) => vi.fn(async () => ({ output: JSON.stringify({ header: headers.shift() ?? "feat: valid", body: "" }), provider: "claude", model: "MARKER_MODEL" }));
const run = (runRole) => commitCommand({ config: { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" } }, method_gates: { commit_convention: "project" } }, flags: { card: "HU-42" }, deps: { runRole } });
const approve = async () => { put("src/a.js", "// MARKER_CHANGE\n"); git("add", "src/a.js"); await saveVerdict(repo, git("diff", "--cached"), { verdict: "approved", reviewer: "codex" }); };
const lint = (script) => { put("node_modules/.bin/commitlint", `#!/bin/sh\n${script}\n`); chmodSync(join(repo, "node_modules/.bin/commitlint"), 0o755); };
const bad = "feat(cycle): Solomon rules on red tests at the third return to the coder (HU-6366)";

beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), "kj-hu6381-commit-")); plans = mkdtempSync(join(tmpdir(), "kj-hu6381-plans-"));
  vi.stubEnv("KJ_PLANS_DIR", plans); vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null"); vi.stubEnv("GIT_CONFIG_SYSTEM", "/dev/null"); vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  git("init", "-q", "-b", "main"); git("config", "user.name", "MARKER_AUTHOR"); git("config", "user.email", "marker@example.test");
  put(".gitignore", ".karajan/\nnode_modules/\n.commitlintrc*\ncommitlint.config.js\npackage.json\n"); put("src/a.js", "// base\n"); git("add", ".gitignore", "src/a.js"); git("commit", "-qm", "chore: base"); git("checkout", "-qb", "work");
  await savePlan(repo, { planId: "plan-commit", version: 2, hus: [{ id: "hu_42", short_id: "HU-42", title: "MARKER_CARD", status: "running", acceptance_criteria: ["Given a change, when reviewed, then commit"] }] });
  put(".commitlintrc.json", preset()); output = []; for (const method of ["log", "warn", "error"]) vi.spyOn(console, method).mockImplementation((...args) => output.push(args.join(" ")));
  await approve();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(repo, { recursive: true, force: true }); rmSync(plans, { recursive: true, force: true }); });

describe("HU-6381 commit headers", () => {
  it("returns subject-case to the commiter and commits the corrected header", async () => {
    const writer = role(bad, "feat(cycle): apply the ruling"); await run(writer);
    expect(writer).toHaveBeenCalledTimes(2);
    expect(writer.mock.calls[1][0].prompt).toContain("subject-case");
    expect(git("log", "-1", "--format=%s").trim()).toBe("feat(cycle): apply the ruling");
  });
  it("leaves HEAD, index and working tree unchanged after two refused answers", async () => {
    const before = [git("rev-parse", "HEAD"), git("write-tree"), git("status", "--porcelain=v1", "-uall")];
    await expect(run(role(bad, bad))).rejects.toThrow(/subject-case/);
    expect([git("rev-parse", "HEAD"), git("write-tree"), git("status", "--porcelain=v1", "-uall")]).toEqual(before);
  });
  it.each([["other: valid", "type-enum"], ["valid subject", "type-empty"], ["fix: valid.", "subject-full-stop"], [`fix: ${"a".repeat(60)}`, "header-max-length"]])("refuses %s with %s", async (header, rule) => {
    put(".commitlintrc.json", preset({ "header-max-length": [2, "always", 50] }));
    await expect(run(role(header, header))).rejects.toThrow(new RegExp(rule));
  });
  it("replaces the preset type enum", async () => {
    put(".commitlintrc.json", preset({ "type-enum": [2, "always", ["card"]] }));
    await expect(run(role("feat: x", "feat: x"))).rejects.toThrow(/type-enum/);
    await run(role("card: x")); expect(git("log", "-1", "--format=%s").trim()).toBe("card: x");
  });
  it("does not refuse disabled or warning rules", async () => {
    put(".commitlintrc.json", preset({ "subject-case": [0], "subject-full-stop": [1, "never", "."] }));
    await run(role("feat: Uppercase.")); expect(git("log", "-1", "--format=%s").trim()).toBe("feat: Uppercase.");
  });
  it.each([[".commitlintrc.yml", "extends: ['@commitlint/config-conventional']\n"], [".commitlintrc", "extends: ['@commitlint/config-conventional']\n"], ["package.json", JSON.stringify({ commitlint: { extends: ["@commitlint/config-conventional"] } })]])("reads %s", async (file, contents) => {
    rmSync(join(repo, ".commitlintrc.json")); put(file, contents);
    await expect(run(role(bad, bad))).rejects.toThrow(/subject-case/);
  });
  it.each([["commitlint.config.js", "require('node:fs').writeFileSync('MARKER_EXECUTED', 'x'); module.exports = {};"], [".commitlintrc.json", "{ invalid"], [".commitlintrc.json", JSON.stringify({ extends: ["MARKER_UNKNOWN_PRESET"], rules: { "type-enum": [2, "always", ["card"]] } })]])("warns about unread parts of %s without executing config", async (file, contents) => {
    rmSync(join(repo, ".commitlintrc.json")); put(file, contents);
    if (contents.includes("MARKER_UNKNOWN_PRESET")) await expect(run(role("feat: x", "feat: x"))).rejects.toThrow(/type-enum/);
    await run(role(contents.includes("MARKER_UNKNOWN_PRESET") ? "card: Uppercase" : "feat: Uppercase"));
    expect(output.join("\n")).toContain(file); expect(output.join("\n")).toMatch(/not|cannot|unable|unknown|parse|unsupported/i);
    expect(existsSync(join(repo, "MARKER_EXECUTED"))).toBe(false);
  });
  it("defers to installed commitlint", async () => {
    lint("exit 0"); await run(role(bad)); expect(git("log", "-1", "--format=%s").trim()).toBe(bad);
  });
  it("adds no rule when there is no config", async () => {
    rmSync(join(repo, ".commitlintrc.json")); await run(role(bad)); expect(git("log", "-1", "--format=%s").trim()).toBe(bad);
    expect(output.join("\n")).toMatch(/config.*(none|no |not found)|finds none/i);
  });
  it("lets installed commitlint judge without a missing-config warning", async () => {
    rmSync(join(repo, ".commitlintrc.json")); lint("echo MARKER_LINT_REASON >&2; exit 1");
    await expect(run(role(bad, bad))).rejects.toThrow(/MARKER_LINT_REASON/);
    expect(output.join("\n")).not.toMatch(/config.*(none|no |not found)|finds none/i);
  });
});
