// HU-6351: the coder answers that a commit of the pushed branch already fixes a review thread it was handed. The card's event holds the valid
// answers (`alreadyFixed: [{ finding, commit, test }]`), which the reviewer confirms or not, and the refused ones (`refusedFixed: [{ finding, problem }]`).
import { execFileSync } from "node:child_process";
import { baseBranchFrom } from "../config/base-branch.js";
import { agentAnswerText, parseMaybeJsonString } from "../review/parser.js";
import { printable } from "../trust/sensitive.js";
import { createLogger } from "../utils/logger.js";

/** Told to the coder with the threads it is handed. */
export const ALREADY_FIXED_RULE = 'If a commit of the pushed branch already fixes some of these threads, change nothing for them and end your answer, after any prose, with {"alreadyFixed":[{"finding":"<thread id>","commit":"<sha of the commit that fixes it>","test":"<test file, and the exact name of its case, that proves it>"}]}, every such thread in that one answer. You may change files for the other threads in the same run. The reviewer checks each one: a comment that still stands comes back to you with its reason.';

const text = (value) => (typeof value === "string" ? value.trim() : "");

/** The last JSON object of the answer that holds `alreadyFixed`, whatever prose or braces come before it. */
function saidFixed(output) {
  const answer = String(agentAnswerText(String(output ?? "")));
  for (let at = answer.lastIndexOf("{"); at >= 0; at = at > 0 ? answer.lastIndexOf("{", at - 1) : -1) {
    const said = parseMaybeJsonString(answer.slice(at))?.alreadyFixed;
    if (said) return [said].flat();
  }
  return [];
}

/** The coder's already-fixed answers, or null when it gives none; one that lacks a part keeps it empty, for fixedAnswers to refuse it. */
export function alreadyFixedIn(output) {
  const said = saidFixed(output).map((one) => ({ finding: text(one?.finding), commit: text(one?.commit), test: text(one?.test) }));
  return said.length ? said : null;
}

function git(projectDir, ...args) {
  try { return execFileSync("git", ["-C", projectDir, ...args], { encoding: "utf8", stdio: "pipe" }).trim(); } catch { return null; }
}

/** The shas of the branch's own commits as last pushed, never a merge nor one of the base; null when git cannot tell. HEAD stands in where the clone keeps no tracking ref: settleThreads checks the commit again at GitHub's head. */
function pushedCommits(projectDir, base) {
  const pushed = git(projectDir, "rev-parse", "--verify", "-q", `refs/remotes/origin/${git(projectDir, "symbolic-ref", "--short", "HEAD")}`) ?? "HEAD";
  return git(projectDir, "rev-list", "--no-merges", pushed, `^refs/remotes/origin/${base}`)?.split("\n") ?? null;
}

/** The full sha `commit` names among `own`, or undefined; an abbreviation must name one alone. */
function ownCommit(commit, own) {
  const named = /^[0-9a-f]{7,64}$/i.test(commit) ? own.filter((sha) => sha.startsWith(commit.toLowerCase())) : [];
  return named.length === 1 ? named[0] : undefined;
}

function problemOf({ finding, commit, test }, { handed, own }) {
  if (!handed.includes(finding)) return "only a thread handed to the coder in this run can be answered";
  if (!commit) return "it names no commit that fixes it";
  if (!test) return "it names no test that proves it";
  if (!own) return "git could not list the pushed branch's own commits, so kj cannot check the commit it names";
  return ownCommit(commit, own) ? null : `${printable(commit)} is not one of the pushed branch's own commits`;
}

/** What the card's event holds of the coder's answers, each list only when it has one; null when it gave none. Each refused answer is said, and the valid ones still count. */
export function fixedAnswers({ projectDir, output, handed = [], base, config }) {
  const said = alreadyFixedIn(output);
  if (!said) return null;
  const own = pushedCommits(projectDir, base ?? baseBranchFrom({ config, projectDir }));
  const judged = said.map((one) => ({ ...one, problem: problemOf(one, { handed, own }) }));
  const alreadyFixed = judged.filter((one) => !one.problem).map(({ finding, commit, test }) => ({ finding, commit: ownCommit(commit, own), test }));
  const refusedFixed = judged.filter((one) => one.problem).map(({ finding, problem }) => ({ finding, problem }));
  for (const { finding, problem } of refusedFixed) createLogger().warn(`⚠ kj refuses the coder's answer that thread ${printable(finding) || "(none named)"} is already fixed: ${problem}`);
  return { ...(alreadyFixed.length && { alreadyFixed }), ...(refusedFixed.length && { refusedFixed }) };
}
