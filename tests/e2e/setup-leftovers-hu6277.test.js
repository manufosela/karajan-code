import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { assertStep } from "../../src/hu/step-gate.js";
import { makeScenarioProject } from "../scenarios/helpers/scenario-project.js";

const flags = ["--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-ai-trash", "--no-rulesync"];
let p;
let fixtureDir;

const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: p.dir, env: p.env, encoding: "utf8", timeout: 240000 });
  return { status: result.status, stdout: result.stdout ?? "", output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ?? ""}` };
};
const kj = (...args) => run("kj", args);
const committedFiles = () => new Set(p.git("log", "--format=", "--name-only").split("\n").filter(Boolean));
const statusLines = () => p.git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean);

const setup = (fresh = false) => {
  p = makeScenarioProject({ prefix: "kj-hu6277-" });
  delete p.env.KJ_NO_CONTRACT_REVIEW;
  delete p.env.VITEST_WORKER_ID;
  p.env.HOME = p.root;
  p.env.GIT_CONFIG_GLOBAL = "/dev/null";
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), "roles:\n  coder:\n    provider: claude\n  reviewer:\n    provider: codex\nsonarqube:\n  enabled: false\n");
  fs.writeFileSync(path.join(p.root, "bin", "codex"), "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'codex 1.0'; exit 0; fi\necho '{\"approved\":true,\"blocking_issues\":[],\"non_blocking_suggestions\":[],\"summary\":\"MARKER_APPROVED\"}'\n", { mode: 0o755 });
  if (fresh) p.git("update-ref", "-d", "HEAD");
  else p.git("checkout", "-qb", "chore/setup");
};

const prepareFirstCard = ({ onMain = false } = {}) => {
  if (!onMain) p.git("branch", "-f", "main", "HEAD");
  p.git("checkout", "-qb", "feat/HU-0001-first");
  const added = kj("hu", "add", "MARKER_FIRST_CARD_HU6277", "--id", "HU-0001", "--ac", "Given MARKER_AC_HU6277", "--tier", "trivial");
  fixtureDir = fs.mkdtempSync(path.join(p.root, "fx-"));
  const cfgPath = path.join(p.kjHome, "kj.config.yml");
  const cfg = yaml.load(fs.readFileSync(cfgPath, "utf8")) || {};
  cfg.roles = { ...(cfg.roles ?? {}), tester: { provider: "fake" } };
  fs.writeFileSync(cfgPath, yaml.dump(cfg));
  const nextJson = kj("next", "--card", "HU-0001", "--json");
  const nextText = kj("next", "--card", "HU-0001");
  const testRes = p.kjFake(fixtureDir, "test", "--card", "HU-0001");
  return { added, nextJson, nextText, testOut: `${testRes.stdout ?? ""}${testRes.stderr ?? ""}` };
};

afterEach(() => {
  p?.cleanup();
  p = null;
  fixtureDir = null;
});

describe("HU-6277 first card after kj init -> env install -> identity set -> env install", () => {
  it("commits every contract file in a repo with history so kj next names kj test and kj test is legal", async () => {
    setup(false);
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    const first = kj("env", "install", "--no-rag");
    expect(first.status, first.output).toBe(3);
    expect(first.output).toContain("AGENTS.md");
    expect(first.output).toMatch(/git add[\s\S]*git commit/);
    expect(first.output).not.toMatch(/IN EFFECT|setup is complete/i);

    const ignoreBefore = fs.readFileSync(path.join(p.dir, ".gitignore"), "utf8");
    const diffBefore = p.git("diff");
    const identity = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    expect(identity.status, identity.output).toBe(0);
    expect(fs.readFileSync(path.join(p.dir, ".gitignore"), "utf8")).toBe(ignoreBefore);
    expect(p.git("diff")).toBe(diffBefore);

    const second = kj("env", "install", "--no-rag");
    expect(second.status, second.output).toBe(0);
    expect([...committedFiles()]).toEqual(expect.arrayContaining([".karajan/review-gate", ".gitignore", "AGENTS.md"]));
    expect(statusLines().some((l) => /(AGENTS\.md|\.gitignore|\.karajan\/review-gate|\.karajan\/env-install)/.test(l))).toBe(false);

    const { added, nextJson, nextText, testOut } = prepareFirstCard();
    expect(added.status, added.output).toBe(0);
    expect(nextJson.status, nextJson.output).toBe(0);
    expect(JSON.parse(nextJson.stdout)).toMatchObject({ state: "new", next: "test", command: "kj test --card HU-0001" });
    expect(nextText.output).toContain("kj test --card HU-0001");
    expect(await assertStep({ projectDir: p.dir, cardId: "HU-0001", step: "test", base: "main" })).toMatchObject({ legal: true, state: "new", step: "test" });
    expect(testOut).not.toMatch(/test is not legal|needs a clean tree/i);
    expect(fs.existsSync(path.join(fixtureDir, "fake-calls.log"))).toBe(true);
  }, 300000);

  it("allows kj next and kj test on the first card in a repository with no commit even while kj-written AGENTS.md stays uncommitted on main", async () => {
    setup(true);
    p.git("read-tree", "--empty");
    fs.rmSync(path.join(p.dir, "package.json"), { force: true });
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    const first = kj("env", "install", "--no-rag");
    expect(first.status, first.output).toBe(3);

    const ignoreBefore = fs.readFileSync(path.join(p.dir, ".gitignore"), "utf8");
    const identity = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    expect(identity.status, identity.output).toBe(0);
    expect(fs.readFileSync(path.join(p.dir, ".gitignore"), "utf8")).toBe(ignoreBefore);

    const second = kj("env", "install", "--no-rag");
    expect(second.status, second.output).toBe(0);
    expect(second.output).toContain("AGENTS.md");
    expect(second.output).toContain("git checkout -b chore/kj-contract && kj env install");
    expect(statusLines().join("\n")).toContain("AGENTS.md");

    const { added, nextJson, testOut } = prepareFirstCard({ onMain: true });
    expect(added.status, added.output).toBe(0);
    expect(JSON.parse(nextJson.stdout)).toMatchObject({ state: "new", next: "test", command: "kj test --card HU-0001" });
    expect(await assertStep({ projectDir: p.dir, cardId: "HU-0001", step: "test", base: "main" })).toMatchObject({ legal: true, state: "new", step: "test" });
    expect(testOut).not.toMatch(/test is not legal|needs a clean tree/i);
    expect(fs.existsSync(path.join(fixtureDir, "fake-calls.log"))).toBe(true);
  }, 300000);

  it("keeps .gitignore byte-for-byte when .karajan/* ignores identity, and uses local exclude when unignored", () => {
    setup(false);
    fs.writeFileSync(path.join(p.dir, ".gitignore"), ".karajan/*\n");
    p.git("add", ".gitignore");
    p.git("commit", "-qm", "chore: gitignore");
    const before = fs.readFileSync(path.join(p.dir, ".gitignore"), "utf8");
    const r1 = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    expect(r1.status, r1.output).toBe(0);
    expect(fs.readFileSync(path.join(p.dir, ".gitignore"), "utf8")).toBe(before);
    expect(statusLines()).toEqual([]);

    p.cleanup();
    setup(false);
    const r2 = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    expect(r2.status, r2.output).toBe(0);
    expect(statusLines().join("\n")).not.toContain("identity.local.yml");
    expect(fs.existsSync(path.join(p.dir, ".gitignore"))).toBe(false);
  }, 300000);

  it("leaves a contract file the person edited between runs out of kj's commit with their content untouched", () => {
    setup(false);
    expect(kj("init", ...flags).status).toBe(0);
    expect(kj("env", "install", "--no-rag").status).toBe(3);
    expect(kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local").status).toBe(0);
    fs.appendFileSync(path.join(p.dir, "AGENTS.md"), "\n# MARKER_PERSON_EDIT_HU6277\n");
    fs.appendFileSync(path.join(p.dir, ".gitignore"), "\n# MARKER_PERSON_IGNORE_HU6277\n");
    const headBefore = p.git("rev-parse", "HEAD").trim();
    const second = kj("env", "install", "--no-rag");
    expect(second.status, second.output).toBe(0);
    const secondFiles = p.git("rev-parse", "HEAD").trim() === headBefore ? [] : p.git("show", "--format=", "--name-only", "HEAD").split("\n").filter(Boolean);
    expect(secondFiles).not.toContain("AGENTS.md");
    expect(secondFiles).not.toContain(".gitignore");
    expect(statusLines().join("\n")).toContain("AGENTS.md");
    expect(statusLines().join("\n")).toContain(".gitignore");
    expect(fs.readFileSync(path.join(p.dir, "AGENTS.md"), "utf8")).toContain("MARKER_PERSON_EDIT_HU6277");
    expect(fs.readFileSync(path.join(p.dir, ".gitignore"), "utf8")).toContain("MARKER_PERSON_IGNORE_HU6277");
  }, 300000);

  it("exits 0, names uncommitted contract files and commit command, and prints the method when kj env install runs on base branch with gate marker in HEAD", () => {
    setup(true);
    p.git("read-tree", "--empty");
    fs.rmSync(path.join(p.dir, "package.json"));
    expect(kj("init", ...flags).status).toBe(0);
    expect(kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local").status).toBe(0);
    const onBase = kj("env", "install", "--no-rag");
    expect(onBase.status, onBase.output).toBe(0);
    expect(onBase.output).toContain("AGENTS.md");
    expect(onBase.output).toContain("git checkout -b chore/kj-contract && kj env install");
    expect(onBase.output).toMatch(/IN EFFECT/i);
  }, 300000);

  it("counts AGENTS.md as the card's work once the person edits it after kj wrote it", () => {
    setup(true);
    p.git("read-tree", "--empty");
    fs.rmSync(path.join(p.dir, "package.json"), { force: true });
    expect(kj("init", ...flags).status).toBe(0);
    expect(kj("env", "install", "--no-rag").status).toBe(3);
    expect(kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local").status).toBe(0);
    expect(kj("env", "install", "--no-rag").status).toBe(0);

    p.git("checkout", "-qb", "feat/HU-0001-first");
    expect(kj("hu", "add", "MARKER_FIRST_CARD_HU6277", "--id", "HU-0001", "--ac", "Given MARKER_AC_HU6277", "--tier", "trivial").status).toBe(0);
    const beforeEdit = JSON.parse(kj("next", "--card", "HU-0001", "--json").stdout);
    expect(beforeEdit).toMatchObject({ state: "new", next: "test" });

    fs.appendFileSync(path.join(p.dir, "AGENTS.md"), "\n# MARKER_PERSON_CARD_WORK_HU6277\n");
    const afterEdit = kj("next", "--card", "HU-0001", "--json");
    expect(afterEdit.status, afterEdit.output).toBe(0);
    const parsed = JSON.parse(afterEdit.stdout);
    expect(parsed.state).not.toBe("new");
    expect(parsed.next).not.toBe("test");
    expect(parsed.command).not.toContain("kj test");
    expect(kj("next", "--card", "HU-0001").output).not.toContain("kj test");
  }, 300000);
});
