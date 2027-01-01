// HU-5937 (ADR 0090): the review threads of the card's pull request, answered and resolved by kj once the side they were
// handed to dealt with them: the last pushed, approved commit whose verdict names the thread in solvedThreads, while the files it watches (the ones it changed and the thread's) are the same at the pushed head, an answer of the side that the reviewer confirms (HU-6351), or a dispute Solomon ruled for. Never a security finding: a person resolves it.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "../utils/process.js";
import { readCardEvents } from "../hu/card-events.js";
import { otherSide, reasonsText, refusalsOf, refusedByBoth, refusedSince } from "../hu/cannot-fix.js";
import { scanText } from "../privacy/scan.js";
import { gitListedFiles, readContract, testFiles } from "../test/contract.js";
import { SOLOMON_AFTER_REJECTIONS } from "./correction-rounds.js";
import { approvedVerdictOf } from "./publish-pr.js";
import { openThreads } from "./review-threads.js";
import { securityReason } from "./solomon-arbitration.js";
import { appendRecord, KEPT, linesOf, openRounds, readRulings, repliesFile, reviewsFile, rulingsFile } from "./thread-records.js";
import { positionOf, reviewAnswers } from "./thread-review.js";

const MARKER = (kind, sha) => `<!-- kj-thread ${kind}=${sha} -->`;
const RESOLVE = "mutation($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }";
const SHA = /^[0-9a-f]{7,64}$/;
const outputOf = (res) => [res.stderr, res.stdout].map((text) => String(text ?? "").trim()).find(Boolean) ?? `exit code ${res.exitCode}, with no output`; // a failure always says why

async function ok(run, cmd, args, cwd, { raw = false } = {}) {
  const res = await run(cmd, args, { cwd });
  if (res.exitCode !== 0) throw new Error(`${cmd} ${args.slice(0, 2).join(" ")} failed: ${outputOf(res)}`);
  return raw ? (res.stdout ?? "") : (res.stdout || "").trim(); // raw: never trimmed, so a path may start or end with a space
}

/** "tester" when the thread is on a file of the tester's contract or a test file; else "coder". Deterministic, no agent. */
export function threadSide({ projectDir, cardId, thread }) {
  const contract = readContract(projectDir, cardId);
  if ((contract?.files ?? []).some((file) => file?.path === thread.path)) return "tester";
  const tree = [...new Set([...gitListedFiles(projectDir), thread.path])];
  return testFiles(tree, contract).includes(thread.path) ? "tester" : "coder";
}

/** Each thread handed over, by id: its side, the HEAD the side started from and where in the card's events it was handed (a later hand-over wins). */
export const handOvers = (events) => new Map(events.flatMap((event, at) => (Array.isArray(event.threads) && typeof event.head === "string" ? event.threads.map(({ id, side }) => [id, { side, head: event.head, at }]) : [])));
// The reasons a thread stays open that its side answers, so kj pr --cycle hands it over again: no fix, a fix undone or lost to a rebase, a ruling or (HU-6351) the reviewer against it, or (HU-6393) the other side cannot fix it; any other waits for a person.
const BACK_TO_SIDE = /^(?:no pushed, approved commit|a later commit changed|its hand-over|its answer names commit|the reviewer says|Solomon ruled against|the (?:tester|coder) cannot fix it)/;
export const backToSide = (why) => BACK_TO_SIDE.test(why);
const lastRefusalAt = (events, id) => events.findLastIndex((event) => event.cannotFix?.finding === id);
/** The side's last answer about the thread after its hand-over, with its place in the events: a dispute's `position`, or (HU-6351) the `commit` and `test` of an already-fixed one; null with none, or once a refusal came after it: the last thing said of the thread decides where it goes. */
function answerAfter(events, handedAt, id) {
  const fixedIn = (event) => event.alreadyFixed?.find((one) => one.finding === id);
  const at = events.findLastIndex((event) => event.dispute?.finding === id || fixedIn(event));
  return at > Math.max(handedAt, lastRefusalAt(events, id)) ? { at, ...(fixedIn(events[at]) ?? { position: events[at].dispute.position }) } : null;
}
/** HU-6395: the place in the card's events of the thread's last one: its hand-over at `at`, or a later answer or refusal naming it. */
const lastEventAt = (events, at, id) => Math.max(at, answerAfter(events, at, id)?.at ?? -1, lastRefusalAt(events, id));

