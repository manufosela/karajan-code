// HU-5201: the review gate, publish-pr and verify-pr read git attributes from the BASE tree,
// so a .gitattributes of the diff under review cannot exempt or hide the diff's own files.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const state = vi.hoisted(() => ({}));
const APPROVED = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "s", confidence: 0.9 });
vi.mock("../../src/agents/index.js", async (orig) => ({
  ...(await orig()), createAgent: () => ({ reviewTask: async ({ prompt }) => { state.prompt = prompt; return { ok: true, output: APPROVED }; } }),
}));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude" }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()), runSonarPregate: async ({ touchedLines }) => { state.touched = touchedLines; return { available: true, blocking: [], advisory: [], covered: state.covered }; },
}));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { baseDiffReader } from "../../src/review/base-diff.js";
import { linguistGenerated } from "../../src/review/linguist-generated.js";
import { commitFiles } from "../../src/review/publish-pr.js";
import { touchesCode } from "../../src/review/verify-pr.js";
import { diffHash } from "../../src/review/verdict-store.js";
import { runCommand } from "../../src/utils/process.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const cwd0 = process.cwd();
const ID = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"];
let dir;
const git = (...args) => execFileSync("git", ["-C", dir, ...ID, ...args], { encoding: "utf8" });
const write = (files) => {
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
  git("add", ...Object.keys(files));
};
const lines = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};\n`).join("");
const commitBase = (files) => { write({ "README.md": "r\n", ...files }); git("commit", "-qm", "base"); git("update-ref", "refs/remotes/origin/main", "HEAD"); };
const roles = { reviewer: { provider: "codex" }, coder: { provider: "claude" } };
const review = (method_gates = {}) => reviewGateCommand({ config: { projectDir: dir, roles, method_gates }, flags: { staged: true } });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-base-attrs-"));
  git("init", "-q", "-b", "main");
  git("config", "core.abbrev", "7");
  seedRagLedger(dir, ["x.js"]);
  state.covered = ["x.js"];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("KJ_PRIVACY_CONFIG", path.join(dir, "privacy.yml"));
  fs.writeFileSync(path.join(dir, "privacy.yml"), 'personal:\n  - "secreto.real@example.com"\n');
  process.chdir(dir);
});
afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = 0;
  vi.restoreAllMocks().unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("linguist-generated", () => {
  const ATTR = { ".gitattributes": "x.js linguist-generated\n" };
  it.each([["sonar", {}], ["pr-size", { pr_size: "block" }], ["tests-with-code", { tests_with_code: "block" }]])("added in the same diff does not exempt from %s", async (reviewer, gates) => {
    commitBase({});
    state.covered = [];
    write({ ...ATTR, "x.js": lines(300) });
    expect(await review(gates)).toMatchObject({ verdict: "rejected", reviewer });
  });

  it("in the base exempts from Sonar, the budget and the tests", async () => {
    commitBase(ATTR);
    write({ "x.js": lines(300) });
    expect(await review({ pr_size: "block", tests_with_code: "block" })).toMatchObject({ verdict: "approved", sonar: { mode: "docs-only" } });
  });

  it("publish-pr and verify-pr judge a commit by the PR's base too", async () => {
    commitBase({});
    write({ ...ATTR, "x.js": lines(3) });
    git("commit", "-qm", "c");
    const sha = git("rev-parse", "HEAD").trim();
    const judged = async (ref) => [(await commitFiles(dir, sha, runCommand, ref)).generated.size, await touchesCode(dir, sha, runCommand, {}, undefined, ref)];
    expect([await judged("origin/main"), await judged(""), await judged(sha)]).toEqual([[0, true], [0, true], [1, false]]);
  });

  it("a base that cannot be resolved exempts nothing and says it once", () => {
    commitBase(ATTR);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    for (const files of [["x.js"], ["x.js", "y.js"]]) expect(linguistGenerated(files, { cwd: dir, source: "origin/gone" }).size).toBe(0);
    expect(err.mock.calls.filter(([m]) => m.includes("check-attr failed"))).toHaveLength(1);
  });
});

describe("a -diff in the diff under review", () => {
  const HIDE = { ".gitattributes": "x.js -diff\n" };
  it.each([["a base", true], ["no base to resolve", false]])("hides nothing from the reviewer with %s; a binary stays binary", async (_name, hasBase) => {
    commitBase({ "x.js": "export const a = 1;\n" });
    if (!hasBase) git("update-ref", "-d", "refs/remotes/origin/main");
    write({ ...HIDE, "x.js": "export const a = 1;\nexport const hidden = 2;\n", "logo.dat": "a\0b" });
    const plain = git("diff", "--cached");
    expect(plain).not.toContain("hidden = 2");
    expect(await review()).toMatchObject({ verdict: "approved", diffHash: diffHash(plain) });
    expect(state.prompt).toContain("+export const hidden = 2;");
    expect(state.prompt).toMatch(/Binary files .*logo\.dat differ/);
    expect([...state.touched.get("x.js")]).toEqual([2]);
  });

  it.each([["pr-size", lines(300)], ["privacy", 'export const a = "secreto.real@example.com";\n']])("its lines count for %s", async (reviewer, text) => {
    commitBase({});
    write({ ...HIDE, "x.js": text });
    expect(await review({ pr_size: "block" })).toMatchObject({ verdict: "rejected", reviewer });
  });

  const oldReader = (warn) => baseDiffReader({ base: "origin/main", warn, git: async (args) => { if (args[0].startsWith("--attr-source")) throw new Error("unknown option"); return git("-c", "diff.renames=false", ...args); } });
  it("on a git without --attr-source is read as text with one warning, and counts", async () => {
    commitBase({});
    write({ ...HIDE, "x.js": lines(2), "logo.dat": "a\0b" });
    const warned = [];
    const read = await oldReader((m) => warned.push(m));
    expect(await read()).toContain("+export const v1 = 1;");
    expect(await read()).toMatch(/^Binary files a\/logo\.dat and b\/logo\.dat differ\ndiff --git/m);
    expect(await read(["-M", "--numstat", "-z"])).toBe(["1\t0\t.gitattributes", "-\t-\tlogo.dat", "2\t0\tx.js", ""].join("\0"));
    expect(warned).toEqual([expect.stringMatching(/--attr-source.*2\.41/)]);
  });
  it.each([["one", lines(30), `${lines(29)}changed\n`, "1\t1"], ["none", lines(30), lines(30), "0\t0"], ["none, a binary", "a\0b\n", "a\0b\n", "-\t-"]])("a hidden rename counts only the lines it changes there: %s", async (_name, before, after, counts) => {
    commitBase({ ".gitattributes": "*.js -diff\n", "x.js": before });
    git("mv", "x.js", "y.js");
    write({ "y.js": after });
    expect(await (await oldReader(() => {}))(["-M", "--numstat", "-z"])).toBe(`${counts}\t\0x.js\0y.js\0`);
  });
});

it("the hash of an ordinary diff is the one it always was", async () => {
  commitBase({});
  write({ "x.js": "export const a = 1;\n" });
  expect((await review()).diffHash).toBe("f0a6ee7520428473a228a38e6983a050d022dc20f865c0d623601904e513c25b");
});
