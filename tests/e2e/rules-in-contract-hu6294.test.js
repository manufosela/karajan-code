import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { makeScenarioProject } from "../scenarios/helpers/scenario-project.js";

const flags = ["--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-ai-trash", "--no-rulesync"];
const THREE = [".karajan/coder-rules.md", ".karajan/review-rules.md", ".karajan/atril.lock.json"];
const LEAKED_ENV = [
  "KJ_NO_CONTRACT_REVIEW", "VITEST_WORKER_ID", "LINEAR_API_KEY", "TRELLO_TOKEN", "TRELLO_API_KEY",
  "JIRA_API_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "ASANA_ACCESS_TOKEN", "CLAUDE_CONFIG_DIR", "CODEX_HOME",
  "SONAR_TOKEN", "SONAR_HOST_URL",
];

let p;
const write = (file, contents) => {
  const target = path.join(p.dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
};
const read = (file) => fs.readFileSync(path.join(p.dir, file), "utf8");
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: p.dir, env: p.env, encoding: "utf8", timeout: 240000 });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ?? ""}` };
};
const kj = (...args) => run("kj", args);
const statusPaths = () => p.git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((l) => l.slice(3).trim());
const commitsIn = (range) => p.git("log", "--format=%H\t%s", range).trim().split("\n").filter(Boolean).map((line) => {
  const [sha, subject] = line.split("\t");
  const files = p.git("show", "--format=", "--name-only", sha).split("\n").filter(Boolean);
  return { sha, subject, files };
});

const setup = () => {
  p = makeScenarioProject({ prefix: "kj-hu6294-" });
  for (const key of LEAKED_ENV) delete p.env[key];
  p.env.HOME = p.root;
  p.env.GIT_CONFIG_GLOBAL = "/dev/null";
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), "roles:\n  coder:\n    provider: claude\n  reviewer:\n    provider: codex\nsonarqube:\n  enabled: false\n");
  fs.writeFileSync(path.join(p.root, "bin", "codex"), "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'codex 1.0'; exit 0; fi\necho '{\"approved\":true,\"blocking_issues\":[],\"non_blocking_suggestions\":[],\"summary\":\"MARKER_REVIEW_APPROVED\"}'\n", { mode: 0o755 });
  p.git("checkout", "-qb", "chore/setup");
};

const initAndUntrack = () => {
  const init = kj("init", ...flags);
  const identity = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
  p.git("rm", "--cached", "--ignore-unmatch", "--", ...THREE);
  if (p.git("diff", "--cached", "--name-only").trim()) {
    p.git("commit", "--no-verify", "-qm", "chore: simulate earlier kj untracked rules");
  }
  return { init, identity };
};

const oldIgnoredRules = () => {
  const result = initAndUntrack();
  write(".gitignore", ".karajan/\n");
  p.git("add", ".gitignore");
  p.git("commit", "--no-verify", "-qm", "chore: simulate older ignore block");
  return result;
};

afterEach(() => {
  p?.cleanup();
  p = null;
});

describe("HU-6294 coder rules, review rules, and atril lock in the contract commit", () => {
  it.each([
    ["harden", ["harden"]],
    ["init", ["init", ...flags]],
  ])("preserves ignored person rules when %s exposes the old ignore block", (_, cmd) => {
    setup();
    const { init, identity } = oldIgnoredRules();
    expect(init.status, init.output).toBe(0);
    expect(identity.status, identity.output).toBe(0);
    const coder = "# MARKER_PERSON_CODER_OLD_HU6294\n";
    const review = "# MARKER_PERSON_REVIEW_OLD_HU6294\n";
    write(THREE[0], coder);
    write(THREE[1], review);
    expect(p.git("check-ignore", ...THREE).trim().split("\n")).toEqual(THREE);
    const before = p.git("rev-parse", "HEAD").trim();
    const res = kj(...cmd);
    expect(res.status, res.output).toBe(0);
    const added = commitsIn(`${before}..HEAD`);
    const allFiles = added.flatMap((c) => c.files);
    const kjFiles = added.filter((c) => c.subject.startsWith("chore(kj)")).flatMap((c) => c.files);
    expect(kjFiles).toContain(THREE[2]);
    expect(allFiles).not.toContain(THREE[0]);
    expect(allFiles).not.toContain(THREE[1]);
    expect(read(THREE[0])).toBe(coder);
    expect(read(THREE[1])).toBe(review);
    for (const file of THREE.slice(0, 2)) {
      const line = res.output.split("\n").find((l) => l.includes(path.basename(file))) ?? "";
      expect(line, res.output).toMatch(/left out|skipped|not committed|kept|differ|changed|edited|modified|person|yours|own|hand/i);
    }
  }, 300000);

  it("commits all generated rules exposed from an old ignore block by harden", () => {
    setup();
    const { init, identity } = oldIgnoredRules();
    expect(init.status, init.output).toBe(0);
    expect(identity.status, identity.output).toBe(0);
    expect(p.git("check-ignore", ...THREE).trim().split("\n")).toEqual(THREE);
    const before = p.git("rev-parse", "HEAD").trim();
    const res = kj("harden");
    expect(res.status, res.output).toBe(0);
    const kjFiles = commitsIn(`${before}..HEAD`).filter((c) => c.subject.startsWith("chore(kj)")).flatMap((c) => c.files);
    expect(kjFiles).toEqual(expect.arrayContaining(THREE));
  }, 300000);

  it("commits the three files during setup on a work branch and leaves only seal hooks and workflows in git status", () => {
    setup();
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    const identity = kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    expect(identity.status, identity.output).toBe(0);
    const install = kj("env", "install", "--no-rag");
    expect(install.status, install.output).toBe(0);
    const harden = kj("harden");
    expect(harden.status, harden.output).toBe(0);
    const gate = kj("review", "--install-gate");
    expect(gate.status, gate.output).toBe(0);

    const kjFiles = commitsIn("main..HEAD").filter((c) => c.subject.startsWith("chore(kj)")).flatMap((c) => c.files);
    expect(kjFiles).toEqual(expect.arrayContaining(THREE));
    const dirty = statusPaths();
    expect(dirty.length).toBeGreaterThan(0);
    expect(dirty.some((f) => f.startsWith(".karajan/hooks/"))).toBe(true);
    expect(dirty.some((f) => f.startsWith(".github/workflows/kj-"))).toBe(true);
    expect(dirty.every((f) => f.startsWith(".karajan/hooks/") || f.startsWith(".github/workflows/kj-"))).toBe(true);
    expect(harden.output).toMatch(/\.karajan\/hooks|pre-commit/);
    expect(harden.output).toMatch(/\.github\/workflows\/kj-/);
  }, 300000);

  it("gives a lane cut from main the exact bytes of the three files once setup is merged", () => {
    setup();
    expect(kj("init", ...flags).status).toBe(0);
    expect(kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local").status).toBe(0);
    expect(kj("env", "install", "--no-rag").status).toBe(0);
    p.git("checkout", "-q", "main");
    p.git("merge", "--ff-only", "chore/setup");
    const lane = path.join(p.root, "lane");
    p.git("worktree", "add", "--no-track", "-b", "feat/HU-0001-lane", lane, "main");
    for (const file of THREE) {
      expect(fs.existsSync(path.join(lane, file))).toBe(true);
      expect(fs.readFileSync(path.join(lane, file)).equals(fs.readFileSync(path.join(p.dir, file)))).toBe(true);
    }
  }, 300000);

  it.each([
    ["harden", ["harden"]],
    ["env install", ["env", "install", "--no-rag"]],
  ])("commits the three loose untracked files on %s without taking already-dirty person files", (_, cmd) => {
    setup();
    const { init, identity } = initAndUntrack();
    expect(init.status, init.output).toBe(0);
    expect(identity.status, identity.output).toBe(0);
    write("src/person.js", "export const MARKER_DIRTY_HU6294 = 1;\n");
    fs.appendFileSync(path.join(p.dir, "package.json"), " \n");
    const before = p.git("rev-parse", "HEAD").trim();
    const res = kj(...cmd);
    expect(res.status, res.output).toBe(0);
    const added = commitsIn(`${before}..HEAD`);
    const kjFiles = added.filter((c) => c.subject.startsWith("chore(kj)")).flatMap((c) => c.files);
    const allFiles = added.flatMap((c) => c.files);
    expect(kjFiles).toEqual(expect.arrayContaining(THREE));
    expect(allFiles).not.toContain("src/person.js");
    expect(allFiles).not.toContain("package.json");
  }, 300000);

  it("leaves person-edited coder-rules.md and custom review-rules.md out with reasons while committing atril.lock.json", () => {
    setup();
    const { init, identity } = initAndUntrack();
    expect(init.status, init.output).toBe(0);
    expect(identity.status, identity.output).toBe(0);
    fs.appendFileSync(path.join(p.dir, ".karajan/coder-rules.md"), "\n# MARKER_PERSON_CODER_HU6294\n");
    write(".karajan/review-rules.md", "# MARKER_PERSON_REVIEW_HU6294\n");
    const before = p.git("rev-parse", "HEAD").trim();
    const res = kj("harden");
    expect(res.status, res.output).toBe(0);
    const added = commitsIn(`${before}..HEAD`);
    const kjFiles = added.filter((c) => c.subject.startsWith("chore(kj)")).flatMap((c) => c.files);
    const allFiles = added.flatMap((c) => c.files);
    expect(kjFiles).toContain(".karajan/atril.lock.json");
    expect(allFiles).not.toContain(".karajan/coder-rules.md");
    expect(allFiles).not.toContain(".karajan/review-rules.md");
    expect(read(".karajan/coder-rules.md")).toContain("MARKER_PERSON_CODER_HU6294");
    expect(read(".karajan/review-rules.md")).toBe("# MARKER_PERSON_REVIEW_HU6294\n");
    expect(statusPaths()).toEqual(expect.arrayContaining([".karajan/coder-rules.md", ".karajan/review-rules.md"]));
    const coderLine = res.output.split("\n").find((l) => l.includes("coder-rules.md")) ?? "";
    const reviewLine = res.output.split("\n").find((l) => l.includes("review-rules.md")) ?? "";
    expect(coderLine, res.output).toMatch(/left out|skipped|not committed|kept|differ|changed|edited|modified|person|yours|own|hand/i);
    expect(reviewLine, res.output).toMatch(/left out|skipped|not committed|kept|differ|changed|edited|modified|person|yours|own|hand/i);
  }, 300000);

  it("leaves atril.lock.json out and names it when it holds an entry kj does not install", () => {
    setup();
    const { init, identity } = initAndUntrack();
    expect(init.status, init.output).toBe(0);
    expect(identity.status, identity.output).toBe(0);
    const lock = JSON.parse(read(".karajan/atril.lock.json"));
    lock.artifacts["skill:marker-person-hu6294"] = {
      origin: "local",
      from: "MARKER_PERSON_HU6294",
      hash: `sha256:${"a".repeat(64)}`,
    };
    write(".karajan/atril.lock.json", `${JSON.stringify(lock, null, 2)}\n`);
    const before = p.git("rev-parse", "HEAD").trim();
    const res = kj("harden");
    expect(res.status, res.output).toBe(0);
    const added = commitsIn(`${before}..HEAD`);
    const kjFiles = added.filter((c) => c.subject.startsWith("chore(kj)")).flatMap((c) => c.files);
    const allFiles = added.flatMap((c) => c.files);
    expect(kjFiles).toEqual(expect.arrayContaining([".karajan/coder-rules.md", ".karajan/review-rules.md"]));
    expect(allFiles).not.toContain(".karajan/atril.lock.json");
    expect(read(".karajan/atril.lock.json")).toContain("skill:marker-person-hu6294");
    expect(statusPaths()).toContain(".karajan/atril.lock.json");
    const lockLine = res.output.split("\n").find((l) => l.includes("atril.lock.json")) ?? "";
    expect(lockLine, res.output).toMatch(/left out|skipped|not committed|kept|differ|changed|edited|modified|person|yours|own|install|unknown|entry|entries/i);
  }, 300000);

  it("never touches a person's committed coder-rules.md when kj init and setup run", () => {
    setup();
    const own = "# MARKER_OWN_CODER_RULES_HU6294\n";
    write(".karajan/coder-rules.md", own);
    p.git("add", ".karajan/coder-rules.md");
    p.git("commit", "-qm", "chore: own coder rules");
    const init = kj("init", ...flags);
    expect(init.status, init.output).toBe(0);
    expect(kj("identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local").status).toBe(0);
    expect(kj("env", "install", "--no-rag").status).toBe(0);
    expect(kj("harden").status).toBe(0);
    expect(read(".karajan/coder-rules.md")).toBe(own);
    expect(p.git("log", "--format=%s", "--", ".karajan/coder-rules.md").trim()).toBe("chore: own coder rules");
    expect(p.git("status", "--porcelain", "--", ".karajan/coder-rules.md")).toBe("");
  }, 300000);
});
