import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
// KJC-PCS-0049 Step 6 — `kj rag` command group. Two subcommands:
//   kj rag index [--project <slug>] [--with-sources]
//   kj rag query <text>   [--scope plans|code|onboarding|all] [--top-k N] [--json]
// Closes the v2.22.0 RAG MVP end-to-end from the terminal.
import { countChunks, deleteChunksBySource, projectSlug, getLastIndexedCommit, setLastIndexedCommit } from "../rag/vec-store.js";
import { makeGovernedEmbedder } from "../rag/governed-embedder.js";
import { indexFile, indexProject, indexProjectDelta, sourceKind } from "../rag/indexer.js";
import { indexableReason, ragExclude } from "../rag/indexable.js";
import { fileIndexState } from "../rag/coverage.js";
import { query } from "../rag/retriever.js";
import { pathNamedHits, withPathNamedHits } from "../rag/path-hits.js";
import { installPostMergeHook, maybeAutoUpdate } from "../rag/auto-update.js";
import { noteDeadline, noteIndexProgress } from "../rag/bootstrap-index.js";
import { claimLease, holderLabel, indexLeasePath, releaseLease } from "../rag/pid-lease.js";
import { indexLibrary, LIBRARY_PROJECT } from "../rag/library.js";
import { compareToBaseline, loadGoldenQueries, runEval } from "../rag/eval.js";
import { getKarajanHome } from "../utils/paths.js";
import { countProjectChunks, countProjectSources, emptyIndexRemedy, migrateProjectIndex } from "../rag/migrate.js";
import { openLibraryStore, openProjectStore, projectDbPath } from "../rag/project-store.js";
import { noteRagAnswer, noteRagIndex, noteRagQuery } from "../rag/answer-note.js";
import { staleFromUpdate, traceRagQuery } from "../rag/rag-trace.js";
import { noteCliRagQuery } from "../review/rag-cli-ledger.js";
import { resolveLaneDir } from "../utils/lane-dir.js";

// HU-5553: the rag root is config.projectDir, else the repo top level of the cwd (so a subfolder
// indexes and measures the repo, not itself), else the cwd when it is not a git repo.
export function ragRoot(config, cwd = process.cwd()) {
  if (config?.projectDir) return config.projectDir;
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || cwd;
  } catch {
    return cwd;
  }
}

// HU-5553: without a configured projectDir a relative path is the caller's, resolved against the cwd.
function callerPath(config, file) {
  return config?.projectDir ? file : resolve(process.cwd(), file);
}

// KJC-TSK-0882 (ADR 0011): el indice es del proyecto, no de la maquina.
function openDb(config) {
  return openProjectStore({ projectDir: ragRoot(config), dim: config?.rag?.embedder?.dim || 768 });
}

async function indexFiles({ files, projectDir, db, embedder, slug, logger, json, exclude }) {
  const totals = { indexed: 0, failed: 0, files: 0, deleted: 0 };
  for (const file of files) {
    const abs = isAbsolute(file) ? file : join(projectDir, file);
    if (!existsSync(abs)) {
      totals.deleted += deleteChunksBySource(db, abs); // gone from disk: gone from the index
      continue;
    }
    // KJC-TSK-0891: the same criterion and kind as the full walk, or the
    // remedy rag-first names would index nothing for a .mdx or a .astro.
    const out = indexableReason(relative(projectDir, abs), abs, { exclude, projectDir });
    if (out) {
      logger.warn?.(`[rag] ${out}: not indexed`);
      continue;
    }
    const r = await indexFile(abs, { db, embedder, logger, project: slug, kind: sourceKind(), root: projectDir });
    totals.indexed += r.indexed; totals.failed += r.failed; totals.files += 1;
  }
  const deleted = totals.deleted ? `, ${totals.deleted} chunks deleted` : "";
  if (json) process.stdout.write(`${JSON.stringify(totals)}\n`);
  else logger.info(`[rag] indexed ${totals.indexed} chunk(s) across ${totals.files} file(s) (${totals.failed} failed${deleted})`);
  return totals;
}

// HU-3092: the background indexer is given the time it may stop at; unset, non-numeric or <= 0 means none.
const deadlineFromEnv = () => { const n = Number(process.env.KJ_RAG_DEADLINE); return Number.isFinite(n) && n > 0 ? n : null; };

