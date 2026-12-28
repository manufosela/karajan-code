/**
 * HU-6107 (#6107): a host without the Sentinel's PostToolUse hook records no RAG
 * query, so method.rag.code blocked whatever was asked. A `kj rag query` run in a
 * lane keeps what it asked and the sources of this repo it returned, in the
 * harness folder (protected from agents, ignored by git as `.karajan/harness/*.json`),
 * and the review reads it as one more session of the lane. Claude Code (CLAUDECODE)
 * records through its hook and nothing is written here, but for what kj asks by itself
 * (HU-6215), which no hook sees. The main checkout keeps them on the branch that bounds
 * them (mainCheckoutBranch), and the card ledger reads them by branch. One file per query, so two queries at once never lose one:
 * reading joins the latest KEPT_QUERIES, writing removes the older ones. When the lane
 * takes another card, the outgoing one keeps its queries in its own file and the ones
 * asked before go: a reused lane never hands the new card what the previous one asked.
 * Each query names the branch it was asked on, so the ones asked on the new card's own
 * branch before the step that takes it (a change the agent writes itself, then its review) stay its own,
 * and the lane's first card takes none asked on another branch.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { baseBranchSource } from "../config/base-branch.js";
import { readLaneSentinelState } from "../harden/sentinel-lane-state.js";
import { resolveSentinelRoot } from "../harden/sentinel-hooks.js";
import { checkedOutBranch } from "../utils/checked-out-branch.js";
import { isLane } from "../utils/is-lane.js";

const KEPT_QUERIES = 50;
// The zero-padded time first, so the names sort as the queries were asked.
const QUERY_FILE = /^rag-cli-(\d{15})-\d+-[\w-]+\.json$/;
const harnessOf = (root) => path.join(root, ".karajan", "harness");
const realOf = (p) => { try { return realpathSync(p); } catch { return p; } };
const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };

/** The names of the kept query files, oldest first. */
function queryFiles(root) {
  try { return readdirSync(harnessOf(root)).filter((n) => QUERY_FILE.test(n)).toSorted(); } catch { return []; }
}

function keptQueries(root) {
  return queryFiles(root).slice(-KEPT_QUERIES).map((n) => readJson(path.join(harnessOf(root), n))).filter((q) => Number.isFinite(q?.ts));
}

/** The sources inside this tree, as the staged paths name them; the rest is another project's. */
function insideRoot(root, hits) {
  const base = realOf(root);
  const rel = hits.filter((h) => typeof h?.source === "string")
    .map((h) => path.relative(base, realOf(path.resolve(base, h.source))).split(path.sep).join("/"));
  return [...new Set(rel)].filter((r) => r && r !== ".." && !r.startsWith("../") && !path.isAbsolute(r));
}

/** Written whole under a dot name and renamed, so a reader never sees half a query. */
function writeQuery(root, query) {
  const name = `rag-cli-${String(query.ts).padStart(15, "0")}-${process.pid}-${randomUUID()}.json`;
  const tmp = path.join(harnessOf(root), `.${name}`);
  writeFileSync(tmp, JSON.stringify(query));
  renameSync(tmp, path.join(harnessOf(root), name));
}

function forgetOlderQueries(root) {
  for (const n of queryFiles(root).slice(0, -KEPT_QUERIES)) rmSync(path.join(harnessOf(root), n), { force: true });
}

/** Removes the queries of the lane at `root` asked before `before`, by the time their file is named after, but for the files `stays` holds. */
function forgetQueriesBefore(root, before, stays) {
  const older = queryFiles(root).filter((n) => Number(QUERY_FILE.exec(n)[1]) < before).map((n) => path.join(harnessOf(root), n));
  for (const file of older) if (!stays(file)) rmSync(file, { force: true });
}

/** Removes the queries of the lane at `root` asked before `before`, by the time their file is named after, but for those asked on `exceptBranch`. */
export function forgetCliQueriesBefore(root, before, { exceptBranch = null } = {}) {
  forgetQueriesBefore(root, before, (file) => Boolean(exceptBranch) && readJson(file)?.branch === exceptBranch);
}

/**
 * Removes the queries of the lane at `root` asked before `before` on another branch than `branch`; with none (a
 * detached HEAD), those asked on a branch. The lane's first card takes, of what was asked before it, only its branch's.
 */
export function forgetCliQueriesOffBranch(root, before, branch) {
  forgetQueriesBefore(root, before, (file) => {
    const query = readJson(file);
    return Boolean(query) && (query.branch ?? null) === (branch ?? null);
  });
}

/**
 * HU-6215: the branch that bounds a query in the main checkout at `root`: the one checked out, or none on its base
 * (config base_branch or the repo's default) or a detached HEAD, where a query is no card's.
 */
export function mainCheckoutBranch(root, config = null) {
  const branch = checkedOutBranch(root);
  return branch && branch !== baseBranchSource({ config, projectDir: root }).branch ? branch : null;
}

/**
 * HU-6215: where a CLI query asked in `root` is kept, as `{branch}`: a lane with a harness (no branch when detached), or
 * the main checkout's harness on the branch mainCheckoutBranch names. Null where it is not kept.
 */
export function cliQueryPlace(root, config = null) {
  if (!existsSync(harnessOf(root))) return null;
  if (isLane(root)) return { branch: checkedOutBranch(root) };
  const branch = mainCheckoutBranch(root, config);
  return branch ? { branch } : null;
}

/** HU-6215: the kept CLI queries asked on `branch`; none without one. */
export function cliQueriesOn(root, branch) {
  return branch ? keptQueries(root).filter((q) => q.branch === branch) : [];
}

/**
 * Keeps one answered CLI query where cliQueryPlace says, with the branch it was asked on; anywhere else it does nothing.
 * Under Claude Code its hook records a typed query; `askedByKj` (HU-6215), what kj asks by itself, is kept all the same.
 */
export function noteCliRagQuery({ projectDir, text, hits, config = null, askedByKj = false, env = process.env, now = Date.now() }) {
  if (env.CLAUDECODE && !askedByKj) return;
  const root = resolveSentinelRoot(projectDir);
  const place = cliQueryPlace(root, config);
  if (!place) return;
  writeQuery(root, { ts: now, text: String(text).slice(0, 200), hits: insideRoot(root, hits), ...(place.branch ? { branch: place.branch } : {}) });
  forgetOlderQueries(root);
}

/** The lane's Sentinel state with its CLI queries as one more session; elsewhere, the state as it is. */
export function readRagState(projectDir) {
  const state = readLaneSentinelState(projectDir);
  const queries = isLane(projectDir) ? keptQueries(projectDir) : [];
  if (queries.length === 0) return state;
  const cli = { at: queries.at(-1).ts, rag_queries: queries, rag_hits: queries.flatMap((q) => q.hits ?? []) };
  return { ...state, sessions: { ...state?.sessions, "kj-cli": cli } };
}
