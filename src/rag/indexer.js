// KJC-PCS-0049 Step 4 — Indexer for the RAG pipeline. Wires the three
// previous modules together: chunker → embedder → vec store. The CLI
// (Step 6) drives this; Step 5's retriever reads what gets persisted
// here. A chokidar watcher version stays out of scope for v2.22.0 —
// indexProject() is on-demand from `kj rag index`, which keeps the
// failure mode simple (re-run to refresh).
import { existsSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { extname, isAbsolute, join, relative } from "node:path";
import { createHash } from "node:crypto";
import { execa } from "execa";

import { chunkMarkdown, chunkPlan, chunkSource } from "./chunker.js";
import { insertChunk, deleteChunksBySource, findChunkByHash, getEmbeddingsByIds } from "./vec-store.js";
import { detectAdaptersForProject, getAllCodeExtensions } from "../lang/registry.js";
import { indexableReason, listProjectFiles } from "./indexable.js";
import { EMBED_SCHEMA, embedText } from "./embed-header.js";
import { writeEmbedSchema } from "./embed-schema.js";
import { untrackedFiles } from "./worktree-files.js";

// KJC-PCS-0052 PR-A — antes vivían dos consts hard-coded para JS aquí
// (CODE_EXT_RE + SKIP_SEGMENTS). Ahora vienen del registry de adapters,
// que se consulta una vez por proceso para el conjunto global y por
// projectDir cuando hace falta filtrar el walk.
const ALL_CODE_EXTENSIONS = new Set(getAllCodeExtensions());
const ONBOARDING_DIR = "onboarding", PLANS_DIR = "plans";

function detectKind(path) {
  const ext = extname(path).toLowerCase();
  const base = path.split("/").pop() || "";
  if (ext === ".json" && (/^plan-.+\.json$/i.test(base) || path.includes(`/${PLANS_DIR}/`))) return "plan";
  if (ext === ".md") return path.includes(`/${ONBOARDING_DIR}/`) ? "onboarding" : "plan";
  if (ALL_CODE_EXTENSIONS.has(ext)) return "code";
  return null;
}

function chunksFor(path, kind) {
  const text = readFileSync(path, "utf8");
  if (kind === "plan" && extname(path) === ".json") {
    try { return chunkPlan(JSON.parse(text), { path }); }
    catch { return []; }
  }
  if (kind === "plan" || kind === "onboarding") {
    return chunkMarkdown(text, { path, kind });
  }
  // KJC-TSK-0891: a project's own prose is still a project source ("code":
  // the store's schema allows no other kind), split by headings.
  if (kind === "code" && /\.mdx?$/i.test(path)) return chunkMarkdown(text, { path, kind });
  if (kind === "code") return chunkSource(text, { path });
  return [];
}

/**
 * KJC-TSK-0891: every project source is indexed as "code". Where an adapter
 * exists it splits by symbol; any other text falls back to overlapping windows.
 */
export const sourceKind = () => "code";

/**
 * Index a single file. Returns `{ indexed, failed }`. Idempotent —
 * pre-existing chunks for this `source` path are deleted before the
 * fresh batch is written, so a second call against the same file
 * leaves the store with exactly the latest chunks (no duplicates).
 */
export async function indexFile(path, { db, embedder, logger = console, project = null, kind: declaredKind = null, root = process.cwd() } = {}) {
  if (!existsSync(path)) { logger.warn?.(`[rag-indexer] file not found: ${path}`); return { indexed: 0, failed: 0 }; }
  const kind = declaredKind ?? detectKind(path);
  if (!kind) { logger.warn?.(`[rag-indexer] unknown kind: ${path}`); return { indexed: 0, failed: 0 }; }
  const chunks = chunksFor(path, kind);
  if (!chunks.length) return { indexed: 0, failed: 0, skipped: 0 };
  deleteChunksBySource(db, path);
  let indexed = 0;
  let failed = 0;
  let skipped = 0;
  for (const ch of chunks) {
    // KJC-TSK-0484 — Skip re-embedding identical bodies for the same project.
    // KJC-BUG-0281 (#1980): the row is STILL written under the new source, with
    // the stored vector: a file whose every chunk duplicates another (CLAUDE.md
    // next to the AGENTS.md kj harden writes) was left with no rows at all, and
    // the coverage check reported it missing after every reindex.
    // KJC-TSK-1171 (RAG-B): the embedder reads the metadata header before the body, so a
    // query by file, module or symbol name lands; the stored text stays the body alone.
    // The dedup key is what the embedder read, header included, under the current schema: a
    // vector is reused only when the same body sits under the same path, symbol and lines,
    // never one embedded under another header or an older schema.
    const embeddable = embedText(ch, { root });
    const contentHash = createHash("sha256").update(`${EMBED_SCHEMA}\n${embeddable}`).digest("hex");
    try {
      const dup = findChunkByHash(db, contentHash, project);
      const stored = dup ? getEmbeddingsByIds(db, [dup.id]).get(Number(dup.id)) : null;
      const embedding = stored ?? await embedder.embed(embeddable);
      insertChunk(db, { source: path, kind: ch.metadata.kind || kind, text: ch.text, metadata: ch.metadata, embedding, project, contentHash });
      if (stored) skipped += 1; else indexed += 1;
    } catch (err) {
      failed += 1;
      logger.warn?.(`[rag-indexer] embed failed for ${path} (${chunkLabel(ch)}): ${err.message}`);
    }
  }
  const note = skipped ? `, ${skipped} dedup` : "";
  logger.info?.(`[rag-indexer] ${relative(process.cwd(), path)} → ${indexed} chunk(s) (${failed} failed${note})`);
  return { indexed, failed, skipped };
}

function chunkLabel(ch) {
  return ch.metadata?.hu_id || ch.metadata?.symbol || ch.metadata?.headingPath?.join(" > ") || "block";
}

// KJC-PCS-0052 PR-B.2.4 — Activa el camino AST en chunkers cuyo adapter
// expone `prepare()` (Python, Rust). Promise.allSettled aísla cada grammar:
// si uno falla (red, wasm corrupto), el resto se carga y los .py/.rs sin
// AST listo caen al fallback regex en chunkSource. JS no tiene `prepare`
// porque chunker-ast.js usa @babel/parser síncrono (ya cargado).
export async function prepareAdapters(adapters, { logger = console } = {}) {
  const tasks = adapters.filter((a) => typeof a.prepare === "function");
  if (tasks.length === 0) return;
  const results = await Promise.allSettled(tasks.map((a) => a.prepare()));
  results.forEach((r, i) => {
    if (r.status === "rejected") logger.warn?.(`[rag-indexer] adapter ${tasks[i].id} prepare failed: ${r.reason?.message || r.reason}`);
  });
}

async function listFiles(dir, predicate) {
  const out = [];
  async function walk(d) {
    let ents; try { ents = await readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p); else if (e.isFile() && predicate(p)) out.push(p);
    }
  }
  await walk(dir); return out;
}

