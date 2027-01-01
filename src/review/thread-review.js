// HU-6351: the reviewer checks, in one review per run, every handed-over thread with a new answer of its side: already fixed by a commit, or a dispute of
// the comment. It sees each comment with that answer, the commits' diffs and, at the pushed head, the commented files and the tests the answers name; kj
// keeps what it says of each answer.
import { relative } from "node:path";
import { dataBlock } from "../hu/role-answer.js";
import { cardEventsFile, readCardEvents } from "../hu/card-events.js";
import { printable } from "../trust/sensitive.js";
import { DIFF_CLIP_CHARS } from "../prompts/diff-clip.js";
import { escapeRegExp } from "../utils/escape-regexp.js";
import { agentAnswerText, parseMaybeJsonString } from "./parser.js";
import { appendRecord, readReviews, reviewsFile } from "./thread-records.js";

const PROMPT_CHARS = 90_000; // of comments, answers, diffs and files in the whole prompt; each one takes DIFF_CLIP_CHARS at most
const INTRO = [
  "You are the reviewer of a pull request. Each review thread below was handed to a side (the coder or the tester), which answers that a commit already fixes it, or disputes the comment.",
  "Judge each thread on its own, against the code at the pushed head: does its comment still stand? For an already-fixed answer, check that the commit solves it, that the code still has the fix and that the test named proves it. For a dispute, check whether the side is right.",
  'Answer only with one JSON object, with one entry per thread: {"threads":[{"id":"<thread id>","stands":true|false,"reason":"<why>"}]}. "stands": true = the comment still holds and the side must deal with it; false = it is solved, or it does not hold. Always give the reason.',
  "When something left out of this prompt keeps you from judging a thread, read it where the note under the cut text says, or in the repository; if you still cannot tell, leave that thread out of your answer.",
];

/** The most that each block's text may take: DIFF_CLIP_CHARS, or less until all of them fit the prompt. A long text is cut, and none takes the room of another. */
function limitOf(blocks) {
  let limit = DIFF_CLIP_CHARS;
  while (blocks.reduce((sum, { body }) => sum + Math.min(body.length, limit), 0) > PROMPT_CHARS) limit -= 1;
  return limit;
}

/** A data block for the prompt, its `head` whole and its `body` up to `limit`, and after it what was left out and its `source`, if anything: never cut in silence. Its own `note`, when it has one, goes last. */
function fitted({ heading, name, head = "", body, what, source, note }, limit) {
  const shown = body.slice(0, limit);
  const cut = shown.length < body.length && `${body.length - shown.length} of the ${body.length} characters of "${heading}" did not fit and were left out; the cut is kj's. The whole text: ${source}`;
  return [dataBlock(heading, name, head + shown, what), ...[cut, note].filter(Boolean).map((text) => `NOTE FROM KJ: ${text}`)].join("\n");
}

const gitShow = async (ctx, ...args) => {
  const res = await ctx.run("git", ["-C", ctx.projectDir, "show", "--no-color", "--no-ext-diff", "--no-textconv", "--no-show-signature", ...args], { cwd: ctx.projectDir });
  return res.exitCode === 0 ? res.stdout ?? "" : `(git could not read it: ${String(res.stderr ?? "").trim()})`;
};

/** Those of `files` that `text` names by their whole path, never by a part of a longer one: the longest is tried first. A "./" may come before it, and the dot that ends a sentence after it. */
function filesNamedIn(text, files) {
  const held = files.filter((path) => text.includes(path)).toSorted((a, b) => b.length - a.length);
  if (!held.length) return [];
  // eslint-disable-next-line security/detect-non-literal-regexp -- every path in it is escaped
  const whole = new RegExp(String.raw`(?<![\p{L}\p{N}_/.-])(?:\./)?(${held.map(escapeRegExp).join("|")})(?!\.?[\p{L}\p{N}_/-])`, "gu");
  return [...text.matchAll(whole)].map(([, path]) => path);
}

/** Each of `pending` with its `tests`, the files of the pushed head that its already-fixed answer names; when there is none, its `note` says why. A dispute names none. */
async function withTests(ctx, pending) {
  const res = await ctx.run("git", ["-C", ctx.projectDir, "ls-tree", "-r", "-z", "--name-only", "--full-tree", ctx.prHead], { cwd: ctx.projectDir });
  const listed = res.exitCode === 0;
  const files = listed ? (res.stdout ?? "").split("\0").filter(Boolean) : [];
  const missing = listed
    ? `this answer names no file of the pushed head ${ctx.prHead}, so there is no test file to show for it`
    : `git could not list the files of the pushed head ${ctx.prHead}, so the test file this answer names is not shown: ${printable(String(res.stderr ?? "").trim())}`;
  return pending.map((one) => {
    if (!one.answer.commit) return { ...one, tests: [] };
    const tests = filesNamedIn(one.answer.test, files);
    return { ...one, tests, note: tests.length ? null : missing };
  });
}

/** What the side answered, in words: the reviewer reads it, and Solomon after it. */
export const positionOf = (answer) => answer.position ?? `It is already fixed in commit ${answer.commit}. The test that proves it: ${answer.test}`;

