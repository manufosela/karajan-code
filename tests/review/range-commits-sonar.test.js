// HU-6153: range review scans start-commit sources still alive at the end of the range.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const agentReview = vi.fn();
const pregateMock = vi.fn();
const scanMock = vi.fn();
const issuesMock = vi.fn();
const realPregate = vi.hoisted(() => ({ fn: null }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: () => ({ reviewTask: agentReview }) }));
vi.mock("../../src/utils/agent-detect.js", () => ({
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex"].map((name) => ({ name, available: true })),
}));
vi.mock("../../src/sonar/scanner.js", async (orig) => ({ ...(await orig()), runSonarScan: (...a) => scanMock(...a) }));
vi.mock("../../src/sonar/api.js", () => ({ getOpenIssues: (...a) => issuesMock(...a) }));
vi.mock("../../src/utils/tool-governor.js", async (orig) => ({ ...(await orig()), acquireToolLock: async () => ({ release: () => {} }) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => {
  const actual = await orig();
  realPregate.fn = actual.runSonarPregate;
  return { ...actual, runSonarPregate: (...a) => pregateMock(...a) };
});
const scanLog = (...files) => files.map((f) => `[DEBUG] ScannerEngine: '${f}' indexed with language 'js'`).join("\n");

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { publishPrReview } from "../../src/review/publish-pr.js";
import { diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { runCommand } from "../../src/utils/process.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

describe("HU-6153: range review sonar coverage for start commits", () => {
  let dir, cwd0;
  const g = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@e", ...a], { env: isolatedGitEnv(), encoding: "utf8" });
  const put = (files, msg, rm = []) => {
    for (const f of rm) g("rm", "-q", f);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
      g("add", f);
    }
    g("commit", "-qm", msg);
    return g("rev-parse", "HEAD").trim();
  };
  const cfg = () => ({ projectDir: dir, roles: { reviewer: { provider: "codex" } } });
  const rg = (flags) => reviewGateCommand({ config: cfg(), flags });

  beforeEach(() => {
    cwd0 = process.cwd();
    process.exitCode = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-range-sonar-")));
    vi.stubEnv("KJ_PRIVACY_CONFIG", path.join(dir, "no-privacy.yml"));
    g("init", "-q", "-b", "main");
    put({ "src/x.js": "export const x = 0;\n", "src/y.js": "export const y = 0;\n" }, "base");
    seedRagLedger(dir, ["src/x.js", "src/y.js", "src/z.js"]);
    agentReview.mockReset();
    agentReview.mockResolvedValue({ ok: true, output: JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_OK", confidence: 0.9 }) });
    pregateMock.mockReset();
    scanMock.mockReset();
    issuesMock.mockReset();
    pregateMock.mockImplementation(async ({ stagedFiles }) => ({
      available: true, projectKey: "k", blocking: [], advisory: [], totalProject: 0, covered: stagedFiles, uncovered: [],
    }));
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(cwd0);
    process.exitCode = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("scans start-commit source restored in B on empty net diff, covers it in the verdict, and publishes with sonar ok", async () => {
    const a = put({ "src/x.js": "export const x = 1;\n" }, "feat: x");
    const b = put({ "src/x.js": "export const x = 0;\n" }, "fix: restore x");
    await saveVerdict(dir, g("diff", `${a}^..${a}`), { verdict: "rejected", reviewer: "codex", issues: [] });
    await saveVerdict(dir, g("diff", `${b}^..${b}`), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered: ["src/x.js"] } });

    const res = await rg({ range: `${a}^..${b}` });
    expect(pregateMock.mock.calls[0][0].stagedFiles).toEqual(["src/x.js"]);
    expect(res.verdict).toBe("approved");
    expect(res.sonar.covered).toEqual(["src/x.js"]);
    expect((await loadVerdict(dir, diffHash(""))).sonar.covered).toEqual(["src/x.js"]);

    const posted = [];
    const pr = { headRefOid: b, commits: [{ oid: a, messageHeadline: "feat: x" }, { oid: b, messageHeadline: "fix: restore x" }] };
    const run = async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "label" || String(args[3] ?? "").endsWith("/labels")) return { exitCode: 0, stdout: "" };
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
      if (args.includes("POST")) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
      if (args[0] === "api") return { exitCode: 0, stdout: "[]" };
      throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
    };
    const pub = await publishPrReview({ projectDir: dir, pr: 42, run });
    expect(pub).toMatchObject({ published: true, commits: 2 });
    expect(posted[0].find((arg) => arg.startsWith("body="))).toContain(
      `- \`${a.slice(0, 7)}\` feat: x: approved by codex together with the commits up to \`${b.slice(0, 7)}\` (diff ${diffHash("").slice(0, 12)}). MARKER_OK · sonar ok`
    );
  });

  it("scans both sources when A changes two and B restores one", async () => {
    const a = put({ "src/x.js": "export const x = 1;\n", "src/y.js": "export const y = 1;\n" }, "feat: both");
    const b = put({ "src/x.js": "export const x = 0;\n" }, "fix: restore x");

    const res = await rg({ range: `${a}^..${b}` });
    expect(pregateMock.mock.calls[0][0].stagedFiles.toSorted()).toEqual(["src/x.js", "src/y.js"]);
    expect(res.verdict).toBe("approved");
    expect(res.sonar.covered.toSorted()).toEqual(["src/x.js", "src/y.js"]);
  });

  it("does not ask the scan for a file A adds and B removes", async () => {
    const a = put({ "src/gone.js": "export const gone = 1;\n" }, "feat: add gone");
    const b = put({}, "fix: rm gone", ["src/gone.js"]);

    const res = await rg({ range: `${a}^..${b}` });
    expect(pregateMock.mock.calls[0][0].stagedFiles).toEqual([]);
    expect(res.verdict).toBe("approved");
    expect(res.sonar.mode).toBe("docs-only");
  });

  it("rejects by Sonar when a restored start-commit source is not indexed", async () => {
    const a = put({ "src/x.js": "export const x = 1;\n" }, "feat: x");
    const b = put({ "src/x.js": "export const x = 0;\n" }, "fix: restore x");

    pregateMock.mockResolvedValueOnce({ available: true, projectKey: "k", blocking: [], advisory: [], totalProject: 0, covered: [], uncovered: ["src/x.js"] });
    const unindexed = await rg({ range: `${a}^..${b}` });
    expect(unindexed).toMatchObject({ verdict: "rejected", reviewer: "sonar" });
    expect(unindexed.issues[0].description).toContain("src/x.js");
    expect(process.exitCode).toBe(1);
    expect(agentReview).not.toHaveBeenCalled();
  });

  it("treats a CRITICAL issue on line 1 of a restored start-commit source as trend, approving and covering it", async () => {
    const a = put({ "src/x.js": "export const x = 1;\n" }, "feat: x");
    const b = put({ "src/x.js": "export const x = 0;\n" }, "fix: restore x");
    pregateMock.mockImplementationOnce((...args) => realPregate.fn(...args));
    scanMock.mockResolvedValueOnce({ ok: true, projectKey: "k", stdout: scanLog("src/x.js") });
    issuesMock.mockResolvedValueOnce({
      total: 1,
      issues: [{ component: "k:src/x.js", severity: "CRITICAL", rule: "js:S1", line: 1, message: "MARKER_SONAR_BLOCK" }],
    });

    const res = await rg({ range: `${a}^..${b}` });
    expect(res.verdict).toBe("approved");
    expect(res.sonar.covered).toEqual(["src/x.js"]);
    expect(res.sonar.blocking).toBe(0);
    const saved = await loadVerdict(dir, diffHash(""));
    expect(saved.sonar.covered).toEqual(["src/x.js"]);
    expect(saved.sonar.blocking).toBe(0);
  });

  it("rejects by Sonar when A changes x and y, B restores x, and the CRITICAL issue is on the added line of y", async () => {
    const a = put({ "src/x.js": "export const x = 1;\n", "src/y.js": "export const y = 1;\n" }, "feat: both");
    const b = put({ "src/x.js": "export const x = 0;\n" }, "fix: restore x");
    pregateMock.mockImplementationOnce((...args) => realPregate.fn(...args));
    scanMock.mockResolvedValueOnce({ ok: true, projectKey: "k", stdout: scanLog("src/x.js", "src/y.js") });
    issuesMock.mockResolvedValueOnce({
      total: 1,
      issues: [{ component: "k:src/y.js", severity: "CRITICAL", rule: "js:S1", line: 1, message: "MARKER_SONAR_BLOCK" }],
    });

    const blocked = await rg({ range: `${a}^..${b}` });
    expect(blocked).toMatchObject({ verdict: "rejected", reviewer: "sonar" });
    expect(blocked.issues[0].description).toContain("MARKER_SONAR_BLOCK");
    expect(process.exitCode).toBe(1);
    expect(agentReview).not.toHaveBeenCalled();
  });

  it("keeps scanning only the target files for a single-commit range or a staged review", async () => {
    put({ "src/x.js": "export const x = 1;\n" }, "feat: x");
    const c2 = put({ "src/y.js": "export const y = 1;\n" }, "feat: y");

    const single = await rg({ range: `${c2}^..${c2}` });
    expect(pregateMock.mock.calls[0][0].stagedFiles).toEqual(["src/y.js"]);
    expect(single.verdict).toBe("approved");
    expect(single.sonar.covered).toEqual(["src/y.js"]);

    pregateMock.mockClear();
    fs.writeFileSync(path.join(dir, "src/z.js"), "export const z = 1;\n");
    g("add", "src/z.js");
    const staged = await rg({ staged: true });
    expect(pregateMock.mock.calls[0][0].stagedFiles).toEqual(["src/z.js"]);
    expect(staged.verdict).toBe("approved");
    expect(staged.sonar.covered).toEqual(["src/z.js"]);
  });
});
