/**
 * Verdict store (ENV-B1, KJC-TSK-0637) — persists cross-AI review verdicts
 * keyed by the sha256 of the RAW diff they reviewed.
 *
 * The hash is the contract: a verdict only counts for byte-identical
 * content, so any change after the review voids it and forces a new one
 * (resolve-until-pass by construction). The pre-commit hook (ENV-C)
 * calls checkVerdict() with the staged diff to decide whether the
 * commit may enter. Diffs must be raw git output — never rtk-compressed
 * (KJC-BUG-0115).
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { runCommand } from "../utils/process.js";
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { kjStamp, stampDiffers, stampLabel } from "./kj-provenance.js";
import { sourceFilesOf } from "./tests-with-code.js";
import { summarizeGeneratedFiles } from "./prompt-diff.js";
import { appendReviewEvent, byTime, logOverwrittenVerdict, nextSeq, pruneReviewEvents, reviewRecords } from "./review-events.js";

const STORE_DIR = path.join(".karajan", "reviews");
const HASH = /^[a-f0-9]{64}$/;

// KJC-BUG-0173: a verdict is keyed by one exact diff hash, so once that diff is
// committed or changed its hash is never looked up again — anything older than
// this TTL is dead weight and safe to shed. Nothing live stays staged for weeks.
export const VERDICT_TTL_DAYS = 14;

export function diffHash(diff) {
  // trimEnd: runners differ on the final newline (execa strips it, raw
  // git keeps it) — trailing whitespace must not void a verdict.
  return crypto.createHash("sha256").update(diff.trimEnd(), "utf8").digest("hex");
}

function verdictPath(projectDir, hash) {
  return path.join(projectDir, STORE_DIR, `${hash}.json`);
}

/**
 * HU-5497: a rejected verdict keeps `diff`, the diff it was given with its generated files summarized (as
 * Solomon reads it): at the 3-rejection gate Solomon rules on the loop's last rejection once the index moved on.
 */
export async function saveVerdict(projectDir, diff, verdict) {
  const kept = verdict.verdict === "rejected" ? { diff: summarizeGeneratedFiles(diff) } : {};
  return saveVerdictAt(projectDir, diffHash(diff), { ...verdict, ...kept });
}

/** HU-5497: saves a verdict under a known diff hash, for a ruling on a review whose diff is no longer staged. */
export async function saveVerdictAt(projectDir, hash, verdict) {
  if (!HASH.test(String(hash))) throw new Error(`not a diff hash: ${hash}`);
  const record = {
    ...verdict,
    kj: kjStamp(), // KJC-TSK-0886: que kj lo emitio; nunca lo dicta quien llama
    diffHash: hash,
    timestamp: new Date().toISOString(),
    eventId: crypto.randomUUID(), // HU-5501: tells this review from the earlier ones of the same diff
    seq: nextSeq(), // HU-5501: orders this review among the ones saved in the same millisecond
  };
  const file = verdictPath(projectDir, hash);
  await logOverwrittenVerdict(projectDir, file); // HU-5501: a later review of this diff overwrites the verdict file, never its event
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
  await appendReviewEvent(projectDir, record); // HU-5501: logged only once its verdict is saved
  // KJC-BUG-0173: a review is the natural moment to shed dead verdicts.
  // Best-effort — hygiene must never break a save.
  try { await pruneVerdicts({ projectDir }); } catch { /* hygiene, not correctness */ }
  try {
    await pruneReviewEvents(projectDir, { maxAgeDays: VERDICT_TTL_DAYS });
  } catch {
    // hygiene, not correctness: a prune that fails keeps every event
  }
  return record;
}

/**
 * Opportunistic GC for the verdict store: removes verdict files whose mtime is
 * older than `maxAgeDays`. A verdict only counts for a byte-identical diff, so
 * an aged one can never be re-checked. `now`/`dryRun` injectable for tests.
 * @returns {Promise<{scanned:number, removed:number, expired:string[], dryRun:boolean, maxAgeDays:number}>}
 */
export async function pruneVerdicts({ projectDir, maxAgeDays = VERDICT_TTL_DAYS, now = Date.now, dryRun = false } = {}) {
  const dir = path.join(projectDir || process.cwd(), STORE_DIR);
  const cutoff = now() - maxAgeDays * 86400000;
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return { scanned: 0, removed: 0, expired: [], dryRun, maxAgeDays };
  }
  const jsons = names.filter((n) => n.endsWith(".json"));
  const expired = [];
  for (const name of jsons) {
    try {
      const st = await fs.stat(path.join(dir, name));
      if (st.mtimeMs < cutoff) expired.push(name);
    } catch { /* vanished mid-scan */ }
  }
  let removed = 0;
  if (!dryRun) {
    for (const name of expired) {
      try { await fs.unlink(path.join(dir, name)); removed += 1; } catch { /* already gone */ }
    }
  }
  return { scanned: jsons.length, removed, expired, dryRun, maxAgeDays };
}

export async function loadVerdict(projectDir, hash) {
  try {
    return JSON.parse(await fs.readFile(verdictPath(projectDir, hash), "utf8"));
  } catch {
    return null;
  }
}

/**
 * HU-5937: the latest review of diff `hash` that `holds` accepts (null for none): its verdict file or, when one `holds` refuses overwrote it
 * (another range's of the same diff), the latest the review log keeps, as a verdict file is keyed by its diff alone.
 */
