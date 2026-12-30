/**
 * HU-6269: card-first does not refuse kj's setup commit. The commit that brings
 * the review gate's marker, or the contract kj just generated, holds no code of
 * a card: it is the method arriving. Every other review step still runs, and
 * the hooks and workflows stay out (the seal's, ADR 0009).
 *
 * Two cases, both only when the staged diff holds contract files alone:
 *  - the staged diff brings the marker, not in HEAD yet: the commit that turns the gate on;
 *  - kj's own contract review (`contractCommit`), and the --check of the
 *    verdict it recorded for that exact diff.
 */
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { runCommand } from "../utils/process.js";
import { isUnsealedContract } from "../environment/contract-commit.js";
import { sealedFilesOf } from "../policy/engine.js";
import { diffHash, loadVerdict } from "./verdict-store.js";

export const GATE_MARKER = ".karajan/review-gate";
/** What a verdict of kj's own contract review records, so --check knows it. */
export const KJ_CONTRACT = "kj-contract";

/**
 * Every staged path as git names it, never trimmed: `.karajan/review-gate ` is another file, not the marker
 * (git quotes a path holding a newline). --no-renames, so a rename shows its source too and a file moved into the contract is not hidden.
 */
async function stagedFiles() {
  const res = await runCommand("git", ["diff", SUBMODULE_DIFF_ARG, "--cached", "--name-only", "--no-renames"]);
  if (res.exitCode !== 0) return [];
  return res.stdout.split("\n").filter(Boolean);
}

const markerInHead = async () => (await runCommand("git", ["cat-file", "-e", `HEAD:${GATE_MARKER}`])).exitCode === 0;

async function verdictIsKjContract(projectDir, diff) {
  const verdict = await loadVerdict(projectDir, diffHash(diff));
  return verdict?.verdict === "approved" && verdict.cardFirst === KJ_CONTRACT;
}

const exempt = (reason, contractCommit = false) => ({ ok: true, mode: "exempt", contractCommit, reason });

/**
 * @param {{projectDir: string, flags?: {range?: string, check?: boolean, contractCommit?: boolean}, diff?: string}} opts
 * @returns {Promise<null|{ok: true, mode: "exempt", contractCommit: boolean, reason: string}>} null: card-first applies
 */
export async function contractCardFirstExemption({ projectDir, flags = {}, diff = "" }) {
  if (flags.range) return null;
  const files = await stagedFiles();
  const declared = sealedFilesOf(projectDir);
  if (files.length === 0 || !files.every((file) => isUnsealedContract(file, declared))) return null;
  if (flags.contractCommit && !flags.check) return exempt("kj's own commit of the contract files it just generated", true);
  // Only the commit that brings the marker turns the gate on; a contract diff without it is reviewed with a card.
  if (files.includes(GATE_MARKER) && !(await markerInHead())) return exempt("the staged diff holds contract files alone and brings the review gate's marker, not in HEAD yet");
  if (flags.check && await verdictIsKjContract(projectDir, diff)) return exempt("the verdict of this exact diff is kj's own review of its contract");
  return null;
}
