/**
 * HU-6107 (#6107): a host without the Sentinel's PostToolUse hook records no RAG
 * query, so method.rag.code blocked whatever was asked. A `kj rag query` run in a
 * lane keeps what it asked and the sources of this repo it returned, in the
 * harness folder (protected from agents), and the review reads it as one more
 * session of the lane. Claude Code (CLAUDECODE) records through its hook and
 * nothing is written here; the main tree has no session to bound a query by.
 */
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readLaneSentinelState } from "../harden/sentinel-lane-state.js";
import { resolveSentinelRoot } from "../harden/sentinel-hooks.js";
import { isLane } from "./rag-card-ledger.js";

const KEPT_QUERIES = 50;
const fileOf = (root) => path.join(root, ".karajan", "harness", "rag-cli.json");
const realOf = (p) => { try { return realpathSync(p); } catch { return p; } };

function keptQueries(root) {
  try {
    const { queries } = JSON.parse(readFileSync(fileOf(root), "utf8"));
    return Array.isArray(queries) ? queries : [];
  } catch { return []; }
}

/** The sources inside this tree, as the staged paths name them; the rest is another project's. */
function insideRoot(root, hits) {
  const base = realOf(root);
  const rel = hits.filter((h) => typeof h?.source === "string")
    .map((h) => path.relative(base, realOf(path.resolve(base, h.source))).split(path.sep).join("/"));
  return [...new Set(rel)].filter((r) => r && r !== ".." && !r.startsWith("../") && !path.isAbsolute(r));
}

/** Keeps one answered CLI query of a lane that has a harness; anywhere else it does nothing. */
export function noteCliRagQuery({ projectDir, text, hits, env = process.env, now = Date.now() }) {
  if (env.CLAUDECODE) return;
  const root = resolveSentinelRoot(projectDir);
  const file = fileOf(root);
  if (!isLane(root) || !existsSync(path.dirname(file))) return;
  const query = { ts: now, text: String(text).slice(0, 200), hits: insideRoot(root, hits) };
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ queries: [...keptQueries(root), query].slice(-KEPT_QUERIES) }));
  renameSync(tmp, file);
}

/** The lane's Sentinel state with its CLI queries as one more session; elsewhere, the state as it is. */
export function readRagState(projectDir) {
  const state = readLaneSentinelState(projectDir);
  const queries = isLane(projectDir) ? keptQueries(projectDir) : [];
  if (queries.length === 0) return state;
  const cli = { at: queries.at(-1).ts, rag_queries: queries, rag_hits: queries.flatMap((q) => q.hits ?? []) };
  return { ...state, sessions: { ...state?.sessions, "kj-cli": cli } };
}
