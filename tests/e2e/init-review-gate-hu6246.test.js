import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeStackProject } from "../scenarios/helpers/stack-project.js";

const flags = ["--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-ai-trash", "--no-rulesync"];
let p;
const project = () => {
  p = makeStackProject({ files: { "package.json": '{"name":"scn-hu6246","private":true,"scripts":{"test":"true"}}\n' } });
  p.env.HOME = p.root;
  p.git("checkout", "-qb", "chore/hu6246-setup");
  return p;
};
afterEach(() => p?.cleanup());

describe("HU-6246: init review gate in a real project", () => {
  it("commits the gate, reports it on, keeps a second init unchanged, and rejects unreviewed code", () => {
    const repo = project();
    const first = repo.kj("init", ...flags);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toMatch(/review gate[^\n]*\bon\b/i);
    const marker = repo.git("show", "HEAD:.karajan/review-gate");
    expect(marker).toBe(repo.read(".karajan/review-gate"));
    const before = repo.git("status", "--porcelain=v1", "--untracked-files=all");
    const second = repo.kj("init", ...flags);
    expect(second.status, second.stderr).toBe(0);
    expect(repo.git("status", "--porcelain=v1", "--untracked-files=all")).toBe(before);
    expect(repo.read(".karajan/review-gate")).toBe(marker);
    repo.write("src/marker.js", "export const MARKER_CODE_HU6246 = 1;\n");
    repo.git("add", "src/marker.js");
    const commit = repo.run("git", ["commit", "-m", "feat: add marker"]);
    expect(commit.status).not.toBe(0);
    expect(commit.output).toMatch(/review|verdict|card/i);
  }, 300_000);

  it("after init, env install still installs the method", () => {
    const repo = project();
    const init = repo.kj("init", ...flags);
    expect(init.status, init.stderr).toBe(0);
    expect(fs.existsSync(path.join(repo.dir, ".karajan/review-gate"))).toBe(true);
    const marker = repo.read(".karajan/review-gate");
    const pending = repo.git("ls-files", "--others", "--ignored", "--exclude-standard", "--", ".karajan").split("\n").filter((file) => {
      if (!file || !fs.statSync(path.join(repo.dir, file)).isFile()) return false;
      const description = `${file} ${repo.read(file)}`;
      return /pending|not.run|not.installed/i.test(description) && /env|install|method|prepar/i.test(description);
    });
    expect(pending.length).toBeGreaterThan(0);
    expect(repo.git("status", "--porcelain=v1", "--untracked-files=all")).not.toContain(pending[0]);
    const identity = repo.kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    expect(identity.status, identity.stderr).toBe(0);
    const boot = repo.kj("env", "install", "--no-rag");
    expect(boot.status, boot.stderr).toBe(3);
    expect(boot.stdout).toMatch(/NOT committed/i);
    expect(boot.stdout).toMatch(/git commit/i);
    expect(repo.read("AGENTS.md")).toMatch(/Karajan method/i);
    expect(repo.read(".karajan/review-gate")).toBe(marker);
    expect(pending.some((file) => !fs.existsSync(path.join(repo.dir, file)))).toBe(true);
  }, 300_000);
});