/** A thread's comment, after its id, file, line and author, and the answer of its side, with its `note`: a block each, so a long comment never hides the answer nor passes for it. */
function threadBlocks({ projectDir, cardId }, { thread, side, answer, note }) {
  const facts = [`id: ${thread.id}`, ...["path", "line", "author"].map((key) => `${key}: ${printable(JSON.stringify(thread[key] ?? null))}`)];
  const events = relative(projectDir, cardEventsFile(projectDir, cardId)); // no local folders: the reviewer may quote it in its reason, which kj posts on the pull request
  return [
    { heading: `Thread ${thread.id}: the comment`, name: "comment", head: `${facts.join("\n")}\n\n`, body: thread.body ?? "", what: "a review comment, after its file, line and author, all written by others", source: thread.url ?? "the pull request" },
    { heading: `Thread ${thread.id}: the ${side}'s answer`, name: "answer", body: positionOf(answer), what: `what the ${side} answers to that comment`, source: `the last line of ${events} whose "${answer.commit ? "alreadyFixed" : "dispute"}" names this thread`, note },
  ];
}

/** The one prompt for every pending thread; a commit or a file that several name is shown once. */
async function reviewPrompt(ctx, answered) {
  const pending = await withTests(ctx, answered);
  const blocks = pending.flatMap((one) => threadBlocks(ctx, one));
  for (const sha of new Set(pending.map(({ answer }) => answer.commit).filter(Boolean))) {
    blocks.push({ heading: `The diff of commit ${sha}`, name: "commit", body: await gitShow(ctx, "--format=", sha), what: "what the commit changed", source: `git show ${sha}` });
  }
  for (const path of new Set(pending.flatMap(({ thread, tests }) => [thread.path, ...tests]).filter(Boolean))) {
    const named = printable(JSON.stringify(path));
    blocks.push({ heading: `The file ${named} at the pushed head ${ctx.prHead}`, name: "file", body: await gitShow(ctx, `${ctx.prHead}:${path}`), what: "a commented file, or one that an answer names as its test", source: `git show ${ctx.prHead}:${named}` });
  }
  const limit = limitOf(blocks);
  return [...INTRO, ...blocks.map((block) => fitted(block, limit))].join("\n\n");
}

/** The reviewer's word on each thread, by id; one it answers twice, or with no stands or no reason, has none. */
function verdictsIn(output) {
  const said = parseMaybeJsonString(agentAnswerText(String(output ?? "")))?.threads;
  const readable = (one) => typeof one?.stands === "boolean" && typeof one.reason === "string" && one.reason.trim();
  return new Map([...Map.groupBy(Array.isArray(said) ? said : [], (one) => one?.id)].filter(([, given]) => given.length === 1 && readable(given[0])).map(([id, [{ stands, reason }]]) => [id, { stands, reason: reason.trim() }]));
}

async function askOnce(ctx, pending) {
  try {
    const answer = await ctx.askReviewer({ prompt: await reviewPrompt(ctx, pending) });
    return answer?.ok ? { verdicts: verdictsIn(answer.output), why: "it gave no readable answer about it" } : { verdicts: new Map(), why: answer?.error || "it gave no answer" };
  } catch (err) { return { verdicts: new Map(), why: err.message }; }
}

/**
 * What the reviewer says of each of `weighed` (`{ thread, side, answer }`), by thread id: `{ stands, reason }`, or `{ unread }` with why there is none. An answer it already
 * judged is not asked again: one it turned down for good, one it confirmed while the head is the same. Nothing is kept of a review that a push overtook (`moved`).
 */
export async function reviewAnswers(ctx, weighed, moved) {
  const { records, unreadable } = readReviews(ctx), said = new Map(), pending = [];
  for (const one of weighed) {
    const kept = records.findLast((record) => record.thread === one.thread.id && record.lastAt === one.answer.at && !record.ruled && (record.stands || record.head === ctx.prHead));
    if (kept) said.set(one.thread.id, kept);
    else if (unreadable.length) said.set(one.thread.id, { unread: `waiting for a person, kj cannot read ${unreadable.join(", ")} of ${reviewsFile(ctx)}, and what the reviewer said of this thread may be there: once every line it cannot read is deleted, the next kj pr asks it` });
    else pending.push(one);
  }
  if (!pending.length) return said;
  const { verdicts, why } = await askOnce(ctx, pending);
  if (await moved(ctx)) return said; // the caller says it of every thread left
  for (const { thread, answer } of pending) {
    const verdict = verdicts.get(thread.id);
    if (verdict) appendRecord(reviewsFile(ctx), JSON.stringify({ thread: thread.id, lastAt: answer.at, ...verdict, head: ctx.prHead }));
    said.set(thread.id, verdict ?? { unread: `waiting for the reviewer's check, the next kj pr asks it again: ${why}` });
  }
  return said;
}

/** For the side that takes the threads `ids` back: why kj refused its last already-fixed answer, or the reviewer's reason when that came later; "" with neither. */
export function returnedReasons({ projectDir, cardId, ids }) {
  const events = readCardEvents(projectDir, cardId), { records } = readReviews({ projectDir, cardId });
  const lines = ids.flatMap((id) => {
    const at = events.findLastIndex((event) => event.refusedFixed?.some((one) => one.finding === id));
    const review = records.findLast((record) => record.thread === id && record.stands);
    if (review && review.lastAt > at) return [`- thread ${id}: the reviewer says that the comment still stands: ${review.reason}`];
    return at < 0 ? [] : [`- thread ${id}: kj refused the answer that it is already fixed: ${events[at].refusedFixed.find((one) => one.finding === id).problem}`];
  });
  return lines.length ? `\n${dataBlock("Why threads you answered come back", "returned", lines.join("\n"), "what the reviewer, or kj, said of the last answer")}` : "";
}
