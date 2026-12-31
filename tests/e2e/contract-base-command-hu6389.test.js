import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pendingSeal } from "../../src/harden/pending-seal.js";
import { makeScenarioProject } from "../scenarios/helpers/scenario-project.js";

const flags = ["--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-ai-trash", "--no-rulesync"];
let p;
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: p.dir, env: p.env, encoding: "utf8", timeout: 240000 });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ?? ""}` };
};
const kj = (...args) => run("kj", args);
const setup = ({ excludeRag = true } = {}) => {
  p = makeScenarioProject({ prefix: "kj-hu6389-" });
  delete p.env.KJ_NO_CONTRACT_REVIEW;
  delete p.env.VITEST_WORKER_ID;
  delete p.env.LINEAR_API_KEY;
  p.env.HOME = p.root;
  p.env.GIT_CONFIG_GLOBAL = "/dev/null";
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), `${excludeRag ? "rag:\n  exclude: ['**']\n" : ""}roles:\n  coder:\n    provider: claude\n  reviewer:\n    provider: codex\nsonarqube:\n  enabled: false\n`);
  fs.writeFileSync(path.join(p.root, "bin", "codex"), "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'codex 1.0'; exit 0; fi\necho '{\"approved\":true,\"blocking_issues\":[],\"non_blocking_suggestions\":[],\"summary\":\"MARKER_APPROVED\"}'\n", { mode: 0o755 });
  p.git("update-ref", "-d", "HEAD");
  p.git("read-tree", "--empty");
  fs.rmSync(path.join(p.dir, "package.json"), { force: true });
};
const openFiles = () => p.git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((line) => line.slice(3));
afterEach(() => { p?.cleanup(); p = null; });

describe("HU-6389 base branch contract instructions", () => {
  for (const { action, noRag } of [
    { action: "env install", noRag: true },
    { action: "env install", noRag: false },
    { action: "bootstrap", noRag: false },
  ]) {
    it(`${action}${noRag ? " --no-rag" : ""} prints a command that commits the loose contract on a branch`, () => {
      setup({ excludeRag: !noRag });
      const init = kj("init", ...flags);
      expect(init.status, init.output).toBe(0);
      const identity = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
      expect(identity.status, identity.output).toBe(0);
      const base = p.git("rev-parse", "HEAD").trim();
      const first = action === "bootstrap" ? kj("bootstrap") : kj("env", "install", ...(noRag ? ["--no-rag"] : []));
      expect(first.status, first.output).toBe(0);
      expect(first.output).toContain("AGENTS.md");
      const command = first.output.match(/git checkout -b chore\/kj-contract && kj (?:env install(?: --no-rag)?|bootstrap)/)?.[0];
      expect(command).toBe(`git checkout -b chore/kj-contract && kj ${action}${noRag ? " --no-rag" : ""}`);
      expect(first.output).not.toMatch(/git add[\s\S]*git commit/);
      expect(p.git("rev-parse", "main").trim()).toBe(base);
      const retry = run("sh", ["-c", command]);
      expect(retry.status, retry.output).toBe(0);
      expect(p.git("branch", "--show-current").trim()).toBe("chore/kj-contract");
      expect(p.git("rev-parse", "main").trim()).toBe(base);
      expect(p.git("show", "--format=", "--name-only", "HEAD")).toContain("AGENTS.md");
      expect(openFiles().filter((file) => !pendingSeal(p.dir).includes(file))).toEqual([]);
    }, 300000);
  }

  it("harden gives the card and review steps when the review gate is installed", () => {
    setup();
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    const identity = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    expect(identity.status, identity.output).toBe(0);
    const install = kj("env", "install", "--no-rag");
    expect(install.status, install.output).toBe(0);
    p.git("add", "-f", ".");
    const tree = p.git("write-tree").trim();
    const commit = p.git("commit-tree", tree, "-p", "HEAD", "-m", "chore: fixture contract").trim();
    p.git("update-ref", "HEAD", commit);
    p.git("rm", "--cached", "AGENTS.md");
    const withoutAgents = p.git("write-tree").trim();
    const deleted = p.git("commit-tree", withoutAgents, "-p", "HEAD", "-m", "chore: fixture remove contract").trim();
    p.git("update-ref", "HEAD", deleted);
    const base = p.git("rev-parse", "HEAD").trim();
    fs.rmSync(path.join(p.dir, "AGENTS.md"));
    const harden = kj("harden");
    expect(harden.status, harden.output).toBe(0);
    expect(harden.output).toMatch(/(?:branch|rama)[\s\S]*(?:card|tarjeta)[\s\S]*git add[\s\S]*AGENTS\.md[\s\S]*kj review --staged[\s\S]*git commit/i);
    expect(harden.output).not.toContain("chore/kj-contract");
    expect(p.git("rev-parse", "HEAD").trim()).toBe(base);
  }, 300000);
});
