/**
 * KJC-TSK-1088: CI proof that every commit of a PR carries its cross-AI
 * verdict, so skipping the pre-commit hook (--no-verify) cannot leave a commit
 * unreviewed. It reads the review kj review --publish-pr posted for the PR's
 * head, written by a member of the repo, and recomputes the hash of the diff
 * each commit brought: a listed hash that no longer matches is no proof.
 */
import { runCommand } from "../utils/process.js";
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { diffHash } from "./verdict-store.js";
import { commitFiles, MARKER, SONAR_MARKS, prBaseLayout, prBaseRef } from "./publish-pr.js";
import { trustedReviews, canWriteRepo } from "./trusted-review.js";
import { setTimeout as delay } from "node:timers/promises";
import { judgeAutomaticReview, BOT } from "./automatic-review.js";
import { isCodexStateComment, parseCodexState } from "./codex-state.js";
import { commitBaseline, isAutomaticMerge, rangeBaseline } from "./merge-scope.js";
import { verifiedSupervisorFiles } from "../policy/supervisor-verify.js";
import { isSealCommit, sealJudgeBase } from "./seal-commit.js";
import { isRosterCommit } from "./roster-commit.js";
import { sonarSourcesOf } from "./sonar-requirement.js";
import { unresolvedThreadProblems } from "./review-threads.js";
import { readFootprint } from "./codex-footprint.js";
import { KJ_INSTALL, KJ_REQUIRED_FROM } from "../harden/kj-required.js";

// The marker of a kj review for any head: what MARKER writes up to the head itself.
const MARKER_PREFIX = MARKER("\0").split("\0")[0];
// One line per commit, as publish-pr writes it: - `<sha7>` headline: approved by X (diff <hash12>)... · sonar <proof>;
// HU-5937: one judged with the commits on top of it names the last: ...approved by X together with the commits up to `<sha7>` (diff...
// HU-6379: and, when it judged them without what their merges bring of the base, the tree it judged them from: ...(diff <hash12>), without...
const LISTED = /^- `([0-9a-f]{7})` .*?(?:up to `([0-9a-f]{7})` )?\(diff ([0-9a-f]{12})\)(?:, without what the base brings, from tree ([0-9a-f]{12}))?(.*)$/gm;
// HU-4046: the marks that prove code was analysed, or that a human granted the Sonar rule.
const PROVED = [SONAR_MARKS.pass, SONAR_MARKS.granted];
const NO_SONAR = "its verdict carries no Sonar proof: run kj review --staged with Sonar up, then kj review --publish-pr";
// HU-4774: the automatic AI reviews verify-pr can judge when a PR has no kj review.
const AUTOMATIC_REVIEWS = new Set(["codex-state"]);
// HU-5992: from this instant (a date-only ISO string is midnight UTC) the automatic review no longer counts.
const KJ_REQUIRED_AT = Date.parse(KJ_REQUIRED_FROM);
const KJ_REQUIRED_NOTICE = `from ${KJ_REQUIRED_FROM} a kj review is required and the automatic AI review no longer counts in its place; without kj, ${KJ_INSTALL}`;
// HU-5993: a PR from a fork or a bot gets its kj review from a member; its author never needs kj.
const OUTSIDER_NOTICE = `from ${KJ_REQUIRED_FROM} a pull request from a fork or a bot fails without a kj review: one published by a member with write access is required; its author does not need kj`;
const outsiderRequired = (pr) => `since ${KJ_REQUIRED_FROM} a pull request from a fork or a bot needs a kj review published by a member with write access; its author does not need kj. A member publishes it: gh pr checkout ${pr}, then kj review --range <sha>~1..<sha> for each commit, then kj review --publish-pr ${pr}`;
/** HU-5993: whether the PR comes from a fork or a bot, who hold no kj verdicts of their own. */
const isOutsider = (info) => info.isCrossRepository === true || info.author?.is_bot === true;
// HU-4787: how often the PR comments are re-read while waiting for the bot.
const POLL_MS = 30_000;
// HU-5197: what may still become a review of the head, and how long it is waited for.
const UNSETTLED = new Set(["other-commit", "in-progress"]);
const FOOTPRINT_MINUTES = 5;

/**
 * The lines the kj reviews list for each commit, each one once. HU-5937: all of them, as which one proves the commit is known only once its
 * span and hash are checked (holdingLines): an older review may list it judged up to a commit a rebase or a force-push has replaced.
 */
