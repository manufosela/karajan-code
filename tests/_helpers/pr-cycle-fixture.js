// HU-5937: shared fake gh, temporary git repo and fixture makers for PR cycle and review solvedThreads tests.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { removeFolder } from "./remove-folder.js";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "./isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

export const [CARD, BRANCH, SRC, TEST] = ["HU-5937", "feat/HU-5937-pr", "src/a.js", "tests/a.test.js"];
export const PR_URL = "https://github.com/acme/app/pull/77";
export const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_V1', () => { expect(false).toBe(true); });\n";
const ENV_KEYS = ["PATH", "KJ_PLANS_DIR", "KJ_PRIVACY_CONFIG", "KJ_TEST_GH_FIXTURE", "GH_TOKEN", "GITHUB_TOKEN", "GH_REPO", "GH_HOST", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];

const FAKE_GH = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2), fxPath = process.env.KJ_TEST_GH_FIXTURE, fx = JSON.parse(readFileSync(fxPath, "utf8"));
const flag = (ns) => { for (let i = 0; i < args.length; i += 1) { if (ns.includes(args[i])) return args[i + 1] ?? null; const h = ns.find((n) => args[i].startsWith(n + "=")); if (h) return args[i].slice(h.length + 1); } return null; };
const emit = (d) => process.stdout.write((typeof d === "string" ? d : JSON.stringify(d)) + "\\n");
const save = () => writeFileSync(fxPath, JSON.stringify(fx));
if (args[0] === "repo" && args[1] === "view") { emit(fx.repo ?? "acme/app"); process.exit(0); }
if (args[0] === "pr" && args[1] === "view") {
  if (!fx.pr) { process.stderr.write("no pull requests found for branch\\n"); process.exit(1); }
  const pr = { ...fx.pr };
  if (fx.originDir && pr.headRefName && pr.baseRefName) try {
    pr.headRefOid = execFileSync("git", ["-C", fx.originDir, "rev-parse", "refs/heads/" + pr.headRefName], { encoding: "utf8" }).trim();
    const log = execFileSync("git", ["-C", fx.originDir, "log", "--reverse", "--format=%H\\t%s", "refs/heads/" + pr.baseRefName + "..refs/heads/" + pr.headRefName], { encoding: "utf8" }).trim();
    pr.commits = log ? log.split("\\n").map((r) => { const [oid, messageHeadline] = r.split("\\t"); return { oid, messageHeadline }; }) : [];
  } catch {}
  const fs = flag(["--json"]);
  emit(fs ? Object.fromEntries(fs.split(",").filter((f) => f in pr).map((f) => [f, pr[f]])) : pr); process.exit(0);
}
if (args[0] === "pr" && args[1] === "create") {
  const head = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim(), base = flag(["--base"]) ?? "main";
  const url = "https://github.com/" + (fx.repo ?? "acme/app") + "/pull/77";
  fx.pr = { number: 77, state: "OPEN", url, baseRefName: base, headRefName: head, author: { login: "MARKER_AUTHOR" } }; save(); emit(url); process.exit(0);
}
if (args[0] === "api" && args.includes("graphql")) {
  const q = args.find((a) => a.startsWith("query=")) ?? "";
  if (q.includes("resolveReviewThread")) {
    const tid = (args.find((a) => /^threadId=/.test(a)) ?? "").slice(9);
    for (const t of fx.threads ?? []) if (t.id === tid) t.isResolved = true;
    save(); emit({ data: { resolveReviewThread: { thread: { id: tid, isResolved: true } } } }); process.exit(0);
  }
  if (q.includes("reviewThreads")) {
    if (fx.threadsError) { process.stderr.write(fx.threadsError + "\\n"); process.exit(1); }
    const out = args.includes("--jq") ? (fx.threads ?? []).map((t) => JSON.stringify(t)).join("\\n") : JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: fx.threads ?? [] } } } } });
    if (out) process.stdout.write(out + "\\n"); process.exit(0);
  }
  process.exit(0);
}
if (args[0] === "api" && args.some((a) => a.endsWith("/replies"))) {
  const ep = args.find((a) => a.endsWith("/replies")), b = args.find((a) => a.startsWith("body="));
  const body = b?.startsWith("body=@") ? readFileSync(b.slice(6), "utf8") : "";
  fx.replies = [...(fx.replies ?? []), { commentId: Number(ep.match(/comments\\/(\\d+)\\/replies/)?.[1]), body }]; save(); emit({ id: 901, body }); process.exit(0);
}
if (args[0] === "api" && args.some((a) => a.endsWith("/reviews"))) {
  if (args.includes("POST")) { fx.reviews = [...(fx.reviews ?? []), { body: (args.find((a) => a.startsWith("body=")) ?? "").slice(5), author_association: "OWNER" }]; save(); }
  else emit(fx.reviews ?? []);
  process.exit(0);
}
if (args[0] !== "label") emit({});
`;

const sha = (text) => createHash("sha256").update(text).digest("hex");
export const mkLaunch = () => vi.fn(async () => ({ ok: true }));
export const mkThread = (id, path, over = {}) => ({ id, commentId: 100 + Number(id.replace(/\D/g, "") || 1), isResolved: false, isOutdated: false, path, line: 1, author: "codex", body: `MARKER_BODY_${id}`, url: `${PR_URL}#discussion_r${id}`, ...over });
export const roleFn = () => vi.fn(async () => ({ output: JSON.stringify({ title: "feat: MARKER_PR", body: "## What\nMARKER_BODY" }), provider: "claude", model: "MARKER_M" }));

