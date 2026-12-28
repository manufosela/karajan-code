import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgent } from "../../src/agents/index.js";
import { registerMeta } from "../../src/cli/register-meta.js";
import { commitCommand } from "../../src/commands/commit.js";
import { writeIdentity } from "../../src/identity/store.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));

let repo, plansDir, savedEnv, logs;
const ENV_KEYS = ["KJ_PLANS_DIR", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (rel, text) => {
  const full = join(repo, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
};
const putHook = (name, script) => {
  const hook = join(repo, ".git", "hooks", name);
  writeFileSync(hook, `#!/bin/sh\n${script}\n`);
  chmodSync(hook, 0o755);
};
const cfg = (extra = {}) => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" } }, ...extra });
const roleFn = (header = "feat: MARKER_HEADER", body = "MARKER_BODY") =>
  vi.fn(async () => ({ output: JSON.stringify({ header, body }), provider: "claude", model: "MARKER_MODEL" }));
async function stageAndApprove(file = "src/a.js", content = "// MARKER_DIFF_LINE\n", verdict = {}) {
  put(file, content);
  git("add", "--", file);
  const diff = git("diff", "--cached");
  await saveVerdict(repo, diff, { verdict: "approved", reviewer: "codex", ...verdict });
  return diff;
}

beforeEach(async () => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-commit-repo-")));
  plansDir = realpathSync(mkdtempSync(join(tmpdir(), "kj-commit-plans-")));
  process.env.KJ_PLANS_DIR = plansDir;
  git("init", "-q", "-b", "main");
  git("config", "user.name", "MARKER_AUTHOR");
  git("config", "user.email", "marker@example.com");
  put(".gitignore", ".karajan/\nnode_modules/\n");
  put("src/a.js", "export const a = 1;\n");
  git("add", ".gitignore", "src/a.js");
  git("commit", "-qm", "chore: init"); git("checkout", "-qb", "work");
  await savePlan(repo, {
    planId: "plan-commit",
    version: 2,
    hus: [{ id: "hu_42", short_id: "HU-42", title: "MARKER_CARD_TITLE", status: "running", acceptance_criteria: ["Given MARKER_GIVEN, when MARKER_WHEN, then MARKER_THEN"] }],
  });
  logs = [];
  vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(createAgent).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(repo, { recursive: true, force: true });
  rmSync(plansDir, { recursive: true, force: true });
});

describe("kj commit --card", () => {
  it("registers kj commit --card <ref> [--base <branch>] [--json] in registerMeta", () => {
    const program = new Command();
    registerMeta(program, { pkgVersion: "0.0.0-test" });
    const cmd = program.commands.find((c) => c.name() === "commit");
    expect(cmd).toBeDefined();
    expect(cmd.options.map((o) => o.long)).toEqual(expect.arrayContaining(["--card", "--base", "--json"]));
  });

  it("refuses unapproved or rejected diffs via assertStep without running the role, and allows settled_by_solomon", async () => {
    const runRole = roleFn();
    const headBefore = git("rev-parse", "HEAD").trim();
    put("src/a.js", "// MARKER_UNREVIEWED\n");
    git("add", "src/a.js");
    const staged = git("diff", "--cached");
    await expect(commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole } })).rejects.toThrow(/review|code_written/i);
    await saveVerdict(repo, staged, { verdict: "rejected", reviewer: "codex" });
    await expect(commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole } })).rejects.toThrow(/code_retry|rejected_1/i);
    expect(runRole).not.toHaveBeenCalled();
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);
    expect(git("diff", "--cached")).toBe(staged);

    await saveVerdict(repo, staged, { verdict: "approved", reviewer: "solomon:agy", arbitration: { ruling: "approve" } });
    const res = await commitCommand({ config: cfg(), flags: { card: "HU-42", json: true }, deps: { runRole } });
    expect(res.header).toBe("feat: MARKER_HEADER");
    expect(git("rev-parse", "HEAD").trim()).not.toBe(headBefore);
  });

  it("refuses unstaged edits to reviewed files naming them, and never runs git add", async () => {
    const runRole = roleFn();
    const diff = await stageAndApprove("src/MARKER_REVIEWED.js", "export const v = 1;\n");
    put("src/MARKER_REVIEWED.js", "export const v = 2;\n");
    const headBefore = git("rev-parse", "HEAD").trim();
    await expect(commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole } })).rejects.toThrow(/MARKER_REVIEWED\.js/);
    expect(runRole).not.toHaveBeenCalled();
    expect(git("diff", "--cached")).toBe(diff);
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);

    git("reset", "--hard", "-q");
    git("clean", "-fdq");
    const testBody = "// MARKER_CONTRACT_TEST\n";
    put("tests/MARKER_CONTRACT.test.js", testBody);
    put(".karajan/harness/test-contract/HU-42.json", JSON.stringify({
      card: "HU-42", red: "verified", files: [{ path: "tests/MARKER_CONTRACT.test.js", sha256: createHash("sha256").update(testBody).digest("hex") }],
    }));
    await stageAndApprove("src/a.js", "// MARKER_ONLY_STAGED\n");
    await commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole } });
    const committedFiles = git("show", "--name-only", "--format=", "HEAD").trim().split("\n");
    expect(committedFiles).toContain("src/a.js");
    expect(committedFiles).not.toContain("tests/MARKER_CONTRACT.test.js");
    expect(git("status", "--porcelain", "-uall")).toContain("tests/MARKER_CONTRACT.test.js");
  });

  it("refuses when MERGE_HEAD is present and tells the user git commit --no-edit", async () => {
    const runRole = roleFn();
    git("checkout", "-qb", "side");
    put("src/side.js", "export const side = 1;\n");
    git("add", "src/side.js");
    git("commit", "-qm", "feat: side");
    git("checkout", "-q", "work");
    git("merge", "--no-commit", "--no-ff", "side");
    const diff = git("diff", "--cached");
    await saveVerdict(repo, diff, { verdict: "approved", reviewer: "codex" });
    const headBefore = git("rev-parse", "HEAD").trim();
    await expect(commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole } })).rejects.toThrow(/git commit --no-edit/);
    expect(runRole).not.toHaveBeenCalled();
    expect(existsSync(join(repo, ".git", "MERGE_HEAD"))).toBe(true);
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);
  });

  it("passes card, diff, convention, 10 non-merge commits, and commitlint output to writeCommitMessage", async () => {
    put("src/old.js", "0\n");
    git("add", "src/old.js");
    git("commit", "-qm", "feat: MARKER_OLD_11");
    git("checkout", "-qb", "side-merge");
    put("src/s.js", "s\n");
    git("add", "src/s.js");
    git("commit", "-qm", "feat: MARKER_SIDE_MERGE");
    git("checkout", "-q", "work");
    git("merge", "--no-ff", "-qm", "Merge branch 'side-merge'", "side-merge");
    for (let i = 1; i <= 10; i += 1) {
      put("src/hist.js", `${i}\n`);
      git("add", "src/hist.js");
      git("commit", "-qm", `feat: MARKER_RECENT_${i}`);
    }
    const lintBin = join(repo, "node_modules", ".bin", "commitlint");
    put("node_modules/.bin/commitlint", "#!/bin/sh\nif grep -q MARKER_LINT_FAIL \"$2\"; then echo 'MARKER_COMMITLINT_ERR' >&2; exit 1; fi\n");
    chmodSync(lintBin, 0o755);

    await stageAndApprove("src/a.js", "// MARKER_DIFF_LINE\n");
    const runRole = vi.fn()
      .mockResolvedValueOnce({ output: JSON.stringify({ header: "feat: MARKER_LINT_FAIL", body: "" }), provider: "claude", model: "MARKER_MODEL" })
      .mockResolvedValueOnce({ output: JSON.stringify({ header: "feat: MARKER_CLEAN_HEADER", body: "" }), provider: "claude", model: "MARKER_MODEL" });
    await commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole } });

    expect(runRole).toHaveBeenCalledTimes(2);
    const [firstPrompt, secondPrompt] = runRole.mock.calls.map((c) => c[0].prompt);
    expect(firstPrompt).toContain("HU-42");
    expect(firstPrompt).toContain("MARKER_CARD_TITLE");
    expect(firstPrompt).toContain("MARKER_GIVEN");
    expect(firstPrompt).toContain("MARKER_DIFF_LINE");
    expect(firstPrompt).toMatch(/conventional/i);
    expect(firstPrompt).toContain("MARKER_RECENT_1");
    expect(firstPrompt).toContain("MARKER_RECENT_10");
    expect(firstPrompt).not.toContain("MARKER_OLD_11");
    expect(firstPrompt).not.toContain("Merge branch 'side-merge'");
    expect(secondPrompt).toContain("MARKER_COMMITLINT_ERR");
    expect(git("log", "-1", "--format=%s").trim()).toBe("feat: MARKER_CLEAN_HEADER");
    expect(git("status", "--porcelain").trim()).toBe("");

    await stageAndApprove("src/a.js", "// MARKER_FREE_CONV\n");
    const freeRole = roleFn("Add free style commit", "");
    await commitCommand({ config: cfg({ method_gates: { commit_convention: "free" } }), flags: { card: "HU-42" }, deps: { runRole: freeRole } });
    expect(freeRole).toHaveBeenCalledTimes(1);
    expect(freeRole.mock.calls[0][0].prompt).toMatch(/free|history/i);
  });

  it("runs commiter read-only via resolveRole with quota fallback when deps.runRole is omitted", async () => {
    await stageAndApprove("src/a.js", "// MARKER_FALLBACK\n");
    const headBefore = git("rev-parse", "HEAD").trim();
    await expect(commitCommand({ config: { projectDir: repo }, flags: { card: "HU-42" } })).rejects.toThrow(/commiter|coder|agent|provider/i);
    expect(createAgent).not.toHaveBeenCalled();
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);

    const primary = { reviewTask: vi.fn(async () => ({ ok: false, error: "You've hit your usage limit" })) };
    const backup = { reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ header: "feat: MARKER_BACKUP_MSG", body: "" }) })) };
    vi.mocked(createAgent).mockImplementation((provider) => (provider === "claude" ? primary : backup));
    const config = cfg({ roles: { coder: { provider: "claude" }, commiter: { fallback: { provider: "codex", model: "MARKER_BACKUP_MODEL" } } } });
    const res = await commitCommand({ config, flags: { card: "HU-42", json: true } });

    expect(primary.reviewTask).toHaveBeenCalledWith(expect.objectContaining({ role: "commiter", prompt: expect.any(String) }));
    expect(backup.reviewTask).toHaveBeenCalledWith(expect.objectContaining({ role: "commiter", prompt: expect.any(String) }));
    expect(res.writtenBy).toEqual({ role: "commiter", agent: "codex", model: "MARKER_BACKUP_MODEL" });
    expect(git("log", "-1", "--format=%s").trim()).toBe("feat: MARKER_BACKUP_MSG");
  });

  it("requires identity (kj identity set), applies resolveRunIdentity, and runs git hooks without --no-verify", async () => {
    const runRole = roleFn();
    const diff = await stageAndApprove("src/a.js", "// MARKER_IDENTITY\n");
    git("config", "--unset", "user.name");
    git("config", "--unset", "user.email");
    const headBefore = git("rev-parse", "HEAD").trim();
    await expect(commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole } })).rejects.toThrow(/kj identity set/);
    expect(runRole).not.toHaveBeenCalled();
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);

    git("reset", "--hard", "-q");
    git("config", "user.name", "MARKER_AUTHOR");
    git("config", "user.email", "local-ignored@example.com");
    writeIdentity(repo, { gh_user: "marker-gh", git_email: "marker-declared@example.com" });
    git("add", ".gitignore");
    git("commit", "-qm", "chore: ignore identity");
    const headWithIdentity = git("rev-parse", "HEAD").trim();
    const reviewedDiff = await stageAndApprove("src/a.js", "// MARKER_IDENTITY\n");
    putHook("commit-msg", "echo 'MARKER_HOOK_REJECT' >&2; exit 1");
    await expect(commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole } })).rejects.toThrow(/MARKER_HOOK_REJECT/);
    expect(git("rev-parse", "HEAD").trim()).toBe(headWithIdentity);
    expect(git("diff", "--cached")).toBe(reviewedDiff);
    expect(git("status", "--porcelain").trim()).toBe("M  src/a.js");

    rmSync(join(repo, ".git", "hooks", "commit-msg"));
    await commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole } });
    expect(git("log", "-1", "--format=%an|%ae|%cn|%ce").trim()).toBe("MARKER_AUTHOR|marker-declared@example.com|MARKER_AUTHOR|marker-declared@example.com");
  });

  it("takes the commit back keeping hook changes staged if a hook changes the reviewed diff", async () => {
    await stageAndApprove("src/a.js", "// MARKER_BEFORE_HOOK\n");
    const headBefore = git("rev-parse", "HEAD").trim();
    putHook("pre-commit", "echo '// MARKER_HOOK_MUTATION' >> src/a.js && git add src/a.js && echo '// MARKER_WT' > src/wt.js");
    const err = await commitCommand({ config: cfg(), flags: { card: "HU-42" }, deps: { runRole: roleFn() } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/hook.*chang|chang.*hook/i);
    expect(err.message).toMatch(/reviewed diff/i);
    expect(err.message).toMatch(/took.*back|undid|undo|reset|reverted|rolled back/i);
    expect(err.message).toMatch(/(?=.*staged)(?=.*review.*again)/i);
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);
    expect(git("diff", "--cached")).toContain("MARKER_HOOK_MUTATION");
    expect(git("diff", "--cached")).toContain("MARKER_BEFORE_HOOK");
    expect(git("status", "--porcelain").trimEnd()).toBe("M  src/a.js\n?? src/wt.js");
  });

  it("prints short sha, header, and writer; emits { sha, header, writtenBy } for --json; and pushes nothing", async () => {
    const bare = realpathSync(mkdtempSync(join(tmpdir(), "kj-commit-bare-")));
    try {
      git("init", "--bare", "-q", bare);
      git("remote", "add", "origin", bare);
      git("push", "-q", "-u", "origin", "main");
      const remoteBefore = git("rev-parse", "origin/main").trim();

      await stageAndApprove("src/a.js", "// MARKER_HUMAN_OUT\n");
      await commitCommand({ config: cfg(), flags: { card: "HU-42", base: "main" }, deps: { runRole: roleFn("feat: MARKER_HUMAN_HDR") } });
      const humanSha = git("rev-parse", "--short", "HEAD").trim();
      const humanOut = logs.join("\n");
      expect(humanOut).toContain(humanSha);
      expect(humanOut).toContain("feat: MARKER_HUMAN_HDR");
      expect(humanOut).toMatch(/claude|commiter/i);
      expect(git("rev-parse", "origin/main").trim()).toBe(remoteBefore);

      logs = [];
      await stageAndApprove("src/a.js", "// MARKER_JSON_OUT\n");
      const res = await commitCommand({ config: cfg(), flags: { card: "HU-42", base: "main", json: true }, deps: { runRole: roleFn("feat: MARKER_JSON_HDR") } });
      const fullSha = git("rev-parse", "HEAD").trim();
      const parsed = JSON.parse(logs[0]);
      expect(res).toEqual(parsed);
      expect(fullSha.startsWith(parsed.sha)).toBe(true);
      expect(parsed.sha.length).toBeGreaterThanOrEqual(7);
      expect(parsed).toMatchObject({ header: "feat: MARKER_JSON_HDR", writtenBy: { role: "commiter", agent: "claude", model: "MARKER_MODEL" } });
      expect(git("rev-parse", "origin/main").trim()).toBe(remoteBefore);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
