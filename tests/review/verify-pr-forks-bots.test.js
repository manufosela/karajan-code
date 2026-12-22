// HU-5993: from 2027-01-11 (the shared constant of HU-5961), kj review --verify-pr
// also requires a kj review published by a member with write access on PRs from forks
// and bots. Before 2027-01-11 a fork or bot PR with no kj review passes with a notice;
// from 2027-01-11 it fails telling a member how to fetch the PR, run kj review --range
// for each commit, and publish with kj review --publish-pr (the PR author needs no kj).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KJ_REQUIRED_FROM } from "../../src/harden/kj-required.js";
import { MARKER } from "../../src/review/publish-pr.js";
import { diffHash } from "../../src/review/verdict-store.js";

const runImpl = vi.fn();
const cliLog = { info: [], warn: [], error: [] };
let dir;

vi.mock("../../src/utils/process.js", () => ({ runCommand: (...args) => runImpl(...args) }));
vi.mock("../../src/cli/_shared.js", () => ({
  withConfig: (_v, _name, _flags, fn) => fn({
    config: { projectDir: dir },
    fileConfig: {},
    logger: {
      info: (msg) => cliLog.info.push(String(msg)),
      warn: (msg) => cliLog.warn.push(String(msg)),
      error: (msg) => cliLog.error.push(String(msg)),
    },
  }),
}));

const { verifyPrReview } = await import("../../src/review/verify-pr.js");
const { registerPipeline } = await import("../../src/cli/register-pipeline.js");

const HEAD_1 = "a".repeat(40);
const HEAD_2 = "b".repeat(40);
const DIFFS = {
  [HEAD_1]: "diff --git a/a.js b/a.js\n+const a = 1;\n",
  [HEAD_2]: "diff --git a/b.js b/b.js\n+const b = 2;\n",
};
const COMMITS = [
  { oid: HEAD_1, messageHeadline: "feat: a" },
  { oid: HEAD_2, messageHeadline: "fix: b" },
];
const BASE_PR = { headRefOid: HEAD_2, commits: COMMITS, baseRefName: "main", files: [{ path: "src/a.js" }, { path: "src/b.js" }], changedFiles: 2 };
const FORK_PR = { ...BASE_PR, author: { login: "fork-author", is_bot: false }, isCrossRepository: true, headRepository: { name: "repo" }, headRepositoryOwner: { login: "fork-author" } };
const BOT_PR = { ...BASE_PR, author: { login: "dependabot[bot]", is_bot: true }, isCrossRepository: false, headRepository: { name: "repo" }, headRepositoryOwner: { login: "owner" } };
const APP_BOT_PR = { ...BOT_PR, author: { login: "app/dependabot", is_bot: true } };
const SAME_REPO_PR = { ...BASE_PR, author: { login: "author", is_bot: false }, isCrossRepository: false, headRepository: { name: "repo" }, headRepositoryOwner: { login: "owner" } };

const KJ_REVIEW_REQUIRED = /(?:kj\s+review[\s\S]*requir|requir[\s\S]*kj\s+review)/i;
const MEMBER_WITH_WRITE = /\bmember\b[\s\S]*\bwrite\b|\bwrite\b[\s\S]*\bmember\b/i;
const FETCH_PR = /\b(?:git\s+fetch|gh\s+pr\s+checkout|fetch\b[\s\S]{0,40}\b(?:PR|pull))\b/i;
const INSTALL_HOW = /(?:karajancode\.com\/docs\/getting-started\/installation|npm\s+(?:i|install)\s+(?:-g|--global)\s+(?:@karajan-family\/code|karajan-code))/i;

const reviewLine = (c) => `- \`${c.oid.slice(0, 7)}\` ${c.messageHeadline}: approved by codex (diff ${diffHash(DIFFS[c.oid]).slice(0, 12)}) · sonar ok`;
const kjReview = ({ commits = COMMITS, association = "OWNER", login = "maintainer" } = {}) => ({
  body: `${commits.map(reviewLine).join("\n")}\n${MARKER(HEAD_2)}`,
  author_association: association,
  user: { login },
  state: "COMMENTED",
});

