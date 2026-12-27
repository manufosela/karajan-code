/**
 * KJC-TSK-0849 (ADR 0010, RAG-C) — a diff that touches source files enters
 * the review only if the session's RAG ledger (RAG-A) shows the RAG answered
 * about every staged source: the file itself or a sibling of its directory.
 * A file NEW in the diff cannot have been returned yet: it counts as covered
 * once the session consulted at all (the ADR's fallback A, same as the
 * Sentinel gate). Docs-only diffs are exempt. The only other way through is
 * a live HUMAN grant on `method.rag.code` — never an env var: an escape the
 * agent can set for itself is the hole this closes.
 *
 * The block also names the TWINS: sources the RAG returned for the same
 * concepts that are not in the diff. That list travels to the reviewer,
 * because the bugs of 2026-09-16 were exactly the twin nobody touched.
 */
import { matchesAny } from "@karajan-family/governance";
import { ragExclude } from "../rag/indexable.js";
import { kjProvenance } from "./kj-provenance.js";
import { sourceFilesOf } from "./tests-with-code.js";

export const RAG_RULE_ID = "method.rag.code";

const GRANT_HINT = `Only a human grant lifts this: kj policy grant --rule ${RAG_RULE_ID} --until <iso> --reason "<why>"`;
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
// HU-5920: no harness, or no settings file wiring it, is a Sentinel never installed here, not a tampered one.
const NOT_INSTALLED_NOTE = "The Sentinel is not installed in this checkout, so no session ledger can exist: install it with `kj sentinel install` (only git-ignored local files) or `kj harden`";
// HU-6215: where a typed query is not kept (readRagLedger's `typedKept`), the way out says where it is.
const askWhere = (ledger) => (ledger?.typedKept === false ? " on the card's branch (a `kj rag query` typed on the base branch or a detached HEAD of the main checkout is not kept)" : "");

/** HU-3981: a source the project keeps out of the index can never be returned; recomputed from the config, never from a stored claim. */
function splitExcluded(config, allSources) {
  const exclude = ragExclude(config);
  const excluded = allSources.filter((f) => matchesAny(f, exclude));
  return { excluded, sources: allSources.filter((f) => !excluded.includes(f)) };
}

function liveGrant(standingExceptions, now) {
  return standingExceptions.find((e) => e.rule_id === RAG_RULE_ID && new Date(e.expiresAt).getTime() > now.getTime()) || null;
}

/**
 * @param {object} args
 * @param {string[]} args.stagedFiles - every path of the diff
 * @param {string[]} [args.newFiles] - paths ADDED by the diff (not in HEAD)
 * @param {{available: boolean, reason?: string, queries: object[], hits: string[]}} [args.ledger]
 * @returns {{ok: boolean, mode: "docs-only"|"pass"|"granted"|"block", reason?: string, grant?: object, sources?: string[], queries?: number, covered?: string[], uncovered?: string[], twinsUntouched?: string[]}}
 */
/**
 * KJC-BUG-0222 — el comando que resuelve ESTE estado. `kj harden` repone lo que
 * nadie sello; un guard sellado que se ha quedado atras lo deja en paz a
 * proposito (KJC-BUG-0193), y avanzarlo es acto humano.
 */
function harnessRemedy(drift = []) {
  return drift.length > 0
    ? `the human runs \`kj harden\` to restore them, and \`kj harden --commit\` for the sealed ones (${drift.join(", ")}), which \`kj harden\` leaves untouched on purpose`
    : "the human runs `kj harden` to regenerate it";
}

// KJC-BUG-0613: `generated` (the review gate's generatedFiles) leaves what nobody wrote out, as the other gates do.
export function checkRagRequirement({ config = {}, stagedFiles = [], newFiles = [], ledger, standingExceptions = [], now = new Date(), env = {}, generated = new Set() }) {
  const all = sourceFilesOf(config, stagedFiles, generated).sources;
  if (all.length === 0) return { ok: true, mode: "docs-only" };
  const { sources, excluded } = splitExcluded(config, all);

  const grant = liveGrant(standingExceptions, now);
  if (grant) return { ok: true, mode: "granted", grant, sources: all, excluded };
  if (sources.length === 0) return { ok: true, mode: "pass", sources, excluded, queries: (ledger?.queries || []).length, covered: [], uncovered: [], twinsUntouched: [] };

  // An env override is REJECTED here, explicitly: whatever KJ_ALLOW_* the
  // process carries is named in the reason and changes nothing. The Sentinel
  // escape opens an edit; it never opens the review.
  const ignored = Object.keys(env || {}).filter((k) => k.startsWith("KJ_ALLOW_") && env[k] === "1");
  const overrideNote = ignored.length > 0 ? ` (${ignored.join(", ")} is not honoured here)` : "";
  const head = `The RAG must have answered about code before it is reviewed (${sources.length} staged source${sources.length === 1 ? "" : "s"})${overrideNote}`;
  // KJC-BUG-0192: no Sentinel in this tree used to PASS, which made "do not
  // harden" the comfortable way around the gate. Nobody recording the session
  // is a reason to install the harness, or to ask for a grant, never a silent
  // exemption: the proof of the method cannot depend on the project choosing
  // to install whoever records it.
  if (ledger?.harness === false || ledger?.notInstalled) {
    return { ok: false, mode: "block", sources, reason: `${head}. ${NOT_INSTALLED_NOTE}. ${GRANT_HINT}` };
  }
  // A harness that does not match the installed kj (edited, emptied, or older
  // than the ledger) cannot vouch for anything: fail closed, like the tamper
  // check does, until the human regenerates it.
  if (ledger?.harness === true && ledger?.verified === false) {
    // KJC-BUG-0222: decir CONTRA QUE no coincide. Sin ese dato el aviso se lee
    // como "kj se desincroniza solo" y se automatiza el sintoma.
    return { ok: false, mode: "block", sources, reason: `${head} — the installed Sentinel harness does not match the templates of ${kjProvenance().label} (${(ledger.mismatched || []).join(", ") || "scripts missing"}): ${harnessRemedy(ledger.drift)} before code is reviewed. ${GRANT_HINT}` };
  }
  if (!ledger?.available) {
    return { ok: false, mode: "block", sources, reason: `${head} — ${ledger?.reason || "no session ledger"}: consult the RAG about the change (kj_rag_query / kj rag query)${askWhere(ledger)} and run \`kj review --staged\` again. ${GRANT_HINT}` };
  }
  const hits = ledger.hits || [];
  const queries = (ledger.queries || []).length;
  const fresh = new Set(newFiles);
  const answered = (f) => hits.includes(f) || hits.some((h) => dirOf(h) === dirOf(f)) || (fresh.has(f) && queries > 0);
  const covered = sources.filter(answered);
  const uncovered = sources.filter((f) => !answered(f));
  const staged = new Set(stagedFiles);
  const twinsUntouched = hits.filter((h) => !staged.has(h));
  const evidence = { queries, covered, uncovered, twinsUntouched, excluded };
  if (uncovered.length > 0) {
    const list = `${uncovered.slice(0, 5).join(", ")}${uncovered.length > 5 ? "…" : ""}`;
    // HU-6043: a session that came from another lane keeps its record there: say where.
    const kept = ledger?.records?.length ? ` (the session of this lane keeps its record in ${ledger.records.join(", ")})` : "";
    return { ok: false, mode: "block", sources, ...evidence, reason: `${head} — no query of this session returned ${uncovered.length} of them (${list})${kept}: ask what they do and where else that concept lives${askWhere(ledger)}, then run \`kj review --staged\` again. ${GRANT_HINT}` };
  }
  return { ok: true, mode: "pass", sources, ...evidence };
}