/**
 * Index every Karajan-managed asset for the project: every plan-*.json
 * under `<karajanHome>/plans/<slug>/`, the onboarding brief under
 * `<karajanHome>/onboarding/`, and (optionally) source files under the
 * projectDir. Sources are gated behind `withSources: true` because
 * indexing tens of thousands of files is expensive — the CLI exposes
 * it as `--with-sources`.
 */
export async function indexProject(projectDir, { db, embedder, karajanHome, logger = console, withSources = false, exclude = [], deadline = null, now = Date.now, onProgress = null } = {}) {
  // KJC-TSK-0640: a full index must stamp HEAD too — without it,
  // last_indexed_commit stayed null after the FIRST index, so the drift
  // delta-update (maybeAutoUpdate) never engaged until a manual --since.
  const totals = { indexed: 0, failed: 0, files: 0, head: null };
  try {
    const { stdout } = await execa("git", ["-C", projectDir, "rev-parse", "HEAD"]);
    totals.head = stdout.trim();
  } catch { /* not a git repo (or zero commits) — nothing to stamp */ }
  const slug = projectDir.split("/").pop()?.replace(/[^a-zA-Z0-9._-]/g, "-").toLowerCase() || "project";
  await prepareAdapters(detectAdaptersForProject(projectDir), { logger });
  // HU-3092: past the deadline (a background indexer's) the walk stops between files; what it indexed stays.
  const stop = () => { if (deadline != null && now() >= deadline) totals.stopped = "deadline"; return Boolean(totals.stopped); };
  const planRoot = join(karajanHome, PLANS_DIR, slug);
  if (existsSync(planRoot)) {
    const plans = await listFiles(planRoot, (p) => /plan-.*\.json$/.test(p));
    for (const p of plans) {
      if (stop()) break;
      const r = await indexFile(p, { db, embedder, logger, project: slug, root: projectDir });
      totals.indexed += r.indexed; totals.failed += r.failed; totals.files += 1;
    }
  }
  const onboarding = join(karajanHome, ONBOARDING_DIR, `${slug}.md`);
  if (existsSync(onboarding) && !stop()) {
    const r = await indexFile(onboarding, { db, embedder, logger, project: slug, root: projectDir });
    totals.indexed += r.indexed; totals.failed += r.failed; totals.files += 1;
  }
  if (withSources && !totals.stopped) {
    // KJC-BUG-0062: `.kj/worktrees/HU-*/` contains git worktrees Karajan spawns
    // per HU during `kj run`; they hold complete copies of `src/` that
    // duplicate every chunk and contaminate retrieval scores. `_diet` is the
    // tests/_diet/ sandbox used by the test-diet audit harness — never user
    // code. Both viven en COMMON_SKIP_SEGMENTS dentro del registry.
    // KJC-BUG-0231: las exclusiones se juzgan DENTRO del proyecto (ruta relativa).
    // KJC-TSK-0891: sin lista de extensiones: cualquier texto que el proyecto
    // versiona, fuera lo binario, generado, enorme o excluido (indexable.js).
    const outOf = (abs) => indexableReason(relative(projectDir, abs), abs, { exclude, projectDir });
    const listed = listProjectFiles(projectDir);
    const candidates = listed ? listed.map((rel) => join(projectDir, rel)) : await listFiles(projectDir, () => true);
    const sources = candidates.filter((abs) => outOf(abs) === null);
    // Lo que un indice anterior guardo y hoy ya no entra (excluido o borrado), fuera.
    const prefix = `${projectDir}/`;
    for (const { source } of db.prepare("SELECT DISTINCT source FROM chunks WHERE project_slug = ?").all(slug)) {
      if (source.startsWith(prefix) && outOf(source) !== null) deleteChunksBySource(db, source);
    }
    for (const [i, s] of sources.entries()) {
      if (stop()) break;
      const r = await indexFile(s, { db, embedder, logger, project: slug, kind: sourceKind(), root: projectDir });
      totals.indexed += r.indexed; totals.failed += r.failed; totals.files += 1;
      onProgress?.({ done: i + 1, total: sources.length }); // KJC-BUG-0610
    }
    // KJC-TSK-1171: only a COMPLETE index of the sources carries the embed schema; a file the
    // embedder failed on leaves the marker as it was, so the rebuild is asked for again.
    if (totals.stopped) logger.info?.("[rag-indexer] deadline reached: the index is partial, no embed schema recorded");
    else if (totals.failed === 0) writeEmbedSchema(projectDir);
    else logger.warn?.(`[rag-indexer] ${totals.failed} chunk(s) failed: the embed schema is not recorded, the index will be rebuilt again`);
  }
  return totals;
}

