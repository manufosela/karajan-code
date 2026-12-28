/**
 * KJC-TSK-0849 (ADR 0010, RAG-C) — the session's RAG ledger as the review
 * sees it. The Sentinel records every RAG consultation per host session
 * (RAG-A) in `.karajan/harness/sentinel-state.json`. `kj review` runs as a
 * CLI and does not know the host's session id. In a LANE (a linked worktree)
 * one lane is one card, and `kj code` runs its coder as further sessions in
 * it, so the ledger is the lane's: queries and hits of every session of the
 * lane are joined. In the MAIN tree the state accumulates sessions of many
 * days and tasks, and joining them would let a new session ride on queries
 * made long ago, so it keeps the most recent session (`at`) alone; HU-6215: a
 * card's queries join it there too, the ones asked on its branch (rag-card-ledger).
 * `sessions` says how many were read, `sessionId` is the most recent one.
 * Said here and in the verdict, never assumed in silence.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { resolveSentinelRoot, verifySentinelScripts } from "../harden/sentinel-hooks.js";
import { isLane } from "../utils/is-lane.js";
// HU-6054: one way only, so no import cycle: the card ledger never imports this module.
import { joinSessions, readCardQueries } from "./rag-card-ledger.js";
import { cliQueryPlace, readRagState } from "./rag-cli-ledger.js";

/**
 * @param {string} projectDir
 * @returns {{harness: boolean, verified: boolean, mismatched: string[], available: boolean, reason?: string, sessionId?: string, queries: object[], hits: string[]}}
 *   `harness` false = no `.karajan/harness` in this tree: no host session can
 *   keep a ledger, so the requirement does not apply (said, not assumed).
 *   `verified` = the scripts on disk are byte-identical to what the INSTALLED
 *   kj writes (the tamper check's root of trust): an empty directory, an
 *   edited hook or one that predates the ledger all read as unverified, and
 *   the requirement fails closed until the human re-runs `kj harden`.
 *   HU-6054: with `cardId`, the queries kept for that card join the lane's; the harness check is the same either way.
 *   HU-6215: `typedKept` says whether a `kj rag query` typed here is kept (cliQueryPlace, the base read from `config`).
 */
export function readRagLedger(projectDir, { cardId, config } = {}) {
  return withKept(readLiveLedger(projectDir, config), cardId ? readCardQueries(projectDir, cardId, { config }) : null);
}

function readLiveLedger(projectDir, config) {
  // KJC-BUG-0223: el harness vive en la RAIZ del proyecto. Este modulo miraba
  // el directorio recibido (en la practica, process.cwd()) mientras el
  // verificador resolvia el toplevel de git, asi que desde un subdirectorio los
  // dos juzgaban sobre arboles distintos y el gate bloqueaba siempre.
  const root = resolveSentinelRoot(projectDir);
  const harnessDir = path.join(root, ".karajan", "harness");
  const harness = existsSync(harnessDir);
  const check = harness ? verifySentinelScripts({ projectDir: root }) : { ok: false, mismatched: [] };
  // KJC-BUG-0222: `drift` viaja hasta el mensaje. Un guard sellado que se ha
  // quedado atras NO lo arregla `kj harden` (lo deja en paz a proposito), asi
  // que mandar ese comando para ese fichero es un bucle.
  // HU-5920: never installed is told apart from tampered, so the reason names kj sentinel install.
  const base = { root, harness, verified: harness && check.ok === true, notInstalled: check.notInstalled === true, mismatched: check.mismatched || [], drift: check.drift || [], typedKept: Boolean(cliQueryPlace(root, config)), queries: [], hits: [] };
  // HU-3474: in a lane the state may live in the main tree; only this lane's sessions count.
  const state = readRagState(root);
  if (!state) {
    return { ...base, available: false, reason: harness ? "no session activity recorded by the Sentinel yet" : "no Sentinel harness in this tree (kj sentinel install installs it)" };
  }
  const sessions = Object.entries(state?.sessions || {});
  if (sessions.length === 0) {
    return { ...base, available: false, reason: "the sentinel state holds no session" };
  }
  sessions.sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0));
  const read = isLane(root) ? sessions : sessions.slice(0, 1);
  return { ...base, available: true, sessionId: sessions[0][0], sessions: read.length, ...(state.records ? { records: state.records } : {}), ...joinSessions(read.map(([, s]) => s)) };
}

/**
 * HU-6054: what is kept for the card joins the live ledger; with something kept the ledger is available. An unverified
 * harness vouches for nothing, kept queries included: its ledger stays as it was read, with its reason.
 */
function withKept(ledger, kept) {
  if (!kept || !ledger.verified) return ledger;
  const live = { rag_queries: ledger.queries, rag_hits: ledger.hits };
  const joined = { ...ledger, available: true, ...joinSessions([{ rag_queries: kept.queries, rag_hits: kept.hits }, live]) };
  delete joined.reason; // why the live ledger was not available no longer holds
  return joined;
}