// The partial index keeps its chunks but not its commit: the marker says why it stopped, the warning how to finish.
function reportDeadline({ totals, projectDir, logger, json }) {
  noteDeadline(projectDir);
  logger.warn?.(`[rag] KJ_RAG_DEADLINE reached after ${totals.files} file(s): the index is partial and its commit is not recorded; run kj rag index --with-sources by hand`);
  if (json) process.stdout.write(`${JSON.stringify(totals)}\n`);
  return totals;
}

// KJC-BUG-0610: a background index notes how far it is on its marker (a foreground one is not named
// there, so nothing is written), at most this often, and always the last file.
export const PROGRESS_EVERY_MS = 2000;
function progressNoter(projectDir, clock = Date.now) {
  let last = null, at = 0;
  const onProgress = (progress) => {
    last = progress;
    if (progress.done < progress.total && clock() - at < PROGRESS_EVERY_MS) return;
    at = clock();
    noteIndexProgress(projectDir, { progress });
  };
  return { onProgress, finish: (totals) => noteIndexProgress(projectDir, { progress: last, totals }) };
}

// HU-3116: the cooperative stop only looks between files; a hung embed call is ended this long after the deadline.
// It stays inside DEADLINE_MARGIN_MS (60 s), so the child is gone before its lease reads as expired.
export const BACKSTOP_GRACE_MS = 30 * 1000;