function listedCommits(kjReviews) {
  const listed = new Map();
  for (const m of kjReviews.flatMap((r) => [...r.body.matchAll(LISTED)])) {
    const entry = { hash: m[3], upTo: m[2] ?? null, baseline: m[4] ?? null, proved: PROVED.some((mark) => m[5].endsWith(mark)) };
    const lines = listed.get(m[1]) ?? [];
    const same = (line) => line.hash === entry.hash && line.upTo === entry.upTo && line.baseline === entry.baseline && line.proved === entry.proved;
    if (!lines.some(same)) listed.set(m[1], [...lines, entry]);
  }
  return listed;
}

/**
 * Whether a commit touches code, by the extension rule and config the commit gate uses. HU-6057: measured from the
 * commit itself, never from what the published review says: a merge by what it adds over git's automatic merge.
 * HU-5937: with `span`, a range its verdict judged (`from`..`to`), measured over that range.
 * HU-6153: given the PR's `head`, a source file its tree no longer holds is not code to prove (commitFiles, as publish-pr reads it).
 */
export async function touchesCode(projectDir, sha, run, config, layout, base, span = null, head = "") {
  const { from } = span ?? (await commitBaseline(projectDir, sha, run));
  const { files, generated } = await commitFiles(projectDir, span?.to ?? sha, run, base, from, head);
  return sonarSourcesOf({ config, files, generated, layout }).length > 0;
}

/**
 * HU-5937: whether a line needs its Sonar proof: the commit touches code or, judged up to a later one (`span`, null for none), that range does.
 * HU-6153: only code the PR's `head` still holds counts.
 */
async function needsSonarProof(projectDir, sha, span, { run, config, layout, base, head }) {
  if (await touchesCode(projectDir, sha, run, config, layout, base, null, head)) return true;
  return span !== null && touchesCode(projectDir, sha, run, config, layout, base, span, head);
}

/**
 * HU-5937: what the line of commit `i` judged: its own diff or, naming the commit it was judged up to, the range from its parent to that
 * other commit of the PR on top of it, in any order gh lists them (null when none is), whose review was shown the commit's own diff too.
 */
async function listedSpan(projectDir, commits, i, upTo, run) {
  const sha = commits[i].oid;
  if (!upTo) return { from: `${sha}^`, to: sha };
  const to = commits.find((c, j) => j !== i && c.oid.startsWith(upTo))?.oid;
  if (!to) return null;
  return (await run("git", ["-C", projectDir, "merge-base", "--is-ancestor", sha, to])).exitCode === 0 ? { from: `${sha}^`, to } : null;
}

/**
 * HU-6379: `span` as a line judged it: whole or, naming a baseline, from the tree git gives for it with the PR's `base`; null when that is
 * another tree now, as for publish-pr: what the verdict left out is not in that base.
 */
async function scopedSpan(projectDir, span, baseline, base, run) {
  if (!baseline) return span;
  const from = await rangeBaseline(projectDir, span, base, run);
  return from.startsWith(baseline) ? { ...span, from } : null;
}

/**
 * HU-5937: the `lines` listed for commit `i` that prove it was reviewed, each with the span it judged (scopedSpan): its span holds (listedSpan)
 * and its hash matches. Every line is tried, as an older one may name a range end a rebase or a force-push replaced; each span is hashed once.
 * HU-6379: a line that names a baseline matches, once that baseline holds, by the hash of its whole span, the one publish-pr writes, or of what it judged.
 */
async function holdingLines(projectDir, commits, i, lines, base, run) {
  const hashes = new Map();
  const matches = async (span, hash) => {
    const ends = `${span.from}..${span.to}`;
    if (!hashes.has(ends)) hashes.set(ends, await hashesOf(projectDir, span, run));
    return hashes.get(ends).has(hash);
  };
  const holding = [];
  for (const line of lines) {
    const whole = await listedSpan(projectDir, commits, i, line.upTo, run);
    const span = whole && (await scopedSpan(projectDir, whole, line.baseline, base, run));
    if (span && ((await matches(whole, line.hash)) || (await matches(span, line.hash)))) holding.push({ line, span });
  }
  return holding;
}

