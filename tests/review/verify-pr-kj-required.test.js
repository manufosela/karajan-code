// HU-5992: from 2027-01-11 (the same cutover constant the pre-commit uses, HU-5961),
// kj review --verify-pr stops counting a repo's automatic AI review in place of a kj review.
// Before 2027-01-11 it still counts and warns with the date and install link; on 2027-01-11
// or later it fails at once without waiting. A PR with a published kj review is unchanged,
// and unresolved Codex review threads on GitHub still block on any date.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MARKER } from "../../src/review/publish-pr.js";
import { diffHash } from "../../src/review/verdict-store.js";

const runImpl = vi.fn();
const cliLog = { info: [], warn: [], error: [] };
let dir;

vi.mock("../../src/utils/process.js", () => ({
  runCommand: (...args) => runImpl(...args),
}));
vi.mock("../../src/cli/_shared.js", () => ({
  withConfig: (_v, _name, _flags, fn) =>
    fn({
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

const HEAD = "b".repeat(40);
const DIFF = "diff --git a/b.js b/b.js\n+const b = 2;\n";
const PR = {
  headRefOid: HEAD,
  commits: [{ oid: HEAD, messageHeadline: "fix: b" }],
  author: { login: "author" },
  files: [{ path: "src/b.js" }],
  changedFiles: 1,
};
const CODEX_BOT = "chatgpt-codex-connector";
const INSTALL_HOW = /(?:karajancode\.com\/docs\/getting-started\/installation|npm\s+(?:i|install)\s+(?:-g|--global)\s+(?:@karajan-family\/code|karajan-code))/i;
const KJ_REVIEW_REQUIRED = /(?:kj\s+review[\s\S]*requir|requir[\s\S]*kj\s+review)/i;

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64");
const state = (head = HEAD) => ({ status: "done", findings: [], reviewed: { head, base: "c".repeat(40) }, observedHead: head });
const botComment = (head = HEAD) => ({
  body: `<!-- codex-review-lifecycle:v1 -->\n**Recommendation: APPROVE**\n<!-- codex-state:${encode(state(head))} -->`,
  user: { login: "github-actions[bot]" },
});
const kjReview = () => ({
  body: `- \`${HEAD.slice(0, 7)}\` fix: b: approved by codex (diff ${diffHash(DIFF).slice(0, 12)}) · sonar ok\n${MARKER(HEAD)}`,
  author_association: "OWNER",
  user: { login: "owner" },
  state: "COMMENTED",
});
const codexThread = (over = {}) => ({ isResolved: false, isOutdated: false, path: "src/b.js", line: 1, author: CODEX_BOT, ...over });

function fakeRun({ reviews = [], reads = [[botComment()]], threads = [], footprintComments = [], pr = PR, calls = [] } = {}) {
  let read = 0;
  return async (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    if (cmd === "gh" && args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
    if (cmd === "git" && args.includes("--name-only")) return { exitCode: 0, stdout: "src/b.js" };
    if (cmd === "git" && args[2] === "rev-list") return { exitCode: 0, stdout: `${args.at(-1)} p0` };
    if (cmd === "git") return { exitCode: 0, stdout: DIFF };
    if (cmd === "gh" && args[1] === "graphql") {
      const rows = args.join(" ").includes("comments(first: 100") ? footprintComments : threads;
      return { exitCode: 0, stdout: rows.map((r) => JSON.stringify(r)).join("\n") };
    }
    const isComments = String(args[2]).endsWith("/comments");
    const rows = isComments ? reads[Math.min(read++, reads.length - 1)] : reviews;
    if (cmd === "gh" && args.includes("--jq")) return { exitCode: 0, stdout: rows.map((r) => JSON.stringify(r)).join("\n") };
    throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
  };
}

function clockAt(isoTimestamp) {
  const sleeps = [];
  let t = Date.parse(isoTimestamp);
  return {
    sleeps,
    now: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
  };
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
    return {
      exitCode: process.exitCode,
      info: cliLog.info.join("\n"),
      warn: cliLog.warn.join("\n"),
      out: [...cliLog.info, ...cliLog.warn].join("\n"),
      err: cliLog.error.join("\n"),
    };
  } finally {
    process.exitCode = prevExitCode;
    vi.useRealTimers();
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-verify-req-"));
  execFileSync("git", ["init", "-q", dir]);
  runImpl.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("verify-pr with automatic review before 2027-01-11", () => {
  it.each(["2026-12-22T12:00:00Z", "2027-01-10T23:59:59Z"])(
    "on %s, counts a passing automatic AI review and warns that from 2027-01-11 a kj review is required and where to install kj",
    async (iso) => {
      const c = clockAt(iso);
      const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun(), automaticReview: "codex-state", ...c });
      expect(r).toMatchObject({ ok: true, commits: 1, problems: [], automaticReview: true });

      const cli = await runCliVerifyPr(iso, ["--automatic-review", "codex-state"], fakeRun());
      expect(cli.exitCode).toBe(0);
      expect(cli.err).toBe("");
      expect(cli.out).toContain("2027-01-11");
      expect(cli.out).toMatch(KJ_REVIEW_REQUIRED);
      expect(cli.out).toMatch(INSTALL_HOW);
    },
  );
});

describe("verify-pr with automatic review on or after 2027-01-11", () => {
  it.each(["2027-01-11T00:00:00Z", "2027-02-01T12:00:00Z"])(
    "on %s, fails at once on a PR with a passing automatic AI review without waiting, naming kj review --publish-pr and install",
    async (iso) => {
      const c = clockAt(iso);
      const calls = [];
      const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ calls }), automaticReview: "codex-state", waitAutomatic: 20, ...c });
      const joined = r.problems.join("\n");
      expect(r.ok).toBe(false);
      expect(r.automaticReview).toBeUndefined();
      expect(c.sleeps).toEqual([]);
      expect(commentReads(calls)).toBe(0);
      expect(joined).toMatch(KJ_REVIEW_REQUIRED);
      expect(joined).toContain("kj review --publish-pr");
      expect(joined).toMatch(INSTALL_HOW);

      const cliCalls = [];
      const cli = await runCliVerifyPr(iso, ["--automatic-review", "codex-state", "--wait-automatic", "20"], fakeRun({ calls: cliCalls }));
      expect(cli.exitCode).toBe(1);
      expect(commentReads(cliCalls)).toBe(0);
      expect(cli.err).toMatch(KJ_REVIEW_REQUIRED);
      expect(cli.err).toContain("kj review --publish-pr");
      expect(cli.err).toMatch(INSTALL_HOW);
    },
  );

  it.each(["2027-01-11T00:00:00Z", "2027-02-01T12:00:00Z"])(
    "on %s, fails at once without waiting even when the bot has not commented yet and --wait-automatic is set",
    async (iso) => {
      const c = clockAt(iso);
      const calls = [];
      const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reads: [[]], calls }), automaticReview: "codex-state", waitAutomatic: 20, ...c });
      const joined = r.problems.join("\n");
      expect(r.ok).toBe(false);
      expect(c.sleeps).toEqual([]);
      expect(commentReads(calls)).toBe(0);
      expect(joined).toMatch(KJ_REVIEW_REQUIRED);
      expect(joined).toContain("kj review --publish-pr");
      expect(joined).toMatch(INSTALL_HOW);

      const cliCalls = [];
      const cli = await runCliVerifyPr(iso, ["--automatic-review", "codex-state", "--wait-automatic", "20"], fakeRun({ reads: [[]], calls: cliCalls }));
      expect(cli.exitCode).toBe(1);
      expect(commentReads(cliCalls)).toBe(0);
      expect(cli.err).toMatch(KJ_REVIEW_REQUIRED);
      expect(cli.err).toContain("kj review --publish-pr");
      expect(cli.err).toMatch(INSTALL_HOW);
    },
  );

  it("fails instead of counting the automatic review when waiting crosses 2027-01-11T00:00:00Z", async () => {
    const c = clockAt("2027-01-10T23:59:45Z");
    const r = await verifyPrReview({
      projectDir: dir,
      pr: 7,
      run: fakeRun({ reads: [[], [botComment()]] }),
      automaticReview: "codex-state",
      waitAutomatic: 20,
      ...c,
    });
    const joined = r.problems.join("\n");
    expect(r.ok).toBe(false);
    expect(r.automaticReview).toBeUndefined();
    expect(joined).toMatch(KJ_REVIEW_REQUIRED);
    expect(joined).toContain("kj review --publish-pr");
  });
});

