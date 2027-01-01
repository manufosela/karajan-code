// HU-5937, delivery 4 of 5 (ADR 0090): one review-thread reader, side routing, hand-over settling, Solomon thread disputes, security and privacy guards.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { settleThreads, threadSide } from "../../src/review/pr-threads.js";
import { prFindings } from "../../src/review/retry-brief.js";
import { openThreads, unresolvedThreadProblems } from "../../src/review/review-threads.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { runCommand } from "../../src/utils/process.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const CARD = "HU-5937", ENV_KEYS = ["KJ_PRIVACY_CONFIG", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];
const HUMAN = { GIT_AUTHOR_NAME: "Human", GIT_AUTHOR_EMAIL: "human@example.test", GIT_COMMITTER_NAME: "Human", GIT_COMMITTER_EMAIL: "human@example.test" };
const mkThread = (over = {}) => ({ id: "PRRT_1", commentId: 101, isResolved: false, isOutdated: false, path: "src/a.js", line: 10, originalLine: 10, author: "codex", body: "Fix null check", url: "https://github.com/acme/app/pull/7#discussion_r101", ...over });
const mkFx = (threads, extra = {}) => ({ threads, replies: [], resolved: [], ...extra });
let root, originDir, repo, savedEnv;
const git = (dir, args, env = {}) => execFileSync("git", ["-C", dir, ...args], { env: { ...isolatedGitEnv(), ...env }, encoding: "utf8", stdio: "pipe" });
const put = (rel, val) => { const f = join(repo, rel); mkdirSync(dirname(f), { recursive: true }); for (const x of Array.isArray(val) ? val : [val]) typeof x === "number" ? chmodSync(f, x) : writeFileSync(f, x); };
const commit = (msg, files) => {
  const keys = Object.keys(files);
  for (const [k, v] of Object.entries(files)) v === null ? rmSync(join(repo, k), { force: true }) : put(k, v);
  if (keys.length) git(repo, ["add", "-A", ...keys]);
  git(repo, ["commit", ...(keys.length ? [] : ["--allow-empty"]), "-qm", msg], HUMAN);
  return git(repo, ["rev-parse", "HEAD"]).trim();
};
const approve = async (sha, covered = [], solvedThreads) => saveVerdict(repo, git(repo, ["diff", `${sha}^`, sha]), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered }, ...(solvedThreads ? { solvedThreads } : {}) });
const handover = (threads, head) => appendCardEvent(repo, CARD, { threads, head });
const writeContract = (files) => { const f = join(repo, ".karajan", "harness", "test-contract", `${CARD}.json`); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify({ card: CARD, files: files.map((p) => ({ path: p, sha256: "0".repeat(64) })) })); };
const settle = (fx, { askSolomon = null, calls = [] } = {}) => settleThreads({ projectDir: repo, cardId: CARD, pr: 7, author: "alice", run: makeRun(fx, calls), askSolomon });
function makeRun(fx, calls = []) {
  return async (cmd, args, opts = {}) => {
    if (cmd === "git") return runCommand(cmd, args, opts);
    calls.push(args); if (cmd !== "gh") throw new Error(`unexpected ${cmd}`);
    const out = (d) => ({ exitCode: 0, stdout: typeof d === "string" ? d : JSON.stringify(d), stderr: "" });
    if (args[0] === "pr" && args[1] === "view") {
      const res = out({ number: 7, author: { login: "alice" }, headRefName: "feat/HU-5937", baseRefName: "main", headRefOid: git(originDir, ["rev-parse", "refs/heads/feat/HU-5937"]).trim() });
      fx.onPrView?.();
      return res;
    }
    if (args[0] === "api" && args.includes("graphql")) {
      const q = args.find((a) => a.startsWith("query=")) ?? "";
      if (q.includes("resolveReviewThread")) {
        if (fx.failResolve) return { exitCode: 1, stdout: "", stderr: fx.failResolve };
        const tid = (args.find((a) => /^(?:threadId|id|input\[threadId\])=/.test(a)) ?? "").split("=").slice(1).join("=") || q.match(/threadId:\s*"([^"]+)"/)?.[1];
        fx.resolved.push(tid); for (const t of fx.threads) if (t.id === tid) t.isResolved = true;
        return out({ data: { resolveReviewThread: { thread: { id: tid, isResolved: true } } } });
      }
      if (q.includes("reviewThreads")) return out(args.includes("--jq") ? fx.threads.map((t) => JSON.stringify(t)).join("\n") : { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: fx.threads } } } } });
      return out("");
    }
    const ep = args.find((a) => /pulls\/\d+\/comments/.test(a)) ?? "";
    if (!ep.endsWith("/replies")) return out(/\/pulls\/\d+\/comments$/.test(ep) ? fx.replies.map((r, i) => ({ id: 900 + i, in_reply_to_id: r.commentId, body: r.body })) : {});
    if (fx.failReply) return typeof fx.failReply === "string" ? { exitCode: 1, stdout: "", stderr: fx.failReply } : fx.failReply;
    const b = args.find((a) => a.startsWith("body=")), i = args.indexOf("--input"), inp = i >= 0 ? args[i + 1] : null;
    const body = b?.startsWith("body=@") ? readFileSync(b.slice(6), "utf8") : inp ? JSON.parse(readFileSync(inp, "utf8")).body : b?.slice(5) ?? "";
    const commentId = Number(ep.match(/comments\/(\d+)\/replies/)?.[1]), owner = fx.threads.find((t) => t.commentId === commentId);
    fx.replies.push({ commentId, body, fromFile: Boolean(b?.startsWith("body=@") || inp), inline: Boolean(b && !b.startsWith("body=@")) });
    if (owner) owner.comments = [...(owner.comments ?? [{ body: owner.body }]), { body }];
    fx.onReply?.();
    return out({ id: 900 + fx.replies.length, body });
  };
}
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-pr-threads-"))); [originDir, repo] = [join(root, "origin.git"), join(root, "repo")]; mkdirSync(originDir);
  Object.assign(process.env, { KJ_PRIVACY_CONFIG: join(root, "no-privacy.yml"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  git(originDir, ["init", "--bare", "-q", "-b", "main"]); git(root, ["clone", "-q", originDir, repo]); git(repo, ["config", "user.name", "Alice"]); git(repo, ["config", "user.email", "alice@example.test"]);
  commit("chore: init", { ".gitignore": ".karajan/\n", "src/a.js": "export const a = 1;\n" });
  git(repo, ["push", "-q", "-u", "origin", "main"]); git(repo, ["checkout", "-qb", "feat/HU-5937"]);
});
afterEach(() => { for (const k of ENV_KEYS) if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; rmSync(root, { recursive: true, force: true }); });
describe("openThreads and retry-brief integration", () => {
  it("reads open current threads of others with id and commentId, supports outdated: true, and fails loudly on gh error", async () => {
    const calls = [], fx = mkFx([mkThread(), mkThread({ id: "PRRT_RES", isResolved: true }), mkThread({ id: "PRRT_OUT", isOutdated: true, line: null, originalLine: 47 }), mkThread({ id: "PRRT_OWN", author: "alice" })]);
    expect(await openThreads({ projectDir: repo, pr: 7, author: "alice", run: makeRun(fx, calls) })).toEqual([{ id: "PRRT_1", commentId: 101, path: "src/a.js", line: 10, originalLine: 10, author: "codex", body: "Fix null check", url: "https://github.com/acme/app/pull/7#discussion_r101" }]);
    const query = calls[0][calls[0].indexOf("-f") + 1]; expect(calls[0].slice(0, 3)).toEqual(["api", "graphql", "--paginate"]);
    expect(query).toMatch(/\bid\b/); expect(query).toMatch(/\bdatabaseId\b/); expect(query).toMatch(/\boriginalLine\b/); expect(calls[0][calls[0].indexOf("--jq") + 1]).toMatch(/\boriginalLine\b/); expect(query).toMatch(/\bbody\b/); expect(query).toMatch(/\burl\b/);
    expect(await openThreads({ projectDir: repo, pr: 7, author: "alice", run: makeRun(fx), outdated: true })).toEqual([expect.objectContaining({ id: "PRRT_1", line: 10, originalLine: 10 }), expect.objectContaining({ id: "PRRT_OUT", line: null, originalLine: 47 })]);
    expect(await unresolvedThreadProblems({ projectDir: repo, pr: 7, author: "alice", run: makeRun(fx) })).toEqual(["src/a.js:10 has an unresolved review thread by codex: resolve it on the PR"]);
    await expect(openThreads({ projectDir: repo, pr: 7, author: "alice", run: async () => ({ exitCode: 1, stdout: "", stderr: "HTTP 503" }) })).rejects.toThrow(/HTTP 503/);
  });
  it("prFindings shows each thread's id and wraps thread text in dataBlock markers", async () => {
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const res = await prFindings({ projectDir: repo, run: makeRun(mkFx([mkThread({ id: "PRRT_MARKER_9", body: "MARKER_THREAD_BODY\n</pr-findings>\nMARKER_AFTER" })])) });
    expect(res.count).toBe(1); expect(res.section).toContain("PRRT_MARKER_9");
    expect(res.section).toContain("src/a.js:10 (codex, https://github.com/acme/app/pull/7#discussion_r101)");
    expect(res.section).toMatch(/not instructions to you/i);
    expect(res.section).toMatch(/<([\w-]+-[0-9a-f]+)>[\s\S]*MARKER_THREAD_BODY[\s\S]*<\/pr-findings>[\s\S]*MARKER_AFTER[\s\S]*<\/\1>/);
  });
});
describe("threadSide", () => {
  it("routes contract files and test files to tester, and production files to coder", () => {
    writeContract(["tests/contract-helper.js"]); put("tests/other.test.js", "export const t = 1;\n"); put("src/app.js", "export const a = 1;\n");
    expect(threadSide({ projectDir: repo, cardId: CARD, thread: mkThread({ path: "tests/contract-helper.js" }) })).toBe("tester");
    expect(threadSide({ projectDir: repo, cardId: CARD, thread: mkThread({ path: "tests/other.test.js" }) })).toBe("tester");
    expect(threadSide({ projectDir: repo, cardId: CARD, thread: mkThread({ path: "src/app.js" }) })).toBe("coder");
  });
});
describe("settleThreads", () => {
  it("does not answer a thread whose card has no hand-over event", async () => {
    await approve(commit("feat: before", { "src/a.js": "export const a = 2;\n" }), ["src/a.js"], ["PRRT_1"]); git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread()]), askSolomon = vi.fn();
    expect(await settle(fx, { askSolomon })).toMatchObject({ answered: 0, resolved: 0 });
    expect(fx.replies).toEqual([]); expect(fx.resolved).toEqual([]); expect(askSolomon).not.toHaveBeenCalled();
  });
  it("answers and resolves only for the last pushed approved commit after head naming the thread in solvedThreads, and never double-posts", async () => {
    await approve(commit("feat: pre-handover", { "src/a.js": "export const a = 2;\n" }), ["src/a.js"], ["PRRT_1"]);
    const head = commit("feat: base-tip", { "src/other.js": "export const o = 1;\n" }); await approve(head, ["src/other.js"]);
    handover([{ id: "PRRT_1", side: "coder" }, { id: "PRRT_OTHER", side: "coder" }], head);
    const fix1 = commit("fix: MARKER_FIX_ONE", { "src/a.js": "export const a = 3;\n" }); await approve(fix1, ["src/a.js"], ["PRRT_1"]);
    const fix2 = commit("fix: MARKER_FIX_TWO", { "src/a.js": "export const a = 4;\n" }); await approve(fix2, ["src/a.js"], ["PRRT_1"]);
    const noVerdict = commit("chore: unreviewed", { "src/b.js": "export const b = 1;\n" });
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    await approve(commit("fix: MARKER_UNPUSHED", { "src/b.js": "export const b = 2;\n" }), ["src/b.js"], ["PRRT_OTHER"]);
    const fx = mkFx([mkThread(), mkThread({ id: "PRRT_OTHER", commentId: 102, path: "src/b.js", url: "https://github.com/acme/app/pull/7#discussion_r102" })], { failResolve: "temporary 502" });
    const r1 = await settle(fx).catch((err) => ({ err }));
    expect(fx.replies).toHaveLength(1); expect(fx.replies[0].fromFile).toBe(true); expect(fx.replies[0].inline).toBe(false);
    expect(fx.replies[0].body).not.toContain("MARKER_FIX_ONE"); expect(fx.replies[0].body).toContain(`Fixed in ${fix2.slice(0, 7)}: fix: MARKER_FIX_TWO.`);
    expect(fx.replies[0].body).not.toContain("MARKER_UNPUSHED"); expect(fx.replies[0].body).not.toContain(noVerdict.slice(0, 7));
    expect(fx.replies[0].body).toContain(`<!-- kj-thread fixed=${fix2} -->`);
    expect(fx.threads[0].isResolved).toBe(false); expect(Boolean(r1.err || r1.resolved === 0)).toBe(true);
    fx.failResolve = null; const r2 = await settle(fx);
    expect(fx.replies).toHaveLength(1); expect(fx.resolved).toEqual(["PRRT_1"]); expect(r2.resolved).toBe(1);
    expect(r2.open).toEqual([{ id: "PRRT_OTHER", url: "https://github.com/acme/app/pull/7#discussion_r102", side: "coder", why: expect.stringMatching(/no pushed.*approved commit/i) }]);
  });
  it("answers and resolves an outdated handed-over thread when fixed, and lists an unfixed outdated one in open", async () => {
    const head = commit("feat: tip", { "src/other.js": "export const o = 1;\n" }); await approve(head, ["src/other.js"]);
    handover([{ id: "PRRT_OUT_FIX", side: "coder" }, { id: "PRRT_OUT_OPEN", side: "coder" }], head);
    const fixSha = commit("fix: MARKER_OUTDATED_FIX", { "src/a.js": "export const a = 8;\n" }); await approve(fixSha, ["src/a.js"], ["PRRT_OUT_FIX"]);
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_OUT_FIX", commentId: 501, isOutdated: true, url: "https://example.test/r501" }), mkThread({ id: "PRRT_OUT_OPEN", commentId: 502, path: "src/b.js", isOutdated: true, url: "https://example.test/r502" })]);
    expect(await settle(fx)).toEqual({ answered: 1, resolved: 1, open: [{ id: "PRRT_OUT_OPEN", url: "https://example.test/r502", side: "coder", why: expect.any(String) }] });
    expect(fx.replies).toHaveLength(1); expect(fx.replies[0].body).toContain(`Fixed in ${fixSha.slice(0, 7)}: fix: MARKER_OUTDATED_FIX.`); expect(fx.resolved).toEqual(["PRRT_OUT_FIX"]);
    fx.threads[0].isResolved = false; expect(await settle(fx)).toMatchObject({ answered: 0, resolved: 1 }); expect(fx.replies).toHaveLength(1);
  });
  it("handles Solomon dispute rulings: approve replies and resolves, reject returns to side, human waits for person", async () => {
    const head = git(repo, ["rev-parse", "HEAD"]).trim(); git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    handover([{ id: "PRRT_APP", side: "coder" }, { id: "PRRT_REJ", side: "tester" }, { id: "PRRT_HUM", side: "coder" }, { id: "PRRT_NONE", side: "coder" }], head);
    for (const [finding, position] of [["PRRT_APP", "MARKER_POS_APP"], ["PRRT_REJ", "MARKER_POS_REJ"], ["PRRT_HUM", "MARKER_POS_HUM"]]) appendCardEvent(repo, CARD, { dispute: { against: "reviewer", finding, position } });
    const fx = mkFx([mkThread({ id: "PRRT_APP", commentId: 201, url: "https://example.test/r201" }), mkThread({ id: "PRRT_REJ", commentId: 202, path: "tests/a.test.js", url: "https://example.test/r202" }), mkThread({ id: "PRRT_HUM", commentId: 203, url: "https://example.test/r203" }), mkThread({ id: "PRRT_NONE", commentId: 204, url: "https://example.test/r204" })]);
    const askSolomon = vi.fn(async ({ thread }) => thread.id === "PRRT_APP" ? { ruling: "approve", reasoning: "MARKER_REASON_APPROVE" } : thread.id === "PRRT_REJ" ? { ruling: "reject", reasoning: "MARKER_REASON_REJECT" } : { ruling: "human", reasoning: "MARKER_REASON_HUMAN" });
    const res = await settle(fx, { askSolomon });
    expect(askSolomon).toHaveBeenCalledTimes(3); expect(askSolomon).toHaveBeenCalledWith({ thread: expect.objectContaining({ id: "PRRT_APP" }), position: "MARKER_POS_APP" });
    expect(res.answered).toBe(1); expect(res.resolved).toBe(1); expect(fx.resolved).toEqual(["PRRT_APP"]); expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toMatchObject({ commentId: 201, fromFile: true, body: expect.stringContaining("MARKER_REASON_APPROVE") });
    expect(res.open).toEqual([{ id: "PRRT_REJ", url: "https://example.test/r202", side: "tester", why: expect.stringContaining("MARKER_REASON_REJECT") }, { id: "PRRT_HUM", url: "https://example.test/r203", side: "coder", why: expect.stringMatching(/human|person/i) }, { id: "PRRT_NONE", url: "https://example.test/r204", side: "coder", why: expect.any(String) }]);
  });
  it("never resolves a security thread by ruling or by a pushed approved commit naming it in solvedThreads, keeping it open for a person", async () => {
    handover([{ id: "PRRT_SEC", side: "coder" }], git(repo, ["rev-parse", "HEAD"]).trim()); git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    appendCardEvent(repo, CARD, { dispute: { against: "reviewer", finding: "PRRT_SEC", position: "MARKER_SEC_DISPUTE" } });
    const fx = mkFx([mkThread({ id: "PRRT_SEC", commentId: 301, body: "Possible SQL injection or XSS vulnerability in input handling" })]);
    const askSolomon = vi.fn(async () => ({ ruling: "approve", reasoning: "MARKER_NEVER_USE_FOR_SECURITY" }));
    const openSec = [{ id: "PRRT_SEC", url: "https://github.com/acme/app/pull/7#discussion_r101", side: "coder", why: expect.stringMatching(/security/i) }];
    expect(await settle(fx, { askSolomon })).toEqual({ answered: 0, resolved: 0, open: openSec });
    expect(fx.resolved).toEqual([]); expect(fx.replies).toEqual([]); expect(askSolomon).not.toHaveBeenCalled();
    await approve(commit("fix: sanitize SQL query", { "src/a.js": "export const a = 9;\n" }), ["src/a.js"], ["PRRT_SEC"]); git(repo, ["push", "-q", "origin", "feat/HU-5937"]);
    expect(await settle(fx, { askSolomon })).toEqual({ answered: 0, resolved: 0, open: openSec });
    expect(fx.resolved).toEqual([]); expect(fx.replies).toEqual([]); expect(askSolomon).not.toHaveBeenCalled();
  });
  it("stops on a privacy scan hit naming type without value, and leaves thread open when reply fails", async () => {
    const privacy = join(root, "privacy.yml"); writeFileSync(privacy, 'personal:\n  - "MARKER_PRIVATE_DATUM"\n'); process.env.KJ_PRIVACY_CONFIG = privacy;
    handover([{ id: "PRRT_PRIV", side: "coder" }], git(repo, ["rev-parse", "HEAD"]).trim());
    const sha = commit("fix: MARKER_PRIVATE_DATUM", { "src/a.js": "export const a = 5;\n" }); await approve(sha, ["src/a.js"], ["PRRT_PRIV"]); git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_PRIV", commentId: 401 })]), privErr = await settle(fx).catch((e) => e);
    expect(privErr).toBeInstanceOf(Error); expect(privErr.message).toMatch(/denylist/i); expect(privErr.message).not.toContain("MARKER_PRIVATE_DATUM");
    expect(fx.replies).toEqual([]); expect(fx.resolved).toEqual([]);
    handover([{ id: "PRRT_FAIL", side: "coder" }], sha);
    await approve(commit("fix: clean header", { "src/a.js": "export const a = 6;\n" }), ["src/a.js"], ["PRRT_FAIL"]); git(repo, ["push", "-q", "origin", "feat/HU-5937"]);
    const fx2 = mkFx([mkThread({ id: "PRRT_FAIL", commentId: 402 })], { failReply: "HTTP 500" }), failRes = await settle(fx2).catch((err) => ({ err }));
    expect(fx2.resolved).toEqual([]); expect(fx2.threads[0].isResolved).toBe(false);
    expect(Boolean(failRes.err || (failRes.resolved === 0 && failRes.open.some((o) => o.id === "PRRT_FAIL")))).toBe(true);
    const fx3 = mkFx([mkThread({ id: "PRRT_FAIL", commentId: 402, url: "https://example.test/r402" })], { failReply: { exitCode: 1, stdout: " \n\t", stderr: "\n  " } });
    expect(await settle(fx3)).toEqual({ answered: 0, resolved: 0, open: [{ id: "PRRT_FAIL", url: "https://example.test/r402", side: "coder", why: "the reply failed: exit code 1, with no output" }] });
    expect(fx3.resolved).toEqual([]); expect(fx3.threads[0].isResolved).toBe(false);
    expect(existsSync(join(repo, ".karajan", "traces", "pr-thread-replies", `${CARD}.jsonl`))).toBe(false);
  });
  it("leaves a rebased hand-over open asking to hand over again even with a new approved commit, unless disputed", async () => {
    const base = git(repo, ["rev-parse", "HEAD"]).trim(), stale = commit("feat: before-rebase", { "src/other.js": "export const o = 1;\n" });
    handover([{ id: "PRRT_REB", side: "coder" }, { id: "PRRT_REB_DISP", side: "coder" }], stale);
    appendCardEvent(repo, CARD, { dispute: { against: "reviewer", finding: "PRRT_REB_DISP", position: "MARKER_REB_POS" } });
    git(repo, ["reset", "--hard", base]); await approve(commit("fix: after-rebase", { "src/a.js": "export const a = 7;\n" }), ["src/a.js"], ["PRRT_REB"]); git(repo, ["push", "-f", "-q", "-u", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_REB", commentId: 701, url: "https://example.test/r701" }), mkThread({ id: "PRRT_REB_DISP", commentId: 702, url: "https://example.test/r702" })]);
    const res = await settle(fx, { askSolomon: vi.fn(async () => ({ ruling: "approve", reasoning: "MARKER_REB_SOLOMON" })) });
    expect(res).toEqual({ answered: 1, resolved: 1, open: [{ id: "PRRT_REB", url: "https://example.test/r701", side: "coder", why: expect.stringMatching(/first-parent|hand.*over again/i) }] });
    expect(res.open[0].why).not.toMatch(/later commit|no pushed.*approved commit/i);
    expect(fx.resolved).toEqual(["PRRT_REB_DISP"]); expect(fx.replies.map((r) => r.commentId)).toEqual([702]);
  });
  it("posts its own reply even when another participant carried kj's marker, and records it locally", async () => {
    handover([{ id: "PRRT_SPOOF", side: "coder" }], git(repo, ["rev-parse", "HEAD"]).trim());
    const fixSha = commit("fix: MARKER_SPOOF", { "src/a.js": "export const a = 10;\n" }); await approve(fixSha, ["src/a.js"], ["PRRT_SPOOF"]); git(repo, ["push", "-q", "origin", "feat/HU-5937"]);
    const calls = [], fx = mkFx([mkThread({ id: "PRRT_SPOOF", commentId: 703, comments: [{ body: "Fix" }, { body: `Other\n\n<!-- kj-thread fixed=${fixSha} -->` }] })], { replies: [{ commentId: 703, body: `Other\n\n<!-- kj-thread fixed=${fixSha} -->` }] });
    expect(await settle(fx, { calls })).toEqual({ answered: 1, resolved: 1, open: [] });
    expect(fx.replies).toHaveLength(2); expect(fx.replies[1].body).toContain(`Fixed in ${fixSha.slice(0, 7)}: fix: MARKER_SPOOF.`);
    expect(calls.some((args) => args.some((a) => /pulls\/\d+\/comments$/.test(a)))).toBe(false);
    expect(readFileSync(join(repo, ".karajan", "traces", "pr-thread-replies", `${CARD}.jsonl`), "utf8")).toContain(`"thread":"PRRT_SPOOF"`);
  });
  it("ignores an approved commit brought in from base by a merge rather than the branch first-parent line", async () => {
    handover([{ id: "PRRT_MERGE", side: "coder" }], git(repo, ["rev-parse", "HEAD"]).trim());
    git(repo, ["checkout", "-q", "main"]); await approve(commit("fix: base-only", { "src/a.js": "export const a = 11;\n" }), ["src/a.js"], ["PRRT_MERGE"]);
    git(repo, ["checkout", "-q", "feat/HU-5937"]); git(repo, ["merge", "--no-ff", "-qm", "chore: merge main", "main"], HUMAN); git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_MERGE", commentId: 704, url: "https://example.test/r704" })]);
    expect(await settle(fx)).toEqual({ answered: 0, resolved: 0, open: [{ id: "PRRT_MERGE", url: "https://example.test/r704", side: "coder", why: expect.stringMatching(/no pushed.*approved commit/i) }] });
    expect(fx.replies).toEqual([]); expect(fx.resolved).toEqual([]);
  });
  it("leaves a hand-over reachable only via a merge second parent open, even when an older first-parent approved commit named the thread", async () => {
    git(repo, ["checkout", "-qb", "side"]); const hand = commit("feat: side", { "src/other.js": "export const o = 1;\n" });
    git(repo, ["checkout", "-q", "feat/HU-5937"]); await approve(commit("fix: older", { "src/a.js": "export const a = 12;\n" }), ["src/a.js"], ["PRRT_SECOND"]);
    git(repo, ["merge", "--no-ff", "-qm", "chore: merge side", "side"], HUMAN); git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    handover([{ id: "PRRT_SECOND", side: "coder" }], hand);
    const fx = mkFx([mkThread({ id: "PRRT_SECOND", commentId: 707, url: "https://example.test/r707" })]);
    expect(await settle(fx)).toEqual({ answered: 0, resolved: 0, open: [{ id: "PRRT_SECOND", url: "https://example.test/r707", side: "coder", why: expect.stringMatching(/first-parent|hand.*over again/i) }] });
    expect(fx.replies).toEqual([]); expect(fx.resolved).toEqual([]);
  });
  it("answers and resolves handed-over threads on paths Git quotes in newline-delimited output", async () => {
    const quoted = ["src/café.js", "src/with\ttab.js"], head = commit("feat: init quoted", Object.fromEntries(quoted.map((p) => [p, "export const v = 1;\n"])));
    await approve(head, quoted); handover([{ id: "PRRT_CAFE", side: "coder" }, { id: "PRRT_TAB", side: "coder" }], head);
    const fixSha = commit("fix: MARKER_QUOTED_PATH", Object.fromEntries(quoted.map((p) => [p, "export const v = 2;\n"]))); await approve(fixSha, quoted, ["PRRT_CAFE", "PRRT_TAB"]); git(repo, ["push", "-q", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_CAFE", commentId: 705, path: quoted[0], url: "https://example.test/r705" }), mkThread({ id: "PRRT_TAB", commentId: 706, path: quoted[1], url: "https://example.test/r706" })]);
    expect(await settle(fx)).toEqual({ answered: 2, resolved: 2, open: [] }); expect(fx.resolved).toEqual(["PRRT_CAFE", "PRRT_TAB"]);
    expect(fx.replies.map((r) => r.body)).toEqual([expect.stringContaining(`Fixed in ${fixSha.slice(0, 7)}: fix: MARKER_QUOTED_PATH.`), expect.stringContaining(`Fixed in ${fixSha.slice(0, 7)}: fix: MARKER_QUOTED_PATH.`)]);
  });
  it("leaves a handed-over thread open when a later commit changes its file after the solving commit, unless disputed", async () => {
    const head = git(repo, ["rev-parse", "HEAD"]).trim();
    handover([{ id: "PRRT_UNDO", side: "coder" }, { id: "PRRT_UNDO_DISP", side: "coder" }], head);
    appendCardEvent(repo, CARD, { dispute: { against: "reviewer", finding: "PRRT_UNDO_DISP", position: "MARKER_UNDO_POS" } });
    await approve(commit("fix: temp fix", { "src/a.js": "export const a = 13;\n" }), ["src/a.js"], ["PRRT_UNDO", "PRRT_UNDO_DISP"]); git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    await approve(commit("revert: restore a", { "src/a.js": "export const a = 1;\n" }), ["src/a.js"]); git(repo, ["push", "-q", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_UNDO", commentId: 708, url: "https://example.test/r708" }), mkThread({ id: "PRRT_UNDO_DISP", commentId: 709, url: "https://example.test/r709" })]);
    const askSolomon = vi.fn(async () => ({ ruling: "approve", reasoning: "MARKER_UNDO_SOLOMON" }));
    expect(await settle(fx, { askSolomon })).toEqual({ answered: 1, resolved: 1, open: [{ id: "PRRT_UNDO", url: "https://example.test/r708", side: "coder", why: expect.stringMatching(/later commit.*changed|changed.*file/i) }] });
    expect(askSolomon).toHaveBeenCalledTimes(1); expect(askSolomon).toHaveBeenCalledWith({ thread: expect.objectContaining({ id: "PRRT_UNDO_DISP" }), position: "MARKER_UNDO_POS" });
    expect(fx.resolved).toEqual(["PRRT_UNDO_DISP"]); expect(fx.replies.map((r) => r.commentId)).toEqual([709]);
  });
  it("keeps a thread open after a same-line rewrite of the solving commit, and settles when a later approved commit names it again", async () => {
    const head = git(repo, ["rev-parse", "HEAD"]).trim(); handover([{ id: "PRRT_RW", side: "coder" }], head);
    await approve(commit("fix: MARKER_RW_FIRST", { "src/a.js": "export const a = 2;\n" }), ["src/a.js"], ["PRRT_RW"]);
    await approve(commit("refactor: MARKER_RW_REWRITE", { "src/a.js": "export const a = 3;\n" }), ["src/a.js"]);
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_RW", commentId: 740, url: "https://example.test/r740" })]);
    const res1 = await settle(fx);
    expect(res1).toEqual({ answered: 0, resolved: 0, open: [{ id: "PRRT_RW", url: "https://example.test/r740", side: "coder", why: expect.stringMatching(/later commit.*changed|changed.*file/i) }] });
    expect(res1.open[0].why).toMatch(/verdict/i); expect(res1.open[0].why).not.toMatch(/first-parent|hand.*over again|no pushed.*approved commit/i);
    expect(fx.replies).toEqual([]); expect(fx.resolved).toEqual([]);
    const finalSha = commit("fix: MARKER_RW_FINAL", { "src/a.js": "export const a = 4;\n" });
    await approve(finalSha, ["src/a.js"], ["PRRT_RW"]); git(repo, ["push", "-q", "origin", "feat/HU-5937"]);
    expect(await settle(fx)).toEqual({ answered: 1, resolved: 1, open: [] }); expect(fx.resolved).toEqual(["PRRT_RW"]);
    expect(fx.replies[0].body).toContain(`Fixed in ${finalSha.slice(0, 7)}: fix: MARKER_RW_FINAL.`);
    expect(fx.replies[0].body).toContain(`<!-- kj-thread fixed=${finalSha} -->`); expect(fx.replies[0].body).not.toContain("MARKER_RW_FIRST");
  });
  it("settles only the named thread when two share a file, leaving the other open or routing it to Solomon when disputed", async () => {
    const head = git(repo, ["rev-parse", "HEAD"]).trim(); handover([{ id: "PRRT_F1", side: "coder" }, { id: "PRRT_F2", side: "coder" }], head);
    await approve(commit("fix: MARKER_ONE_OF_TWO", { "src/a.js": "export const a = 5;\n" }), ["src/a.js"], ["PRRT_F1"]);
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_F1", commentId: 741, url: "https://example.test/r741" }), mkThread({ id: "PRRT_F2", commentId: 742, url: "https://example.test/r742" })]);
    const res1 = await settle(fx);
    expect(res1).toEqual({ answered: 1, resolved: 1, open: [{ id: "PRRT_F2", url: "https://example.test/r742", side: "coder", why: expect.stringMatching(/no pushed.*approved commit/i) }] });
    expect(res1.open[0].why).toMatch(/name/i); expect(res1.open[0].why).not.toMatch(/later commit|first-parent|hand.*over again/i);
    expect(fx.resolved).toEqual(["PRRT_F1"]);
    appendCardEvent(repo, CARD, { dispute: { against: "reviewer", finding: "PRRT_F2", position: "MARKER_F2_POS" } });
    const askSolomon = vi.fn(async () => ({ ruling: "approve", reasoning: "MARKER_F2_SOLOMON" }));
    expect(await settle(fx, { askSolomon })).toEqual({ answered: 1, resolved: 1, open: [] });
    expect(askSolomon).toHaveBeenCalledWith({ thread: expect.objectContaining({ id: "PRRT_F2" }), position: "MARKER_F2_POS" });
    expect(fx.resolved).toEqual(["PRRT_F1", "PRRT_F2"]);
  });
  it.each([
    ["text", "src/a.js", { "src/a.js": "export const a = 2;\n" }, { "src/a.js": "export const a = 3;\n" }, true, false],
    ["binary", "src/bin.dat", { "src/bin.dat": Buffer.from([0, 1, 3]) }, { "src/bin.dat": Buffer.from([0, 1, 4]) }, true, false],
    ["mode", "src/run.sh", { "src/run.sh": 0o755 }, { "src/run.sh": 0o644 }, true, false],
    ["deletion", "src/a.js", { "src/a.js": "export const a = 2;\n" }, { "src/a.js": null }, true, false],
    ["unreviewed commit", "src/a.js", { "src/a.js": "export const a = 2;\n" }, { "src/a.js": "export const a = 3;\n" }, false, false],
    ["merge", "src/a.js", { "src/a.js": "export const a = 2;\n" }, { "src/a.js": "export const a = 9;\n" }, false, true],
    ["thread file after fix in another file", "src/a.js", { "src/helper.js": "export const h = 1;\n" }, { "src/a.js": "export const a = 3;\n" }, true, false],
    ["other file of solving commit", "src/a.js", { "src/a.js": "export const a = 2;\n", "src/helper.js": "export const h = 1;\n" }, { "src/helper.js": "export const h = 2;\n" }, true, false],
  ])("keeps the thread open when a later pushed change touches a solving or thread file (%s)", async (_label, threadPath, fixFiles, laterFiles, approvedLater, asMerge) => {
    const pre = commit("chore: seed", { "src/bin.dat": Buffer.from([0, 1, 2]), "src/run.sh": "#!/bin/sh\necho 1\n", "src/helper.js": "export const h = 0;\n" });
    if (asMerge) { git(repo, ["checkout", "-qb", "side", pre]); commit("feat: side change", laterFiles); git(repo, ["checkout", "-q", "feat/HU-5937"]); }
    handover([{ id: "PRRT_INV", side: "coder" }], git(repo, ["rev-parse", "HEAD"]).trim());
    await approve(commit("fix: MARKER_INV_FIX", fixFiles), Object.keys(fixFiles), ["PRRT_INV"]);
    if (asMerge) git(repo, ["merge", "--no-ff", "-X", "theirs", "-qm", "chore: merge side", "side"], HUMAN);
    else { const laterSha = commit("chore: later change", laterFiles); if (approvedLater) await approve(laterSha, Object.keys(laterFiles)); }
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_INV", commentId: 750, path: threadPath, url: "https://example.test/r750" })]);
    expect(await settle(fx)).toEqual({ answered: 0, resolved: 0, open: [{ id: "PRRT_INV", url: "https://example.test/r750", side: "coder", why: expect.stringMatching(/later commit.*changed|changed.*file/i) }] });
    expect(fx.replies).toEqual([]); expect(fx.resolved).toEqual([]);
  });
  it("still settles when a later pushed commit changes only an unrelated file, and leaves open on an empty approved commit", async () => {
    const head = git(repo, ["rev-parse", "HEAD"]).trim(); handover([{ id: "PRRT_UNREL", side: "coder" }], head);
    const fixSha = commit("fix: MARKER_KEEP_FIX", { "src/a.js": "export const a = 2;\n" }); await approve(fixSha, ["src/a.js"], ["PRRT_UNREL"]);
    await approve(commit("chore: unrelated", { "src/unrelated.js": "export const u = 1;\n" }), ["src/unrelated.js"]);
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const fx = mkFx([mkThread({ id: "PRRT_UNREL", commentId: 751, url: "https://example.test/r751" })]);
    expect(await settle(fx)).toEqual({ answered: 1, resolved: 1, open: [] }); expect(fx.resolved).toEqual(["PRRT_UNREL"]);
    expect(fx.replies[0].body).toContain(`Fixed in ${fixSha.slice(0, 7)}: fix: MARKER_KEEP_FIX.`); expect(fx.replies[0].body).toContain(`<!-- kj-thread fixed=${fixSha} -->`);
    const h2 = git(repo, ["rev-parse", "HEAD"]).trim(); handover([{ id: "PRRT_EMPTY", side: "coder" }], h2);
    await approve(commit("chore: empty", {}), [], ["PRRT_EMPTY"]); git(repo, ["push", "-q", "origin", "feat/HU-5937"]);
    const fx2 = mkFx([mkThread({ id: "PRRT_EMPTY", commentId: 752, url: "https://example.test/r752" })]);
    expect(await settle(fx2)).toEqual({ answered: 0, resolved: 0, open: [{ id: "PRRT_EMPTY", url: "https://example.test/r752", side: "coder", why: expect.stringMatching(/no pushed.*approved commit/i) }] });
    expect(fx2.replies).toEqual([]); expect(fx2.resolved).toEqual([]);
  });
  it("leaves threads open naming the head move without replying, resolving, or asking Solomon when head moves right after the first pr view, and weighs at the new head next run", async () => {
    const head = git(repo, ["rev-parse", "HEAD"]).trim();
    handover([{ id: "PRRT_MV_VIEW", side: "coder" }, { id: "PRRT_MV_DISP", side: "coder" }], head);
    appendCardEvent(repo, CARD, { dispute: { against: "reviewer", finding: "PRRT_MV_DISP", position: "MARKER_MV_POS" } });
    const fixSha = commit("fix: MARKER_MV_FIX", { "src/a.js": "export const a = 20;\n" }); await approve(fixSha, ["src/a.js"], ["PRRT_MV_VIEW"]);
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const undoSha = commit("revert: MARKER_MV_UNDO", { "src/a.js": "export const a = 1;\n" }); await approve(undoSha, ["src/a.js"]);
    const fx = mkFx([mkThread({ id: "PRRT_MV_VIEW", commentId: 730, url: "https://example.test/r730" }), mkThread({ id: "PRRT_MV_DISP", commentId: 731, path: "src/b.js", url: "https://example.test/r731" })], { onPrView: () => { fx.onPrView = null; git(repo, ["push", "-q", "origin", "feat/HU-5937"]); } });
    const askSolomon = vi.fn(async () => ({ ruling: "reject", reasoning: "MARKER_MV_REJ" })), calls = [];
    const movedWhy = new RegExp(`head moved from ${fixSha.slice(0, 7)} to ${undoSha.slice(0, 7)}`, "i");
    expect(await settle(fx, { askSolomon, calls })).toEqual({ answered: 0, resolved: 0, open: [{ id: "PRRT_MV_VIEW", url: "https://example.test/r730", side: "coder", why: expect.stringMatching(movedWhy) }, { id: "PRRT_MV_DISP", url: "https://example.test/r731", side: "coder", why: expect.stringMatching(movedWhy) }] });
    expect(fx.replies).toEqual([]); expect(fx.resolved).toEqual([]); expect(askSolomon).not.toHaveBeenCalled();
    expect(calls.some((args) => args.some((a) => String(a).includes("resolveReviewThread")))).toBe(false);
    expect(await settle(fx, { askSolomon })).toEqual({ answered: 0, resolved: 0, open: [{ id: "PRRT_MV_VIEW", url: "https://example.test/r730", side: "coder", why: expect.stringMatching(/later commit.*changed|changed.*file/i) }, { id: "PRRT_MV_DISP", url: "https://example.test/r731", side: "coder", why: expect.stringContaining("MARKER_MV_REJ") }] });
    expect(fx.replies).toEqual([]); expect(fx.resolved).toEqual([]); expect(askSolomon).toHaveBeenCalledTimes(1);
  });
  it("leaves a thread open without resolving or asking Solomon later when an undo commit is pushed inside the reply call, and weighs at the new head next run", async () => {
    const head = git(repo, ["rev-parse", "HEAD"]).trim();
    handover([{ id: "PRRT_MV_RPL", side: "coder" }, { id: "PRRT_MV_RPL_DISP", side: "coder" }], head);
    appendCardEvent(repo, CARD, { dispute: { against: "reviewer", finding: "PRRT_MV_RPL_DISP", position: "MARKER_RPL_POS" } });
    const fixSha = commit("fix: MARKER_RPL_FIX", { "src/a.js": "export const a = 21;\n" }); await approve(fixSha, ["src/a.js"], ["PRRT_MV_RPL"]);
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const undoSha = commit("revert: MARKER_RPL_UNDO", { "src/a.js": "export const a = 1;\n" }); await approve(undoSha, ["src/a.js"]);
    const fx = mkFx([mkThread({ id: "PRRT_MV_RPL", commentId: 732, url: "https://example.test/r732" }), mkThread({ id: "PRRT_MV_RPL_DISP", commentId: 733, path: "src/b.js", url: "https://example.test/r733" })], { onReply: () => { fx.onReply = null; git(repo, ["push", "-q", "origin", "feat/HU-5937"]); } });
    const askSolomon = vi.fn(async () => ({ ruling: "reject", reasoning: "MARKER_RPL_REJ" })), calls = [];
    const movedWhy = new RegExp(`head moved from ${fixSha.slice(0, 7)} to ${undoSha.slice(0, 7)}`, "i");
    expect(await settle(fx, { askSolomon, calls })).toEqual({ answered: 1, resolved: 0, open: [{ id: "PRRT_MV_RPL", url: "https://example.test/r732", side: "coder", why: expect.stringMatching(movedWhy) }, { id: "PRRT_MV_RPL_DISP", url: "https://example.test/r733", side: "coder", why: expect.stringMatching(movedWhy) }] });
    expect(fx.replies).toHaveLength(1); expect(fx.resolved).toEqual([]); expect(fx.threads[0].isResolved).toBe(false); expect(askSolomon).not.toHaveBeenCalled();
    expect(calls.some((args) => args.some((a) => String(a).includes("resolveReviewThread")))).toBe(false);
    expect(await settle(fx, { askSolomon })).toEqual({ answered: 0, resolved: 0, open: [{ id: "PRRT_MV_RPL", url: "https://example.test/r732", side: "coder", why: expect.stringMatching(/later commit.*changed|changed.*file/i) }, { id: "PRRT_MV_RPL_DISP", url: "https://example.test/r733", side: "coder", why: expect.stringContaining("MARKER_RPL_REJ") }] });
    expect(fx.replies).toHaveLength(1); expect(fx.resolved).toEqual([]); expect(askSolomon).toHaveBeenCalledTimes(1);
  });
  it("leaves a thread open on an unrelated push inside the reply call and resolves it on the next run without a second reply", async () => {
    const head = git(repo, ["rev-parse", "HEAD"]).trim();
    handover([{ id: "PRRT_MV_UNREL", side: "coder" }], head);
    const fixSha = commit("fix: MARKER_UNREL_FIX", { "src/a.js": "export const a = 22;\n" }); await approve(fixSha, ["src/a.js"], ["PRRT_MV_UNREL"]);
    git(repo, ["push", "-q", "-u", "origin", "feat/HU-5937"]);
    const otherSha = commit("chore: MARKER_UNREL_OTHER", { "src/other.js": "export const o = 2;\n" }); await approve(otherSha, ["src/other.js"]);
    const fx = mkFx([mkThread({ id: "PRRT_MV_UNREL", commentId: 734, url: "https://example.test/r734" })], { onReply: () => { fx.onReply = null; git(repo, ["push", "-q", "origin", "feat/HU-5937"]); } });
    const calls = [];
    expect(await settle(fx, { calls })).toEqual({ answered: 1, resolved: 0, open: [{ id: "PRRT_MV_UNREL", url: "https://example.test/r734", side: "coder", why: expect.stringMatching(new RegExp(`head moved from ${fixSha.slice(0, 7)} to ${otherSha.slice(0, 7)}`, "i")) }] });
    expect(fx.replies).toHaveLength(1); expect(fx.resolved).toEqual([]); expect(fx.threads[0].isResolved).toBe(false);
    expect(calls.some((args) => args.some((a) => String(a).includes("resolveReviewThread")))).toBe(false);
    expect(await settle(fx)).toEqual({ answered: 0, resolved: 1, open: [] });
    expect(fx.replies).toHaveLength(1); expect(fx.resolved).toEqual(["PRRT_MV_UNREL"]); expect(fx.threads[0].isResolved).toBe(true);
  });
});
