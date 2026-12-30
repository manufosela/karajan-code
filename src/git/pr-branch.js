/**
 * HU-5937, ADR 0090 point 8: the branch made ready for its pull request. kj checks it is clean, brings the fresh base (rebase
 * while nothing is pushed, merge once it is: a plain push, except the one lease that lets a published privacy finding warn), names the commits whose exact diff lost its approved
 * verdict, and pushes, with the hooks on, the very commit it checked, from the very base origin still names when it pushes.
 */
import { SUBMODULE_DIFF_ARG, withMovedSubmodules } from "../utils/git-diff-format.js";
import { existsSync } from "node:fs";
import { runCommand } from "../utils/process.js";
import { identityEnv } from "./run-identity.js";
import { approvedVerdictOf } from "../review/publish-pr.js";
import { isCleanMerge } from "../review/clean-merge.js";
import { isSealCommit, sealJudgeBase } from "../review/seal-commit.js";
import { verifiedSupervisorFiles } from "../policy/supervisor-verify.js";
import { rangeBlocks } from "../commands/privacy.js";

const git = (projectDir, args, env) => runCommand("git", ["-C", projectDir, ...args], env ? { env } : {});

const outputOf = (res) => `${res.stderr || ""}\n${res.stdout || ""}`.trim();

async function gitOk(projectDir, args, env) {
  const res = await git(projectDir, args, env);
  if (res.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${outputOf(res)}`);
  return (res.stdout || "").trim();
}

const lines = (text) => text.split("\n").map((l) => l.trim()).filter(Boolean);

/** The base as kj reads it: the tracking ref bringBase's own refspec writes, fully qualified, whatever remote.origin.fetch maps. */
const trackingRef = (base) => `refs/remotes/origin/${base}`;

/** A revision read once, as the SHA of the commit it names now: what is judged by it stays put wherever the ref goes. */
const commitOf = (projectDir, rev) => gitOk(projectDir, ["rev-parse", "--verify", `${rev}^{commit}`]);

/** origin's base fetched into its tracking ref by an explicit refspec: `fetch origin <base>` leaves it stale or missing when remote.origin.fetch omits the base. */
async function fetchBase(projectDir, base) {
  await gitOk(projectDir, ["fetch", "-q", "origin", `+refs/heads/${base}:${trackingRef(base)}`]);
  return trackingRef(base);
}

async function operationInProgress(projectDir) {
  const gitPath = async (name) => gitOk(projectDir, ["rev-parse", "--path-format=absolute", "--git-path", name]);
  if (existsSync(await gitPath("MERGE_HEAD"))) return "merge";
  for (const dir of ["rebase-merge", "rebase-apply"]) if (existsSync(await gitPath(dir))) return "rebase";
  return null;
}

/** Staged and unstaged changes, each read apart: `git diff HEAD` alone misses a staged edit whose working copy went back to HEAD. */
async function trackedChanges(projectDir) {
  const staged = lines(await gitOk(projectDir, ["diff", SUBMODULE_DIFF_ARG, "--cached", "--name-only"]));
  const unstaged = await withMovedSubmodules(async (options) => lines(await gitOk(projectDir, ["diff", ...options, "--name-only"])));
  return [...new Set([...staged, ...unstaged])];
}

const BRANCH_REF_PREFIX = "refs/heads/";

/** The branch HEAD is on, cut from its full ref: git's short form answers `heads/<name>` when a tag shares the name, and that names another branch. */
async function currentBranch(projectDir) {
  const ref = (await git(projectDir, ["symbolic-ref", "-q", "HEAD"])).stdout.trim();
  if (!ref.startsWith(BRANCH_REF_PREFIX)) throw new Error("HEAD is detached or names no branch: check out the task's branch before the pull request");
  return ref.slice(BRANCH_REF_PREFIX.length);
}

/** @returns {Promise<{branch: string}>} */
export async function assertBranchReady({ projectDir, base }) {
  const op = await operationInProgress(projectDir);
  if (op) throw new Error(`a ${op} is in progress: finish or abort it before the pull request`);
  const branch = await currentBranch(projectDir);
  if (branch === base) throw new Error(`on the base branch ${base}: the pull request comes from the task's branch`);
  const changed = await trackedChanges(projectDir);
  if (changed.length > 0) throw new Error(`uncommitted changes in tracked files: ${changed.join(", ")}`);
  return { branch };
}

/** The SHA origin's `refs/heads/<name>` names, or undefined, asked of origin itself: a push writes no tracking ref for a branch the fetch refspec leaves out. */
async function originHead(projectDir, name) {
  const head = `refs/heads/${name}`;
  const rows = lines(await gitOk(projectDir, ["ls-remote", "origin", head])).map((row) => row.split("\t"));
  return rows.find(([, ref]) => ref === head)?.[0];
}

async function wantsMerge(projectDir, branch, upstream) {
  if (await originHead(projectDir, branch)) return true;
  return lines(await gitOk(projectDir, ["rev-list", "--merges", `${upstream}..HEAD`])).length > 0;
}

async function abortConflict(projectDir, mode, res) {
  const conflicted = lines(await gitOk(projectDir, ["diff", "--name-only", "--diff-filter=U"]));
  await gitOk(projectDir, [mode, "--abort"]);
  const files = conflicted.length > 0 ? conflicted.join(", ") : outputOf(res);
  return new Error(`the ${mode} onto the fresh base conflicts in ${files}; aborted, the branch is as it was: a person or the coder resolves them`);
}

/**
 * With rebase.updateRefs on, a rebase also moves every other local branch that points into the rebased commits: kj moves only the
 * task's. Turned off by config, which any git takes: before 2.38 git refuses the option --no-update-refs.
 */
const REBASE = ["-c", "rebase.updateRefs=false", "rebase"];

/** @returns {Promise<{moved: "none"|"rebase"|"merge"}>} */
export async function bringBase({ projectDir, base, identity }) {
  const upstream = await fetchBase(projectDir, base);
  if ((await git(projectDir, ["merge-base", "--is-ancestor", upstream, "HEAD"])).exitCode === 0) return { moved: "none" };
  const { branch } = await assertBranchReady({ projectDir, base });
  const mode = (await wantsMerge(projectDir, branch, upstream)) ? "merge" : "rebase";
  const args = mode === "merge" ? ["merge", "--no-ff", "--no-edit", upstream] : [...REBASE, upstream];
  const res = await git(projectDir, args, identityEnv(identity));
  if (res.exitCode === 0) return { moved: mode };
  if (await operationInProgress(projectDir)) throw await abortConflict(projectDir, mode, res);
  throw new Error(`git ${mode} ${upstream} failed: ${outputOf(res)}`);
}

/**
 * The commits of `<baseSha>..<tip>` with no approved verdict of their exact diff, each after its parents whatever the dates say. Each end
 * the caller pins none of (`refs/remotes/origin/<base>`, HEAD) is read once, as a SHA: the range and the seal are judged there, wherever the refs go.
 * HU-5937: one kj rejected alone and then approved together with the commits on top of it, up to one of the range, is covered (approvedVerdictOf).
 */
export async function uncoveredCommits({ projectDir, base, tip = "HEAD", baseSha }) {
  const [from, head] = await Promise.all([commitOf(projectDir, baseSha ?? trackingRef(base)), commitOf(projectDir, tip)]);
  const log = await gitOk(projectDir, ["log", "--reverse", "--topo-order", "--format=%H%x09%s", `${from}..${head}`]);
  const rows = lines(log).map((row) => row.split("\t"));
  const uncovered = [];
  let sealed = null;
  for (const [i, [sha, header]] of rows.entries()) {
    if (await isCleanMerge(projectDir, sha, runCommand)) continue;
    if (await approvedVerdictOf(projectDir, sha, runCommand, rows.slice(i + 1).map(([later]) => later))) continue;
    sealed ??= verifiedSupervisorFiles({ projectDir, trackedOnly: true, ref: head, base: await sealJudgeBase(projectDir, runCommand, from, head) });
    if (await isSealCommit(projectDir, sha, runCommand, sealed, head)) continue;
    uncovered.push({ sha, header });
  }
  return uncovered;
}

/** The commit `refs/heads/<branch>` names right now, read by its exact ref: no revision syntax in `branch` picks another one. */
async function branchTip(projectDir, branch) {
  const ref = `refs/heads/${branch}`;
  if ((await git(projectDir, ["check-ref-format", ref])).exitCode !== 0) throw new Error(`not a valid branch name: ${branch}`);
  return { ref, sha: await commitOf(projectDir, ref) };
}

/** What `push -u` records, written once the push succeeded: git records no upstream when the pushed source is a SHA. */
async function setUpstream(projectDir, branch, ref) {
  try {
    await gitOk(projectDir, ["config", `branch.${branch}.remote`, "origin"]);
    await gitOk(projectDir, ["config", "--replace-all", `branch.${branch}.merge`, ref]);
  } catch (err) {
    throw new Error(`pushed to origin ${ref}, but its upstream could not be recorded: ${err.message}`, { cause: err });
  }
}

/** Submodules stay out of the push: on-demand and `only` publish their commits, which kj never checked, and `only` skips the branch. A configured `check` stays: it only refuses. */
async function submodulesFlag(projectDir) {
  const { stdout } = await git(projectDir, ["config", "--get", "push.recurseSubmodules"]);
  return `--recurse-submodules=${stdout.trim() === "check" ? "check" : "no"}`;
}

/** Only a credential shape can be declared: its finding carries the guard's own hint (never the matched value); personal data from the person's list cannot. */
const declareAdvice = (blocks) => blocks.some((f) => String(f.masked).includes("non_secret_assignments"))
  ? ". If a value is not a secret, rename it or declare it in guards.output.non_secret_assignments as NAME or path/to/file:NAME"
  : "";

/**
 * HU-6152: what origin's branch already publishes for the privacy rule: its head and every commit behind it, only when this clone has
 * that head and it is an ancestor of `tip`. Otherwise nothing counts as published and every finding blocks.
 */
async function publishedCommits(projectDir, branch, tip) {
  const none = { head: undefined, commits: new Set() };
  const head = await originHead(projectDir, branch);
  if (!head) return none;
  if ((await git(projectDir, ["cat-file", "-e", `${head}^{commit}`])).exitCode !== 0) return none;
  if ((await git(projectDir, ["merge-base", "--is-ancestor", head, tip])).exitCode !== 0) return none;
  return { head, commits: new Set(lines(await gitOk(projectDir, ["rev-list", head]))) };
}

/** HU-6152: the findings in commits already on origin: where they are, never the value, and that a real one has to be revoked. */
function warnPublished(published, logger = console) {
  for (const f of published) {
    logger.warn(`⚠ commit ${f.commit} is already public on origin and holds ${f.source}:${f.line} [${f.type}] (value not shown): it does not stop the push, but if it is a real secret or personal datum, revoke or change it`);
  }
}

/**
 * One SHA, privacy-checked from one base SHA and pushed to `refs/heads/<branch>` on origin, never without hooks, then its upstream:
 * `tip`, the commit whose verdicts the caller checked from `baseSha`, or the branch's own from origin's base fetched now (pushReviewedBranch
 * checks them). A branch or an origin base naming another commit once the scan ends is refused: what the PR gained, or dropped, passed no check.
 * The scan reads every commit of that pinned range on its own, not only where the branch ends: what one commit adds and a later one takes
 * out still ships. A finding in a commit origin's branch already holds (this clone has it, and it is an ancestor of the tip) is already
 * public: refusing the push would not unpublish it, so it warns and only the findings of the commits this push publishes block. A push that
 * lets such a finding through carries `--force-with-lease=<ref>:<sha read>`: if that branch was deleted or moved since the read, git refuses,
 * so no commit goes out again without a scan. The lease keeps it a fast-forward; any other push stays a plain one.
 */
export async function pushBranch({ projectDir, branch, base, tip, baseSha }) {
  const { ref, sha } = await branchTip(projectDir, branch);
  const checked = tip ?? sha;
  const from = await commitOf(projectDir, baseSha ?? (await fetchBase(projectDir, base)));
  const found = await rangeBlocks(`${from}..${checked}`, { cwd: projectDir });
  const { head, commits } = await publishedCommits(projectDir, branch, checked);
  const blocks = found.filter((f) => !commits.has(f.sha));
  const published = found.filter((f) => commits.has(f.sha));
  warnPublished(published);
  const lease = published.length > 0 ? [`--force-with-lease=${ref}:${head}`] : [];
  if (blocks.length > 0) {
    const named = blocks.map((f) => `${f.source}:${f.line} [${f.type}] in ${f.commit}`).join(", ");
    throw new Error(`push refused: the branch's commits add personal data or credentials at ${named}${declareAdvice(blocks)}`);
  }
  const submodules = await submodulesFlag(projectDir);
  const now = (await branchTip(projectDir, branch)).sha;
  if (now !== checked) throw new Error(`push refused: ${branch} moved from ${checked.slice(0, 7)} to ${now.slice(0, 7)} during its checks, and nothing was pushed: run them again on the new tip`);
  if ((await originHead(projectDir, base)) !== from) throw new Error(`push refused: origin's ${base} no longer names ${from.slice(0, 7)}, the base the checks judged from, and nothing was pushed: run them again on the fresh base`);
  // --no-follow-tags: with push.followTags on, git would also publish the annotated tags on these commits, and no scan read their messages.
  const res = await git(projectDir, ["push", "--no-follow-tags", ...lease, submodules, "origin", `${checked}:${ref}`]);
  if (res.exitCode !== 0) throw new Error(`git push origin ${checked}:${ref} failed: ${outputOf(res)}`);
  await setUpstream(projectDir, branch, ref);
}

/**
 * The reviewed way out: the branch's tip and origin's base, fetched fresh, are read once before the verdicts are checked, and the
 * verdicts, the seal, the privacy scan and the push all judge that one range. While a commit lacks its approved verdict nothing is
 * pushed, and `uncovered` names it; if the branch or origin's base moves meanwhile it throws with nothing pushed, and the caller runs it again.
 * @returns {Promise<{pushed: boolean, uncovered: {sha: string, header: string}[]}>}
 */
export async function pushReviewedBranch({ projectDir, branch, base }) {
  const { sha: tip } = await branchTip(projectDir, branch);
  const baseSha = await commitOf(projectDir, await fetchBase(projectDir, base));
  const uncovered = await uncoveredCommits({ projectDir, base, tip, baseSha });
  if (uncovered.length > 0) return { pushed: false, uncovered };
  await pushBranch({ projectDir, branch, base, tip, baseSha });
  return { pushed: true, uncovered };
}