describe("verify-pr with a published kj review is unchanged on any date", () => {
  it.each(["2026-12-22T12:00:00Z", "2027-01-11T00:00:00Z", "2027-06-01T12:00:00Z"])(
    "on %s, passes with no cutover warning and no automatic-review polling",
    async (iso) => {
      const c = clockAt(iso);
      const calls = [];
      const r = await verifyPrReview({
        projectDir: dir,
        pr: 7,
        run: fakeRun({ reviews: [kjReview()], calls }),
        automaticReview: "codex-state",
        waitAutomatic: 20,
        ...c,
      });
      expect(r).toMatchObject({ ok: true, commits: 1, problems: [] });
      expect(r.automaticReview).toBeUndefined();
      expect(c.sleeps).toEqual([]);
      expect(commentReads(calls)).toBe(0);

      const cli = await runCliVerifyPr(iso, ["--automatic-review", "codex-state", "--wait-automatic", "20"], fakeRun({ reviews: [kjReview()] }));
      expect(cli.exitCode).toBe(0);
      expect(cli.err).toBe("");
      expect(cli.out).not.toContain("2027-01-11");
      expect(cli.out).not.toMatch(INSTALL_HOW);
    },
  );

  it.each(["2026-12-22T12:00:00Z", "2027-01-11T00:00:00Z", "2027-06-01T12:00:00Z"])(
    "on %s, an unresolved review thread by Codex on GitHub still blocks a PR with a published kj review",
    async (iso) => {
      const c = clockAt(iso);
      const blocked = await verifyPrReview({
        projectDir: dir,
        pr: 7,
        run: fakeRun({ reviews: [kjReview()], threads: [codexThread()] }),
        automaticReview: "codex-state",
        ...c,
      });
      expect(blocked.ok).toBe(false);
      expect(blocked.problems).toEqual([`src/b.js:1 has an unresolved review thread by ${CODEX_BOT}: resolve it on the PR`]);

      const resolved = await verifyPrReview({
        projectDir: dir,
        pr: 7,
        run: fakeRun({ reviews: [kjReview()], threads: [codexThread({ isResolved: true })] }),
        automaticReview: "codex-state",
        ...c,
      });
      expect(resolved).toMatchObject({ ok: true, commits: 1, problems: [] });
    },
  );
});

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const stripComments = (src) =>
  src.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => (m.startsWith("/") ? "" : m));