/**
 * The pre-commit side (`kj review --check`): the verdict's `rag` block is the
 * evidence, recomputed against the CURRENT staged sources like the sonar
 * block — the diff hash pins the file set, so a source missing from
 * `covered` was never answered about, whatever the block claims.
 */
export function checkRagVerdict({ config = {}, stagedFiles = [], rag, harness = true, verified = true, notInstalled = false, mismatched = [], drift = [], standingExceptions = [], now = new Date(), generated }) {
  // KJC-BUG-0624 (#4486): what nobody wrote leaves the commit gate as it left the review (KJC-BUG-0613).
  const all = sourceFilesOf(config, stagedFiles, generated).sources;
  if (all.length === 0) return { ok: true, mode: "docs-only" };
  const { sources, excluded } = splitExcluded(config, all);
  const grant = liveGrant(standingExceptions, now);
  if (grant) return { ok: true, mode: "granted", grant, sources: all, excluded };
  if (sources.length === 0) return { ok: true, mode: "pass", sources, excluded };
  const head = `The RAG must have answered about code before it is committed (${sources.length} staged source${sources.length === 1 ? "" : "s"})`;
  // KJC-BUG-0192: same rule on the --check side, so the commit gate cannot be
  // opened by removing the supervisor either.
  if (!harness || notInstalled) {
    return { ok: false, mode: "block", sources, reason: `${head}. ${NOT_INSTALLED_NOTE}. ${GRANT_HINT}` };
  }
  if (!verified) {
    return { ok: false, mode: "block", sources, reason: `${head} — the installed Sentinel harness does not match the templates of ${kjProvenance().label} (${mismatched.join(", ") || "scripts missing"}): ${harnessRemedy(drift)}. ${GRANT_HINT}` };
  }
  if (!rag) {
    return { ok: false, mode: "block", sources, reason: `${head} — the verdict carries no rag block; run \`kj review --staged\` again. ${GRANT_HINT}` };
  }
  // The block's mode is a claim, never an authorization: a grant or a missing
  // harness only count when they hold NOW (checked above). So the block can
  // only prove coverage — a "granted" or "no-harness" it recorded has lapsed.
  if (rag.mode !== "pass" || !Array.isArray(rag.covered)) {
    return { ok: false, mode: "block", sources, reason: `${head} — the verdict's rag block is malformed (mode ${JSON.stringify(rag.mode ?? null)}, covered ${Array.isArray(rag.covered) ? "list" : typeof rag.covered}); run \`kj review --staged\` again. ${GRANT_HINT}` };
  }
  const coveredSet = new Set(rag.covered);
  const uncovered = sources.filter((f) => !coveredSet.has(f));
  if (uncovered.length > 0) {
    const list = `${uncovered.slice(0, 5).join(", ")}${uncovered.length > 5 ? "…" : ""}`;
    return { ok: false, mode: "block", sources, reason: `${head} — the session ledger never covered ${uncovered.length} of them (${list}); consult the RAG and run \`kj review --staged\` again. ${GRANT_HINT}` };
  }
  return { ok: true, mode: "pass", sources, excluded };
}

/** The `rag` block stored in the verdict, bound to the diff hash like `sonar`. */
export function ragBlock(req, ledger) {
  return {
    mode: req.mode,
    sessionId: ledger?.sessionId || null,
    queries: req.queries ?? (ledger?.queries || []).length,
    covered: req.covered || [],
    uncovered: req.uncovered || [],
    twinsUntouched: req.twinsUntouched || [],
    excluded: req.excluded || [],
  };
}