function restPrOf(pr) {
  const headFull = pr.isCrossRepository ? `${pr.headRepositoryOwner.login}/${pr.headRepository.name}` : "owner/repo";
  const botLogin = pr.author.login.endsWith("[bot]") ? pr.author.login : `${pr.author.login.replace(/^app\//, "")}[bot]`;
  return {
    head: { sha: pr.headRefOid, repo: { full_name: headFull } },
    base: { ref: pr.baseRefName, repo: { full_name: "owner/repo" } },
    user: { login: pr.author.is_bot ? botLogin : pr.author.login, type: pr.author.is_bot ? "Bot" : "User" },
  };
}

function fakeRun({ pr = FORK_PR, reviews = [], permissions = {}, comments = [], calls = [], names = {} } = {}) {
  return async (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    if (cmd === "gh" && args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
    const login = /\/collaborators\/(.+)\/permission$/.exec(String(args[1]))?.[1];
    if (cmd === "gh" && login) return login in permissions ? { exitCode: 0, stdout: `${permissions[login]}\n` } : { exitCode: 1, stderr: "HTTP 404: Not Found" };
    if (cmd === "gh" && args[0] === "api" && /\/pulls\/\d+$/.test(String(args[1]))) return { exitCode: 0, stdout: JSON.stringify(restPrOf(pr)) };
    if (cmd === "gh" && args[1] === "graphql") return { exitCode: 0, stdout: "" };
    if (cmd === "gh" && args.includes("--jq")) {
      const rows = String(args[2]).endsWith("/comments") ? comments : reviews;
      return { exitCode: 0, stdout: rows.map((r) => JSON.stringify(r)).join("\n") };
    }
    if (cmd === "git" && args.includes("--name-only")) return { exitCode: 0, stdout: (names[args.at(-1)] ?? [args.at(-1) === HEAD_1 ? "src/a.js" : "src/b.js"]).join("\n") };
    if (cmd === "git" && args[2] === "rev-parse" && args.includes("--verify")) return { exitCode: 0, stdout: `blob-${args.at(-1).split(":")[1]}` };
    if (cmd === "git" && args[2] === "rev-list") return { exitCode: 0, stdout: `${args.at(-1)} p0` };
    if (cmd === "git") return { exitCode: 0, stdout: DIFFS[args.at(-1)] ?? "" };
    throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
  };
}

function clockAt(isoTimestamp) {
  const sleeps = [];
  let t = Date.parse(isoTimestamp);
  return { sleeps, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } };
}
const commentReads = (calls) => calls.filter((c) => c.includes("issues/7/comments")).length;

async function runCliVerifyPr(isoTimestamp, args, run) {
  cliLog.info.length = 0;
  cliLog.warn.length = 0;
  cliLog.error.length = 0;
  runImpl.mockImplementation(run);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(isoTimestamp));
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    const program = new Command().exitOverride();
    registerPipeline(program, { pkgVersion: "0.0.0-test" });
    await program.parseAsync(["node", "kj", "review", "--verify-pr", "7", ...args]);
    return { exitCode: process.exitCode, out: [...cliLog.info, ...cliLog.warn].join("\n"), err: cliLog.error.join("\n") };
  } finally {
    process.exitCode = prevExitCode;
    vi.useRealTimers();
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-verify-fork-"));
  execFileSync("git", ["init", "-q", dir]);
  runImpl.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("fork and bot PRs with no kj review before 2027-01-11", () => {
  it.each([
    ["fork", "2026-12-22T12:00:00Z", FORK_PR],
    ["fork", "2027-01-10T23:59:59Z", FORK_PR],
    ["bot", "2026-12-22T12:00:00Z", BOT_PR],
    ["GitHub App bot", "2027-01-10T23:59:59Z", APP_BOT_PR],
  ])("for a %s PR on %s, passes and says from 2027-01-11 a kj review by a member with write access is required", async (_kind, iso, pr) => {
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ pr }), ...clockAt(iso) });
    expect(r).toMatchObject({ ok: true, commits: 2, problems: [] });
    expect(r.automaticReview).toBeUndefined();

    const cli = await runCliVerifyPr(iso, [], fakeRun({ pr }));
    expect(cli.exitCode).toBe(0);
    expect(cli.err).toBe("");
    expect(cli.out).toContain(KJ_REQUIRED_FROM);
    expect(cli.out).toMatch(KJ_REVIEW_REQUIRED);
    expect(cli.out).toMatch(MEMBER_WITH_WRITE);
  });

  it.each([["fork", FORK_PR], ["bot", BOT_PR]])("for a %s PR before 2027-01-11 with --automatic-review --wait-automatic, passes immediately without waiting", async (_kind, pr) => {
    const c = clockAt("2027-01-10T23:59:59Z");
    const calls = [];
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ pr, calls }), automaticReview: "codex-state", waitAutomatic: 20, ...c });
    expect(r).toMatchObject({ ok: true, commits: 2, problems: [] });
    expect(r.automaticReview).toBeUndefined();
    expect(c.sleeps).toEqual([]);
    expect(commentReads(calls)).toBe(0);
  });

  it("still fails on a same-repo non-bot PR with no kj review before 2027-01-11", async () => {
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ pr: SAME_REPO_PR }), ...clockAt("2026-12-22T12:00:00Z") });
    expect(r.ok).toBe(false);
    expect(r.problems.length).toBeGreaterThan(0);
  });
});

