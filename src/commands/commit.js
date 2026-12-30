// HU-5936 (ADR 0090): kj commit --card <id> commits the reviewed diff itself. The commiter role writes the message in the
// project's convention, commitlint checks it, and only the index (the reviewed diff) goes in: kj never runs git add.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertStep } from "../hu/step-gate.js";
import { resolveCardContext } from "../prompts/card-context.js";
import { commitConventionOf, commitConventionPhrase } from "../gates/summary.js";
import { COMMITER_ROLE, writeCommitMessage } from "../hu/commit-writer.js";
import { readOnlyRoleRunner } from "../brain/read-only-role.js";
import { identityEnv, resolveRunIdentity } from "../git/run-identity.js";
import { diffHash } from "../review/verdict-store.js";
import { SUBMODULE_DIFF_ARG, withMovedSubmodules } from "../utils/git-diff-format.js";
import { cycleCommit } from "../hu/card-cycle-steps.js";
import { runRecordedTests } from "./test-author.js";
import { stagedSizeRefusal } from "./review-gate.js";

const RUN = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 };
const git = (projectDir, args, env = {}) => execFileSync("git", args, { ...RUN, cwd: projectDir, env: { ...process.env, ...env } });
const lines = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);
const outputOf = (err) => [err.stdout, err.stderr].map((text) => String(text ?? "").trim()).filter(Boolean).join("\n") || err.message;
const fail = (message) => { throw new Error(`kj commit: ${message}`); };
const stagedDiff = (projectDir) => git(projectDir, ["diff", SUBMODULE_DIFF_ARG, "--cached"]);

/** Runs fn on a temporary file holding text, removed after, whatever fn does. */
function withTempFile(text, fn) {
  const dir = mkdtempSync(join(tmpdir(), "kj-commit-"));
  try {
    const file = join(dir, "COMMIT_MSG");
    writeFileSync(file, text);
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function mergeInProgress(projectDir) {
  try { git(projectDir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]); return true; } catch { return false; }
}

/** The index is the reviewed diff: a merge in progress, or a reviewed file with unstaged changes, refuses. */
function assertIndexIsTheReview(projectDir) {
  if (mergeInProgress(projectDir)) fail("a merge is in progress, and git writes that message: git commit --no-edit");
  const unstaged = new Set(withMovedSubmodules((options) => lines(git(projectDir, ["diff", ...options, "--name-only", "--no-renames"]))));
  const dirty = lines(git(projectDir, ["diff", SUBMODULE_DIFF_ARG, "--cached", "--name-only", "--no-renames"])).filter((path) => unstaged.has(path));
  if (dirty.length > 0) fail(`reviewed files have changes that are not staged: ${dirty.join(", ")}. Stage and review them again, or drop them`);
}

/** The project's own commitlint judges the message; with none installed, the commit-msg hook does. */
const lintWith = (projectDir) => (text) => {
  const bin = join(projectDir, "node_modules", ".bin", "commitlint");
  if (!existsSync(bin)) return [];
  return withTempFile(text, (file) => {
    try { execFileSync(bin, ["--edit", file], { ...RUN, cwd: projectDir }); return []; } catch (err) { return [`commitlint: ${outputOf(err)}`]; }
  });
};

function messageInputs({ config, projectDir, card, diff }) {
  const convention = commitConventionOf({ config, projectDir });
  const criteria = lines(card.acceptanceTests?.[0]?.content ?? "");
  return {
    card: { id: card.huId, title: card.title ?? "", criteria },
    diff,
    convention,
    note: `Write the message in ${commitConventionPhrase(convention)}.`,
    recent: lines(git(projectDir, ["log", "--no-merges", "-10", "--format=%s"])),
  };
}

function commitIndex(projectDir, text, identity) {
  withTempFile(text, (file) => {
    try { git(projectDir, ["commit", "-q", "-F", file], identityEnv(identity)); } catch (err) {
      fail(`git refused the commit, the index is as it was:\n${outputOf(err)}`);
    }
  });
}

/** The new commit against its parent must be the reviewed diff; if a hook changed it, kj takes the commit back (index and tree untouched). */
function assertCommittedIsReviewed(projectDir, reviewedHash, before) {
  const full = git(projectDir, ["rev-parse", "HEAD"]).trim(); // read once: the take-back expects this commit, never a HEAD that moved after it
  const sha = git(projectDir, ["rev-parse", "--short", full]).trim();
  if (diffHash(git(projectDir, ["diff", `${full}^`, full, SUBMODULE_DIFF_ARG])) === reviewedHash) return sha;
  try { git(projectDir, ["update-ref", "HEAD", before, full]); } catch (err) {
    fail(`commit ${sha} is not the reviewed diff: a hook changed it, and HEAD moved meanwhile so kj could not take it back:\n${outputOf(err)}`);
  }
  fail(`a hook changed the reviewed diff, so kj took commit ${sha} back (the hook's changes stay staged). Review the staged diff again (kj review --staged), then kj commit`);
}

function report(flags, value) {
  const { role, agent, model } = value.writtenBy;
  console.log(flags.json ? JSON.stringify(value) : `${value.sha} ${value.header}\nmessage written by the ${role} (${[agent, model].filter(Boolean).join(" ")})`);
  return value;
}

/**
 * kj commit --card <id> [--base <branch>] [--json] [--cycle]: before git commit, a failure leaves the tree, the index and HEAD as they were.
 * With --cycle the commit is a step of the card's cycle: it writes its hop and launches what follows; without it, kj launches nothing.
 */
export async function commitCommand({ config, flags = {}, deps = {}, logger = console }) {
  if (!flags.card) fail("--card <id> is required");
  const commit = async () => report(flags, await commitReviewed({ config, flags, deps }));
  if (!flags.cycle) return commit();
  const runTests = deps.runTests ?? ((args) => runRecordedTests({ ...args, logger }));
  return cycleCommit({ config, flags, deps: { launch: deps.launch, runTests }, run: commit });
}

async function commitReviewed({ config, flags, deps }) {
  const projectDir = config?.projectDir || process.cwd();
  const card = await resolveCardContext({ projectDir, ref: flags.card });
  const gate = await assertStep({ projectDir, cardId: card.huId, step: "commit", base: flags.base, config });
  if (!gate.legal) throw new Error(gate.reason);
  if (gate.warning) console.warn(`⚠ ${card.huId}: ${gate.warning}`);
  assertIndexIsTheReview(projectDir);
  const oversize = await stagedSizeRefusal({ config, projectDir }); // HU-6258: the size the review refuses, whatever gave the verdict
  if (oversize) fail([oversize.reason, ...oversize.split].join("\n"));
  const identity = resolveRunIdentity({ projectDir });
  if (!identity) fail("no git identity resolves for this clone: declare it with kj identity set");
  const runRole = deps.runRole ?? readOnlyRoleRunner(config, COMMITER_ROLE);
  const diff = stagedDiff(projectDir);
  const message = await writeCommitMessage({ ...messageInputs({ config, projectDir, card, diff }), runRole, lint: lintWith(projectDir) });
  if (diffHash(stagedDiff(projectDir)) !== diffHash(diff)) fail("the index changed while the commiter wrote the message: review it again");
  const before = git(projectDir, ["rev-parse", "HEAD"]).trim();
  commitIndex(projectDir, message.text, identity);
  const sha = assertCommittedIsReviewed(projectDir, diffHash(diff), before);
  return { sha, header: message.header, writtenBy: message.writtenBy };
}
