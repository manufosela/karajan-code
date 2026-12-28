/**
 * HU-6246: `kj init` turns the cross-AI review gate on together with the quality
 * harness and says the truth about it at the close: on, declared but not enforced,
 * or off (and the command that turns it on).
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { gateHookStatus } from "../review/gate-hook.js";
import { baseBranchSource } from "../config/base-branch.js";
import { markEnvPending } from "../environment/env-pending.js";

export const GATE_COMMAND = "kj review --install-gate";
const MARKER = ".karajan/review-gate";

/** git's trimmed stdout, or null when git fails. */
function git(projectDir, args) {
  try {
    return execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** The marker is committed (HEAD), which is what the pre-commit hook looks for. */
const markerInHead = (projectDir) => git(projectDir, ["cat-file", "-e", `HEAD:${MARKER}`]) !== null;

/**
 * Writes the marker through the same function `kj env install` uses; init prints none of its lines and says
 * the gate state once, at the close. A marker init writes leaves kj env install pending for kj go and kj bootstrap.
 */
export async function installReviewGate({ projectDir }) {
  const { reviewGateCommand } = await import("./review-gate.js");
  const had = existsSync(join(projectDir, MARKER));
  const gate = await reviewGateCommand({ config: { projectDir }, flags: { installGate: true } });
  if (!had && existsSync(join(projectDir, MARKER))) await markEnvPending(projectDir);
  return gate;
}

const off = (reason, command = GATE_COMMAND) => ({ on: false, declared: false, reason, command });
const declared = (reason, command) => ({ on: false, declared: true, reason, command });
const gateOn = () => ({ on: true, declared: true, reason: "the pre-commit hook runs the cross-AI review check", command: "kj review --staged" });

/** --no-harden writes nothing: the gate is what HEAD and the pre-commit hook already say. */
function existingGate(projectDir) {
  if (!markerInHead(projectDir)) return off("the quality harness was skipped (--no-harden)");
  const hook = gateHookStatus(projectDir);
  return hook.enforced ? gateOn() : declared(hook.reason, "kj harden");
}

/** Why the marker is not in HEAD: the cause kj harden gave for not committing its contract, without its how-to. */
const notCommitted = (contract) => (contract?.reason && !contract.reason.startsWith("nothing")
  ? `kj could not commit the marker (${contract.reason.split(/[:.] /)[0]})`
  : "the marker is not committed, and the pre-commit hook only enforces a committed one");

/** What the command does, since the pre-commit hook does not review the commit that brings the marker. */
const REVIEWED_ALONE = "the pre-commit hook does not review the commit that brings the marker, so this command reviews the contract alone before committing it, and stops, changing nothing, while anything else is staged";

/** A path as one word of a POSIX shell, whatever it holds. */
const ESCAPED_QUOTE = String.raw`'\''`;
const shellWord = (file) => `'${file.replaceAll("'", ESCAPED_QUOTE)}'`;

/**
 * The commit that puts the marker in HEAD with the contract kj could not commit; never on the base branch.
 * Nothing else may be staged, so what the person staged is neither reviewed nor committed with it; the exact
 * contract diff is reviewed first (a rejection commits nothing), and the commit takes those paths alone.
 */
function commitCommand(projectDir, contract, config) {
  const files = [...new Set([...(contract?.committed ? [] : contract?.files ?? []), MARKER])].sort().map(shellWord).join(" ");
  const onBase = git(projectDir, ["symbolic-ref", "--short", "HEAD"]) === baseBranchSource({ config, projectDir }).branch;
  return [
    "git diff --cached --quiet",
    ...(onBase ? ["git checkout -b chore/kj-contract"] : []),
    `git add -- ${files}`,
    "kj review --staged",
    `git commit --only -m "chore(kj): el contrato del método" -- ${files}`,
  ].join(" && ");
}

/**
 * @param {{projectDir: string, harden: "skipped"|"no-git"|"failed"|"done", error?: string, personal: boolean, installed: boolean, contract?: object, config?: object}} opts
 *   error: why kj harden failed; contract: what kj harden returned of its contract commit; config: the one that names the base branch.
 * @returns {{on: boolean, declared: boolean, reason: string, command: string|null}}
 */
export function reviewGateState({ projectDir, harden, error = null, personal, installed, contract = null, config = null }) {
  if (harden === "skipped") return existingGate(projectDir);
  if (harden === "no-git") return off("there is no git repository, and no hook can enforce the gate");
  // HU-6246: whatever hook was there before, a failed harden is never reported as a gate that is on.
  if (harden === "failed") return off(`kj harden failed (${error})`, "kj harden");
  if (!installed && !markerInHead(projectDir)) return off("the team's repo does not declare the gate and kj init does not write into the team's files");
  // Personal mode keeps the marker out of every commit: nothing turns the git hook's gate on there.
  if (personal) return declared("personal mode keeps .karajan/ out of git (.git/info/exclude), so the marker is never committed and the pre-commit hook does not enforce it", null);
  const hook = gateHookStatus(projectDir);
  if (!hook.enforced) return declared(hook.reason, "kj harden");
  if (!markerInHead(projectDir)) return declared(`${notCommitted(contract)}; ${REVIEWED_ALONE}`, commitCommand(projectDir, contract, config));
  return gateOn();
}

/** The lines init prints at its close for the gate. */
export function reviewGateLines(state) {
  if (state.on) return ["✓ Review gate on: every commit with code needs an approved cross-AI verdict (kj review --staged)."];
  const how = state.command ? ` Turn it on with \`${state.command}\`.` : "";
  if (state.declared) return [`⚠ Review gate declared (${MARKER}) but NOT enforced: ${state.reason}.${how}`];
  return [`⚠ Review gate off: ${state.reason}.${how}`];
}
