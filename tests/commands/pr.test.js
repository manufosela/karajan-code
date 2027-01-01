import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgent } from "../../src/agents/index.js";
import { registerMeta } from "../../src/cli/register-meta.js";
import { prCommand } from "../../src/commands/pr.js";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { appendCardEvent, readCardEvents } from "../../src/hu/card-events.js";
import { writeIdentity } from "../../src/identity/store.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { rangeBinding } from "../../src/review/range-commits.js";
import { diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/review/sonar-pregate.js", async (original) => ({
  ...(await original()),
  runSonarPregate: async ({ stagedFiles }) => ({ available: true, projectKey: "MARKER_SONAR", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] }),
}));

const FAKE_GH = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2), fxPath = process.env.KJ_TEST_GH_FIXTURE, fx = JSON.parse(readFileSync(fxPath, "utf8"));
appendFileSync(process.env.KJ_TEST_GH_LOG, JSON.stringify({ args, ghAuth: process.env.GH_TOKEN ?? null, ghRepo: process.env.GH_REPO ?? null, ghHost: process.env.GH_HOST ?? null }) + "\\n");
const flag = (ns) => { for (let i = 0; i < args.length; i += 1) { if (ns.includes(args[i])) return args[i + 1] ?? null; const h = ns.find((n) => args[i].startsWith(n + "=")); if (h) return args[i].slice(h.length + 1); } return null; };
const emit = (d) => { const e = flag(["--jq", "-q"]); const v = e ? e.replace(/^\\./, "").split(".").reduce((a, k) => a?.[k], d) : d; process.stdout.write((typeof v === "string" ? v : JSON.stringify(v)) + "\\n"); };
const die = (m) => { process.stderr.write(m + "\\n"); process.exit(1); };
const save = () => writeFileSync(fxPath, JSON.stringify(fx));
let origin = ""; try { origin = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch {}
if (args[0] === "auth" && args[1] === "token") { const t = fx.tokens?.[flag(["--user"])]; if (!t) die("no login"); process.stdout.write(t + "\\n"); process.exit(0); }
if (!origin || /gitlab|not-served/i.test(origin)) die("none of the git remotes configured for this repository point to a known GitHub host");
const defaultRepo = fx.defaultRepo ?? fx.repo ?? "acme/app", targetRepo = (process.env.GH_REPO ?? "").replace(/^github\\.com\\//, "") || flag(["--repo", "-R"]) || defaultRepo;
const wrongRepo = fx.defaultRepo && targetRepo !== (fx.repo ?? "acme/app");
if (args[0] === "repo" && args[1] === "view") {
  const sep = args.indexOf("--"), t = sep >= 0 ? args[sep + 1] : null;
  emit({ nameWithOwner: t?.startsWith("github.com/") ? t.slice(11) : (t ? (fx.repo ?? "acme/app") : defaultRepo) }); process.exit(0);
}
if (args[0] === "issue" && args[1] === "list") { process.stdout.write(JSON.stringify(fx.issues ?? []) + "\\n"); process.exit(0); }
const activePr = wrongRepo ? (fx.defaultPr ?? null) : fx.pr;
if (args[0] === "pr" && args[1] === "view") {
  if (fx.prError) die(fx.prError);
  let targetPr = activePr;
  if (fx.prsByBranch) {
    let sel = null;
    for (let i = 2; i < args.length; i += 1) { if (["--json", "-q", "--jq", "-R", "--repo"].includes(args[i])) { i += 1; continue; } if (!args[i].startsWith("-")) { sel = args[i]; break; } }
    if (!sel) { try { sel = execFileSync("git", ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().replace(/^origin\\//, ""); } catch { sel = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim(); } }
    targetPr = Object.values(fx.prsByBranch).find((p) => String(p.number) === sel) ?? fx.prsByBranch[sel] ?? null;
  }
  if (!targetPr) die("no pull requests found for branch");
  const pr = { ...targetPr };
  if (fx.originDir && pr.headRefName && pr.baseRefName) try {
    pr.headRefOid = execFileSync("git", ["-C", fx.originDir, "rev-parse", "refs/heads/" + pr.headRefName], { encoding: "utf8" }).trim();
    const log = execFileSync("git", ["-C", fx.originDir, "log", "--reverse", "--format=%H\\t%s", "refs/heads/" + pr.baseRefName + "..refs/heads/" + pr.headRefName], { encoding: "utf8" }).trim();
    pr.commits = log ? log.split("\\n").map((r) => { const [oid, messageHeadline] = r.split("\\t"); return { oid, messageHeadline }; }) : [];
  } catch {}
  const fs = flag(["--json"]);
  if (fx.staleHead && (!fs || fs.split(",").includes("headRefOid")) && fx.staleLeft !== 0 && pr.headRefOid !== fx.staleHead) { pr.headRefOid = fx.staleHead; if (fx.staleLeft > 0) { fx.staleLeft -= 1; save(); } }
  emit(fs ? Object.fromEntries(fs.split(",").filter((f) => f in pr).map((f) => [f, pr[f]])) : pr); process.exit(0);
}
if (args[0] === "pr" && args[1] === "create") {
  const bf = flag(["--body-file"]), body = bf ? readFileSync(bf, "utf8") : flag(["--body"]), head = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim(), base = flag(["--base"]) ?? "main", url = "https://github.com/" + targetRepo + "/pull/77";
  fx.created = { args, base, title: flag(["--title"]), body, draft: args.includes("--draft"), ghAuth: process.env.GH_TOKEN ?? null, repo: targetRepo };
  fx.pr = { number: 77, state: "OPEN", url, baseRefName: base, headRefName: head }; if (fx.prsByBranch) fx.prsByBranch[head] = fx.pr; save(); process.stdout.write(url + "\\n"); process.exit(0);
}
if (wrongRepo) die("not found");
if (args[0] === "pr" && args[1] === "comment") { fx.comments = [...(fx.comments ?? []), { pr: args[2], body: flag(["--body"]), repo: targetRepo }]; save(); }
else if (args[0] === "api" && args.includes("graphql")) {
  const q = args.find((a) => a.startsWith("query=")) ?? "";
  if (q.includes("resolveReviewThread")) {
    const tid = (args.find((a) => /^(?:threadId|id|input\\[threadId\\])=/.test(a)) ?? "").split("=").slice(1).join("=") || q.match(/threadId:\\s*"([^"]+)"/)?.[1];
    fx.resolvedThreads = [...(fx.resolvedThreads ?? []), tid]; for (const t of fx.threads ?? []) if (t.id === tid) t.isResolved = true;
    save(); emit({ data: { resolveReviewThread: { thread: { id: tid, isResolved: true } } } }); process.exit(0);
  }
  if (q.includes("reviewThreads")) {
    const out = args.includes("--jq") ? (fx.threads ?? []).map((t) => JSON.stringify(t)).join("\\n") : JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: fx.threads ?? [] } } } } });
    if (out) process.stdout.write(out + "\\n"); process.exit(0);
  }
  for (const n of fx.graphqlComments ?? []) process.stdout.write(JSON.stringify(n) + "\\n"); process.exit(0);
} else if (args[0] === "api" && args.some((a) => /pulls\\/\\d+\\/comments\\/\\d+\\/replies$/.test(a))) {
  const ep = args.find((a) => /replies$/.test(a)), b = args.find((a) => a.startsWith("body=")), inp = flag(["--input"]);
  const body = b?.startsWith("body=@") ? readFileSync(b.slice(6), "utf8") : inp ? JSON.parse(readFileSync(inp, "utf8")).body : b?.slice(5) ?? "";
  fx.threadReplies = [...(fx.threadReplies ?? []), { commentId: Number(ep.match(/comments\\/(\\d+)\\/replies/)?.[1]), body, inline: Boolean(b && !b.startsWith("body=@")), repo: targetRepo }];
  save(); emit({ id: 900 + fx.threadReplies.length, body }); process.exit(0);
} else if (args[0] === "api" && args.some((a) => /pulls\\/\\d+\\/comments$/.test(a))) { emit((fx.threadReplies ?? []).map((r, i) => ({ id: 900 + i, in_reply_to_id: r.commentId, body: r.body }))); process.exit(0); }
else if (args[0] === "api" && args.some((a) => a.endsWith("/reviews"))) {
  if (args.includes("POST")) { fx.reviews = [...(fx.reviews ?? []), { body: (args.find((a) => a.startsWith("body=")) ?? "").slice(5), author_association: "OWNER", repo: targetRepo }]; save(); }
  else { process.stdout.write(JSON.stringify(fx.reviews ?? []) + "\\n"); process.exit(0); }
}
if (args[0] !== "label") process.stdout.write("{}\\n");
process.exit(0);
`;

let root, originDir, repo, otherDir, plansDir, fxPath, logPath, logs, warns, savedEnv;
const ENV_KEYS = ["PATH", "KJ_PLANS_DIR", "KJ_PRIVACY_CONFIG", "KJ_TEST_GH_FIXTURE", "KJ_TEST_GH_LOG", "GH_TOKEN", "GITHUB_TOKEN", "GH_REPO", "GH_HOST", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];
const HUMAN = { GIT_AUTHOR_NAME: "Human", GIT_AUTHOR_EMAIL: "human@example.test", GIT_COMMITTER_NAME: "Human", GIT_COMMITTER_EMAIL: "human@example.test" };
const gitIn = (dir, args, env = {}) => execFileSync("git", ["-C", dir, ...args], { env: { ...isolatedGitEnv(), ...env }, encoding: "utf8", stdio: "pipe" });
const put = (rel, text, dir = repo) => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const commitIn = (dir, msg, files, env = HUMAN) => {
  for (const [k, v] of Object.entries(files)) put(k, v, dir);
  gitIn(dir, ["add", ...Object.keys(files)]); gitIn(dir, ["commit", "-qm", msg], env);
  return gitIn(dir, ["rev-parse", "HEAD"]).trim();
};
const advanceMain = (msg, files, branch = "main") => {
  gitIn(otherDir, ["pull", "--ff-only", "-q", "origin", branch]);
  const sha = commitIn(otherDir, msg, files);
  gitIn(otherDir, ["push", "-q", "origin", branch]);
  return sha;
};
const initBase = (files) => { gitIn(repo, ["checkout", "-q", "main"]); commitIn(repo, "chore: template", files); gitIn(repo, ["push", "-q", "origin", "main"]); gitIn(repo, ["checkout", "-qB", "feat/HU-42", "main"]); };
const readFx = () => JSON.parse(readFileSync(fxPath, "utf8"));
const writeFx = (patch) => writeFileSync(fxPath, JSON.stringify({ ...readFx(), ...patch }));
const ghLog = () => readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const approveSha = async (sha, covered = [], solvedThreads) => saveVerdict(repo, gitIn(repo, ["diff", `${sha}^`, sha]), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered }, ...(solvedThreads ? { solvedThreads } : {}) });
const commitApproved = async (msg, files, covered = Object.keys(files), solvedThreads) => { const sha = commitIn(repo, msg, files); await approveSha(sha, covered, solvedThreads); return sha; };
const cfg = (extra = {}) => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" } }, ...extra });
const roleFn = (title = "feat: MARKER_PR_TITLE", body = "## What\nMARKER_PR_BODY") => vi.fn(async () => ({ output: JSON.stringify({ title, body }), provider: "claude", model: "MARKER_MODEL" }));
const reviewOk = (covered = []) => vi.fn(async ({ range }) => { await approveSha(range.split("..").at(-1), covered); return { ok: true, exitCode: 0 }; });
const runPr = (flags = {}, deps = {}, config = cfg()) => prCommand({ config, flags: { card: "HU-42", ...flags }, deps });
const pinnedAfterRepoView = (entries) => { const idx = entries.findIndex((c) => c.args[0] === "repo" && c.args[1] === "view"); return { idx, calls: entries.slice(idx + 1) }; };

beforeEach(async () => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-pr-cmd-")));
  [originDir, repo, otherDir, plansDir] = ["origin.git", "repo", "other", "plans"].map((d) => join(root, d));
  const fakeBin = join(root, "bin");
  mkdirSync(originDir); mkdirSync(otherDir); mkdirSync(plansDir); mkdirSync(fakeBin);
  fxPath = join(root, "gh-fx.json"); logPath = join(root, "gh-log.jsonl");
  writeFileSync(join(fakeBin, "gh"), FAKE_GH); chmodSync(join(fakeBin, "gh"), 0o755);
  writeFileSync(fxPath, JSON.stringify({ repo: "acme/app", originDir, pr: null, reviews: [], tokens: { "marker-gh": "MARKER_GH_AUTH_marker" } }));
  writeFileSync(logPath, "");
  delete process.env.GH_TOKEN; delete process.env.GITHUB_TOKEN; delete process.env.GH_REPO; delete process.env.GH_HOST;
  Object.assign(process.env, {
    PATH: `${fakeBin}${delimiter}${savedEnv.PATH}`, KJ_PLANS_DIR: plansDir, KJ_PRIVACY_CONFIG: join(root, "no-privacy.yml"),
    KJ_TEST_GH_FIXTURE: fxPath, KJ_TEST_GH_LOG: logPath, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  });
  gitIn(originDir, ["init", "--bare", "-q", "-b", "main"]);
  gitIn(root, ["clone", "-q", originDir, repo]);
  gitIn(repo, ["config", "user.name", "MARKER_AUTHOR"]); gitIn(repo, ["config", "user.email", "marker@example.test"]);
  const baseLines = Array.from({ length: 12 }, (_, i) => `export const l${i} = ${i};`).join("\n") + "\n";
  commitIn(repo, "chore: init", { ".gitignore": ".karajan/\n.karajan/identity.local.yml\n", "src/shared.js": baseLines });
  gitIn(repo, ["push", "-q", "-u", "origin", "main"]);
  gitIn(otherDir, ["clone", "-q", originDir, "."]);
  gitIn(repo, ["checkout", "-qb", "feat/HU-42"]);
  await savePlan(repo, { planId: "plan-pr", version: 2, hus: [{ id: "hu_42", short_id: "HU-42", title: "MARKER_CARD_TITLE", status: "running", acceptance_criteria: ["Given MARKER_GIVEN, then MARKER_THEN"] }] });
  logs = [];
  warns = [];
  vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
  vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.join(" ")));
  vi.mocked(createAgent).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(root, { recursive: true, force: true });
});

describe("kj pr --card", () => {
  it("reviews only the committed changelog resolution before pushing a base merge", async () => {
    initBase({ "CHANGELOG.md": "MARKER_INITIAL\n" });
    await commitApproved("feat: changelog", { "CHANGELOG.md": "MARKER_FEATURE\n" });
    gitIn(repo, ["push", "-q", "-u", "origin", "feat/HU-42"]);
    advanceMain("base: changelog and code", { "CHANGELOG.md": "MARKER_BASE_ENTRY\n", "src/upstream.js": "export const MARKER_UPSTREAM = 1;\n" });
    gitIn(repo, ["fetch", "-q", "origin"]);
    try { gitIn(repo, ["merge", "--no-commit", "--no-ff", "origin/main"]); } catch {}
    put("CHANGELOG.md", "MARKER_FEATURE\nMARKER_BASE_ENTRY\nMARKER_RESOLUTION\n");
    gitIn(repo, ["add", "CHANGELOG.md"]);
    gitIn(repo, ["commit", "-qm", "merge: resolve changelog"], HUMAN);
    const merge = gitIn(repo, ["rev-parse", "HEAD"]).trim();
    seedRagLedger(repo, ["CHANGELOG.md", "src/upstream.js"]);
    const reviewerTask = vi.fn(async () => ({ ok: true, output: JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_OK", confidence: 0.9 }) }));
    vi.mocked(createAgent).mockReturnValue({ reviewTask: reviewerTask });
    const gateReview = async ({ range }) => {
      const previousCwd = process.cwd(), previousExit = process.exitCode;
      process.chdir(repo);
      try {
        const record = await reviewGateCommand({ config: cfg({ roles: { coder: { provider: "claude" }, reviewer: { provider: "agy" } } }), flags: { range } });
        return { ok: record.verdict === "approved", exitCode: record.verdict === "approved" ? 0 : 1 };
      } finally { process.chdir(previousCwd); process.exitCode = previousExit; }
    };
    const result = await runPr({ json: true }, { runRole: roleFn(), review: gateReview });
    expect(result).toMatchObject({ number: 77, published: true });
    expect(reviewerTask).toHaveBeenCalledTimes(1);
    expect(reviewerTask.mock.calls[0][0].prompt).toContain("MARKER_RESOLUTION");
    expect(reviewerTask.mock.calls[0][0].prompt).not.toContain("MARKER_UPSTREAM");
    expect(gitIn(originDir, ["rev-parse", "refs/heads/feat/HU-42"]).trim()).toBe(merge);
  });
  it("registers kj pr --card <ref> [--base <branch>] [--draft] [--json] in registerMeta and requires --card", async () => {
    const program = new Command();
    registerMeta(program, { pkgVersion: "0.0.0-test" });
    const cmd = program.commands.find((c) => c.name() === "pr");
    expect(cmd).toBeDefined();
    expect(cmd.options.map((o) => o.long)).toEqual(expect.arrayContaining(["--card", "--base", "--draft", "--json"]));
    await expect(prCommand({ config: cfg(), flags: {}, deps: { runRole: roleFn(), review: reviewOk() } })).rejects.toThrow(/--card/i);
  });

  it("refuses before anything else with no origin or a remote gh does not serve, and honours --base", async () => {
    const runRole = roleFn(), review = reviewOk();
    commitIn(repo, "feat: a", { "src/a.js": "export const a = 1;\n" });
    gitIn(repo, ["remote", "set-url", "origin", "https://gitlab.example/acme/app.git"]);
    await expect(runPr({}, { runRole, review })).rejects.toThrow(/origin|remote|gh|github/i);
    gitIn(repo, ["remote", "remove", "origin"]);
    await expect(runPr({}, { runRole, review })).rejects.toThrow(/origin|remote/i);
    expect(runRole).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    expect(readFx().created).toBeUndefined();

    gitIn(repo, ["remote", "add", "origin", originDir]);
    gitIn(repo, ["checkout", "-qb", "trunk", "main"]);
    gitIn(repo, ["push", "-q", "-u", "origin", "trunk"]);
    gitIn(repo, ["checkout", "-qb", "feat/HU-42-trunk"]);
    await commitApproved("feat: on trunk", { "src/t.js": "export const t = 1;\n" });
    const res = await runPr({ base: "trunk", json: true }, { runRole, review });
    expect(res.number).toBe(77);
    expect(readFx().created.base).toBe("trunk");
  });

  it("enforces assertStep (non-committed/pr_open states, unreadable PR), assertBranchReady, and identity", async () => {
    const runRole = roleFn(), review = reviewOk();
    put("src/a.js", "export const a = 1;\n");
    gitIn(repo, ["add", "src/a.js"]);
    await expect(runPr({}, { runRole, review })).rejects.toThrow(/code_written|review/i);
    gitIn(repo, ["commit", "-qm", "feat: committed"]);
    writeFx({ prError: "error connecting to api.github.com" });
    await expect(runPr({}, { runRole, review })).rejects.toThrow(/api\.github\.com|cannot tell/i);
    writeFx({ prError: null, pr: { number: 9, state: "MERGED", url: "https://github.com/acme/app/pull/9", baseRefName: "main", headRefName: "feat/HU-42" } });
    await expect(runPr({}, { runRole, review })).rejects.toThrow(/merged/i);
    writeFx({ pr: null });
    put("src/shared.js", "dirty\n");
    await expect(runPr({}, { runRole, review })).rejects.toThrow(/shared\.js|committed|code_written/i);
    gitIn(repo, ["checkout", "--", "src/shared.js"]);
    gitIn(repo, ["config", "--unset", "user.email"]);
    await expect(runPr({}, { runRole, review })).rejects.toThrow(/identity/i);
    writeIdentity(repo, { gh_user: "missing-gh", git_email: "marker@example.test" });
    await expect(runPr({}, { runRole, review })).rejects.toThrow(/no login|gh auth login/i);
    expect(runRole).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    expect(gitIn(originDir, ["branch", "--list", "feat/HU-42"]).trim()).toBe("");
  });

  it("rebases onto fresh base, re-reviews uncovered commits, writes PR text before push, creates draft PR, publishes verdicts, and prints/emits JSON", async () => {
    initBase({ ".github/PULL_REQUEST_TEMPLATE.md": "## MARKER_GH_TEMPLATE\n" });
    const baseLines = gitIn(repo, ["show", "HEAD:src/shared.js"]).split("\n").slice(0, -1);
    await commitApproved("feat: shared change", { "src/shared.js": [...baseLines.slice(0, -1), "export const moved = 1;"].join("\n") + "\n" });
    await commitApproved("feat: intact", { "src/keep.js": "export const k = 1;\n" });
    advanceMain("main: top line", { "src/shared.js": ["export const top = 0;", ...baseLines].join("\n") + "\n" });
    writeIdentity(repo, { gh_user: "marker-gh", git_email: "marker-declared@example.com" });

    const runRole = roleFn(), review = reviewOk(["src/shared.js"]);
    const res = await runPr({ draft: true, json: true }, { runRole, review });
    const rebasedC1 = gitIn(repo, ["rev-parse", "HEAD~1"]).trim(), head = gitIn(repo, ["rev-parse", "HEAD"]).trim();
    const fx = readFx();
    expect(review).toHaveBeenCalledTimes(1);
    expect(review).toHaveBeenCalledWith(expect.objectContaining({ range: `${rebasedC1}^..${rebasedC1}` }));
    expect(gitIn(repo, ["log", "-1", "--format=%ce"]).trim()).toBe("marker-declared@example.com");
    expect(gitIn(originDir, ["rev-parse", "refs/heads/feat/HU-42"]).trim()).toBe(head);
    expect(runRole).toHaveBeenCalledTimes(1);
    expect(runRole.mock.calls[0][0].prompt).toContain("MARKER_GH_TEMPLATE");
    expect(fx.created).toMatchObject({ base: "main", title: "feat: MARKER_PR_TITLE", draft: true, ghAuth: "MARKER_GH_AUTH_marker" });
    expect(fx.created.args).toEqual(expect.arrayContaining(["--base", "main", "--title", "feat: MARKER_PR_TITLE", "--body-file", "--draft"]));
    expect(fx.created.body.trimEnd().split("\n").at(-1)).toBe("HU-42");
    expect(fx.reviews.at(-1)?.body).toContain(`kj-review head=${head}`);
    expect(res).toEqual({ number: 77, url: "https://github.com/acme/app/pull/77", moved: "rebase", created: true, published: true, writtenBy: { role: "pr-writer", agent: "claude", model: "MARKER_MODEL" } });
    expect(JSON.parse(logs[0])).toEqual(res);

    logs = [];
    gitIn(repo, ["checkout", "-qb", "feat/HU-42-human", "origin/main"]);
    await commitApproved("feat: human out", { "src/h.js": "export const h = 1;\n" });
    writeFx({ pr: null, reviews: [] });
    await runPr({}, { runRole, review });
    const out = logs.join("\n");
    expect(out).toContain("https://github.com/acme/app/pull/77");
    expect(out).toMatch(/none|up to date|unchanged/i);
    expect(out).toMatch(/claude|pr-writer/i);
  });

  it("passes non-merge commits, diff stat, docs template, privacy scan retry, Closes #n vs id ref, and readOnlyRoleRunner fallback", async () => {
    initBase({ "docs/PULL_REQUEST_TEMPLATE.md": "## MARKER_DOCS_TEMPLATE\n" });
    await commitApproved("feat: MARKER_C1\n\nMARKER_C1_BODY", { "src/f1.js": "export const f1 = 1;\n" });
    const up = advanceMain("main: side", { "src/up.js": "export const up = 1;\n" });
    gitIn(repo, ["fetch", "-q", "origin"]);
    gitIn(repo, ["merge", "--no-ff", "-qm", "Merge MARKER_MERGE_SKIP", up], HUMAN);
    await commitApproved("fix: MARKER_C2", { "src/f2.js": "export const f2 = 2;\n" });
    put(".karajan/board.yml", "backend: github\nrepo: acme/app\n");
    writeFx({ issues: [{ number: 42, title: "MARKER_CARD_TITLE", state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:running" }], assignees: [], body: "## Acceptance criteria\n- Given MARKER_GIVEN\n<!-- kj:hu -->" }] });
    const privacy = join(root, "privacy.yml");
    writeFileSync(privacy, 'personal:\n  - "MARKER_PRIVATE_DATUM"\n');
    process.env.KJ_PRIVACY_CONFIG = privacy;

    const primaryPrompts = [];
    const primary = { reviewTask: vi.fn(async ({ prompt }) => { primaryPrompts.push(prompt); return primaryPrompts.length === 1 ? { ok: true, output: JSON.stringify({ title: "feat: MARKER_OK", body: "## What\nMARKER_PRIVATE_DATUM" }) } : { ok: false, error: "429 usage limit" }; }) };
    const backup = { reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ title: "feat: MARKER_OK", body: "## What\nClean" }) })) };
    vi.mocked(createAgent).mockImplementation((p) => (p === "claude" ? primary : backup));
    const config = cfg({ roles: { coder: { provider: "claude" }, "pr-writer": { fallback: { provider: "codex", model: "MARKER_BACKUP_MODEL" } } } });

    const res = await runPr({ json: true }, { review: reviewOk(["src/f1.js", "src/f2.js"]) }, config);
    expect(primary.reviewTask).toHaveBeenCalledTimes(2);
    expect(backup.reviewTask).toHaveBeenCalledTimes(1);
    expect(primaryPrompts[0]).toContain("MARKER_C1");
    expect(primaryPrompts[0]).toContain("MARKER_C1_BODY");
    expect(primaryPrompts[0]).toContain("MARKER_C2");
    expect(primaryPrompts[0]).not.toContain("MARKER_MERGE_SKIP");
    expect(primaryPrompts[0]).toContain("src/f1.js");
    expect(primaryPrompts[0]).toContain("MARKER_DOCS_TEMPLATE");
    expect(primaryPrompts[1]).toMatch(/denylist/i);
    expect(primaryPrompts[1]).not.toContain("MARKER_PRIVATE_DATUM");
    expect(readFx().created.body).toContain("Closes #42");
    expect(res.writtenBy).toEqual({ role: "pr-writer", agent: "codex", model: "MARKER_BACKUP_MODEL" });

    put(".karajan/board.yml", "backend: github\nrepo: other/board\n");
    writeFx({ pr: null, reviews: [] });
    gitIn(repo, ["checkout", "-qb", "feat/HU-42-other"]);
    await runPr({}, { runRole: roleFn("feat: MARKER_OTHER_BOARD", "## What\nOther"), review: reviewOk(["src/f1.js", "src/f2.js"]) });
    expect(readFx().created.body.trimEnd().split("\n").at(-1)).toBe("HU-42");
    expect(readFx().created.body).not.toContain("Closes #42");
  });

  it("updates an open PR (pr_open) by merging fresh base and publishing new review without touching title or body", async () => {
    await commitApproved("feat: initial", { "src/a.js": "export const a = 1;\n" });
    gitIn(repo, ["push", "-q", "-u", "origin", "feat/HU-42"]);
    writeFx({ pr: { number: 77, state: "OPEN", url: "https://github.com/acme/app/pull/77", baseRefName: "main", headRefName: "feat/HU-42" } });
    advanceMain("main: ahead", { "src/up.js": "export const u = 1;\n" });
    await commitApproved("feat: followup", { "src/b.js": "export const b = 2;\n" });
    const runRole = roleFn();
    const res = await runPr({ json: true }, { runRole, review: reviewOk() });
    const head = gitIn(repo, ["rev-parse", "HEAD"]).trim();
    expect(runRole).not.toHaveBeenCalled();
    expect(ghLog().some((c) => c.args[0] === "pr" && (c.args[1] === "create" || c.args[1] === "edit"))).toBe(false);
    expect(gitIn(originDir, ["rev-parse", "refs/heads/feat/HU-42"]).trim()).toBe(head);
    expect(res).toEqual({ number: 77, url: "https://github.com/acme/app/pull/77", moved: "merge", created: false, published: true, writtenBy: null, threads: { answered: 0, resolved: 0, open: [] } });
    expect(readFx().reviews.at(-1)?.body).toContain(`kj-review head=${head}`);
  });

  it("settles handed-over PR review threads after push on an open PR and includes threads in text and --json output", async () => {
    const startHead = await commitApproved("feat: initial", { "src/a.js": "export const a = 1;\n", "src/b.js": "export const b = 1;\n", "src/c.js": "export const c = 1;\n" });
    gitIn(repo, ["push", "-q", "-u", "origin", "feat/HU-42"]);
    appendCardEvent(repo, "HU-42", { threads: [{ id: "PRRT_1", side: "coder" }, { id: "PRRT_2", side: "coder" }, { id: "PRRT_3", side: "coder" }], head: startHead });
    const fixSha = await commitApproved("fix: MARKER_THREAD_FIXED", { "src/a.js": "export const a = 2;\n" }, ["src/a.js"], ["PRRT_1"]);
    const th = (n, path) => ({ id: `PRRT_${n}`, commentId: 10 + n, isResolved: false, isOutdated: false, path, line: 1, author: "codex", body: `Fix ${n}`, url: `https://github.com/acme/app/pull/77#discussion_r1${n}` });
    writeFx({ pr: { number: 77, state: "OPEN", url: "https://github.com/acme/app/pull/77", baseRefName: "main", headRefName: "feat/HU-42", author: { login: "MARKER_AUTHOR" } }, threads: [th(1, "src/a.js"), th(2, "src/b.js"), th(3, "src/c.js")] });
    const jsonRes = await runPr({ json: true }, { runRole: roleFn(), review: reviewOk() });
    const fx = readFx();
    expect(fx.threadReplies).toHaveLength(1);
    expect(fx.threadReplies[0]).toMatchObject({ commentId: 11, inline: false, repo: "acme/app", body: expect.stringContaining(`Fixed in ${fixSha.slice(0, 7)}: fix: MARKER_THREAD_FIXED.`) });
    expect(fx.resolvedThreads).toEqual(["PRRT_1"]);
    expect(jsonRes.threads).toEqual({ answered: 1, resolved: 1, open: [{ id: "PRRT_2", url: "https://github.com/acme/app/pull/77#discussion_r12", side: "coder", why: expect.any(String) }, { id: "PRRT_3", url: "https://github.com/acme/app/pull/77#discussion_r13", side: "coder", why: expect.any(String) }] });
    await commitApproved("fix: MARKER_THREAD_THREE", { "src/c.js": "export const c = 2;\n" }, ["src/c.js"], ["PRRT_3"]);
    logs = []; await runPr({}, { runRole: roleFn(), review: reviewOk() });
    const out = logs.join("\n");
    expect(out).toMatch(/answered|resolved/i); expect(out).toMatch(/open/i); expect(out).toMatch(/PRRT_2|discussion_r12/); expect(out).toContain("coder");
  });

  it("stops before push on review rejection, role failure, or push failure, never forcing or merging", async () => {
    const baseLines = gitIn(repo, ["show", "HEAD:src/shared.js"]).split("\n").slice(0, -1);
    await commitApproved("feat: shared", { "src/shared.js": [...baseLines.slice(0, -1), "export const s = 1;"].join("\n") + "\n" });
    advanceMain("main: context", { "src/shared.js": ["export const top = 0;", ...baseLines].join("\n") + "\n" });
    const runRole = roleFn();
    const rejErr = await runPr({}, { runRole, review: vi.fn(async () => ({ ok: false, exitCode: 1 })) }).catch((e) => e);
    const rebasedSha = gitIn(repo, ["rev-parse", "HEAD"]).trim();
    expect(rejErr).toBeInstanceOf(Error);
    expect(rejErr.message).toContain(rebasedSha.slice(0, 7));
    expect(rejErr.message).toContain("kj code --card HU-42 --retry");
    expect(rejErr.message).toMatch(/never.*amend|commit.*on top|top.*never.*amend/i);
    expect(gitIn(originDir, ["branch", "--list", "feat/HU-42"]).trim()).toBe("");
    expect(runRole).not.toHaveBeenCalled();

    const okReview = reviewOk(["src/shared.js"]);
    const crashRole = vi.fn(async () => { throw new Error("MARKER_ROLE_CRASH"); });
    await expect(runPr({}, { runRole: crashRole, review: okReview })).rejects.toThrow(/MARKER_ROLE_CRASH/);
    expect(gitIn(originDir, ["branch", "--list", "feat/HU-42"]).trim()).toBe("");
    expect(readFx().created).toBeUndefined();

    gitIn(otherDir, ["checkout", "-qb", "feat/HU-42", "origin/main"]);
    const remoteTip = commitIn(otherDir, "feat: remote ahead", { "src/r.js": "export const r = 1;\n" });
    gitIn(otherDir, ["push", "-q", "origin", "feat/HU-42"]);
    await expect(runPr({}, { runRole: roleFn(), review: okReview })).rejects.toThrow(/push/i);
    expect(gitIn(originDir, ["rev-parse", "refs/heads/feat/HU-42"]).trim()).toBe(remoteTip);
    expect(readFx().created).toBeUndefined();
    expect(ghLog().some((c) => c.args[0] === "pr" && c.args[1] === "merge")).toBe(false);
  });

  it("pins every gh call after repo view to origin (not gh's default upstream repo) and judges Closes #n against origin", async () => {
    await commitApproved("feat: MARKER_FORK_C1", { "src/fork1.js": "export const fork1 = 1;\n" });
    put(".karajan/board.yml", "backend: github\nrepo: acme/app\n");
    const oldCodexComment = {
      author: { __typename: "Bot", login: "chatgpt-codex-connector" }, editor: null,
      body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: "0".repeat(40), has_unresolved_findings: false, status: "completed" } })} -->\n`,
    };
    writeFx({
      defaultRepo: "upstream/app", repo: "acme/app", graphqlComments: [oldCodexComment],
      issues: [{ number: 42, title: "MARKER_CARD_TITLE", state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:running" }], assignees: [], body: "## Acceptance criteria\n- Given MARKER_GIVEN\n<!-- kj:hu -->" }],
    });

    const createRes = await runPr({ json: true }, { runRole: roleFn("feat: MARKER_FORK", "## What\nFork"), review: reviewOk(["src/fork1.js"]) });
    const fxCreate = readFx();
    expect(createRes).toMatchObject({ number: 77, url: "https://github.com/acme/app/pull/77", created: true, published: true });
    expect(fxCreate.created.repo).toBe("acme/app");
    expect(fxCreate.created.body).toContain("Closes #42");
    expect(fxCreate.reviews.at(-1).repo).toBe("acme/app");
    expect(fxCreate.comments.at(-1).repo).toBe("acme/app");

    const cPinned = pinnedAfterRepoView(ghLog());
    expect(cPinned.idx).toBeGreaterThanOrEqual(0);
    expect(cPinned.calls.length).toBeGreaterThanOrEqual(7);
    expect(cPinned.calls.every((c) => c.ghRepo === "github.com/acme/app" && c.ghHost === "github.com")).toBe(true);
    expect(cPinned.calls.map((c) => c.args.slice(0, 2).join(" "))).toEqual(expect.arrayContaining(["pr view", "pr create", "label create", "api -X", "api repos/{owner}/{repo}/pulls/77/reviews", "api graphql", "pr comment"]));
    expect(cPinned.calls.some((c) => c.args[0] === "pr" && c.args[1] === "view" && c.args[2] === "77")).toBe(true);

    writeFileSync(logPath, "");
    await commitApproved("feat: MARKER_FORK_C2", { "src/fork2.js": "export const fork2 = 2;\n" });
    const openRes = await runPr({ json: true }, { runRole: roleFn(), review: reviewOk(["src/fork2.js"]) });
    expect(openRes).toMatchObject({ number: 77, url: "https://github.com/acme/app/pull/77", created: false, published: true });

    const oPinned = pinnedAfterRepoView(ghLog());
    expect(oPinned.idx).toBeGreaterThanOrEqual(0);
    expect(oPinned.calls.every((c) => c.ghRepo === "github.com/acme/app" && c.ghHost === "github.com")).toBe(true);
    expect(oPinned.calls.map((c) => (c.args[0] === "api" && c.args.includes("graphql") ? "api graphql" : c.args.slice(0, c.args[0] === "pr" && c.args[1] === "view" ? 3 : 2).join(" ")))).toEqual(expect.arrayContaining(["pr view --json", "pr view 77", "label create", "api graphql", "pr comment"]));

    put(".karajan/board.yml", "backend: github\nrepo: upstream/app\n");
    writeFx({ pr: null, reviews: [], comments: [] });
    gitIn(repo, ["checkout", "-qb", "feat/HU-42-upstream-board"]);
    await runPr({}, { runRole: roleFn("feat: MARKER_UPSTREAM_BOARD", "## What\nUpstream board"), review: reviewOk() });
    expect(readFx().created.body.trimEnd().split("\n").at(-1)).toBe("HU-42");
    expect(readFx().created.body).not.toContain("Closes #42");
  });

  it("refuses non-github hosts before any gh call and passes ssh aliases as github.com/<owner>/<name> to gh repo view", async () => {
    commitIn(repo, "feat: host check", { "src/host.js": "export const h = 1;\n" });

    gitIn(repo, ["remote", "set-url", "origin", "https://ghe.example/acme/app.git"]);
    await expect(runPr({}, { runRole: roleFn(), review: reviewOk() })).rejects.toThrow(/github\.com|remote|origin/i);
    expect(ghLog()).toEqual([]);

    gitIn(repo, ["remote", "set-url", "origin", "git@ghe.example:acme/app.git"]);
    await expect(runPr({}, { runRole: roleFn(), review: reviewOk() })).rejects.toThrow(/github\.com|remote|origin/i);
    expect(ghLog()).toEqual([]);

    gitIn(repo, ["remote", "set-url", "origin", "git@github.com-work:acme/app.git"]);
    await expect(runPr({}, { runRole: roleFn(), review: reviewOk() })).rejects.toThrow();
    const aliasLog = ghLog();
    expect(aliasLog.some((c) => c.args[0] === "repo" && c.args[1] === "view" && c.args.at(-1) === "github.com/acme/app")).toBe(true);
    expect(aliasLog.some((c) => c.args[0] === "pr" && c.args[1] === "view" && c.ghRepo === "github.com/acme/app" && c.ghHost === "github.com")).toBe(true);
  });

  it("waits for gh headRefOid to match the pushed commit before publishing or settling, and fails boundedly if it never does", async () => {
    const baseSha = gitIn(repo, ["rev-parse", "main"]).trim(), w1 = await commitApproved("feat: w1", { "src/w1.js": "export const w1 = 1;\n" });
    const views = () => ghLog().filter((c) => c.args[0] === "pr" && c.args[1] === "view").length;
    writeFx({ staleHead: baseSha, staleLeft: 2 });
    const wait1 = vi.fn(async () => {});
    expect(await runPr({ json: true }, { runRole: roleFn(), review: reviewOk(), wait: wait1 })).toMatchObject({ created: true, published: true });
    expect(readFx().reviews.at(-1)?.body).toContain(`kj-review head=${w1}`);
    expect(wait1).toHaveBeenCalledTimes(2); expect(wait1.mock.calls[0][0]).toBeGreaterThan(0);

    appendCardEvent(repo, "HU-42", { threads: [{ id: "PRRT_1", side: "coder" }], head: w1 });
    const w2 = await commitApproved("fix: w2", { "src/w2.js": "export const w2 = 1;\n" }, ["src/w2.js"], ["PRRT_1"]);
    const th = { id: "PRRT_1", commentId: 21, isResolved: false, isOutdated: false, path: "src/w2.js", line: 1, author: "codex", body: "Fix", url: "https://github.com/acme/app/pull/77#discussion_r21" };
    writeFx({ pr: { number: 77, state: "OPEN", url: "https://github.com/acme/app/pull/77", baseRefName: "main", headRefName: "feat/HU-42", author: { login: "MARKER_AUTHOR" } }, reviews: [], threads: [th], staleHead: w1, staleLeft: 2 });
    const wait2 = vi.fn(async () => {});
    expect(await runPr({ json: true }, { runRole: roleFn(), review: reviewOk(), wait: wait2 })).toMatchObject({ created: false, published: true, threads: { answered: 1, resolved: 1, open: [] } });
    expect(readFx().reviews.at(-1)?.body).toContain(`kj-review head=${w2}`); expect(readFx().resolvedThreads).toEqual(["PRRT_1"]);
    expect(wait2).toHaveBeenCalledTimes(2);

    appendCardEvent(repo, "HU-42", { threads: [{ id: "PRRT_1", side: "coder" }], head: w2 });
    const w3 = await commitApproved("fix: w3", { "src/w3.js": "export const w3 = 1;\n" }, ["src/w3.js"], ["PRRT_1"]);
    writeFx({ reviews: [], resolvedThreads: [], threads: [th], staleHead: w2, staleLeft: -1 }); writeFileSync(logPath, "");
    const wait3 = vi.fn(async () => {});
    const errOpen = await runPr({}, { runRole: roleFn(), review: reviewOk(), wait: wait3 }).catch((e) => e);
    expect(errOpen).toBeInstanceOf(Error); expect(errOpen.message).toContain(w2.slice(0, 7)); expect(errOpen.message).toContain(w3.slice(0, 7));
    expect(errOpen.message).toMatch(/again|next run|re-?run/i); expect(errOpen.message).toMatch(/from there|continu|resum|go(?:es)? on|pick/i);
    expect(readFx().reviews).toEqual([]); expect(readFx().resolvedThreads).toEqual([]);
    expect(wait3).toHaveBeenCalled(); expect(views()).toBeLessThanOrEqual(50);

    gitIn(repo, ["checkout", "-qb", "feat/HU-42-never", "main"]);
    const w4 = await commitApproved("feat: w4", { "src/w4.js": "export const w4 = 1;\n" });
    writeFx({ pr: null, reviews: [], staleHead: baseSha, staleLeft: -1 }); writeFileSync(logPath, "");
    const wait4 = vi.fn(async () => {});
    const errNew = await runPr({}, { runRole: roleFn(), review: reviewOk(), wait: wait4 }).catch((e) => e);
    expect(errNew).toBeInstanceOf(Error); expect(errNew.message).toContain(baseSha.slice(0, 7)); expect(errNew.message).toContain(w4.slice(0, 7));
    expect(errNew.message).toMatch(/again|next run|re-?run/i); expect(errNew.message).toMatch(/from there|continu|resum|go(?:es)? on|pick/i);
    expect(readFx().reviews).toEqual([]); expect(wait4).toHaveBeenCalled(); expect(views()).toBeLessThanOrEqual(50);
  });

  it("reports open unhanded review threads without --cycle in text and --json without handing anything over, and omits that part with none", async () => {
    await commitApproved("feat: unhanded", { "src/u.js": "export const u = 1;\n" });
    gitIn(repo, ["push", "-q", "-u", "origin", "feat/HU-42"]);
    const th = (n) => ({ id: `PRRT_${n}`, commentId: 30 + n, isResolved: false, isOutdated: false, path: "src/u.js", line: n, author: "codex", body: `U${n}`, url: `https://github.com/acme/app/pull/77#discussion_r3${n}` });
    writeFx({ pr: { number: 77, state: "OPEN", url: "https://github.com/acme/app/pull/77", baseRefName: "main", headRefName: "feat/HU-42", author: { login: "MARKER_AUTHOR" } }, threads: [th(1), th(2)] });
    await runPr({}, { runRole: roleFn(), review: reviewOk() });
    expect(logs.join("\n")).toContain("review threads: 0 answered, 0 resolved, 0 open, 2 not handed over yet: kj pr --card HU-42 --cycle hands them over");
    expect((await runPr({ json: true }, { runRole: roleFn(), review: reviewOk() })).threads).toEqual({ answered: 0, resolved: 0, open: [], notHandedOver: 2 });
    expect(readCardEvents(repo, "HU-42")).toEqual([]); expect(readFx().threadReplies ?? []).toEqual([]);
    logs = []; writeFx({ threads: [] });
    expect((await runPr({ json: true }, { runRole: roleFn(), review: reviewOk() })).threads).toEqual({ answered: 0, resolved: 0, open: [] });
    logs = []; await runPr({}, { runRole: roleFn(), review: reviewOk() });
    expect(logs.join("\n")).toContain("review threads: 0 answered, 0 resolved, 0 open");
    expect(logs.join("\n")).not.toMatch(/not handed over|--cycle/);
  });

  it("reviews rejected commit with fixes up to tip, and unrejected or tip alone", async () => {
    const [u0, rej, tip] = [commitIn(repo, "feat: u0", { "src/u0.js": "export const u=1;\n" }), commitIn(repo, "feat: rej", { "src/a.js": "export const a=1;\n" }), commitIn(repo, "fix: top", { "src/a.js": "export const a=2;\n" })];
    for (const s of [rej, tip]) await saveVerdict(repo, gitIn(repo, ["diff", `${s}^..${s}`]), { verdict: "rejected", reviewer: "codex", issues: [] });
    const runRole = roleFn();
    const rejRev = vi.fn(async ({ range }) => (range === `${u0}^..${u0}` ? (await approveSha(u0, ["src/u0.js"]), { ok: true, exitCode: 0 }) : { ok: false, exitCode: 1 }));
    const err = await runPr({}, { runRole, review: rejRev }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(rejRev.mock.calls.map((c) => c[0].range)).toEqual([`${u0}^..${u0}`, `${rej}^..${tip}`]);
    expect(err.message).toContain(rej.slice(0, 7));
    expect(err.message).toContain(`with the commits on top of it up to ${tip.slice(0, 7)}`);
    expect(err.message).toContain(`kj code --card HU-42 --retry --range ${rej}^..${tip}`);
    expect(gitIn(originDir, ["branch", "--list", "feat/HU-42"]).trim()).toBe("");
    expect(runRole).not.toHaveBeenCalled();
    const okRev = vi.fn(async ({ range }) => {
      const bound = await rangeBinding((a) => gitIn(repo, a), range);
      await saveVerdict(repo, gitIn(repo, ["diff", range]), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered: ["src/a.js"] }, ...(bound && { range: bound }) });
      return { ok: true, exitCode: 0 };
    });
    expect(await runPr({ json: true }, { runRole, review: okRev })).toMatchObject({ number: 77, created: true, published: true });
    expect(okRev.mock.calls.map((c) => c[0].range)).toEqual([`${rej}^..${tip}`, `${tip}^..${tip}`]);
    expect(gitIn(originDir, ["rev-parse", "refs/heads/feat/HU-42"]).trim()).toBe(tip);
  });

  it("pushes and warns the person when a commit already on origin holds a value the privacy scan flags", async () => {
    const privacy = join(root, "privacy.yml");
    const markerVal = "MARKER_PUBLISHED_DATUM";
    writeFileSync(privacy, `personal:\n  - "${markerVal}"\n`);
    process.env.KJ_PRIVACY_CONFIG = privacy;
    const published = await commitApproved("feat: published leak", { "src/published.js": `export const x = 1;\nexport const p = "${markerVal}";\n` });
    gitIn(repo, ["push", "-q", "-u", "origin", "feat/HU-42"]);
    writeFx({ pr: { number: 77, state: "OPEN", url: "https://github.com/acme/app/pull/77", baseRefName: "main", headRefName: "feat/HU-42" } });
    const cleanHead = await commitApproved("feat: clean followup", { "src/clean.js": "export const clean = 1;\n" });

    await expect(runPr({}, { runRole: roleFn(), review: reviewOk() })).resolves.toMatchObject({ number: 77, url: "https://github.com/acme/app/pull/77", published: true });
    expect(gitIn(originDir, ["rev-parse", "refs/heads/feat/HU-42"]).trim()).toBe(cleanHead);
    const warnText = warns.join("\n");
    expect(warnText).toContain(published.slice(0, 7));
    expect(warnText).toMatch(/(?:src\/published\.js.{0,20}\b2\b|\bline\s*2\b.{0,20}src\/published\.js)/i);
    expect(warnText).toMatch(/denylist/i);
    expect(warnText).not.toContain(markerVal);
  });

  it("openPr reads the PR of the current branch when pushed without changing upstream or branched from a merged PR", async () => {
    await commitApproved("feat: p2", { "src/p2.js": "export const p2 = 1;\n" });
    gitIn(repo, ["push", "-q", "-u", "origin", "feat/HU-42"]);
    gitIn(repo, ["checkout", "-qb", "feat/HU-42-p2", "origin/main"]);
    await commitApproved("feat: p2 branch", { "src/p2b.js": "export const p2b = 1;\n" });
    gitIn(repo, ["push", "-q", "origin", "feat/HU-42-p2"]);
    writeFx({ prsByBranch: { "feat/HU-42-p2": { number: 78, state: "OPEN", url: "https://github.com/acme/app/pull/78", baseRefName: "main", headRefName: "feat/HU-42-p2" } } });
    const resMainTrack = await runPr({ json: true }, { runRole: roleFn(), review: reviewOk() });
    expect(resMainTrack).toMatchObject({ number: 78, created: false });

    gitIn(repo, ["checkout", "-qb", "feat/HU-42-p3", "origin/feat/HU-42"]);
    await commitApproved("feat: p3", { "src/p3.js": "export const p3 = 1;\n" });
    gitIn(repo, ["push", "-q", "origin", "feat/HU-42-p3"]);
    writeFx({ prsByBranch: { "feat/HU-42": { number: 10, state: "MERGED", url: "https://github.com/acme/app/pull/10", baseRefName: "main", headRefName: "feat/HU-42" }, "feat/HU-42-p3": { number: 79, state: "OPEN", url: "https://github.com/acme/app/pull/79", baseRefName: "main", headRefName: "feat/HU-42-p3" } } });
    const resMergedTrack = await runPr({ json: true }, { runRole: roleFn(), review: reviewOk() }).catch((e) => e);
    expect(resMergedTrack).toMatchObject({ number: 79, created: false });
  });

  it("reviews an empty-net-diff range A^..B on A's own diff, pushes, and publishes A together with the commits up to B", async () => {
    const a = commitIn(repo, "feat: MARKER_A", { "docs/note.md": "MARKER_ADDED_IN_A\n" });
    await saveVerdict(repo, gitIn(repo, ["diff", `${a}^..${a}`]), { verdict: "rejected", reviewer: "codex", issues: [] });
    gitIn(repo, ["rm", "-q", "docs/note.md"]);
    gitIn(repo, ["commit", "-qm", "fix: undo A"], HUMAN);
    const b = gitIn(repo, ["rev-parse", "HEAD"]).trim();
    await approveSha(b);
    expect(gitIn(repo, ["diff", `${a}^..${b}`])).toBe("");

    const reviewerTask = vi.fn(async () => ({
      ok: true,
      output: JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_OK", confidence: 0.9 }),
    }));
    vi.mocked(createAgent).mockReturnValue({ reviewTask: reviewerTask });

    const gateReview = async ({ range }) => {
      const prevCwd = process.cwd();
      const prevExit = process.exitCode;
      process.chdir(repo);
      try {
        const record = await reviewGateCommand({
          config: cfg({ roles: { coder: { provider: "claude" }, reviewer: { provider: "agy" } }, review_gate: { sonar: false } }),
          flags: { range },
        });
        return { ok: record.verdict === "approved", exitCode: record.verdict === "approved" ? 0 : 1 };
      } finally {
        process.chdir(prevCwd);
        process.exitCode = prevExit;
      }
    };

    let res, err;
    try { res = await runPr({ json: true }, { runRole: roleFn(), review: gateReview }); } catch (e) { err = e; }
    expect(err).toBeUndefined();
    expect(res).toMatchObject({ number: 77, created: true, published: true });
    expect(reviewerTask).toHaveBeenCalledTimes(1);
    expect(reviewerTask.mock.calls[0][0].prompt).toContain("MARKER_ADDED_IN_A");
    expect(await loadVerdict(repo, diffHash(""))).toMatchObject({
      verdict: "approved",
      range: { from: gitIn(repo, ["rev-parse", `${a}^`]).trim(), to: b },
    });
    expect(gitIn(originDir, ["rev-parse", "refs/heads/feat/HU-42"]).trim()).toBe(b);
    const body = readFx().reviews.at(-1)?.body;
    expect(body).toContain(`- \`${a.slice(0, 7)}\` feat: MARKER_A: approved by agy together with the commits up to \`${b.slice(0, 7)}\` (diff ${diffHash("").slice(0, 12)})`);
  });

  it("refuses loudly when kj pr tries to review an empty-net-diff range whose start commit also has an empty own diff", async () => {
    gitIn(repo, ["commit", "--allow-empty", "-qm", "feat: empty A"], HUMAN);
    gitIn(repo, ["commit", "--allow-empty", "-qm", "fix: empty B"], HUMAN);
    await saveVerdict(repo, "", { verdict: "rejected", reviewer: "codex", issues: [] });

    const reviewerTask = vi.fn();
    vi.mocked(createAgent).mockReturnValue({ reviewTask: reviewerTask });

    const gateReview = async ({ range }) => {
      const prevCwd = process.cwd();
      const prevExit = process.exitCode;
      process.chdir(repo);
      try {
        const record = await reviewGateCommand({
          config: cfg({ roles: { coder: { provider: "claude" }, reviewer: { provider: "agy" } }, review_gate: { sonar: false } }),
          flags: { range },
        });
        return { ok: record.verdict === "approved", exitCode: record.verdict === "approved" ? 0 : 1 };
      } finally {
        process.chdir(prevCwd);
        process.exitCode = prevExit;
      }
    };

    await expect(runPr({}, { runRole: roleFn(), review: gateReview })).rejects.toThrow(/nothing to review/i);
    expect(reviewerTask).not.toHaveBeenCalled();
    expect(gitIn(originDir, ["branch", "--list", "feat/HU-42"]).trim()).toBe("");
    expect(readFx().reviews).toEqual([]);
  });
});
