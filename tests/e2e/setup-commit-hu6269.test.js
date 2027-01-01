import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { removeFolder } from "../_helpers/remove-folder.js";
import { makeScenarioProject } from "../scenarios/helpers/scenario-project.js";

const flags = ["--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-ai-trash", "--no-rulesync"];
let p;
const write = (file, contents) => {
  const target = path.join(p.dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
};
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: p.dir, env: p.env, encoding: "utf8", timeout: 240000 });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ?? ""}` };
};
const kj = (...args) => run("kj", args);
const files = () => p.git("show", "--format=", "--name-only", "HEAD").split("\n").filter(Boolean);
const setup = (fresh = false) => {
  p = makeScenarioProject({ prefix: "kj-hu6269-" });
  delete p.env.KJ_NO_CONTRACT_REVIEW;
  delete p.env.VITEST_WORKER_ID;
  p.env.HOME = p.root;
  p.env.GIT_CONFIG_GLOBAL = "/dev/null";
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), "roles:\n  coder:\n    provider: claude\n  reviewer:\n    provider: codex\nsonarqube:\n  enabled: false\n");
  fs.writeFileSync(path.join(p.root, "bin", "codex"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'codex 1.0'; exit 0; fi\necho called >> "$HOME/reviewer-calls"\nif [ -f "$HOME/reject-review" ]; then\n  echo '{"approved":false,"blocking_issues":[{"description":"MARKER_REVIEW_REJECTED"}],"non_blocking_suggestions":[],"summary":"MARKER_REVIEW_REJECTED"}'\nelse\n  echo '{"approved":true,"blocking_issues":[],"non_blocking_suggestions":[],"summary":"MARKER_REVIEW_APPROVED"}'\nfi\n`, { mode: 0o755 });
  if (fresh) p.git("update-ref", "-d", "HEAD");
  else p.git("checkout", "-qb", "chore/setup-without-card");
  write("src/person.js", "export const MARKER_PERSON_HU6269 = 1;\n");
  fs.appendFileSync(path.join(p.dir, "package.json"), " \n");
};
const marker = () => run("git", ["cat-file", "-e", "HEAD:.karajan/review-gate"]);
const laterCommit = () => {
  write("src/later.js", "export const MARKER_LATER_HU6269 = 1;\n");
  p.git("add", "src/later.js");
  return run("git", ["commit", "-m", "feat: add later code"]);
};
afterEach(() => p?.cleanup());

