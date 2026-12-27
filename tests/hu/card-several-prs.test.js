// HU-6159: a card split into several PRs is not finished after the first PR merges, and finds each branch's own PR.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nextCommand } from "../../src/commands/next.js";
import { assertStep } from "../../src/hu/step-gate.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const CARD = "HU-6159", ENV_KEYS = ["PATH", "KJ_TEST_GH_FIXTURE", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];
const FAKE_GH = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const args = process.argv.slice(2), fx = JSON.parse(readFileSync(process.env.KJ_TEST_GH_FIXTURE, "utf8"));
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
let sel = null;
for (let i = 2; i < args.length; i += 1) {
  if (["--json", "-q", "--jq", "-R", "--repo"].includes(args[i])) { i += 1; continue; }
  if (!args[i].startsWith("-")) { sel = args[i]; break; }
}
if (args[0] === "pr" && args[1] === "view") {
  let target = sel;
  if (!target) {
    try { target = execFileSync("git", ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().replace(/^origin\\//, ""); }
    catch { target = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim(); }
  }
  const pr = Object.values(fx.prs).find((p) => String(p.number) === target) ?? fx.prs[target];
  if (!pr) { process.stderr.write("no pull requests found for branch\\n"); process.exit(1); }
  const fields = val("--json");
  process.stdout.write(JSON.stringify(fields ? Object.fromEntries(fields.split(",").filter((f) => f in pr).map((f) => [f, pr[f]])) : pr) + "\\n");
}
`;

let root, originDir, repo, other, fxPath, savedEnv;
const gitIn = (cwd, args) => execFileSync("git", ["-C", cwd, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });
const put = (cwd, rel, text) => { const f = join(cwd, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const commit = (cwd, msg, files) => { for (const [k, v] of Object.entries(files)) put(cwd, k, v); gitIn(cwd, ["add", ...Object.keys(files)]); gitIn(cwd, ["commit", "-qm", msg]); };
const setPrs = (prs) => writeFileSync(fxPath, JSON.stringify({ prs }));
const sha = (text) => createHash("sha256").update(text).digest("hex");

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu6159-")));
  [originDir, repo, other] = ["origin.git", "repo", "other"].map((d) => join(root, d));
  const bin = join(root, "bin");
  mkdirSync(originDir); mkdirSync(bin);
  fxPath = join(root, "gh.json");
  writeFileSync(join(bin, "gh"), FAKE_GH); chmodSync(join(bin, "gh"), 0o755);
  Object.assign(process.env, { PATH: `${bin}${delimiter}${savedEnv.PATH}`, KJ_TEST_GH_FIXTURE: fxPath, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  gitIn(root, ["init", "--bare", "-q", "-b", "main", originDir]);
  gitIn(root, ["clone", "-q", originDir, repo]);
  commit(repo, "chore: init", { ".gitignore": ".karajan/\n", "src/base.js": "export const MARKER_BASE = 0;\n" });
  gitIn(repo, ["push", "-q", "-u", "origin", "main"]);
  gitIn(root, ["clone", "-q", originDir, other]);
});

afterEach(() => {
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  rmSync(root, { recursive: true, force: true });
});

describe("HU-6159: card split into several PRs", () => {
  it("refuses the merged PR branch guiding to a new branch, starts the next branch as new, and reads its own PR as pr_open", async () => {
    const testBody = "it('MARKER_P1', () => {});\n";
    gitIn(repo, ["checkout", "-qb", "feat/HU-6159-p1"]);
    commit(repo, "feat: part 1", { "tests/p1.test.js": testBody, "src/p1.js": "export const MARKER_P1 = 1;\n" });
    gitIn(repo, ["push", "-q", "-u", "origin", "feat/HU-6159-p1"]);
    put(repo, `.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, files: [{ path: "tests/p1.test.js", sha256: sha(testBody) }], red: "verified" }));
    setPrs({ "feat/HU-6159-p1": { number: 1, state: "MERGED", headRefName: "feat/HU-6159-p1" } });
    gitIn(other, ["fetch", "-q", "origin"]);
    gitIn(other, ["pull", "--ff-only", "-q", "origin", "main"]);
    gitIn(other, ["merge", "--no-ff", "--no-edit", "-q", "origin/feat/HU-6159-p1"]);
    gitIn(other, ["push", "-q", "origin", "main"]);
    gitIn(repo, ["fetch", "-q", "origin"]);

    const onMergedTest = await assertStep({ projectDir: repo, cardId: CARD, step: "test", base: "main" });
    const onMergedCode = await assertStep({ projectDir: repo, cardId: CARD, step: "code", base: "main" });
    expect(onMergedTest).toMatchObject({ legal: false, state: "merged" });
    expect(onMergedCode).toMatchObject({ legal: false, state: "merged" });
    expect(onMergedTest.reason).toMatch(/new branch.*(?:base|main)/i);
    expect(onMergedCode.reason).toMatch(/new branch.*(?:base|main)/i);

    gitIn(repo, ["checkout", "-qb", "feat/HU-6159-p2", "origin/feat/HU-6159-p1"]);
    gitIn(repo, ["merge", "--no-edit", "-q", "origin/main"]);
    expect(await nextCommand({ config: { projectDir: repo }, flags: { card: CARD, base: "main" }, log: () => {} })).toMatchObject({ state: "new", step: "test", command: `kj test --card ${CARD}` });
    expect(await assertStep({ projectDir: repo, cardId: CARD, step: "test", base: "main" })).toMatchObject({ legal: true, state: "new", step: "test" });

    commit(repo, "feat: part 2", { "src/p2.js": "export const MARKER_P2 = 2;\n" });
    gitIn(repo, ["push", "-q", "origin", "feat/HU-6159-p2"]);
    setPrs({ "feat/HU-6159-p1": { number: 1, state: "MERGED", headRefName: "feat/HU-6159-p1" }, "feat/HU-6159-p2": { number: 2, state: "OPEN", headRefName: "feat/HU-6159-p2" } });
    expect(await nextCommand({ config: { projectDir: repo }, flags: { card: CARD, base: "main" }, log: () => {} })).toMatchObject({ state: "pr_open", step: "merge", command: "gh pr merge 2 --merge" });
  });

  it("ignores an open PR on the tracked branch before the new branch opens one, and finds a PR pushed without changing upstream", async () => {
    setPrs({ "feat/HU-6159-p1": { number: 1, state: "OPEN", headRefName: "feat/HU-6159-p1" } });
    gitIn(repo, ["checkout", "-qb", "feat/HU-6159-p1"]);
    gitIn(repo, ["push", "-q", "-u", "origin", "feat/HU-6159-p1"]);
    gitIn(repo, ["fetch", "-q", "origin"]);
    gitIn(repo, ["checkout", "-qb", "feat/HU-6159-p2", "origin/feat/HU-6159-p1"]);
    expect(await nextCommand({ config: { projectDir: repo }, flags: { card: CARD, base: "main" }, log: () => {} })).toMatchObject({ state: "new", step: "test" });

    gitIn(repo, ["checkout", "-qb", "feat/HU-6159-p3", "origin/main"]);
    commit(repo, "feat: part 3", { "src/p3.js": "export const MARKER_P3 = 3;\n" });
    gitIn(repo, ["push", "-q", "origin", "feat/HU-6159-p3"]);
    expect(await nextCommand({ config: { projectDir: repo }, flags: { card: CARD, base: "main" }, log: () => {} })).toMatchObject({ state: "committed", step: "pr" });
    setPrs({ "feat/HU-6159-p3": { number: 3, state: "OPEN", headRefName: "feat/HU-6159-p3" } });
    expect(await nextCommand({ config: { projectDir: repo }, flags: { card: CARD, base: "main" }, log: () => {} })).toMatchObject({ state: "pr_open", step: "merge", command: "gh pr merge 3 --merge" });
  });
});
