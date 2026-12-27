// HU-5749 (ADR 0083): the commits a reviewed range spans, the unit the line budget binds.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const agentReview = vi.fn();
vi.mock("../../src/agents/index.js", () => ({ createAgent: () => ({ reviewTask: agentReview }) }));
vi.mock("../../src/utils/agent-detect.js", () => ({ detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "agy"].map((name) => ({ name, available: true })) }));
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { commitsRange, pinnedRange, rangeBinding, rangeBindingHolds, rangeCommits, rangeEnds } from "../../src/review/range-commits.js";
import { runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

describe("range commits", () => {
  it.each([["a..b", "a..b"], ["a...b", "a..b"], ["a..", "a..HEAD"], ["...b", "HEAD..b"], ["origin/main", "origin/main..HEAD"], ["c^..c", "c^..c"]])("%s walks %s", (range, walked) => {
    expect(commitsRange(range)).toBe(walked);
  });

  it("walks commits oldest first keeping merges, with short sha, parent (empty tree for root) and merge flag", async () => {
    const calls = [];
    const git = async (args) => {
      calls.push(args);
      return args[0] === "hash-object" ? "e0e0e0\n" : "commit r00t\nr00t r0 \ncommit c1c1\nc1c1 c1 r00t\ncommit m1m1\nm1m1 m1 c1c1 s2s2\n";
    };
    const commits = await rangeCommits(git, "x...y");
    expect(commits).toHaveLength(3);
    expect(commits).toMatchObject([
      { sha: "r00t", short: "r0", parent: "e0e0e0", merge: false },
      { sha: "c1c1", short: "c1", parent: "r00t", merge: false },
      { sha: "m1m1", short: "m1", merge: true },
    ]);
    expect(calls[0]).not.toContain("--no-merges");
    expect(calls[0]).toEqual(["rev-list", "--reverse", "--format=%H %h %P", "x..y"]);
  });
});

const BAD = ["HEAD", "..HEAD", "HEAD..", "-p..HEAD", "HEAD..--cached"];
describe("rangeEnds", () => {
  const e = (from, to, dots = "..") => ({ from, to, dots });
  it.each([["a..b", e("a", "b")], ["a...b", e("a", "b", "...")], ["c^..c", e("c^", "c")]])("%j", (r, x) => expect(rangeEnds(r)).toEqual(x));
  it.each(["", null, undefined, 42, "a.js", "...HEAD", "HEAD...", "a..b..c", ...BAD])("no %j", (r) => expect(rangeEnds(r)).toBeNull());
});
describe("rangeBindingHolds", () => {
  const [x, h] = [(c) => c.repeat(40), rangeBindingHolds];
  const [f, t] = [x("a"), x("b")], e = { from: f, to: t }, o = { range: e };
  it("matches ends", () => {
    expect(h(o, e)).toBe(true); expect(h(null, e)).toBe(false); expect(h({}, e)).toBe(false);
    expect(h(o, { from: x("c"), to: t })).toBe(false); expect(h(o, { from: f, to: x("d") })).toBe(false);
    expect(h({ range: { from: "", to: "" } }, { from: "", to: "" })).toBe(false);
  });
});
describe("rangeBinding", () => {
  let dir, c1, c2, bound, r1, r2, d12, d2, cfg;
  const g = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@e", ...a], { env: isolatedGitEnv(), encoding: "utf8" });
  const aG = async (a) => g(...a), lv = (d) => loadVerdict(dir, diffHash(d)), rb = (x, f = aG) => rangeBinding(f, x);
  const ci = (c) => { fs.writeFileSync(`${dir}/R`, c); g("add", "R"); g("commit", "-qm", c); return g("rev-parse", "HEAD").trim(); };
  const ag = (o) => agentReview.mockResolvedValue({ ok: true, output: JSON.stringify(o) });
  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(`${os.tmpdir()}/kj-rb-`)); vi.stubEnv("KJ_PRIVACY_CONFIG", `${dir}/n.yml`);
    g("init", "-q", "-b", "main"); [, c1, c2] = ["0", "1", "2"].map(ci); r1 = `${c1}^..${c2}`; r2 = `${c1}^...${c2}`;
    cfg = { projectDir: dir, roles: { reviewer: { provider: "codex" } }, review_gate: { sonar: false } };
    [d12, d2, bound] = [g("diff", r1), g("diff", `${c2}^..${c2}`), await rb(r1)];
    ag({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_OK", confidence: 0.9 });
  });
  afterEach(() => { process.exitCode = undefined; vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });
  it("A..B", async () => {
    const exp = { from: g("rev-parse", `${c1}^`).trim(), to: c2 }, s = vi.fn(aG); g("tag", "v1", c1);
    expect(bound).toEqual(exp); expect(await rb("v1^..HEAD")).toEqual(exp);
    for (const b of [r2, ...BAD]) expect(await rb(b, s)).toBeNull();
    expect(s).not.toHaveBeenCalled();
    for (const k of [`x..${c2}`, `${c1}^{tree}..${c2}`]) await expect(rb(k)).rejects.toThrow();
  });
  it("oneShot", async () => {
    await runOneShotReview({ config: cfg, projectDir: dir, diff: d12, range: bound }); expect((await lv(d12)).range).toEqual(bound);
    await runOneShotReview({ config: cfg, projectDir: dir, diff: d2 }); expect(await lv(d2)).not.toHaveProperty("range");
  });
  it("cli", async () => {
    const c0 = process.cwd(), s = vi.spyOn(console, "log").mockImplementation(() => {}), rg = (range) => reviewGateCommand({ config: cfg, flags: { range } });
    process.chdir(dir);
    try { await rg(r1); expect((await lv(d12)).range).toEqual(bound); await rg(r2); expect(await lv(g("diff", r2))).not.toHaveProperty("range"); }
    finally { process.chdir(c0); s.mockRestore(); }
  });
  it("pinnedRange", async () => {
    g("tag", "v1", c1);
    const [tHead, tPrev] = [g("rev-parse", "HEAD^{tree}").trim(), g("rev-parse", "HEAD~1^{tree}").trim()];
    expect(await pinnedRange(aG, "HEAD^{tree}..HEAD~1^{tree}")).toEqual({ range: `${tHead}..${tPrev}`, binding: null });
    expect(await pinnedRange(aG, "HEAD~1..HEAD")).toEqual({ range: `${c1}..${c2}`, binding: { from: c1, to: c2 } });
    expect(await pinnedRange(aG, "v1...HEAD")).toEqual({ range: `${c1}...${c2}`, binding: null });
    expect(await pinnedRange(aG, "HEAD")).toEqual({ range: "HEAD", binding: null });
    await expect(pinnedRange(aG, "missing-ref..HEAD")).rejects.toThrow(/missing-ref/);
  });
  it("cli pins symbolic ends at start, skips binding on tree ends, and sends own diff only past first commit", async () => {
    const c0 = process.cwd(), s = vi.spyOn(console, "log").mockImplementation(() => {}), rg = (range) => reviewGateCommand({ config: cfg, flags: { range } });
    g("tag", "v1", c1); g("branch", "other", c2); agentReview.mockClear();
    agentReview.mockImplementationOnce(async () => {
      g("branch", "-f", "other", c1);
      return { ok: true, output: JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_OK", confidence: 0.9 }) };
    });
    process.chdir(dir);
    try {
      await rg("v1^..other");
      expect((await lv(d12)).range).toEqual(bound);
      expect(agentReview.mock.calls[0][0].prompt).toContain("## The commit this range starts with, on its own");
      expect(agentReview.mock.calls[0][0].prompt).toContain(g("diff", `${c1}^..${c1}`).trim());

      await rg("HEAD~1^{tree}..HEAD^{tree}");
      const treeVerdict = await lv(g("diff", "HEAD~1^{tree}..HEAD^{tree}"));
      expect(treeVerdict.verdict).toBe("approved");
      expect(treeVerdict).not.toHaveProperty("range");

      await rg("HEAD~1..HEAD");
      expect(agentReview.mock.calls.at(-1)[0].prompt).not.toContain("## The commit this range starts with, on its own");
      expect((await lv(d2)).range).toEqual({ from: c1, to: c2 });
    } finally { process.chdir(c0); s.mockRestore(); }
  });
  it("cli rejects a bound range when an earlier commit adds a denylisted value later removed, without calling the reviewer or printing it", async () => {
    const val = "MARKER_DENY_RANGE", c0 = process.cwd(), s = vi.spyOn(console, "log").mockImplementation(() => {});
    fs.writeFileSync(`${dir}/n.yml`, `personal:\n  - "${val}"\n`);
    const bad = ci(val), clean = ci("clean"), short = g("rev-parse", "--short", bad).trim();
    agentReview.mockClear(); process.chdir(dir);
    try {
      const res = await reviewGateCommand({ config: cfg, flags: { range: `${bad}^..${clean}` } });
      const out = s.mock.calls.flat().join("\n");
      expect(res).toMatchObject({ verdict: "rejected", reviewer: "privacy" });
      expect(process.exitCode).toBe(1);
      expect(out).toContain(short);
      expect(out).not.toContain(val);
      expect(JSON.stringify(res)).not.toContain(val);
      expect(agentReview).not.toHaveBeenCalled();
    } finally { process.chdir(c0); s.mockRestore(); }
  });
  it("cli withholds pre-existing denylisted and credential context lines from the first commit's own diff without refusing or printing them", async () => {
    const val = "MARKER_CTX_DENY", cred = ["sk", "live", "a1B2c3D4".repeat(3)].join("_"), c0 = process.cwd(), s = vi.spyOn(console, "log").mockImplementation(() => {});
    const put = (files, msg) => { for (const [f, t] of files) { fs.writeFileSync(`${dir}/${f}`, t); g("add", f); } g("commit", "-qm", msg); return g("rev-parse", "HEAD").trim(); };
    fs.writeFileSync(`${dir}/n.yml`, `personal:\n  - "${val}"\n`);
    const base = put([["R", `${val}\n${cred}\nneighbor=1\n`]], "base");
    put([["R", `${val}\n${cred}\nneighbor=2\n`]], "edit");
    const second = put([["R", `${val}\n${cred}\nneighbor=1\n`], ["Q", "kept\n"]], "revert");
    agentReview.mockClear(); process.chdir(dir);
    try {
      const res = await reviewGateCommand({ config: cfg, flags: { range: `${base}..${second}` } });
      const out = s.mock.calls.flat().join("\n"), prompt = agentReview.mock.calls[0]?.[0]?.prompt ?? "";
      expect(res.verdict).toBe("approved");
      expect(agentReview).toHaveBeenCalledTimes(1);
      expect(prompt).toContain("## The commit this range starts with, on its own");
      expect(prompt).toContain("[line withheld: personal data or a credential]");
      expect(prompt).not.toContain(val);
      expect(prompt).not.toContain(cred);
      expect(out).not.toContain(val);
      expect(out).not.toContain(cred);
    } finally { process.chdir(c0); s.mockRestore(); }
  });
  it("solomon", async () => {
    const rej = { verdict: "rejected", reviewer: "codex", issues: [{ id: "I1", severity: "medium", description: "MARKER_I" }] };
    await saveVerdict(dir, d12, { ...rej, range: bound }); await saveVerdict(dir, d2, rej); ag({ ruling: "approve", reasoning: "MARKER_OK" });
    const sa = (diff) => runSolomonArbitration({ config: { roles: { solomon: { provider: "agy" } } }, projectDir: dir, position: "MARKER_POS", diff });
    expect((await sa(d12)).record).toMatchObject({ verdict: "approved", range: bound }); expect((await lv(d12)).range).toEqual(bound);
    const ur = (await sa(d2)).record; expect(ur.verdict).toBe("approved"); expect(ur).not.toHaveProperty("range");
  });

  it("reviews an empty-net-diff range A^..B on A's own diff and binds the verdict to { from: A^, to: B }, distinct from another cancelling pair", async () => {
    const c0 = process.cwd(), s = vi.spyOn(console, "log").mockImplementation(() => {});
    const rg = (range) => reviewGateCommand({ config: cfg, flags: { range } });
    const a = ci("MARKER_A_OWN_DIFF\n"), b = ci("2");
    const c = ci("MARKER_C_OWN_DIFF\n"), d = ci("2");
    expect(g("diff", `${a}^..${b}`)).toBe("");
    expect(g("diff", `${c}^..${d}`)).toBe("");
    agentReview.mockClear();
    process.chdir(dir);
    try {
      let resAB, errAB;
      try { resAB = await rg(`${a}^..${b}`); } catch (err) { errAB = err; }
      expect(errAB).toBeUndefined();
      expect(resAB.verdict).toBe("approved");
      expect(process.exitCode).toBe(0);
      expect(agentReview).toHaveBeenCalledTimes(1);
      expect(agentReview.mock.calls[0][0].prompt).toContain("## The commit this range starts with, on its own");
      expect(agentReview.mock.calls[0][0].prompt).toContain(g("diff", `${a}^..${a}`).trim());
      const storedAB = await lv(g("diff", `${a}^..${b}`));
      expect(storedAB).toMatchObject({
        verdict: "approved",
        range: { from: g("rev-parse", `${a}^`).trim(), to: b },
      });

      let resCD, errCD;
      try { resCD = await rg(`${c}^..${d}`); } catch (err) { errCD = err; }
      expect(errCD).toBeUndefined();
      expect(resCD.verdict).toBe("approved");
      expect(agentReview).toHaveBeenCalledTimes(2);
      expect(agentReview.mock.calls[1][0].prompt).toContain(g("diff", `${c}^..${c}`).trim());
      const storedCD = await lv(g("diff", `${c}^..${d}`));
      expect(storedCD).toMatchObject({
        verdict: "approved",
        range: { from: g("rev-parse", `${c}^`).trim(), to: d },
      });
      expect(rangeBindingHolds(storedCD, { from: g("rev-parse", `${a}^`).trim(), to: b })).toBe(false);
    } finally {
      process.chdir(c0);
      s.mockRestore();
    }
  });

  it("refuses a range with no commits (X..X) or whose end is not a descendant of its start, recording nothing", async () => {
    const c0 = process.cwd(), s = vi.spyOn(console, "log").mockImplementation(() => {});
    const rg = (range) => reviewGateCommand({ config: cfg, flags: { range } });
    const a = ci("MARKER_REVERTED\n"), b = ci("2");
    g("checkout", "-qb", "side1", c1);
    const s1 = ci("MARKER_SIBLING\n");
    g("checkout", "-qb", "side2", c1);
    const s2 = ci("MARKER_SIBLING\n");
    g("checkout", "-q", "main");
    agentReview.mockClear();
    process.chdir(dir);
    try {
      await expect(rg(`${c2}..${c2}`)).rejects.toThrow(/nothing to review|no commits|descendant|empty/i);
      expect(agentReview).not.toHaveBeenCalled();
      expect(await lv("")).toBeNull();

      await expect(rg(`${b}..${a}^`)).rejects.toThrow(/nothing to review|no commits|descendant|empty/i);
      expect(agentReview).not.toHaveBeenCalled();
      expect(await lv("")).toBeNull();

      expect(g("diff", `${s1}..${s2}`)).toBe("");
      await expect(rg(`${s1}..${s2}`)).rejects.toThrow(/nothing to review|no commits|descendant|empty/i);
      expect(agentReview).not.toHaveBeenCalled();
      expect(await lv("")).toBeNull();
    } finally {
      process.chdir(c0);
      s.mockRestore();
    }
  });

  it("refuses loudly when an empty-net-diff range's start commit also has an empty own diff", async () => {
    const c0 = process.cwd(), s = vi.spyOn(console, "log").mockImplementation(() => {});
    const rg = (range) => reviewGateCommand({ config: cfg, flags: { range } });
    g("commit", "--allow-empty", "-qm", "empty A");
    const emptyA = g("rev-parse", "HEAD").trim();
    g("commit", "--allow-empty", "-qm", "empty B");
    const emptyB = g("rev-parse", "HEAD").trim();
    agentReview.mockClear();
    process.chdir(dir);
    try {
      await expect(rg(`${emptyA}^..${emptyB}`)).rejects.toThrow(/nothing to review/i);
      expect(agentReview).not.toHaveBeenCalled();
      expect(await lv("")).toBeNull();
    } finally {
      process.chdir(c0);
      s.mockRestore();
    }
  });
});