/**
 * KJC-TSK-0455 — Re-index only the files changed between `since` and HEAD.
 * `git diff --name-status -z` drives the work: A/M re-embed, D drop chunks,
 * R drops old + indexes new. Returns `{ indexed, failed, files, deleted, head }`;
 * `head` lets callers persist via setLastIndexedCommit. Throws on diff failure
 * (shallow clone, unknown ref) so the CLI can fall back to a full reindex.
 */
export async function indexProjectDelta(projectDir, { db, embedder, since, logger = console, exclude = [], worktree = false, reconcile = [], onProgress = null } = {}) {
  const totals = { indexed: 0, failed: 0, files: 0, deleted: 0, head: null };
  const slug = projectDir.split("/").pop()?.replace(/[^a-zA-Z0-9._-]/g, "-").toLowerCase() || "project";
  const { stdout: head } = await execa("git", ["-C", projectDir, "rev-parse", "HEAD"]);
  totals.head = head.trim();
  if (totals.head === since && !worktree) return totals;
  // KJC-TSK-1174 (RAG-A1): with `worktree`, the diff ends at the files on disk instead of HEAD,
  // and untracked files join it, so what is being written is retrievable before it is committed.
  const { stdout } = await execa("git", ["-C", projectDir, "diff", "--name-status", "-z", since, ...(worktree ? [] : ["HEAD"])]);
  const parts = stdout.split("\0").filter(Boolean);
  const ops = []; // { kind: 'del'|'idx', p }
  let i = 0;
  while (i < parts.length) {
    const s = parts[i];
    if (s.startsWith("R")) { ops.push({ kind: "del", p: parts[i + 1] }, { kind: "idx", p: parts[i + 2] }); i += 3; }
    else if (s.startsWith("C")) { ops.push({ kind: "idx", p: parts[i + 2] }); i += 3; } // a copy keeps its source
    else if (s === "D") { ops.push({ kind: "del", p: parts[i + 1] }); i += 2; }
    else { ops.push({ kind: "idx", p: parts[i + 1] }); i += 2; }
  }
  if (worktree) for (const p of await untrackedFiles(projectDir)) ops.push({ kind: "idx", p });
  // Paths a previous refresh took from a dirty tree: on disk they are reindexed as they are now
  // (reverted or still dirty), gone they are dropped. Each path is handled once.
  const seen = new Set(ops.map((o) => o.p));
  for (const p of reconcile) if (!seen.has(p)) ops.push({ kind: existsSync(join(projectDir, p)) ? "idx" : "del", p });
  const adapters = detectAdaptersForProject(projectDir);
  await prepareAdapters(adapters, { logger });
  const toIndex = ops.filter((o) => o.kind === "idx");
  const missing = toIndex.filter((o) => !existsSync(isAbsolute(o.p) ? o.p : join(projectDir, o.p))).length;
  totals.missing = missing;
  // HU-5553: a delta whose paths are all absent means the wrong root, not an empty change.
  if (toIndex.length > 0 && missing === toIndex.length) {
    logger.warn?.(`[rag] none of the ${toIndex.length} path(s) changed since ${since.slice(0, 7)} exists under ${projectDir}: nothing was indexed; is this the repo root?`);
  }
  for (const [n, { kind, p }] of ops.entries()) {
    const abs = isAbsolute(p) ? p : join(projectDir, p);
    if (kind === "del") {
      totals.deleted += deleteChunksBySource(db, abs);
      logger.info?.(`[rag-indexer] delta delete ${relative(process.cwd(), abs)}`);
    } else if (indexableReason(relative(projectDir, abs), abs, { exclude, projectDir }) === null) {
      // KJC-TSK-0891: the same criterion as the full walk, not a list of extensions.
      const r = await indexFile(abs, { db, embedder, logger, project: slug, kind: sourceKind(), root: projectDir });
      totals.indexed += r.indexed; totals.failed += r.failed; totals.files += 1;
    }
    onProgress?.({ done: n + 1, total: ops.length }); // KJC-BUG-0610
  }
  return totals;
}