/** HU-4046 + HU-5937: whether one of the `holding` lines meets its Sonar requirement: it carries its proof, or what it judged needs none. */
async function sonarMet(projectDir, sha, holding, ctx) {
  if (holding.some(({ line }) => line.proved)) return true;
  // HU-6379: each span once: lines up to the same commit may have judged it whole or from a baseline.
  const judged = new Map(holding.map(({ line, span }) => [`${line.upTo} ${span.from}`, line.upTo ? span : null]));
  for (const span of judged.values()) if (!(await needsSonarProof(projectDir, sha, span, ctx))) return true;
  return false;
}

async function json(run, args, cwd) {
  const res = await run("gh", args, { cwd });
  if (res.exitCode !== 0) throw new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${(res.stderr || res.stdout || "").trim()}`);
  return JSON.parse(res.stdout || "null");
}

// KJC-BUG-0386: git abbreviates the object ids of the index lines by the clone's object
// count (or core.abbrev, 4 up to the full 40), so the publisher and CI may print the
// same diff with ids of other lengths.
const ABBREVS = Array.from({ length: 37 }, (_, i) => i + 4);

/** The diff hashes of what a listed line judged (listedSpan) under every abbreviation git may have used where it was reviewed. */
async function hashesOf(projectDir, { from, to }, run) {
  const hashes = new Set();
  for (const n of ABBREVS) {
    const res = await run("git", ["-C", projectDir, "diff", SUBMODULE_DIFF_ARG, `--abbrev=${n}`, from, to]);
    if (res.exitCode !== 0) throw new Error(`git diff ${to.slice(0, 7)} failed: ${(res.stderr || "").trim()}`);
    hashes.add(diffHash(res.stdout).slice(0, 12));
  }
  return hashes;
}

/**
 * HU-4774: the judge's problems with the PR's automatic review. gh lists at most 100 files of a
 * PR, so a PR that changes more cannot prove it leaves the workflows alone: it never counts.
 */
async function automaticReviewProblems({ projectDir, pr, run, info, wait }) {
  const files = (info.files ?? []).map((f) => String(f.path));
  if (files.length !== info.changedFiles) return [`gh lists ${files.length} of its ${info.changedFiles} changed files, so the automatic review cannot count; get a kj review`];
  const read = async () => {
    const res = await run("gh", ["api", "--paginate", `repos/{owner}/{repo}/issues/${pr}/comments`, "--jq", ".[] | {body, user: {login: .user.login}}"], { cwd: projectDir });
    if (res.exitCode !== 0) throw new Error(`gh api comments failed: ${(res.stderr || res.stdout || "").trim()}`);
    return (res.stdout || "").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  };
  const { value: comments, timedOut } = await pollUntil({ read, settled: (rows) => botSettled(rows, info.headRefOid), ...wait });
  const canWrite = (login) => canWriteRepo(login, { projectDir, run });
  const judged = await judgeAutomaticReview({ comments, head: info.headRefOid, files, prAuthor: String(info.author?.login ?? ""), canWrite });
  const waited = timedOut ? [`waited ${wait.minutes} minute(s) and the bot has not reviewed the head ${info.headRefOid.slice(0, 7)}`] : [];
  return [...judged.problems, ...waited];
}

/** Whether the bot's last codex-state comment is settled: of the head, or unreadable (the judge fails it closed). */
function botSettled(comments, head) {
  const last = comments.findLast((c) => c?.user?.login === BOT && isCodexStateComment(c.body));
  if (!last) return false;
  try {
    const { state } = parseCodexState(last.body);
    return state.reviewed.head === head && state.observedHead === head;
  } catch {
    return true;
  }
}

/**
 * HU-4787: re-reads every POLL_MS until what it read is settled or the deadline passes; the last
 * sleep ends at the deadline, never past it. With no minutes it reads once.
 */
async function pollUntil({ read, settled, minutes = null, sleep, now }) {
  const deadline = minutes === null ? 0 : now() + minutes * 60_000;
  for (;;) {
    const value = await read();
    if (minutes === null || settled(value)) return { value, timedOut: false };
    const left = deadline - now();
    if (left <= 0) return { value, timedOut: true };
    await sleep(Math.min(POLL_MS, left));
  }
}

/** HU-5197: the Codex app's footprint on the head, never a problem by itself: the bot may not rewrite its comment when a thread is resolved. */
async function codexFootprint({ projectDir, pr, run, head, sleep, now }) {
  const read = () => readFootprint({ projectDir, pr, head, run });
  const { value } = await pollUntil({ read, settled: ({ state }) => !UNSETTLED.has(state), minutes: FOOTPRINT_MINUTES, sleep, now });
  const sha = head.slice(0, 7);
  return value.state === "reviewed" ? { ok: true, sha } : { ok: false, sha, why: value.why };
}

/**
 * The problems of a PR with no kj review by a member; the automatic review, when asked for, may cover
 * it before KJ_REQUIRED_AT (HU-5992). From then on it is neither read nor waited for, and the date is
 * checked again after the wait, which may cross it.
 */
async function noKjReviewProblems({ projectDir, pr, run, info, automaticReview, rejected, wait }) {
  const pastCutover = () => wait.now() >= KJ_REQUIRED_AT;
  // HU-5993: a fork or a bot passes until the date, the automatic review neither read nor waited for.
  if (isOutsider(info)) return pastCutover() ? [outsiderRequired(pr), ...rejected] : [];
  const missing = `no kj review published by a member: run kj review --publish-pr ${pr}`;
  if (!automaticReview) return [missing, ...rejected];
  const required = `a kj review is required since ${KJ_REQUIRED_FROM} and the automatic AI review no longer counts in its place: run kj review --publish-pr ${pr}; without kj, ${KJ_INSTALL}`;
  if (pastCutover()) return [required, ...rejected];
  const automatic = await automaticReviewProblems({ projectDir, pr, run, info, wait });
  if (pastCutover()) return [required, ...rejected];
  return automatic.length === 0 ? [] : [missing, ...automatic.map((p) => `automatic review: ${p}`), ...rejected];
}

/** What lets a PR with no kj review pass: the grace of a fork or a bot (HU-5993), or the automatic review. */
function coveredBy(info, rejected) {
  if (isOutsider(info)) return { outsider: true, notice: [OUTSIDER_NOTICE, ...rejected].join("; ") };
  return { automaticReview: true, notice: KJ_REQUIRED_NOTICE };
}

// The review states that set or lift a change request; COMMENTED and PENDING change nothing.
const DECISIVE_STATES = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

// HU-4920 (#4891): one problem per reviewer whose latest decisive review (oldest first) requests changes.
function changesRequested(reviews) {
  const latest = new Map();
  for (const r of reviews) {
    const login = r.user?.login;
    // A Map keeps each login where it first appeared, even when its state changes later.
    if (DECISIVE_STATES.has(r.state)) latest.set(login, r.state);
  }
  return [...latest]
    .filter(([, state]) => state === "CHANGES_REQUESTED")
    .map(([login]) => `${login} requested changes and has not approved since: it is resolved when they approve again or the review is dismissed with a reason`);
}

/**
 * @param {{automaticReview?: "codex-state" | null}} options HU-4774: the automatic AI review that
 *   may cover a PR with no kj review by a member, before KJ_REQUIRED_FROM and with a notice of that
 *   date (HU-5992); null (the default) never reads it.
 * @param {{waitAutomatic?: number | null}} options HU-4787: minutes (integer 1..60) to wait for the bot
 *   to review the head, polling every 30 s; needs automaticReview. sleep(ms) and now() are injectable.
 * @returns {Promise<{ok: boolean, commits: number, problems: string[], sealCommits?: string[], automaticReview?: true, outsider?: true, notice?: string, footprint?: {ok: boolean, sha: string, why?: string}}>}
 */
export async function verifyPrReview({ projectDir, pr, run = runCommand, sealed = null, config = {}, automaticReview = null, waitAutomatic = null, sleep = delay, now = Date.now }) {
  if (automaticReview !== null && !AUTOMATIC_REVIEWS.has(automaticReview)) {
    throw new Error(`unknown automatic review format ${automaticReview}: the known one is ${[...AUTOMATIC_REVIEWS].join(", ")}`);
  }
  if (waitAutomatic !== null && automaticReview === null) throw new Error("waitAutomatic needs an automatic review format (--automatic-review)");
  if (waitAutomatic !== null && !(Number.isInteger(waitAutomatic) && waitAutomatic >= 1 && waitAutomatic <= 60)) {
    throw new Error(`waitAutomatic ${waitAutomatic} is not an integer from 1 to 60 minutes`);
  }
  const wait = { minutes: waitAutomatic, sleep, now };
  const info = await json(run, ["pr", "view", String(pr), "--json", "headRefOid,commits,baseRefName,author,files,changedFiles,isCrossRepository"], projectDir);
  const commits = info.commits ?? [];
  const layout = await prBaseLayout(projectDir, info);
  // One review per line, every page: --slurp is missing from the gh that distros ship.
  const res = await run("gh", ["api", "--paginate", `repos/{owner}/{repo}/pulls/${pr}/reviews`, "--jq", ".[] | {body, author_association, state, user: {login: .user.login}}"], { cwd: projectDir });
  if (res.exitCode !== 0) throw new Error(`gh api reviews failed: ${(res.stderr || res.stdout || "").trim()}`);
  const reviews = (res.stdout || "").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  // KJC-BUG-0391: any kj review a member published on the PR counts, not only the one for
  // today's head: the diff hash of each commit is what proves it, and a commit pushed after
  // the review is simply not listed. "Update branch" no longer leaves the check red.
  // HU-4270: a private org member reads as CONTRIBUTOR to the CI token; write access counts too.
  const judged = await trustedReviews(reviews.filter((r) => String(r.body ?? "").includes(MARKER_PREFIX)), { projectDir, run });
  const kjReviews = judged.trusted;
  const listed = listedCommits(kjReviews);
  const problems = [];
  const sealCommits = [];
  const rosterCommits = [];
  let seal = sealed;
  let cleanMerges = 0;
  for (const [i, c] of commits.entries()) {
    if (await isAutomaticMerge(projectDir, c.oid, run)) {
      cleanMerges += 1;
      continue;
    }
    const holding = await holdingLines(projectDir, commits, i, listed.get(c.oid.slice(0, 7)) ?? [], prBaseRef(info), run);
    if (holding.length > 0) {
      if (!(await sonarMet(projectDir, c.oid, holding, { run, config, layout, base: prBaseRef(info), head: info.headRefOid }))) problems.push(`${c.oid.slice(0, 7)} (${c.messageHeadline}): ${NO_SONAR}`);
      continue;
    }
    // HU-6210: judged at the PR's head, an unsigned critical seal against the PR's base, as publish-pr does.
    seal ??= verifiedSupervisorFiles({ projectDir, trackedOnly: true, ref: info.headRefOid, base: await sealJudgeBase(projectDir, run, prBaseRef(info), info.headRefOid) });
    if (await isSealCommit(projectDir, c.oid, run, seal, info.headRefOid)) sealCommits.push(c.oid.slice(0, 7));
    else if (await isRosterCommit(projectDir, c.oid, run)) rosterCommits.push(c.oid.slice(0, 7));
    else problems.push(`${c.oid.slice(0, 7)} (${c.messageHeadline}): no approved verdict for the diff it brings`);
  }
  // A PR that only brings the seal, clean merges aside (HU-5500), needs no review; anything else
  // without one (clean merges alone included, KJC-BUG-0438) is told to publish it.
  // HU-4700: roster commits the roster verifies count with the seals.
  const exempt = sealCommits.length + rosterCommits.length;
  const onlySeals = exempt > 0 && exempt === commits.length - cleanMerges;
  // HU-4774: covered by the automatic review, no kj review exists, so no per-commit verdict applies.
  // HU-5993: no seal exempts a fork or a bot: the roster that backs it is the PR checkout's own.
  const missing = kjReviews.length === 0 && (isOutsider(info) || !onlySeals);
  if (missing) problems.splice(0, problems.length, ...(await noKjReviewProblems({ projectDir, pr, run, info, automaticReview, rejected: judged.rejected, wait })));
  const footprint = missing || onlySeals ? null : await codexFootprint({ projectDir, pr, run, head: info.headRefOid, sleep, now });
  problems.push(...changesRequested(reviews));
  problems.push(...(await unresolvedThreadProblems({ projectDir, pr, author: info.author?.login, run })));
  const covered = missing && problems.length === 0;
  return { ok: problems.length === 0, commits: commits.length, problems, ...(footprint ? { footprint } : {}), ...(covered ? coveredBy(info, judged.rejected) : {}), ...(sealCommits.length > 0 ? { sealCommits } : {}), ...(rosterCommits.length > 0 ? { rosterCommits } : {}) };
}
