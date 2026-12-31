// BOOT-A step 2 (KJC-TSK-0857) — the contract commit. project-new.md asked the
// USER for it, and it was the commit their own freshly installed gates rejected
// (KJC-BUG-0165 exempted the review gate, KJC-BUG-0186 the branch guard). kj
// makes it itself now: only the files kj generated, only while the repo has no
// commit, and never the person's own code.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { bootstrapCommand } from "../../src/commands/bootstrap.js";

let dir;
const quiet = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
// The installers are mocked: what matters here is what gets COMMITTED.
const contract = () => {
  write(".karajan/kj.config.yml", "coder: claude\n");
  write(".karajan/review-gate", "x\n");
  write("CLAUDE.md", "# method\n");
};
const run = (over = {}) => bootstrapCommand({
  config: { projectDir: dir },
  logger: over.logger ?? quiet(),
  flags: {},
  deps: { init: vi.fn(async () => { contract(); return {}; }), env: vi.fn(async () => ({})), ...over.deps },
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-bootc-"));
  execFileSync("git", ["-C", dir, "init", "-q", "-b", "main"], { encoding: "utf8" });
  git("config", "user.email", "t@t");
  git("config", "user.name", "T");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("kj bootstrap × the contract commit", () => {
  it("commits what kj generated, and nothing the person wrote", async () => {
    write("src/app.js", "// mine\n");
    const result = await run();
    expect(result.steps.map((s) => s.name)).toContain("contract");
    const committed = git("show", "--name-only", "--format=", "HEAD").trim().split("\n").sort();
    expect(committed).toContain(".karajan/review-gate");
    expect(committed).toContain("CLAUDE.md");
    expect(committed).not.toContain("src/app.js");
    expect(git("status", "--porcelain", "--", "src/app.js")).toMatch(/src\/app\.js/);
  });

  // KJC-TSK-0879: in a Rulesync repo kj's rules live in .rulesync/rules/karajan.md.
  it("a Rulesync repo's karajan.md is part of the contract", async () => {
    await run({ deps: { init: vi.fn(async () => { contract(); write(".rulesync/rules/karajan.md", "---\nroot: false\n---\n"); return {}; }) } });
    expect(git("show", "--name-only", "--format=", "HEAD")).toContain(".rulesync/rules/karajan.md");
  });

  it("the message says what it is, so nobody has to guess later", async () => {
    await run();
    expect(git("log", "-1", "--format=%s").trim()).toMatch(/^chore\(bootstrap\):/);
  });

  // KJC-BUG-0273: with history, kj still commits what it generated, on a branch.
  it("a repo with history gets the contract committed on a branch", async () => {
    write("README.md", "hi\n");
    git("add", "README.md");
    git("commit", "-qm", "chore: first");
    git("checkout", "-qb", "chore/kj-contract");
    const result = await run();
    expect(result.steps.find((s) => s.name === "contract").status).toBe("done");
    expect(git("log", "-1", "--format=%s").trim()).toMatch(/^chore\(kj\):/);
  });

  it("on the base branch it stops, names the generated files and how to commit them: kj never commits there", async () => {
    write("README.md", "hi\n");
    git("add", "README.md");
    git("commit", "-qm", "chore: first");
    const log = quiet();
    const result = await run({ logger: log });
    expect(result.pending).toBe("contract");
    const reason = log.error.mock.calls.join("\n");
    expect(reason).toContain("CLAUDE.md");
    expect(reason).toContain("git checkout -b chore/kj-contract && kj bootstrap");
    expect(reason).not.toMatch(/git add[\s\S]*git commit/);
    expect(git("log", "--format=%s").trim().split("\n")).toEqual(["chore: first"]);
  });
});
