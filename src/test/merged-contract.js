// HU-6108: a recorded test that a committed merge of the base branch changed still belongs to the tester's contract.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { join } from "node:path";
import { baseBranchFrom } from "../config/base-branch.js";
import { commitParents } from "../review/clean-merge.js";
import { parentsInRemoteBase } from "../review/merge-scope.js";
import { approvedVerdictOf } from "../review/publish-pr.js";
import { remergedTree } from "../review/range-commits.js";
import { runCommand } from "../utils/process.js";
import { contractDrift, contractFile, insideProject, readContract } from "./contract.js";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The bytes of `path` at `rev` as git would check them out (`cat-file --filters`: eol and smudge filters applied, as
// the contract hashes the file on disk), null when git cannot give them (never decoded as text).
const bytesAt = (projectDir, rev, path) => {
  try {
    return execFileSync("git", ["-C", projectDir, "cat-file", "--filters", `${rev}:${path}`], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
};

const blobOf = async (git, rev, path) => {
  const res = await git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}:${path}`]);
  return res.exitCode === 0 ? res.stdout.trim() : null;
};

// Whether merge `sha` is a merge of the base whose version of `path` is git's own, or one an approved verdict covers.
async function mergeKeepsTest({ projectDir, sha, path, base, run }) {
  const git = (args) => run("git", ["-C", projectDir, ...args]);
  const parents = await commitParents(projectDir, sha, run);
  if (parents.length !== 2 || !(await parentsInRemoteBase({ parents: [parents[1]], base, run: git }))) return false;
  const merged = await blobOf(git, sha, path);
  if (!merged) return false;
  if (merged === await blobOf(git, await remergedTree(git, sha), path)) return true;
  return (await approvedVerdictOf(projectDir, sha, run)) !== null;
}

// True when every commit that changed `path` since its `recorded` bytes is a base merge that keeps it.
async function explained({ projectDir, path, recorded, base, run }) {
  const head = bytesAt(projectDir, "HEAD", path);
  const disk = join(projectDir, path);
  if (!head || !fs.existsSync(disk) || !head.equals(fs.readFileSync(disk))) return false;
  const listed = await run("git", ["-C", projectDir, "rev-list", "--first-parent", "HEAD", "--", path]);
  if (listed.exitCode !== 0) return false;
  for (const sha of listed.stdout.split("\n").filter(Boolean)) {
    if (!(await mergeKeepsTest({ projectDir, sha, path, base, run }))) return false;
    const before = bytesAt(projectDir, `${sha}^1`, path);
    if (before && sha256(before) === recorded) return true;
  }
  return false;
}

const resolveBase = (projectDir, base, config) => (base ? base.replace(/^origin\//, "") : baseBranchFrom({ config, projectDir, announce: false }));

/** HU-6108: the contract's drifted tests that only a committed merge of the base changed take the merged version, all or
 * nothing, the rest of the contract as it was. Paths in `leaving` (kj test --drop) are out of the rule. Returns the paths taken. */
export async function followMergedContract(projectDir, cardId, { base, config = null, leaving = [], logger, run = runCommand }) {
  try {
    const contract = readContract(projectDir, cardId);
    if (!contract) return [];
    const staying = contract.files.filter((f) => !leaving.includes(f.path));
    const drifted = new Set(contractDrift(projectDir, { ...contract, files: staying, retired: [] }));
    const entries = staying.filter((f) => drifted.has(String(f.path)));
    if (!entries.length || entries.some((f) => !insideProject(f.path))) return [];
    const name = resolveBase(projectDir, base, config);
    for (const { path, sha256: recorded } of entries) {
      if (!await explained({ projectDir, path, recorded, base: name, run })) return [];
    }
    const taken = new Map(entries.map((f) => [f, sha256(fs.readFileSync(join(projectDir, f.path)))]));
    const files = contract.files.map((f) => (taken.has(f) ? { ...f, sha256: taken.get(f) } : f));
    fs.writeFileSync(contractFile(projectDir, cardId), `${JSON.stringify({ ...contract, files }, null, 2)}\n`);
    for (const { path } of entries) logger.info(`The tester's contract takes ${path} as a merge of the base branch left it`);
    return entries.map((f) => String(f.path));
  } catch {
    return []; // any git or read failure is "not explained": today's refusal names the files
  }
}