export async function ragIndexCommand({ config, logger, flags = {}, backstop = {} }) {
  const { setTimer = setTimeout, clearTimer = clearTimeout, exit = process.exit } = backstop;
  const projectDir = ragRoot(config);
  const deadline = deadlineFromEnv();
  // Past already (a queued start, a slow machine): nothing is opened, claimed or embedded.
  if (deadline !== null && Date.now() >= deadline) return reportDeadline({ totals: { indexed: 0, failed: 0, files: 0, stopped: "deadline" }, projectDir, logger, json: flags.json });
  let heldLease = null;
  const timer = deadline === null ? null : setTimer(() => {
    if (heldLease) releaseLease(heldLease);
    noteDeadline(projectDir);
    logger.warn?.("[rag] KJ_RAG_DEADLINE passed with an embed call still hung: the index is partial and its commit is not recorded; run kj rag index --with-sources by hand");
    exit(0);
  }, Math.max(0, deadline + BACKSTOP_GRACE_MS - Date.now()));
  timer?.unref?.();
  const db = openDb(config);
  noteRagIndex({ projectDir, phase: "start" }); // KJC-TSK-1521: kj stage shows kaRAGan at it
  try {
    const slug = projectSlug(projectDir);
    const embedder = makeGovernedEmbedder(config);
    // KJC-TSK-0891: exactly these files. The remedy rag-first names for a file
    // missing from the index: `--since auto` only reaches what changed.
    // HU-5553: without a configured projectDir a relative --file is the caller's, resolved against the cwd.
    const files = flags.file?.map((f) => callerPath(config, f));
    if (files?.length) return await indexFiles({ files, projectDir, db, embedder, slug, logger, json: flags.json, exclude: ragExclude(config) });
    const sinceFlag = flags.since;
    // KJC-TSK-0455 — `--since auto` resolves to the last commit we indexed;
    // an explicit ref is honoured as-is. Without a baseline (first-time
    // index) we fall back to a full reindex with a friendly warning so the
    // hook in PR2 stays a no-op-friendly entrypoint.
    let since = null;
    if (sinceFlag) {
      since = sinceFlag === "auto" ? getLastIndexedCommit(db, slug) : sinceFlag;
      if (!since) logger.warn?.("[rag] --since auto: no previous index recorded; running full index");
    }
    let totals;
    const progress = progressNoter(projectDir);
    if (since) {
      try {
        totals = await indexProjectDelta(projectDir, { db, embedder, since, logger, exclude: ragExclude(config), onProgress: progress.onProgress });
      } catch (err) {
        logger.warn?.(`[rag] delta index failed (${err.message}); falling back to full index`);
        totals = null;
      }
    }
    if (!totals) {
      // HU-2907: a full foreground index holds the machine lease, so background lanes defer to it.
      // The bootstrap child finds its spawning parent in the lease (it names itself first): kin.
      const lease = indexLeasePath();
      const claim = claimLease(lease, { projectDir, slug }, { kin: [process.ppid] });
      if (!claim.claimed) {
        const who = `[rag] another index is running (${holderLabel(claim)})`;
        // HU-3279: yield (EX_TEMPFAIL) unless forced; the other holder's lease is never touched.
        if (!flags.force) {
          logger.warn?.(`${who}: not indexing (exit code 75); rerun with --force to index anyway`);
          process.exitCode = 75;
          return null;
        }
        logger.warn?.(`${who}; --force given, forcing: indexing anyway`);
      } else heldLease = lease;
      try {
        totals = await indexProject(projectDir, {
          db, embedder,
          karajanHome: getKarajanHome(), logger,
          withSources: Boolean(flags.withSources),
          exclude: ragExclude(config), deadline, onProgress: progress.onProgress,
        });
      } finally { if (claim.claimed) releaseLease(lease); }
    }
    progress.finish(totals); // before the deadline note, which closes the marker
    if (totals.stopped) return reportDeadline({ totals, projectDir, logger, json: flags.json });
    if (totals.head) setLastIndexedCommit(db, slug, totals.head);
    // KJC-TSK-0697 — the library corpus refreshes on every index run.
    // Best-effort and cheap: a handful of cards, content-hash dedup.
    // KJC-TSK-0883: el canon de la maquina a su base; las fichas del proyecto, a la suya.
    try {
      const lib = openLibraryStore({ dim: config?.rag?.embedder?.dim || 768 });
      try { await indexLibrary({ db: lib, embedder, logger, scope: "machine" }); } finally { lib.close(); }
      await indexLibrary({ db, embedder, logger, projectDir, scope: "project", project: slug });
    } catch (err) {
      logger.warn?.(`[rag] library index failed: ${err.message}`);
    }
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(totals)}\n`);
    } else {
      logger.info(`[rag] indexed ${totals.indexed} chunk(s) across ${totals.files} file(s) (${totals.failed} failed${totals.deleted ? `, ${totals.deleted} chunks deleted` : ""})`);
    }
    return totals;
  } finally {
    if (timer) clearTimer(timer);
    db.close();
    noteRagIndex({ projectDir, phase: "end" });
  }
}

// KJC-TSK-0455 — `kj rag install-hooks` wires the post-merge hook so the
// local index keeps up after `git pull` / merges. Opt-in to keep us from
// silently writing under `.git/hooks/`; pre-run drift check covers users
// who never run it.
export async function ragInstallHooksCommand({ config, logger, flags = {} }) {
  const projectDir = ragRoot(config);
  const res = await installPostMergeHook({ projectDir, logger });
  if (flags.json) process.stdout.write(`${JSON.stringify(res)}\n`);
  else if (res.installed) logger.info(`[rag] installed post-merge hook at ${res.target}${res.hooksPath ? ` (core.hooksPath=${res.hooksPath})` : ""}`);
  else if (res.covered) logger.info(`[rag] ${res.target} already reindexes the RAG (kj-managed); nothing to do`);
  return res;
}

/** `askedByKj` (HU-6215): kj asks by itself (the tester's and the coder's RAG context); no CLI option nor env var sets it. */
export async function ragQueryCommand({ text, config, logger, flags = {}, askedByKj = false }) {
  if (!text) throw new Error("kj rag query: text argument required");
  // HU-4123: --lane answers from that lane's own index and files.
  if (flags.lane) config = { ...config, projectDir: resolveLaneDir(flags.lane, ragRoot(config)) };
  // ENV-E1 (KJC-TSK-0640): never serve stale code — delta-update on drift
  // before searching. Same escape hatches as the pre-run check
  // (--no-rag-update / config.rag.autoUpdate); failures degrade to a warn
  // inside maybeAutoUpdate and the query proceeds with the current index.
  const update = await maybeAutoUpdate({ projectDir: ragRoot(config), config, logger, flags });
  // KJC-TSK-0883: --library abre la base del canon, no la del proyecto.
  const db = flags.library ? openLibraryStore({ dim: config?.rag?.embedder?.dim || 768 }) : openDb(config);
  try {
    const projectDir = ragRoot(config);
    const topK = Math.max(1, Number(flags.topK) || 5);
    const scope = flags.scope || "all";
    // KJC-TSK-0697 — `--library` targets the distilled-canon collection:
    // its own project namespace plus the kind filter.
    const library = Boolean(flags.library);
    const project = library ? LIBRARY_PROJECT : queryProject(flags, projectDir);
    const checkedAt = performance.now();
    if (reportEmptyIndex({ db, project, library, config, flags, topK, scope, logger })) {
      // HU-4867: an empty index answers too, so it leaves its line, with no hits.
      traceRagQuery(projectDir, { source: "cli", hits: [], latencyMs: performance.now() - checkedAt, stale: staleFromUpdate(update) }, { logger });
      return [];
    }
    // KJC-BUG-0258: chunks of plans and briefs but none of the project's own files
    // answer nothing about the code; said now, not when kj review --staged blocks.
    if (!library && project && countProjectSources(db, project, projectDir) === 0) {
      logger.warn("[rag] this project's index holds none of its own files (only plans or briefs): run kj rag index --with-sources");
    }
    const { mode, rrfK } = searchSettings({ config, flags, logger });
    // KJC-TSK-1180 (RAG-B3): a relative `source~=` prefix is placed under this project's root.
    const where = whereFor(flags, library);
    const rerankOpts = rerankOptionsFor({ config, flags, logger });
    noteRagQuery({ projectDir }); // KJC-TSK-1630: kj stage shows kaRAGan at it until the answer
    const startedAt = performance.now();
    const ranked = await query(db, makeGovernedEmbedder(config), text, { topK, scope, project, mode, rrfK, where, whereRoot: projectDir, rerankOpts });
    const hits = library ? ranked : withPathNamedHits(pathNamedHits(db, text, { project, projectDir }), ranked, topK);
    const latencyMs = performance.now() - startedAt;
    printHits(hits, flags, logger);
    noteRagAnswer({ projectDir, text, hits });
    if (!library) noteCliRagQuery({ projectDir, text, hits, config, askedByKj }); // HU-6107: what the review reads without a Sentinel hook
    traceRagQuery(projectDir, { source: "cli", hits, latencyMs, stale: staleFromUpdate(update) }, { logger }); // HU-4867
    return hits;
  } finally {
    db.close();
  }
}

/**
 * KJC-TSK-0438 — project isolation. Auto-detect slug from projectDir
 * (basename normalised); `--project all` disables the filter, `--project
 * <slug>` overrides. Pre-v2.27 chunks with NULL slug are only visible
 * when no filter is in effect.
 */
function queryProject(flags, projectDir) {
  if (flags.project === "all") return null;
  return flags.project || projectSlug(projectDir) || null;
}

/**
 * KJC-BUG-0061 follow-up: align the CLI `--json` shape with the MCP
 * handler. The MCP tool responds `{ hits: [], empty: true, topK, scope }`
 * so agents (and the `/kj-rag-query` skill from Camino B) have a
 * deterministic recovery signal. The CLI was emitting just `[]`, which
 * is indistinguishable from "query returned zero hits over a populated
 * store" and forced consumers to parse stderr.
 * KJC-TSK-0882: cuenta lo de ESTE proyecto; chunks ajenos no son respuesta.
 * @returns {boolean} true when the index has nothing to answer with (and it was said)
 */
function reportEmptyIndex({ db, project, library, config, flags, topK, scope, logger }) {
  if (countChunks(db) > 0 && !(project && countProjectChunks(db, project) === 0)) return false;
  // La library se rellena en cada `kj rag index`; migrar la llevaria al proyecto.
  const remedy = library ? "kj rag index" : emptyIndexRemedy({ slug: project, legacyPath: join(getKarajanHome(), "rag.db"), dim: config?.rag?.embedder?.dim || 768 });
  logger.warn(`[rag] ${library ? "the library index" : "this project's index"} holds no chunks of ${project || "any project"}: this is not an answer, run ${remedy}`);
  if (flags.json) process.stdout.write(`${JSON.stringify({ hits: [], empty: true, topK, scope, remedy })}\n`);
  return true;
}

/**
 * KJC-TSK-1180 (RAG-C, core 1.6.0): hybrid fusion is reciprocal rank; `alpha` weighs nothing
 * any more, so a value that is still around is said once, never silently ignored.
 */
function searchSettings({ config, flags, logger }) {
  if ((flags.alpha !== undefined && flags.alpha !== "0.6") || config?.rag?.search?.alpha !== undefined) {
    logger.warn("[rag] alpha no longer applies: hybrid fusion is reciprocal rank (RRF); tune rag.search.rrf_k instead and drop alpha from the config");
  }
  const rrfK = config?.rag?.search?.rrf_k;
  if (rrfK !== undefined && !(Number.isInteger(rrfK) && rrfK > 0)) throw new Error(`rag.search.rrf_k must be a positive integer, got ${JSON.stringify(rrfK)}`);
  return { mode: flags.mode || "hybrid", rrfK };
}

/**
 * Safe by grammar: parseWhere (core where-parser.js) accepts ONLY
 * AND-joined key=value pairs — an OR or parens never parses, so the
 * composed clause cannot leak past the kind filter; it fails loudly.
 */
function whereFor(flags, library) {
  if (!library) return flags.where || null;
  return flags.where ? `kind=library AND ${flags.where}` : "kind=library";
}

function printHits(hits, flags, logger) {
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(hits)}\n`);
    return;
  }
  for (const h of hits) {
    const label = h.metadata?.hu_id || h.metadata?.symbol || h.metadata?.headingPath?.join(" > ") || "block";
    logger.info(`[${h.kind} · ${label} · score=${h.score.toFixed(4)}] ${h.source}`);
    logger.info(h.text.length > 240 ? `${h.text.slice(0, 240)}…` : h.text);
    logger.info("");
  }
}