describe("fork and bot PRs with no kj review on or after 2027-01-11", () => {
  it.each([
    ["fork", "2027-01-11T00:00:00Z", FORK_PR],
    ["fork", "2027-02-01T12:00:00Z", FORK_PR],
    ["bot", "2027-01-11T00:00:00Z", BOT_PR],
    ["GitHub App bot", "2027-02-01T12:00:00Z", APP_BOT_PR],
  ])("for a %s PR on %s, fails telling a member how to fetch, review --range and --publish-pr without requiring kj from the author", async (_kind, iso, pr) => {
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ pr }), ...clockAt(iso) });
    const joined = r.problems.join("\n");
    expect(r.ok).toBe(false);
    expect(r.automaticReview).toBeUndefined();
    expect(joined).toMatch(/\bmember\b/i);
    expect(joined).toMatch(FETCH_PR);
    expect(joined).toMatch(/kj\s+review\s+--range/i);
    expect(joined).toMatch(/kj\s+review\s+--publish-pr/i);
    expect(joined).not.toMatch(INSTALL_HOW);

    const cli = await runCliVerifyPr(iso, [], fakeRun({ pr }));
    expect(cli.exitCode).toBe(1);
    expect(cli.err).toMatch(/\bmember\b/i);
    expect(cli.err).toMatch(FETCH_PR);
    expect(cli.err).toMatch(/kj\s+review\s+--range/i);
    expect(cli.err).toMatch(/kj\s+review\s+--publish-pr/i);
    expect(cli.err).not.toMatch(INSTALL_HOW);
  });

  it.each([["fork", FORK_PR], ["bot", BOT_PR]])("for a %s PR on 2027-01-11 with --automatic-review --wait-automatic, fails immediately with member instructions", async (_kind, pr) => {
    const c = clockAt("2027-01-11T00:00:00Z");
    const calls = [];
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ pr, calls }), automaticReview: "codex-state", waitAutomatic: 20, ...c });
    const joined = r.problems.join("\n");
    expect(r.ok).toBe(false);
    expect(c.sleeps).toEqual([]);
    expect(commentReads(calls)).toBe(0);
    expect(joined).toMatch(FETCH_PR);
    expect(joined).toMatch(/kj\s+review\s+--range/i);
    expect(joined).toMatch(/kj\s+review\s+--publish-pr/i);
    expect(joined).not.toMatch(INSTALL_HOW);
  });
});