/** Sets up an isolated git repo, bare origin and fake gh binary for PR cycle and review thread tests. */
export async function setupPrCycleFixture() {
  const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])), [cwd0, exit0] = [process.cwd(), process.exitCode];
  process.exitCode = 0;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kj-cycle-pr-"))), [originDir, repo, plansDir, fakeBin] = ["origin.git", "repo", "plans", "bin"].map((d) => join(root, d));
  [originDir, plansDir, fakeBin].forEach((d) => mkdirSync(d));
  const fxPath = join(root, "gh-fx.json");
  writeFileSync(join(fakeBin, "gh"), FAKE_GH); chmodSync(join(fakeBin, "gh"), 0o755);
  writeFileSync(fxPath, JSON.stringify({ repo: "acme/app", originDir, pr: null, reviews: [] }));
  Object.assign(process.env, { PATH: `${fakeBin}${delimiter}${savedEnv.PATH}`, KJ_PLANS_DIR: plansDir, KJ_PRIVACY_CONFIG: join(root, "no-privacy.yml"), KJ_TEST_GH_FIXTURE: fxPath, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  delete process.env.GH_TOKEN; delete process.env.GITHUB_TOKEN; delete process.env.GH_REPO; delete process.env.GH_HOST;
  execFileSync("git", ["init", "--bare", "-q", "-b", "main", originDir], { env: isolatedGitEnv(), stdio: "pipe" });
  execFileSync("git", ["clone", "-q", originDir, repo], { env: isolatedGitEnv(), stdio: "pipe" });
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });
  const put = (rel, text) => { const f = join(repo, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
  git("config", "user.name", "MARKER_AUTHOR"); git("config", "user.email", "marker@example.test");
  put(".gitignore", ".karajan/\n"); put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } })); put(SRC, "export const a = 0;\n");
  git("add", "-A"); git("commit", "-qm", "chore: base"); git("push", "-q", "-u", "origin", "main"); git("checkout", "-qb", BRANCH);
  process.chdir(repo);
  const logger = createNoopLoggerWithContext();
  for (const fn of ["log", "warn", "error"]) vi.spyOn(console, fn).mockImplementation(() => {});
  await savePlan(repo, { planId: "p-5937", version: 2, hus: [{ id: "hu_5937", short_id: CARD, title: "MARKER_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
  const cfg = () => ({ projectDir: repo, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false }, roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" }, solomon: { provider: "gemini", model: "gemini-3-pro" } } });
  const readFx = () => JSON.parse(readFileSync(fxPath, "utf8")), writeFx = (patch) => writeFileSync(fxPath, JSON.stringify({ ...readFx(), ...patch }));
  const commitApproved = async (msg, files, solvedThreads) => {
    for (const [k, v] of Object.entries(files)) put(k, v);
    git("add", ...Object.keys(files));
    await saveVerdict(repo, git("diff", "--cached"), { branch: BRANCH, verdict: "approved", reviewer: "codex", model: "gpt-5.3-codex", sonar: { ran: true, covered: Object.keys(files) }, ...(solvedThreads ? { solvedThreads } : {}) });
    git("commit", "-qm", msg); return git("rev-parse", "HEAD").trim();
  };
  const writeContract = (body = TEST_V1) => {
    put(TEST, body);
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini", files: [{ path: TEST, sha256: sha(body) }], red: "verified", at: "2026-12-20T00:00:00.000Z" }));
  };
  const openPrFixture = (threads) => { git("push", "-q", "-u", "origin", BRANCH); writeFx({ pr: { number: 77, state: "OPEN", url: PR_URL, baseRefName: "main", headRefName: BRANCH, author: { login: "MARKER_AUTHOR" } }, threads }); };
  const cleanup = () => {
    process.chdir(cwd0); process.exitCode = exit0; vi.restoreAllMocks();
    for (const k of ENV_KEYS) if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    removeFolder(root);
  };
  return { repo, logger, git, put, cfg, readFx, writeFx, commitApproved, writeContract, openPrFixture, cleanup };
}