// KJC-TSK-1181 (RAG-D2): the cross-encoder, from the flag or from rag.search.rerank in the config
// (enabled, top_n, model). Without the library or the model the retrieval answers alone and the
// install is said once per process, never on every query, never in silence.
const rerankWarned = new Set();
export function rerankOptionsFor({ config, flags = {}, logger }) {
  const cfg = config?.rag?.search?.rerank ?? {};
  const enabled = flags.rerank === true || (flags.rerank !== false && cfg.enabled === true);
  if (!enabled) return null;
  const topN = flags.rerankTopN ?? cfg.top_n;
  if (topN !== undefined && !(Number.isInteger(Number(topN)) && Number(topN) > 0)) throw new Error(`rag.search.rerank.top_n must be a positive integer, got ${JSON.stringify(topN)}`);
  const key = config?.projectDir || "rerank";
  return {
    model: flags.rerankModel || cfg.model || undefined,
    ...(topN === undefined ? {} : { topN: Number(topN) }),
    onUnavailable: (err) => {
      if (rerankWarned.has(key)) return;
      rerankWarned.add(key);
      logger.warn(`[rag] rerank skipped: ${err.message}. Install it with npm install @huggingface/transformers; the retrieval answered without it`);
    },
  };
}

// KJC-TSK-0483 — `kj rag eval`. Runs the retriever against a golden query
// set and reports recall@5, recall@10 and MRR per query and aggregated.
// Exit code != 0 when `--min-recall` is set and the aggregated recall@5
// falls below the threshold — lets CI fail noisily on retrieval regressions.
const DEFAULT_GOLDEN = "tests/rag/golden-queries.json";
export async function ragEvalCommand({ config, logger, flags = {} }) {
  const db = openDb(config);
  try {
    const goldenPath = flags.golden || DEFAULT_GOLDEN;
    const queries = loadGoldenQueries(goldenPath);
    const topK = Math.max(1, Number(flags.topK) || 10);
    const detected = projectSlug(ragRoot(config));
    const project = flags.project === "all" ? null : (flags.project || detected || null);
    const embedder = makeGovernedEmbedder(config);
    // KJC-TSK-1181: measured with the cross-encoder too, so its default is a number, not a hunch.
    const rerankOpts = rerankOptionsFor({ config, flags, logger });
    const runQuery = async (text, k) => query(db, embedder, text, { topK: k, scope: "all", project, rerankOpts });
    const report = await runEval(queries, runQuery, { topK, ks: [5, 10] });
    const { aggregate: agg } = report;
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(report)}\n`);
    } else {
      const lat = agg.latency ? ` · latency mean=${agg.latency.meanMs}ms p95=${agg.latency.p95Ms}ms` : "";
      logger.info(`[rag-eval] ${agg.n} queries · recall@5=${agg.recall["@5"].toFixed(3)} · recall@10=${agg.recall["@10"].toFixed(3)} · MRR=${agg.mrr.toFixed(3)}${lat}`);
      for (const r of report.results) {
        const rank = r.firstRank == null ? "—" : `#${r.firstRank}`;
        logger.info(`  [${rank}] ${r.query}`);
      }
    }
    const minRecall = Number(flags.minRecall);
    if (Number.isFinite(minRecall) && agg.recall["@5"] < minRecall) {
      logger.error?.(`[rag-eval] recall@5=${agg.recall["@5"].toFixed(3)} below --min-recall=${minRecall}`);
      process.exitCode = 1;
    }
    // KJC-TSK-1170 (RAG-E): freeze the numbers, or fail when they got worse than the frozen ones.
    if (flags.saveBaseline) {
      const doc = { measuredAt: new Date().toISOString(), golden: goldenPath, topK, embedder: config?.rag?.embedder ?? null, search: config?.rag?.search ?? null, aggregate: agg };
      writeFileSync(flags.saveBaseline, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
      logger.info(`[rag-eval] baseline saved to ${flags.saveBaseline}`);
    }
    if (flags.baseline) {
      const base = JSON.parse(readFileSync(flags.baseline, "utf8"));
      const check = compareToBaseline(agg, base.aggregate ?? base);
      if (!check.ok) {
        logger.error?.(`[rag-eval] worse than the baseline ${flags.baseline}:\n  - ${check.problems.join("\n  - ")}`);
        process.exitCode = 1;
      } else {
        logger.info(`[rag-eval] not worse than the baseline ${flags.baseline}`);
      }
    }
    return report;
  } finally {
    db.close();
  }
}

