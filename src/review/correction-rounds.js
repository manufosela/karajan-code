/**
 * KJC-TSK-1017: a rejection followed by an approval is the method working: the
 * second AI exists to catch what the first one misses, by how models work, not
 * because the coder did it badly. kj names it a review correction with its
 * round count, never a coder error.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { runCommand } from "../utils/process.js";

export const correctionNote = (rounds) => (rounds > 0
  ? `review correction: ${rounds} round(s) before this approval, the cross-AI method working`
  : "");

/** HU-5492: this many rejections on a branch since its last approval or Solomon ruling call Solomon. */
export const SOLOMON_AFTER_REJECTIONS = 3;
export const SOLOMON_DUE = "3 rejections, run kj solomon --position-file <file>";

const byTime = (a, b) => String(a.timestamp).localeCompare(String(b.timestamp));

/**
 * HU-5497: the branch's rejected records since its last approval or recorded arbitration, oldest first, the current record aside.
 * A binding refusal (solomon: null) is a ruling for the reviewer: it restarts the loop so the fix can be written, and stays a rejection.
 */
export function currentLoop(records, { branch, hash }) {
  const mine = records
    .filter((r) => r.branch === branch && r.diffHash !== hash)
    .toSorted(byTime);
  let loop = [];
  for (const r of mine) loop = r.verdict === "approved" || r.arbitration ? [] : [...loop, r];
  return loop;
}

/** Rejections on the branch since its last approval or Solomon ruling, the current record aside. */
export const rejectionsBeforeApproval = (records, key) => currentLoop(records, key).length;

export async function branchOf(projectDir, run = runCommand) {
  const res = await run("git", ["-C", projectDir, "rev-parse", "--abbrev-ref", "HEAD"]);
  return res.exitCode === 0 ? res.stdout.trim() : null;
}

async function reviewRecords(projectDir) {
  const dir = path.join(projectDir, ".karajan", "reviews");
  const names = await fs.readdir(dir).catch(() => []);
  const records = [];
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    // An unreadable verdict file, or one holding no object (null, a number, a list), is no record: left out of the count.
    try { records.push(JSON.parse(await fs.readFile(path.join(dir, name), "utf8"))); } catch { /* see above */ }
  }
  return records.filter((r) => r !== null && typeof r === "object" && !Array.isArray(r));
}

export async function reviewCorrectionRounds(projectDir, record) {
  if (!record?.branch) return 0;
  return rejectionsBeforeApproval(await reviewRecords(projectDir), { branch: record.branch, hash: record.diffHash });
}

/** HU-5497: the current branch and its review loop (no branch: none). */
export async function loopOfBranch(projectDir) {
  const branch = await branchOf(projectDir);
  return { branch, loop: branch ? currentLoop(await reviewRecords(projectDir), { branch }) : [] };
}

/** HU-5497: the current branch's latest review record, or null (no branch: none). */
export async function latestOfBranch(projectDir) {
  const branch = await branchOf(projectDir);
  if (!branch) return null;
  const mine = (await reviewRecords(projectDir)).filter((r) => r.branch === branch);
  return mine.toSorted(byTime).at(-1) ?? null;
}

/**
 * HU-5492: the refusal kj review --staged and kj code --retry give when the branch has 3 rejections
 * since its last approval or Solomon ruling, or null. Every project and agent, not configurable off.
 */
export async function solomonDue(projectDir) {
  const { branch, loop } = await loopOfBranch(projectDir);
  return loop.length >= SOLOMON_AFTER_REJECTIONS
    ? `${SOLOMON_DUE}: ${loop.length} rejected reviews on ${branch} since its last approval or Solomon ruling`
    : null;
}