/** The PR's head on GitHub: what was pushed. */
async function pushedHead(projectDir, pr, run) {
  const { headRefOid } = JSON.parse(await ok(run, "gh", ["pr", "view", String(pr), "--json", "headRefOid"], projectDir));
  if (!SHA.test(headRefOid ?? "")) throw new Error(`gh named no head commit for pull request #${pr}`);
  return headRefOid;
}

const changedBy = async (ctx, sha) => (await ok(ctx.run, "git", ["-C", ctx.projectDir, "diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "--no-renames", `${sha}^`, sha], ctx.projectDir, { raw: true })).split("\0").filter(Boolean);
// Any change since `sha` to one of `paths` (each verbatim: café.js as GitHub names it): text, binary, mode or deletion, reviewed or not, merged or not.
const changedSince = async (ctx, sha, paths) => Boolean(await ok(ctx.run, "git", ["-C", ctx.projectDir, "--literal-pathspecs", "diff-tree", "-r", sha, ctx.prHead, "--", ...paths], ctx.projectDir, { raw: true }));

/** The branch's own pushed commits after `head` (first parents, never a merge: what it brings is others' work), oldest first; null unless `head` is on the pushed head's first-parent chain (a rebase, a force-push, or a hand-over only a merge brought in: older commits would pass for fixes). */
async function ownCommits(ctx, head) {
  const log = (await ok(ctx.run, "git", ["-C", ctx.projectDir, "log", "--no-show-signature", "--first-parent", "--reverse", "--format=%H%x09%P%x09%s", `${head}..${ctx.prHead}`], ctx.projectDir, { raw: true })).split("\n").filter(Boolean).map((row) => row.split("\t"));
  if (!(log.length ? log[0][1].split(" ")[0] : ctx.prHead).startsWith(head)) return null; // the first-parent walk ends right on head only when head is on that chain
  return log.filter(([, parents]) => !parents.includes(" ")).map(([sha, , ...subject]) => ({ sha, header: subject.join("\t").trim() }));
}

/** The last of `commits` whose approved verdict names the thread in `solvedThreads` and that changed a file (an empty commit fixes nothing), with the files it changed; null when none. */
async function solvingCommit(ctx, commits, id) {
  for (const commit of commits.toReversed()) {
    const approved = await approvedVerdictOf(ctx.projectDir, commit.sha, ctx.run);
    if (!Array.isArray(approved?.v?.solvedThreads) || !approved.v.solvedThreads.includes(id)) continue;
    const files = await changedBy(ctx, commit.sha);
    if (files.length > 0) return { ...commit, files };
  }
  return null;
}

/** `{ fix }` while the solving commit stands at the pushed head (the files it changed, and the thread's, are the same there), else `{ why }` it does not. */
async function fixOf(ctx, head, thread) {
  const commits = await ownCommits(ctx, head);
  if (!commits) return { why: `its hand-over commit ${head.slice(0, 7)} is not on the pushed branch's first-parent chain (a rebase, a force-push, or only a merge brought it in): hand the thread over again` };
  const fix = await solvingCommit(ctx, commits, thread.id);
  if (!fix) return { why: "no pushed, approved commit after the hand-over names it as solved, and no dispute names it" };
  const watched = [...new Set([...fix.files, ...(thread.path ? [thread.path] : [])])];
  if (await changedSince(ctx, fix.sha, watched)) return { why: `a later commit changed a file the solving commit ${fix.sha.slice(0, 7)} changed, or the thread's file: it needs a new approved verdict naming the thread` };
  return { fix };
}

/**
 * The ruling kept for the thread while its last event is still the one at `lastAt`, else Solomon's, kept when it is one of `waits` (the ones that leave the thread to a person);
 * null with neither. A line kj cannot read may be the kept one, and a new answer could close the thread: he is not asked, and `{ unreadable }` says why it waits for a person.
 */
async function rulingOn(ctx, thread, lastAt, { waits, ...asked }) {
  const { records: rulings, unreadable } = readRulings(ctx);
  const kept = rulings.findLast((rule) => rule.thread === thread.id && rule.lastAt === lastAt && waits.includes(rule.ruling)) ?? null;
  if (kept || !ctx.askSolomon) return kept;
  if (unreadable.length > 0) return { unreadable: `kj cannot read ${unreadable.join(", ")} of ${rulingsFile(ctx)}, and Solomon's ruling on this thread may be there: once every line it cannot read is deleted, the next kj pr asks Solomon again` };
  const ruled = await ctx.askSolomon({ thread, ...asked });
  // String: his answer may bring a reasoning that is no text, and kj must be able to read every line it writes
  if (waits.includes(ruled.ruling)) appendRecord(rulingsFile(ctx), JSON.stringify({ thread: thread.id, lastAt, ruling: ruled.ruling, reasoning: String(ruled.reasoning) }));
  return ruled;
}

/** Posts the reply from a file once the privacy scan passes (a hit throws, naming its type, never the value); returns why it failed, or null: only null is success. */
async function postReply(ctx, thread, body) {
  const hits = scanText(body).filter((hit) => hit.severity === "block");
  if (hits.length > 0) throw new Error(`the reply to thread ${thread.id} was not posted: the privacy scan found ${[...new Set(hits.map((hit) => hit.type))].join(", ")}`);
  if (!Number.isSafeInteger(thread.commentId)) return "its first comment has no id to reply to";
  const dir = mkdtempSync(join(tmpdir(), "kj-thread-")), file = join(dir, "REPLY.md");
  try {
    writeFileSync(file, body);
    const res = await ctx.run("gh", ["api", `repos/{owner}/{repo}/pulls/${ctx.pr}/comments/${thread.commentId}/replies`, "-F", `body=@${file}`], { cwd: ctx.projectDir });
    return res.exitCode === 0 ? null : outputOf(res);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const movedWhy = (ctx) => `the pull request's head moved from ${ctx.prHead.slice(0, 7)} to ${ctx.movedTo.slice(0, 7)} while kj was settling its threads: this one stays open, and the next run weighs it again at the new head`;

/** Null while the PR's head on GitHub is still the one kj weighed the threads at, else why the thread stays open; a move sticks, so no thread left is weighed at a head that is gone. */
async function headMoved(ctx) {
  if (!ctx.movedTo) {
    const now = await pushedHead(ctx.projectDir, ctx.pr, ctx.run);
    if (now !== ctx.prHead) ctx.movedTo = now;
  }
  return ctx.movedTo ? movedWhy(ctx) : null;
}

/** Replies (unless kj's own record says it did, with the same marker) and resolves, each only while the pushed head is the one kj weighed the thread at; returns why the thread stays open, or null. */
async function answer(ctx, thread, text, marker) {
  const record = JSON.stringify({ thread: thread.id, marker });
  if (!linesOf(repliesFile(ctx)).includes(record)) {
    const moved = await headMoved(ctx); // a push since kj weighed the thread may have undone its fix
    if (moved) return moved;
    const failed = await postReply(ctx, thread, `${text}\n\n${marker}`);
    if (failed !== null) return `the reply failed: ${failed}`;
    appendRecord(repliesFile(ctx), record);
    ctx.answered += 1;
  }
  const movedSince = await headMoved(ctx); // right before resolving: the reply, or Solomon's ruling before it, gave a push time to land
  if (movedSince) return movedSince;
  const res = await ctx.run("gh", ["api", "graphql", "-f", `query=${RESOLVE}`, "-f", `threadId=${thread.id}`], { cwd: ctx.projectDir });
  if (res.exitCode !== 0) return `resolving it failed: ${outputOf(res)}`;
  ctx.resolved += 1;
  return null;
}

/** A disputed thread, never a security finding (weigh keeps those open): Solomon rules; returns why it stays open, or null. */
async function settleDispute(ctx, thread, side, { lastAt, waits = ["human"], ...positions }) {
  const ruled = await rulingOn(ctx, thread, lastAt, { waits, ...positions });
  if (!ruled) return "disputed, and no Solomon to rule on it";
  if (ruled.unreadable) return `waiting for a person, ${ruled.unreadable}`;
  const { ruling, reasoning, same_ai: sameAi } = ruled;
  if (ruling === "approve") return answer(ctx, thread, [`Solomon ruled for the ${side}`, sameAi && ` (${sameAi})`, `: ${reasoning}`].filter(Boolean).join(""), MARKER("ruling", ctx.prHead));
  if (ruling === "reject") return `Solomon ruled against the ${side}, back to it: ${reasoning}`;
  if (ruling === "human") return `waiting for a person, Solomon could not settle it: ${reasoning}`;
  throw new Error(`Solomon ruled ${ruling} on thread ${thread.id}: only approve, reject or human settle it`);
}

/** HU-6351: confirmed by the reviewer, the thread is answered and resolved; while its comment stands it goes back to its side, until the last round of disagreement takes it to Solomon with both positions. */
async function settleReviewed(ctx, thread, side, { said, review }) {
  if (review.unread) return review.unread;
  if (!review.stands) {
    const text = said.commit ? `Already fixed in ${said.commit.slice(0, 7)}, proved by ${said.test}. The reviewer confirmed it: ${review.reason}` : `The reviewer agrees with the ${side}: ${review.reason}`;
    return answer(ctx, thread, text, said.commit ? MARKER("fixed", said.commit) : MARKER("agreed", ctx.prHead));
  }
  const rounds = openRounds(ctx, thread.id).length;
  const ruled = readRulings(ctx).records.some((rule) => rule.thread === thread.id && rule.lastAt === said.at); // kept, so it is told again and never asked again
  if (!ruled && rounds < SOLOMON_AFTER_REJECTIONS) return `the reviewer says that the comment still stands (round ${rounds} of ${SOLOMON_AFTER_REJECTIONS}), back to the ${side}: ${review.reason}`;
  const why = await settleDispute(ctx, thread, side, { lastAt: said.at, waits: KEPT, position: positionOf(said), reviewerPosition: review.reason });
  if (why === null) appendRecord(reviewsFile(ctx), JSON.stringify({ thread: thread.id, lastAt: said.at, stands: false, reason: "Solomon ruled for the side", head: ctx.prHead, ruled: true })); // the count starts again
  return why;
}

/** HU-6393: a thread neither side can fix, never a security finding: Solomon rules whether it holds. One that does, or that he cannot settle, waits for a person with every reason. */
async function settleRefused(ctx, thread, { refusals, lastAt }) {
  const said = reasonsText(refusals);
  const waits = `waiting for a person, neither side can fix it. ${said.replaceAll("\n", ". ")}`;
  const ruled = await rulingOn(ctx, thread, lastAt, { waits: KEPT, position: said, refusedByBoth: true });
  if (!ruled) return `${waits}. There is no Solomon to rule on it`;
  if (ruled.unreadable) return `${waits}. ${ruled.unreadable}`;
  const { ruling, reasoning, same_ai: sameAi } = ruled;
  if (ruling === "approve") return answer(ctx, thread, ["Solomon ruled that this thread does not hold", sameAi && ` (${sameAi})`, `: ${reasoning}`].filter(Boolean).join(""), MARKER("ruling", ctx.prHead));
  if (ruling === "reject") return `${waits}. Solomon ruled that the thread holds: ${reasoning}`;
  if (ruling === "human") return `${waits}. Solomon could not settle it: ${reasoning}`;
  throw new Error(`Solomon ruled ${ruling} on thread ${thread.id}: only approve, reject or human settle it`);
}

/** Why the commit an already-fixed answer names does not count, or null: it must be on the branch as GitHub has it now. */
async function commitGone(ctx, commit) {
  const res = commit ? await ctx.run("git", ["-C", ctx.projectDir, "merge-base", "--is-ancestor", commit, ctx.prHead], { cwd: ctx.projectDir }) : { exitCode: 0 };
  return res.exitCode === 0 ? null : `its answer names commit ${commit.slice(0, 7)}, which is not on the pushed branch: it has to be answered again`;
}

/** What the thread comes to before anyone is asked: `why` it stays open, its `fix`, both sides' refusal (`refused`), or the answer the side `said`. */
async function weigh(ctx, thread, { side, head, at }, { said, refusals }) {
  if (securityReason({ description: thread.body ?? "" })) return { security: true, why: "a security finding: kj never resolves it, a verdict naming it does not show it fixed; a person checks the fix and resolves it" }; // first: a verdict naming it, the reviewer or a ruling would close it
  if (!SHA.test(head)) return { why: "its hand-over names no commit to start from" };
  const { fix, why } = await fixOf(ctx, head, thread);
  if (fix) return { fix };
  if (said) return { said, why: await commitGone(ctx, said.commit) };
  if (refusedByBoth(refusals)) return { refused: true };
  return { why: refusedSince(refusals, { side, at }) ? `the ${side} cannot fix it, so it goes to the ${otherSide(side)}: ${refusals[side].reason}` : why };
}

async function settleOne(ctx, { thread, side, weighed, refusals, lastAt }, review) {
  const { security, why, fix, refused, said } = weighed;
  if (ctx.movedTo && !security) return movedWhy(ctx); // weighed at a head that is gone, it would say nothing of the new one (nor ask Solomon for a ruling kj could not use)
  if (why) return why;
  if (fix) return answer(ctx, thread, `Fixed in ${fix.sha.slice(0, 7)}: ${fix.header}.`, MARKER("fixed", fix.sha));
  if (refused) return settleRefused(ctx, thread, { refusals, lastAt });
  if (ctx.askReviewer) return settleReviewed(ctx, thread, side, { said, review });
  return said.commit ? "answered as already fixed, and there is no reviewer to confirm it" : settleDispute(ctx, thread, side, { position: said.position, lastAt });
}

/**
 * Settles each open thread of the PR handed over to a side (a card event `{ threads: [{ id, side }], head }`); one never handed
 * over is not answered, nor a security finding (it stays open for a person). Returns `{ answered, resolved, open: [{ id, url, side, why }] }`.
 * HU-6351: `askReviewer({ prompt })` is called once at most, with every thread that has a new answer of its side; without it a dispute goes straight to Solomon.
 */
export async function settleThreads({ projectDir, cardId, pr, author, run = runCommand, askSolomon = null, askReviewer = null }) {
  const events = readCardEvents(projectDir, cardId), handed = handOvers(events);
  // A fix that changes the commented line leaves its thread outdated, and still unresolved: those are read too.
  const threads = (await openThreads({ projectDir, pr, author, run, outdated: true })).filter((thread) => handed.has(thread.id));
  const ctx = { projectDir, cardId, pr, run, askSolomon, askReviewer, answered: 0, resolved: 0, movedTo: null, prHead: threads.length > 0 ? await pushedHead(projectDir, pr, run) : null };
  const cases = [];
  for (const thread of threads) {
    const hand = handed.get(thread.id), refusals = refusalsOf(events, thread.id), said = answerAfter(events, hand.at, thread.id);
    const next = !said && refusedSince(refusals, hand) ? otherSide(hand.side) : hand.side; // HU-6393: the side it goes to next
    cases.push({ thread, side: hand.side, next, refusals, lastAt: lastEventAt(events, hand.at, thread.id), weighed: await weigh(ctx, thread, hand, { said, refusals }) });
  }
  const answers = cases.filter(({ weighed }) => weighed.said && !weighed.why).map(({ thread, side, weighed }) => ({ thread, side, answer: weighed.said }));
  const reviews = askReviewer ? await reviewAnswers(ctx, answers, headMoved) : new Map();
  const open = [];
  for (const one of cases) {
    const why = await settleOne(ctx, one, reviews.get(one.thread.id));
    if (why) open.push({ id: one.thread.id, url: one.thread.url, side: one.next, why });
  }
  return { answered: ctx.answered, resolved: ctx.resolved, open };
}