export async function latestVerdictWhere(projectDir, hash, holds) {
  const file = await loadVerdict(projectDir, hash);
  if (!file || holds(file)) return file;
  const kept = (await reviewRecords(projectDir)).filter((record) => record.diffHash === hash && holds(record));
  return kept.toSorted(byTime).at(-1) ?? null;
}

/** HU-5826: a stored verdict that is Solomon's approving ruling (it outlives any later review of the same diff). */
export function isSolomonApproval(record) {
  return record?.verdict === "approved"
    && record.arbitration?.ruling === "approve"
    && typeof record.reviewer === "string"
    && record.reviewer.startsWith("solomon:");
}

/** HU-5826: the Solomon approval a stored verdict stands on: itself, the one a gate's rejection holds for the same diff, or null. */
export function heldSolomonRuling(record) {
  if (isSolomonApproval(record)) return record;
  const held = record?.heldRuling;
  return isSolomonApproval(held) && held.diffHash === record.diffHash ? held : null;
}

/**
 * ENV-F1 (KJC-TSK-0643): headless pipeline sessions call this after staging
 * and before committing. Their reviewer ALREADY cross-AI-reviewed the work,
 * so the verdict is recorded for the staged diff and the v4 pre-commit gate
 * accepts the pipeline's commit. No gate marker → no-op (zero overhead for
 * repos that never opted in). Raw git only — never a wrapped runner
 * (KJC-BUG-0115).
 * @returns {Promise<{stamped: boolean}>}
 */
export async function stampStagedVerdict({ projectDir, reviewer, summary = "", sonar = null, paths = null }) {
  const dir = projectDir || process.cwd();
  try {
    await fs.access(path.join(dir, ".karajan", "review-gate"));
  } catch {
    return { stamped: false };
  }
  // KJC-BUG-0294: the pipeline commits by path (`--only`); the verdict must bind
  // to that diff, not to other files the person had staged.
  const pathArgs = paths?.length ? ["--", ...paths] : [];
  const res = await runCommand("git", ["diff", SUBMODULE_DIFF_ARG, "--cached", ...pathArgs], { cwd: dir });
  if (res.exitCode !== 0 || !res.stdout?.trim()) return { stamped: false };
  // A deleted file cannot be indexed, so it never counts as a source to prove.
  const names = sonar?.indexed ? (await runCommand("git", ["diff", SUBMODULE_DIFF_ARG, "--cached", "--name-only", "--diff-filter=ACMR", ...pathArgs], { cwd: dir })).stdout.split("\n").filter(Boolean) : [];
  await saveVerdict(dir, res.stdout, {
    verdict: "approved", reviewer, host: "kj-pipeline", issues: [], summary,
    // KJC-TSK-0838/0839: what the pipeline's sonar stage saw, proved per staged source.
    ...(sonar ? { sonar: coverageFor(sonar, names) } : {}),
  });
  return { stamped: true };
}

/**
 * KJC-TSK-0838: the pipeline sonar stage result as a verdict sonar block.
 * SKIPPED (no remote, no key) or absent is `ran:false` WITH the reason — the
 * pre-commit check then refuses code, as it would for any other diff.
 * KJC-TSK-0839: a stage that ran carries the files its verbose scan indexed;
 * stampStagedVerdict turns them into covered/uncovered for the staged sources.
 */
export function pipelineSonarBlock(stageResult) {
  if (!stageResult) return { ran: false, source: "pipeline", reason: "the pipeline recorded no sonar stage" };
  if (!stageResult.gateStatus || stageResult.gateStatus === "SKIPPED") {
    return { ran: false, source: "pipeline", reason: stageResult.reason || stageResult.error || "the sonar stage did not run" };
  }
  return {
    ran: true, source: "pipeline", projectKey: stageResult.projectKey || null, gateStatus: stageResult.gateStatus, indexed: stageResult.indexedFiles ?? [],
  };
}

/** KJC-TSK-0839: the per-source proof of a pipeline block, against the files this commit stages. */
function coverageFor(sonar, stagedNames) {
  if (!sonar?.ran || !Array.isArray(sonar.indexed)) return sonar;
  const { indexed, ...block } = sonar;
  const seen = new Set(indexed);
  const { sources } = sourceFilesOf({}, stagedNames);
  return { ...block, covered: sources.filter((f) => seen.has(f)), uncovered: sources.filter((f) => !seen.has(f)) };
}

/**
 * Is there an APPROVED verdict for exactly this diff? `missing` (HU-4338): none was recorded at all.
 * @returns {Promise<{ok: boolean, missing?: true, verdict?: object, reason?: string, note?: string}>}
 */
export async function checkVerdict(projectDir, diff) {
  const verdict = await loadVerdict(projectDir, diffHash(diff));
  if (!verdict) {
    return { ok: false, missing: true, reason: "no verdict recorded for the current diff — run `kj review`" };
  }
  if (verdict.verdict !== "approved") {
    return { ok: false, verdict, reason: `review was rejected by ${verdict.reviewer} — fix the issues and run \`kj review\` again` };
  }
  // KJC-TSK-0886: otro kj comprobando no bloquea, pero deja rastro.
  const now = kjStamp();
  if (!stampDiffers(verdict.kj, now)) return { ok: true, verdict };
  return { ok: true, verdict, note: `verdict from ${stampLabel(verdict.kj)}, checked by ${stampLabel(now)}` };
}