describe("seal-only PRs without a kj review", () => {
  const SEAL_FILES = [".karajan/hooks/pre-commit", ".karajan/supervisor-provenance.json"];
  const signedSeal = { files: new Set([SEAL_FILES[0]]), complete: true, signed: true };
  it.each([
    ["fork", "2027-01-11T00:00:00Z", "fail", FORK_PR],
    ["bot", "2027-01-11T00:00:00Z", "fail", BOT_PR],
    ["fork", "2027-01-10T23:59:59Z", "notice", FORK_PR],
    ["bot", "2027-01-10T23:59:59Z", "notice", BOT_PR],
    ["same-repo", "2027-01-11T00:00:00Z", "seal", SAME_REPO_PR],
  ])("for a %s seal-only PR on %s (%s)", async (_kind, iso, mode, base) => {
    const pr = { ...base, headRefOid: HEAD_1, commits: [{ oid: HEAD_1, messageHeadline: "chore(harden): sealed" }], files: SEAL_FILES.map((p) => ({ path: p })), changedFiles: 2 };
    const r = await verifyPrReview({ projectDir: dir, pr: 7, sealed: signedSeal, run: fakeRun({ pr, names: { [HEAD_1]: SEAL_FILES } }), ...clockAt(iso) });
    expect(r.ok).toBe(mode !== "fail");
    if (mode === "fail") {
      expect(r.problems.join("\n")).toMatch(MEMBER_WITH_WRITE);
      expect(r.problems.join("\n")).toMatch(/kj\s+review\s+--publish-pr/i);
    } else if (mode === "notice") {
      expect(r).toMatchObject({ problems: [], notice: expect.stringContaining(KJ_REQUIRED_FROM) });
      expect(r.notice).toMatch(KJ_REVIEW_REQUIRED);
      expect(r.notice).toMatch(MEMBER_WITH_WRITE);
    } else {
      expect(r).toMatchObject({ problems: [], sealCommits: [HEAD_1.slice(0, 7)] });
      expect(r.notice).toBeUndefined();
    }
  });
});

describe("fork and bot PRs with a kj review", () => {
  it.each(["2026-12-22T12:00:00Z", "2027-01-11T00:00:00Z", "2027-06-01T12:00:00Z"])(
    "on %s, passes on fork and bot PRs when a member with write access covers every commit, with no cutover warning",
    async (iso) => {
      const forkRun = fakeRun({ pr: FORK_PR, reviews: [kjReview({ association: "CONTRIBUTOR", login: "maintainer" })], permissions: { maintainer: "write", "fork-author": "read" } });
      expect(await verifyPrReview({ projectDir: dir, pr: 7, run: forkRun, ...clockAt(iso) })).toMatchObject({ ok: true, commits: 2, problems: [] });
      const forkCli = await runCliVerifyPr(iso, [], forkRun);
      expect(forkCli.exitCode).toBe(0);
      expect(forkCli.err).toBe("");
      expect(forkCli.out).not.toContain(KJ_REQUIRED_FROM);

      const botRun = fakeRun({ pr: BOT_PR, reviews: [kjReview({ association: "MEMBER", login: "maintainer" })] });
      expect(await verifyPrReview({ projectDir: dir, pr: 7, run: botRun, ...clockAt(iso) })).toMatchObject({ ok: true, commits: 2, problems: [] });
      const botCli = await runCliVerifyPr(iso, [], botRun);
      expect(botCli.exitCode).toBe(0);
      expect(botCli.err).toBe("");
      expect(botCli.out).not.toContain(KJ_REQUIRED_FROM);
    },
  );

  it.each([["fork", FORK_PR], ["bot", BOT_PR]])("fails on a %s PR when the member's kj review does not cover every commit", async (_kind, pr) => {
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ pr, reviews: [kjReview({ commits: [COMMITS[0]] })] }), ...clockAt("2027-01-11T00:00:00Z") });
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([expect.stringMatching(/bbbbbbb/)]);
  });

  it.each(["2027-01-11T00:00:00Z", "2027-06-01T12:00:00Z"])("on %s, does not count a kj review published by the fork author without write access", async (iso) => {
    const run = fakeRun({ pr: FORK_PR, reviews: [kjReview({ association: "CONTRIBUTOR", login: "fork-author" })], permissions: { "fork-author": "read" } });
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run, ...clockAt(iso) });
    const joined = r.problems.join("\n");
    expect(r.ok).toBe(false);
    expect(joined).toContain("fork-author");
    expect(joined).toMatch(/kj\s+review\s+--publish-pr/i);

    const cli = await runCliVerifyPr(iso, [], run);
    expect(cli.exitCode).toBe(1);
    expect(cli.err).toContain("fork-author");
  });

  it("before 2027-01-11, does not count a fork author's review without write access as a valid kj review", async () => {
    const run = fakeRun({ pr: FORK_PR, reviews: [kjReview({ association: "FIRST_TIME_CONTRIBUTOR", login: "fork-author" })], permissions: { "fork-author": "read" } });
    const cli = await runCliVerifyPr("2026-12-22T12:00:00Z", [], run);
    expect(cli.exitCode === 1 || cli.out.includes(KJ_REQUIRED_FROM)).toBe(true);
    expect(cli.out).not.toContain("each with its cross-AI verdict");
  });
});

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const stripComments = (src) =>
  src.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => (m.startsWith("/") ? "" : m));