function walkJs(dirPath, out = []) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (/\.(?:m?js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function directImports(relFile) {
  const full = path.join(REPO_ROOT, relFile);
  const src = stripComments(fs.readFileSync(full, "utf8"));
  const specs = [...src.matchAll(/^[ \t]*(?:import|export)\s+(?:[^;"']+\s+from\s+)?["'](\.[^"']+)["']/gm)].map((m) => m[1]);
  return specs.map((spec) => path.relative(REPO_ROOT, path.resolve(path.dirname(full), spec)).replaceAll(path.sep, "/"));
}

describe("cutover date is shared with pre-commit (HU-5961)", () => {
  it("defines 2027-01-11 in a single source module shared by pre-commit and verify-pr", () => {
    const dateLiteral = /2027-01-11|20270111|\b2027\s*,\s*0\s*,\s*11\b/;
    const definers = walkJs(path.join(REPO_ROOT, "src"))
      .filter((f) => dateLiteral.test(stripComments(fs.readFileSync(f, "utf8"))))
      .map((f) => path.relative(REPO_ROOT, f).replaceAll(path.sep, "/"));
    expect(definers).toHaveLength(1);

    const [sharedFile] = definers;
    const preCommitUsesIt = sharedFile === "src/harden/hook-templates.js" || directImports("src/harden/hook-templates.js").includes(sharedFile);
    const verifyReviewFiles = ["src/review/verify-pr.js", "src/review/automatic-review.js", "src/cli/register-pipeline.js"];
    const verifyHelperFiles = directImports("src/review/verify-pr.js").filter((f) => f.startsWith("src/review/"));
    const verifyUsesIt = [...verifyReviewFiles, ...verifyHelperFiles].some((f) => f === sharedFile || directImports(f).includes(sharedFile));
    expect(preCommitUsesIt).toBe(true);
    expect(verifyUsesIt).toBe(true);
  });
});

const docBlocks = (text) => text.split(/\n(?=\s*[-*] |\s*$|\s*:::|\s*#)/);
const hasEnCutover = (text) =>
  text.includes("2027-01-11") &&
  docBlocks(text).some(
    (b) =>
      /2027-01-1[01]/.test(b) &&
      /(?:automatic(?:\s+AI)?\s+review|verify-pr|kj-verdicts|verdicts?\s+check)/i.test(b) &&
      /(?:no\s+longer|stop[sp]?|only\s+until|until\s+2027-01-10|requir|refus|reject|fail|end[s]?)/i.test(b),
  );
const hasEsCutover = (text) =>
  text.includes("2027-01-11") &&
  docBlocks(text).some(
    (b) =>
      /2027-01-1[01]/.test(b) &&
      /(?:revisi[oó]n\s+autom[aá]tica|review\s+autom[aá]tica|verify-pr|kj-verdicts|veredictos)/i.test(b) &&
      /(?:deja\s+de|dejan\s+de|ya\s+no|solo\s+hasta|hasta\s+el\s+2027-01-10|obligatori|requier|necesit|hace\s+falta|rechaz|falla)/i.test(b),
  );

describe("operating contract and working-without-kj guide state the 2027-01-11 verdicts cutover in EN and ES", () => {
  it.each([
    "docs/operating-contract.md",
    "apps/landing/docs/src/content/docs/guides/operating-contract.md",
    "apps/landing/docs/src/content/docs/guides/working-without-kj.md",
  ])("%s states in English that from 2027-01-11 the verdicts check no longer counts the automatic AI review", (rel) => {
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    expect(hasEnCutover(text)).toBe(true);
    if (rel.startsWith("apps/landing/")) expect(text).not.toContain("—");
  });

  it.each([
    "docs/es/operating-contract.md",
    "apps/landing/docs/src/content/docs/es/guides/operating-contract.md",
    "apps/landing/docs/src/content/docs/es/guides/working-without-kj.md",
  ])("%s states in Spanish that from 2027-01-11 the verdicts check no longer counts the automatic AI review", (rel) => {
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    expect(hasEsCutover(text)).toBe(true);
    if (rel.startsWith("apps/landing/")) expect(text).not.toContain("—");
  });
});
