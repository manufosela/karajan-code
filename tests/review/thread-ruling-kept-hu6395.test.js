import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendCardEvent, cardEventsFile } from "../../src/hu/card-events.js";
import { backToSide, settleThreads } from "../../src/review/pr-threads.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { runCommand } from "../../src/utils/process.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const CARD = "HU-6395", BRANCH = "feat/HU-6395";
let root, repo, origin, threads, replies, resolved;
const git = (dir, args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: isolatedGitEnv(), stdio: "pipe" }).trim();
const head = () => git(repo, ["rev-parse", "HEAD"]);
const push = () => git(repo, ["push", "-q", "-u", "origin", BRANCH]);
const commit = (subject, file, content) => {
  writeFileSync(join(repo, file), content); git(repo, ["add", file]); git(repo, ["commit", "-qm", subject]); return head();
};
const thread = (id = "PRRT_1", commentId = 101, body = "Please fix this") => ({ id, commentId, body, path: "src/a.js", line: 1, author: "reviewer", url: `https://example.test/${id}`, isResolved: false, isOutdated: false });
const event = (value) => appendCardEvent(repo, CARD, value);
const hand = (ids = ["PRRT_1"]) => event({ threads: ids.map((id) => ({ id, side: "coder" })), head: head() });
const refuse = (id, side, reason) => event({ cannotFix: { finding: id, side, reason } });
const both = (id = "PRRT_1") => { refuse(id, "tester", "MARKER_TESTER_REASON"); refuse(id, "coder", "MARKER_CODER_REASON"); };
const dispute = (id = "PRRT_1", position = "MARKER_DISPUTE") => event({ dispute: { against: "reviewer", finding: id, position } });
const answer = (ruling, reasoning = "MARKER_FIRST_REASON") => ({ ruling, reasoning });
const run = async (cmd, args, opts) => {
  if (cmd === "git") return runCommand(cmd, args, opts);
  const out = (value) => ({ exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
  if (args[0] === "pr") return out({ headRefOid: git(origin, ["rev-parse", `refs/heads/${BRANCH}`]) });
  if (args.includes("graphql")) {
    const query = args.find((arg) => arg.startsWith("query=")) ?? "";
    if (query.includes("resolveReviewThread")) {
      const id = args.find((arg) => arg.startsWith("threadId="))?.slice(9);
      resolved.push(id); const found = threads.find((item) => item.id === id); if (found) found.isResolved = true;
      return out({ data: { resolveReviewThread: { thread: { id, isResolved: true } } } });
    }
    return out(args.includes("--jq") ? threads.map((item) => JSON.stringify(item)).join("\n") : { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads } } } } });
  }
  const endpoint = args.find((arg) => /pulls\/\d+\/comments/.test(arg)) ?? "";
  if (endpoint.endsWith("/replies")) {
    const field = args.find((arg) => arg.startsWith("body=@"));
    replies.push({ endpoint, body: readFileSync(field.slice(6), "utf8") }); return out({ id: 901 });
  }
  return out([]);
};
const settle = (askSolomon = null) => settleThreads({ projectDir: repo, cardId: CARD, pr: 7, author: "alice", run, askSolomon });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu6395-"))); origin = join(root, "origin.git"); repo = join(root, "repo");
  mkdirSync(origin); git(origin, ["init", "--bare", "-q", "-b", "main"]); git(root, ["clone", "-q", origin, repo]);
  git(repo, ["config", "user.name", "Alice"]); git(repo, ["config", "user.email", "alice@example.test"]);
  mkdirSync(join(repo, "src")); writeFileSync(join(repo, ".gitignore"), ".karajan/\n");
  git(repo, ["add", ".gitignore"]); commit("chore: init", "src/a.js", "export const a = 1;\n");
  git(repo, ["checkout", "-qb", BRANCH]); push(); threads = [thread()]; replies = []; resolved = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each(["reject", "human"])("keeps a %s ruling on a thread refused by both sides", async (ruling) => {
  hand(); both(); const ask = vi.fn().mockResolvedValueOnce(answer(ruling)).mockResolvedValue(answer("approve", "MARKER_CHANGED"));
  const first = await settle(ask), second = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(1); expect(first.open[0].why).toContain("MARKER_TESTER_REASON");
  expect(first.open[0].why).toContain("MARKER_CODER_REASON"); expect(first.open[0].why).toContain("MARKER_FIRST_REASON");
  expect(second.open).toEqual(first.open); expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it("keeps a human ruling on a dispute", async () => {
  hand(); dispute(); const ask = vi.fn().mockResolvedValueOnce(answer("human")).mockResolvedValue(answer("approve"));
  const first = await settle(ask), second = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(1); expect(first.open[0].why).toMatch(/waiting for a person/i);
  expect(first.open[0].why).toContain("MARKER_FIRST_REASON"); expect(second.open).toEqual(first.open);
  expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it("keeps a ruling across an unrelated pushed commit", async () => {
  hand(); both(); const ask = vi.fn().mockResolvedValue(answer("reject")); const first = await settle(ask);
  commit("chore: unrelated", "src/b.js", "export const b = 1;\n"); push(); const second = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(1); expect(second.open).toEqual(first.open); expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it.each(["handover", "refusal", "dispute"])("reconsiders a ruling after a new %s and keeps the new ruling", async (change) => {
  hand(); if (change === "dispute") dispute(); else both();
  const ask = vi.fn().mockResolvedValueOnce(answer("human")).mockResolvedValue(answer("human", "MARKER_SECOND_REASON"));
  await settle(ask);
  if (change === "handover") hand();
  if (change === "refusal") refuse("PRRT_1", "coder", "MARKER_NEW_REASON");
  if (change === "dispute") { hand(); dispute("PRRT_1", "MARKER_NEW_DISPUTE"); }
  const second = await settle(ask), third = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(2);
  if (change === "refusal") expect(ask.mock.calls[1][0].position).toContain("MARKER_NEW_REASON");
  if (change === "dispute") expect(ask.mock.calls[1][0].position).toBe("MARKER_NEW_DISPUTE");
  if (change === "handover") expect(ask.mock.calls[1][0].position).toContain("MARKER_CODER_REASON");
  expect(second.open[0].why).toContain("MARKER_SECOND_REASON"); expect(third.open).toEqual(second.open);
  expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it("reconsiders only the thread with a new refusal", async () => {
  threads.push(thread("PRRT_2", 102)); hand(["PRRT_1", "PRRT_2"]); both("PRRT_1"); both("PRRT_2");
  const ask = vi.fn(async ({ thread: item }) => answer("human", `MARKER_REASON_${item.id}`));
  const first = await settle(ask); refuse("PRRT_1", "coder", "MARKER_NEW_REASON"); const second = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(3); expect(ask.mock.calls[2][0].thread.id).toBe("PRRT_1");
  expect(ask.mock.calls[2][0].position).toContain("MARKER_NEW_REASON"); expect(second.open[1]).toEqual(first.open[1]);
  expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it.each(["unavailable", "failure"])("asks again when Solomon was %s", async (mode) => {
  hand(); both(); const failing = vi.fn(async () => { throw new Error("MARKER_FAILURE"); });
  const first = await settle(mode === "unavailable" ? null : failing).catch((error) => ({ error }));
  const ask = vi.fn().mockResolvedValue(answer("human")); const second = await settle(ask);
  expect(first.error || first.open.length).toBeTruthy(); expect(ask).toHaveBeenCalledTimes(1);
  expect(second.open[0].why).toContain("MARKER_FIRST_REASON"); expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it("resolves a kept thread when a pushed approved commit solves it", async () => {
  hand(); both(); const ask = vi.fn().mockResolvedValue(answer("human")); await settle(ask);
  const sha = commit("fix: MARKER_SOLVING_COMMIT", "src/a.js", "export const a = 2;\n");
  await saveVerdict(repo, git(repo, ["diff", `${sha}^`, sha]), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered: ["src/a.js"] }, solvedThreads: ["PRRT_1"] });
  push(); const result = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(1); expect(result).toMatchObject({ answered: 1, resolved: 1, open: [] });
  expect(replies[0].body).toContain(sha.slice(0, 7)); expect(resolved).toEqual(["PRRT_1"]);
});

it("ignores a kept thread resolved by a person", async () => {
  hand(); both(); const ask = vi.fn().mockResolvedValue(answer("human")); await settle(ask);
  threads[0].isResolved = true; const result = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(1); expect(result.open).toEqual([]); expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it("never arbitrates a security finding refused by both sides", async () => {
  threads[0].body = "Possible SQL injection vulnerability"; hand(); both();
  const before = readFileSync(cardEventsFile(repo, CARD), "utf8"), ask = vi.fn().mockResolvedValue(answer("human"));
  const first = await settle(ask), second = await settle(ask);
  expect(ask).not.toHaveBeenCalled(); expect(first.open[0].why).toMatch(/security/i); expect(second.open).toEqual(first.open);
  expect(readFileSync(cardEventsFile(repo, CARD), "utf8")).toBe(before); expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it("returns a rejected dispute to its side on each run", async () => {
  hand(); dispute(); const ask = vi.fn().mockResolvedValue(answer("reject")); const first = await settle(ask), second = await settle(ask);
  expect(first.open[0].why).toMatch(/^Solomon ruled against/); expect(backToSide(first.open[0].why)).toBe(true);
  expect(second.open[0].why).toMatch(/^Solomon ruled against/); expect(backToSide(second.open[0].why)).toBe(true);
  expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it("leaves card events unchanged when keeping a ruling", async () => {
  hand(); both(); const before = readFileSync(cardEventsFile(repo, CARD), "utf8");
  const ask = vi.fn().mockResolvedValue(answer("human")); await settle(ask); await settle(ask);
  expect(readFileSync(cardEventsFile(repo, CARD), "utf8")).toBe(before); expect(ask).toHaveBeenCalledTimes(1);
});

const rulingFile = () => join(repo, ".karajan", "traces", "pr-thread-rulings", `${CARD}.jsonl`);
const writeRulings = (text) => { mkdirSync(join(repo, ".karajan", "traces", "pr-thread-rulings"), { recursive: true }); writeFileSync(rulingFile(), text); };

it.each(["refused", "disputed"])("holds a %s thread when its ruling was cut short, and retries after repair", async (kind) => {
  hand(); if (kind === "refused") both(); else dispute();
  const ask = vi.fn().mockResolvedValueOnce(answer("human")).mockResolvedValue(answer("approve", "MARKER_NEW_REASON"));
  await settle(ask);
  const line = readFileSync(rulingFile(), "utf8").trim(); writeRulings(`${line.slice(0, Math.floor(line.length / 2))}\n`);
  const damaged = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(1); expect(replies).toEqual([]); expect(resolved).toEqual([]);
  expect(damaged.open).toHaveLength(1); expect(damaged.open[0].why).toMatch(/^waiting for a person/i);
  expect(backToSide(damaged.open[0].why)).toBe(false); expect(damaged.open[0].why).toContain(rulingFile());
  expect(damaged.open[0].why).toMatch(/line\s+1\b/i);
  writeRulings(""); const repaired = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(2); expect(repaired.open).toEqual([]);
  expect(replies).toHaveLength(1); expect(replies[0].body).toContain("MARKER_NEW_REASON"); expect(resolved).toEqual(["PRRT_1"]);
});

it.each(["null", "{}", JSON.stringify({ thread: "PRRT_1", lastAt: 2, ruling: "human" })])("holds a thread for an invalid ruling record %s", async (line) => {
  hand(); both(); writeRulings(`${line}\n`);
  const ask = vi.fn().mockResolvedValue(answer("approve")); const result = await settle(ask);
  expect(ask).not.toHaveBeenCalled(); expect(replies).toEqual([]); expect(resolved).toEqual([]);
  expect(result.open).toHaveLength(1); expect(result.open[0].why).toMatch(/^waiting for a person/i);
  expect(backToSide(result.open[0].why)).toBe(false); expect(result.open[0].why).toContain(rulingFile());
  expect(result.open[0].why).toMatch(/line\s+1\b/i);
});

it("uses a valid later ruling for its thread while another waits on the damaged line", async () => {
  threads.push(thread("PRRT_2", 102)); hand(["PRRT_1", "PRRT_2"]); both("PRRT_1");
  const ask = vi.fn().mockResolvedValue(answer("human")); const first = await settle(ask);
  const valid = readFileSync(rulingFile(), "utf8").trim(); both("PRRT_2"); writeRulings(`{\n${valid}\n`);
  const second = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(1); expect(second.open.find((item) => item.id === "PRRT_1")).toEqual(first.open[0]);
  const waiting = second.open.find((item) => item.id === "PRRT_2");
  expect(waiting.why).toMatch(/^waiting for a person/i); expect(backToSide(waiting.why)).toBe(false);
  expect(waiting.why).toContain(rulingFile()); expect(waiting.why).toMatch(/line\s+1\b/i);
  expect(replies).toEqual([]); expect(resolved).toEqual([]);
});

it("still resolves an approved fix and reports an untouched thread with a damaged record", async () => {
  threads.push(thread("PRRT_2", 102)); hand(["PRRT_1", "PRRT_2"]); both("PRRT_1");
  writeRulings("{\n");
  const sha = commit("fix: MARKER_SOLVING_COMMIT", "src/a.js", "export const a = 2;\n");
  await saveVerdict(repo, git(repo, ["diff", `${sha}^`, sha]), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered: ["src/a.js"] }, solvedThreads: ["PRRT_1"] });
  push(); const ask = vi.fn().mockResolvedValue(answer("approve")); const result = await settle(ask);
  expect(ask).not.toHaveBeenCalled(); expect(result).toMatchObject({ answered: 1, resolved: 1 });
  expect(replies).toHaveLength(1); expect(replies[0].body).toContain(sha.slice(0, 7)); expect(resolved).toEqual(["PRRT_1"]);
  expect(result.open).toHaveLength(1); expect(result.open[0].id).toBe("PRRT_2");
  expect(result.open[0].why).toMatch(/^no pushed, approved commit/);
});

it("ignores blank lines in the ruling record", async () => {
  hand(); both(); const ask = vi.fn().mockResolvedValue(answer("human")); const first = await settle(ask);
  const valid = readFileSync(rulingFile(), "utf8").trim(); writeRulings(`\n\n${valid}\n\n`);
  const second = await settle(ask);
  expect(ask).toHaveBeenCalledTimes(1); expect(second.open).toEqual(first.open);
  expect(replies).toEqual([]); expect(resolved).toEqual([]);
});