const walkJs = (dirPath, out = []) => {
  for (const e of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, e.name);
    if (e.isDirectory()) walkJs(full, out);
    else if (/\.(?:m?js)$/.test(e.name)) out.push(full);
  }
  return out;
};
const directImports = (relFile) => {
  const full = path.join(REPO_ROOT, relFile);
  const src = stripComments(fs.readFileSync(full, "utf8"));
  return [...src.matchAll(/^[ \t]*(?:import|export)\s+(?:[^;"']+\s+from\s+)?["'](\.[^"']+)["']/gm)]
    .map((m) => path.relative(REPO_ROOT, path.resolve(path.dirname(full), m[1])).replaceAll(path.sep, "/"));
};

describe("cutover date is the shared constant of HU-5961", () => {
  it("defines 2027-01-11 once in src/harden/kj-required.js and shares it between pre-commit and verify-pr", () => {
    const dateLiteral = /2027-01-11|20270111|\b2027\s*,\s*0\s*,\s*11\b/;
    const definers = walkJs(path.join(REPO_ROOT, "src"))
      .filter((f) => dateLiteral.test(stripComments(fs.readFileSync(f, "utf8"))))
      .map((f) => path.relative(REPO_ROOT, f).replaceAll(path.sep, "/"));
    expect(definers).toEqual(["src/harden/kj-required.js"]);
    expect(directImports("src/harden/hook-templates.js")).toContain("src/harden/kj-required.js");
    const reviewFiles = ["src/review/verify-pr.js", ...directImports("src/review/verify-pr.js").filter((f) => f.startsWith("src/review/"))];
    expect(reviewFiles.some((f) => directImports(f).includes("src/harden/kj-required.js"))).toBe(true);
  });
});

const stripFenced = (text) => text.replace(/```[\s\S]*?```/g, "");
const docUnits = (text, rel) => stripFenced(text).split(rel.endsWith("working-without-kj.md") ? /\n(?=##\s)/ : /\n(?=[-*] |#{2,3}\s|:::)/);
const hasEnForkBot = (text, rel) =>
  text.includes(KJ_REQUIRED_FROM) &&
  docUnits(text, rel).some(
    (u) => /\bforks?\b/i.test(u) && /\bbots?\b/i.test(u) && /2027-01-1[01]/.test(u) && /(?:member|maintainer)[\s\S]*\bwrite\b|\bwrite\s+access\b/i.test(u) && /(?:kj\s+review|verdicts?)/i.test(u),
  );
const hasEsForkBot = (text, rel) =>
  text.includes(KJ_REQUIRED_FROM) &&
  docUnits(text, rel).some(
    (u) => /\bforks?\b/i.test(u) && /\bbots?\b/i.test(u) && /2027-01-1[01]/.test(u) && /\bescritura\b/i.test(u) && /(?:kj\s+review|revisi[oó]n\s+de\s+kj|review\s+de\s+kj|veredictos?)/i.test(u),
  );

describe("operating contract and working-without-kj guide document forks and bots in EN and ES", () => {
  it.each([
    "docs/operating-contract.md",
    "apps/landing/docs/src/content/docs/guides/operating-contract.md",
    "apps/landing/docs/src/content/docs/guides/working-without-kj.md",
  ])("%s states in English that from 2027-01-11 PRs from forks and bots need a kj review by a member with write access", (rel) => {
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    expect(hasEnForkBot(text, rel)).toBe(true);
    if (rel.startsWith("apps/landing/")) expect(text).not.toContain("—");
  });

  it.each([
    "docs/es/operating-contract.md",
    "apps/landing/docs/src/content/docs/es/guides/operating-contract.md",
    "apps/landing/docs/src/content/docs/es/guides/working-without-kj.md",
  ])("%s states in Spanish that from 2027-01-11 PRs from forks and bots need a kj review by a member with write access", (rel) => {
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    expect(hasEsForkBot(text, rel)).toBe(true);
    if (rel.startsWith("apps/landing/")) expect(text).not.toContain("—");
  });
});