describe("HU-6269 setup commits through the real CLI", () => {
  it("makes the first commit with the complete contract and no review", () => {
    setup(true);
    p.git("read-tree", "--empty");
    fs.rmSync(path.join(p.dir, "package.json"));
    removeFolder(path.join(p.dir, "src"));
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    expect(init.output).toMatch(/review gate on: every commit/i);
    expect(p.git("rev-list", "--count", "HEAD").trim()).toBe("1");
    expect(files()).toEqual(expect.arrayContaining([".karajan/review-gate", ".karajan/hooks/pre-commit"]));
    expect(files().some((f) => f.startsWith(".github/workflows/kj-"))).toBe(true);
    expect(files()).not.toContain("package.json");
    expect(files()).not.toContain("src/person.js");
    expect(marker().status).toBe(0);
    expect(fs.existsSync(path.join(p.root, "reviewer-calls"))).toBe(false);
    const identity = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    expect(identity.status, identity.output).toBe(0);
    const install = kj("env", "install", "--no-rag");
    expect(install.status, install.output).toBe(0);
    expect(laterCommit().status).not.toBe(0);
  }, 300000);

  it("reviews both generated contracts on a branch without a card and leaves the seal files out", () => {
    setup();
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    expect(init.output).toMatch(/review gate on: every commit/i);
    expect(init.output).toMatch(/card.first[^\n]*(skip|contract)/i);
    expect(marker().status).toBe(0);
    expect(files()).not.toContain("package.json");
    expect(files()).not.toContain("src/person.js");
    expect(files()).not.toContain(".karajan/hooks/pre-commit");
    expect(files().some((f) => f.startsWith(".github/workflows/kj-"))).toBe(false);
    const before = fs.readFileSync(path.join(p.root, "reviewer-calls"), "utf8").trim().split("\n").length;
    const identity = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    expect(identity.status, identity.output).toBe(0);
    const install = kj("env", "install", "--no-rag");
    expect(install.status, install.output).toBe(0);
    expect(fs.readFileSync(path.join(p.root, "reviewer-calls"), "utf8").trim().split("\n").length).toBeGreaterThan(before);
    expect(files()).not.toContain("package.json");
    expect(files()).not.toContain("src/person.js");
    expect(marker().status).toBe(0);
    expect(laterCommit().status).not.toBe(0);
  }, 300000);

  it.each(["base", "work"])("runs the exact command printed by init on the %s branch", (branch) => {
    setup();
    if (branch === "base") p.git("checkout", "-q", "main");
    else fs.writeFileSync(path.join(p.root, "reject-review"), "reject\n");
    const init = kj("init", ...flags);
    const command = /Turn it on with `([^`]+)`/.exec(init.output)?.[1];
    expect(command, init.output).toBeTruthy();
    fs.rmSync(path.join(p.root, "reject-review"), { force: true });
    const commit = run("sh", ["-c", command]);
    expect(commit.status, commit.output).toBe(0);
    expect(commit.output).toMatch(/card.first[^\n]*(skip|contract)/i);
    expect(marker().status).toBe(0);
    expect(files()).not.toContain("package.json");
    expect(files()).not.toContain("src/person.js");
    expect(laterCommit().status).not.toBe(0);
  }, 300000);

  it("says why a reviewer rejected init and commits nothing", () => {
    setup();
    const before = p.git("rev-parse", "HEAD");
    fs.writeFileSync(path.join(p.root, "reject-review"), "reject\n");
    const init = kj("init", ...flags);
    expect(init.output).toMatch(/MARKER_REVIEW_REJECTED/);
    expect(p.git("rev-parse", "HEAD")).toBe(before);
    expect(marker().status).not.toBe(0);
  }, 300000);
});

describe("HU-6269 card-first boundaries", () => {
  it("reviews a contract bringing the marker before the marker is in HEAD, and --check accepts its verdict", () => {
    setup();
    write(".karajan/review-gate", "# MARKER_GATE_HU6269\n");
    write("AGENTS.md", "# MARKER_CONTRACT_HU6269\n");
    p.git("add", ".karajan/review-gate", "AGENTS.md");
    const review = kj("review", "--staged");
    expect(review.status, review.output).toBe(0);
    expect(review.output).toMatch(/card.first[^\n]*(skip|contract)/i);
    const check = kj("review", "--check");
    expect(check.status, check.output).toBe(0);
  }, 300000);

  it("requires a card for a contract staged without the marker even before the marker is in HEAD", () => {
    setup();
    write("AGENTS.md", "# MARKER_CONTRACT_HU6269\n");
    p.git("add", "AGENTS.md");
    const review = kj("review", "--staged");
    expect(review.status, review.output).not.toBe(0);
    expect(review.output).toMatch(/card.first/i);
  }, 300000);

  it.each(["src/a.js", ".karajan/hooks/pre-commit"])("does not exempt a contract with the marker staged alongside %s", (extra) => {
    setup();
    write(".karajan/review-gate", "# MARKER_GATE_HU6269\n");
    write("AGENTS.md", "# MARKER_CONTRACT_HU6269\n");
    write(extra, "MARKER_OTHER_HU6269\n");
    p.git("add", ".karajan/review-gate", "AGENTS.md", extra);
    const review = kj("review", "--staged");
    expect(review.status, review.output).not.toBe(0);
    expect(review.output).toMatch(/card.first/i);
  }, 300000);

  it("requires a card for a contract staged by hand after the marker is in HEAD", () => {
    setup();
    write(".karajan/review-gate", "MARKER_GATE_HU6269\n");
    p.git("add", ".karajan/review-gate");
    p.git("commit", "-qm", "chore: install gate");
    write(".karajan/review-gate", "MARKER_GATE_UPDATED_HU6269\n");
    write("AGENTS.md", "# MARKER_CONTRACT_HU6269\n");
    p.git("add", ".karajan/review-gate", "AGENTS.md");
    const review = kj("review", "--staged");
    expect(review.status, review.output).not.toBe(0);
    expect(review.output).toMatch(/card.first/i);
  }, 300000);
});