/**
 * KJC-BUG-0216 (issue #1807) — el hecho comprobable que el gate rag-first
 * necesita antes de exigir una consulta: PUEDE el RAG responder sobre este
 * fichero. Exit 0 = si; exit 1 = no, y la razon (sin adapter, segmento
 * excluido, indice vacio o por detras) va en la salida.
 */
export async function ragCoversCommand({ file, config, flags = {} }) {
  const projectDir = ragRoot(config);
  const db = openDb(config);
  try {
    const state = fileIndexState(projectDir, callerPath(config, file), { db, exclude: ragExclude(config) });
    if (flags.json) process.stdout.write(`${JSON.stringify(state)}\n`);
    else process.stdout.write(`${state.state}: ${state.reason}\n`);
    if (!state.canAnswer) process.exitCode = 1;
    return state;
  } finally {
    db.close();
  }
}

/**
 * KJC-BUG-0255: what `kj rag migrate` keeps. The project's own files pass the
 * indexer's criterion of today; sources outside the tree (plans, onboarding)
 * are kept as they are.
 */
export function migrateKeep(projectDir, config) {
  const exclude = ragExclude(config);
  return (source) => {
    const rel = relative(projectDir, source);
    return rel.startsWith("..") || isAbsolute(rel) || indexableReason(rel, source, { exclude, projectDir }) === null;
  };
}

/**
 * KJC-TSK-0888 (RAG-P1a, ADR 0011) — `kj rag migrate`: copia los chunks de este
 * proyecto desde la base global a su propio indice, con sus embeddings, sin
 * volver a embeber. La base global no se toca.
 */
export async function ragMigrateCommand({ config, flags = {} }) {
  const projectDir = ragRoot(config);
  const keep = migrateKeep(projectDir, config);
  const res = migrateProjectIndex({
    slug: projectSlug(projectDir),
    legacyPath: join(getKarajanHome(), "rag.db"),
    targetPath: projectDbPath(projectDir),
    dim: config?.rag?.embedder?.dim || 768,
    keep,
  });
  if (flags.json) process.stdout.write(`${JSON.stringify(res)}\n`);
  else process.stdout.write(`rag migrate: ${res.state} — ${res.reason}\n`);
  return res;
}
