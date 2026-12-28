/**
 * `kj hu add|move|list` (AB-H, KJC-TSK-0658) — board writes for the brain.
 * The v4 playbook orders "card first", but until now only the headless
 * planner could create HUs. These commands operate on a per-project
 * "brain-backlog" plan (created on first use) so any host agent can track
 * work in the HU Board without the subprocess pipeline.
 */
import { addHu, updateHuStatus } from "../plan/plan-hu-ops.js";
import { renameOldRefused } from "../test/refused-run.js";
import { generatePlanId } from "../plan/plan-id.js";
import { savePlan, listPlans, loadPlan } from "../plan/plan-store.js";
import { migrateLanePlans } from "../plan/lane-plans.js";
import { detectHostAgent } from "../utils/agent-detect.js";
import { readIdentity } from "../identity/store.js";
import { effectiveGitEmail } from "../identity/detect.js";
import { roleSkills } from "../skills/role-skills.js";
import { isLegacyLocal, readBoardConfig, setBoardBackend } from "../hu/board-config.js";
import { ensureLinearClientId } from "../hu/linear-client-id.js";
import { isOffline } from "../hu/board-errors.js";
import { loadManager } from "../hu/managers/index.js";
import { withManagerDefaults } from "../hu/manager-ops.js";
import { NO_TIER_HINT, tierOfHu, tierOfNewHu } from "../hu/hu-tier.js";
import { TASK_TYPES } from "../hu/task-types.js";
import { findBoardHu } from "../hu/board-lookup.js";
import { capabilityLines, missingCredentials } from "../hu/story-contract.js";
import { pinGhIdentity } from "../hu/gh-identity.js";
import { listWithCache, queueMove, flushQueue } from "../hu/team-board-cache.js";
import { writeTeamMirror } from "../hu/team-board-mirror.js";
import { boardKey } from "../hu/board-key.js";
import { startAction } from "./hu-start.js";
import { addFromRequest } from "./hu-from.js";
import { traceCard } from "../hu/card-trace.js";
import { removeCardNotebook } from "../notebook/close-notebook.js";
import { replicaMcpOf, takeAction } from "../hu/take-card.js";
import { CARD_REF_RE } from "../review/card-first.js";
import { followCardEvents, formatCardEvent, readCardEvents } from "../hu/card-events.js";
import { alreadyMetMove } from "../hu/already-met.js";

// KJC-TSK-0661 (Jorge's friction): every HU records WHO created it — the
// board must never show work nobody can trace. Host agent env → that agent;
// a human typing in a terminal → "human"; anything else headless → "agent".
export function creatorLabel() {
  return detectHostAgent() || (process.stdin.isTTY ? "human" : "agent");
}

export const HU_STATUSES = ["pending", "running", "done", "failed", "skipped"];

// HU-3335/HU-3336: the shared board's task manager, the one board.yml names (loadManager); the test seams
// (deps.*TeamHu...) swap its functions. Loaded once per command, so every flow reads it from deps.manager.
const loadTeamManager = async (board, deps, projectDir) => withManagerDefaults(deps.manager ?? await loadManager(board, {
  projectDir, board: { createHu: deps.createTeamHu, listHus: deps.listTeamHus, setStatus: deps.setTeamStatus, claim: deps.claimTeamHu, assertNotHeld: deps.assertNotHeld },
}));
// The id as the manager lists it: the core never builds one from a number.
const canonicalIdOf = (manager, ref) => manager.canonicalId?.(ref) ?? ref;
const BACKLOG_NAME = "brain-backlog";

// KJC-TSK-0675 (issue #1288): agents that skip `kj hu list` created twins of
// existing work — sometimes in a DIFFERENT plan. Titles are compared
// normalized (case/punctuation-insensitive) across every live HU of every
// plan: identical → refuse; mostly-overlapping tokens → warn with candidates.
const normTitle = (t) => String(t || "").toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, " ").trim();
const titleTokens = (t) => new Set(normTitle(t).split(" ").filter((w) => w.length > 2));

export function findTitleMatches(title, allHus) {
  const norm = normTitle(title);
  const toks = titleTokens(title);
  const identical = [];
  const similar = [];
  for (const h of allHus) {
    if (h.status === "skipped") continue; // discarded cards don't reserve titles
    if (normTitle(h.title) === norm) { identical.push(h); continue; }
    const other = titleTokens(h.title);
    const shared = [...toks].filter((w) => other.has(w)).length;
    const smaller = Math.min(toks.size, other.size);
    if (smaller > 0 && shared / smaller >= 0.8) similar.push(h);
  }
  return { identical, similar };
}

/** A repeatable flag as lines: one value or many, each split per line, blanks dropped. */
function linesOf(v) {
  const values = Array.isArray(v) ? v : [v];
  return values.filter((s) => s != null && s !== "").flatMap((s) => String(s).split("\n")).map((s) => s.trim()).filter(Boolean);
}

// HU-5906: a card with no acceptance criterion is never created; checked before any board write.
function assertHasCriteria(flags) {
  if (linesOf(flags.ac).length + linesOf(flags.criteria).length > 0) return;
  throw new Error("a card needs at least one acceptance criterion: kj hu add \"<story>\" --ac \"<criterion>\" (repeatable)");
}

/** KJC-TSK-1163: kj hu add on the shared board; the same no-duplicates rule, checked against the issues. */
async function addToTeamBoard({ projectDir, key, title, flags, deps, emit }) {
  assertHasCriteria(flags);
  assertTaskType(flags.taskType);
  if (flags.id) throw new Error(`--id is not used with the shared board: ${key.service} gives each HU its id`);
  let hu;
  let existing;
  const ref = flags.ref ? String(flags.ref).trim() : null;
  const criteria = [...linesOf(flags.ac), ...linesOf(flags.criteria)];
  // HU-3533: stored only where the manager keeps it; elsewhere it is said, never lost in silence.
  const judged = tierOfNewHu({ title, acceptanceCriteria: criteria, tier: flags.tier, tierReason: flags.tierReason });
  const tier = judged && deps.manager.capabilities?.tier === true ? judged : null;
  if (!judged) console.warn(NO_TIER_HINT);
  else if (!tier) console.warn(`⚠ ${key.service} does not keep each story's tier: the HU is created without it, and kj code uses the coder's usual model`);
  const taskType = keptTaskType(flags.taskType, deps.manager, key.service);
  const written = keptStory(flags.written, deps.manager, key.service);
  try {
    const manager = deps.manager;
    existing = await manager.list();
    const { identical, similar } = findTitleMatches(title, existing);
    if (identical.length > 0) {
      throw new Error(`An HU with this title already exists: ${identical[0].short_id} (status: ${identical[0].status}). Work that card or move it with: kj hu move ${identical[0].short_id} <status>`);
    }
    if (similar.length > 0) {
      const candidates = similar.map((h) => `  · ${h.short_id} (${h.status}) "${h.title}"`).join("\n");
      console.warn("⚠ possible duplicate — check before working it:\n" + candidates);
    }
    hu = await manager.create({ title, acceptanceCriteria: criteria, tests: linesOf(flags.tests), ref, ...(tier ? { tier } : {}), ...(taskType ? { taskType } : {}), ...written });
  } catch (err) {
    // KJC-TSK-1165: an id is only ever minted by the manager; nothing is created offline.
    if (isOffline(err)) throw new Error(`creating a HU needs the network: ${key.service} gives it its id and no local one is made up (${err.message})`, { cause: err });
    throw err;
  }
  // KJC-BUG-0443: the gates read the mirror; the new HU is in it before the next kj hu list.
  await (deps.writeMirror ?? writeTeamMirror)(projectDir, [...existing, { ...hu, claimed_by: null, ref, tier, task_type: taskType }], { repo: key.place, key });
  return emit({ ...hu, tier, ...(taskType ? { task_type: taskType } : {}), board: key.name, [key.name === "github" ? "repo" : "team"]: key.place }, `✓ HU created: ${hu.short_id} (pending) in the shared board, ${key.describe(hu)}`);
}

// HU-6078: like the tier, the task type is stored only where the manager keeps it; elsewhere it is said, never lost in silence.
function keptTaskType(taskType, manager, service) {
  if (!taskType) return null;
  if (manager.capabilities?.taskType === true) return taskType;
  console.warn(`⚠ ${service} does not keep each story's task type: the HU is created without ${taskType}, and kj test treats it as a card with no type`);
  return null;
}

// HU-5935: a written card's story, estimate and author, kept only where the manager declares story.
function keptStory(written, manager, service) {
  if (!written) return {};
  if (manager.capabilities?.story === true) return written;
  console.warn(`⚠ ${service} does not keep each story's "as, want, so", estimate and author: the HU is created without them`);
  return {};
}

/**
 * KJC-TSK-1166: every live local HU (pending or running) becomes an issue with its criteria,
 * tests and old id; a running one is claimed and moved by whoever migrates. The local card is
 * marked skipped and points at its issue, so a second run has nothing left to move.
 */
async function migrateToTeamBoard({ projectDir, repo, who, dryRun, deps, emit }) {
  const migrated = [];
  const skipped = [];
  for (const meta of await listPlans(projectDir)) {
    const plan = await loadPlan(projectDir, meta.planId);
    for (const h of plan.hus || []) {
      const label = h.short_id || h.id;
      const unfinished = h.migrated_to && h.migration_pending; // the issue exists, its running state does not yet
      if (!unfinished && (h.migrated_to || !["pending", "running"].includes(h.status))) { skipped.push(label); continue; }
      if (dryRun) { migrated.push({ from: label, to: h.migrated_to ?? null, status: h.migration_pending ?? h.status }); continue; }
      const status = h.migration_pending ?? h.status;
      if (!h.migrated_to) {
        const was = `was ${label}`;
        const issue = await deps.manager.create({ title: h.title, acceptanceCriteria: h.acceptance_criteria ?? [], tests: h.acceptance_tests ?? [], ref: h.external_ref ? `${h.external_ref} · ${was}` : was });
        // Persisted the moment the issue exists: a retry after a failure further on never
        // creates it twice; what is still owed to it (its running state) is remembered.
        h.migrated_to = issue.short_id;
        h.external_ref = [h.external_ref, issue.short_id].filter(Boolean).join(" · ");
        if (status === "running") h.migration_pending = "running";
        await savePlan(projectDir, plan);
      }
      if (h.migration_pending === "running") {
        const manager = deps.manager;
        await manager.write.claim(h.migrated_to, who);
        await manager.write.move(h.migrated_to, "running");
        delete h.migration_pending;
      }
      updateHuStatus(plan, h.id, "skipped");
      await savePlan(projectDir, plan);
      migrated.push({ from: label, to: h.migrated_to, status });
    }
  }
  const verb = dryRun ? "would move" : "moved";
  const lines = migrated.map((m) => `  ${m.from} → ${m.to ?? "(new issue)"} [${m.status}]`).join("\n");
  const detail = lines ? "\n" + lines : "";
  return emit({ migrated, skipped, dryRun }, `✓ ${verb} ${migrated.length} HU(s) to the shared board of ${repo}${detail}\n  skipped ${skipped.length} (finished, discarded or already moved)`);
}

/** KJC-TSK-1165: apply the moves queued offline; conflicts are said, never forced; still offline is silent. */
async function applyQueuedMoves({ projectDir, key, deps }) {
  const manager = deps.manager;
  let now = null; // status of every HU as GitHub has it, read once, kept up to date as moves apply
  const apply = async (op) => {
    now ??= new Map((await manager.list()).map((h) => [h.short_id, h.status]));
    // The HU moved while this clone was offline: the newer state wins, the queued move is a conflict.
    if (op.expected && now.get(op.id) !== op.expected) {
      const err = new Error(`${op.id} is ${now.get(op.id) ?? "gone"} now and was ${op.expected} when the move was queued`);
      err.name = "BoardRejectedError";
      throw err;
    }
    if (op.status === "running" || op.release) await manager.write.claim(op.id, op.who, { release: op.release });
    else await manager.assertNotHeld(op.id, op.who);
    await manager.write.move(op.id, op.status);
    now.set(op.id, op.status);
    // HU-5720: a queued close is a close: once applied, its notebook goes as it does online; a conflict never gets here.
    dropNotebookOnDone(projectDir, op.id, op.status);
  };
  const r = await flushQueue({ projectDir, file: key.cacheFile, apply });
  if (r.applied) console.warn(`✓ ${r.applied} queued move(s) applied to the shared board`);
  for (const c of r.conflicts) console.warn(`⚠ ${c}`);
}

/** KJC-TSK-1164: kj hu move on the shared board; starting it claims it (the assignee) first. */
async function moveOnTeamBoard({ projectDir, args, flags, deps, emit, who, key }) {
  const [ref, status] = args;
  if (!ref || !status) throw new Error("usage: kj hu move <id> <status>");
  if (!HU_STATUSES.includes(status)) throw new Error(`invalid status "${status}" — valid: ${HU_STATUSES.join(", ")}`);
  const manager = deps.manager;
  if (!manager.isId(ref)) throw new Error(`"${ref}" is not a shared-board HU: use ${manager.idHint ?? "an id of the board"}`);
  const id = canonicalIdOf(manager, ref);
  // GitHub assigns by login: kj identity must name the GitHub user of this clone.
  if (!who || (key.name === "github" && who.includes("@"))) throw new Error(`the shared board reserves by ${key.service} login: declare it with kj identity set`);
  // Starting it, or releasing it, claims it; any other move of a HU someone else runs is refused.
  const warning = status === "running" || flags.release ? await claimToStart(manager, id, who, Boolean(flags.release)) : await manager.assertNotHeld(id, who);
  // HU-6236: the close reason goes where the manager keeps one; elsewhere it is said, never lost in silence.
  const noted = Boolean(flags.doneReason) && manager.capabilities?.doneReason === true;
  await manager.write.move(id, status, ...(noted ? [{ reason: flags.doneReason }] : []));
  if (flags.doneReason && !noted) console.warn(`⚠ ${key.service} does not keep a close reason: ${id} is done there without it`);
  dropNotebookOnDone(projectDir, id, status);
  const moved = { id, status, claimed_by: status === "running" && !warning ? who : null };
  if (!warning) return emit(moved, `✓ ${id} → ${status}`);
  return emit({ ...moved, warning }, `✓ ${id} → ${status}\n⚠ ${warning}`);
}

/** HU-3420: starting a card the board cannot assign to `who` still starts it, unassigned and said; a release still fails loud. */
async function claimToStart(manager, id, who, release) {
  try {
    await manager.write.claim(id, who, { release });
    return null;
  } catch (err) {
    if (err?.code !== "UNMAPPED_IDENTITY" || release) throw err;
    await manager.assertNotHeld(id, who);
    return `${id} was not assigned: ${err.message}`;
  }
}

// Exported for the Steward's proposed-work sync (KJC-TSK-0792): broken
// invariants land in the same backlog the brain already consumes.
export async function backlogPlan(projectDir) {
  const plans = await listPlans(projectDir);
  const existing = plans.find((p) => p.alias === BACKLOG_NAME || p.name === BACKLOG_NAME);
  if (existing) return loadPlan(projectDir, existing.planId);
  const plan = {
    version: 2, planId: generatePlanId(), name: BACKLOG_NAME,
    task: "Host-agent tracked work (v4 environment)",
    status: "ready", hus: [], createdAt: new Date().toISOString(),
  };
  const planId = await savePlan(projectDir, plan);
  return loadPlan(projectDir, planId);
}

// KJC-BUG-0305 (issue #2042): the HU Board is always kj's board. An external
// tracker coexists with it: each HU points at its replica there (--ref).
const externalBoardOf = (config) => (config?.state_backend === "external" ? (config?.board?.name || "the external board") : null);

// KJC-TSK-1166 (TEAM-GH-E): the HUs created before the shared board, moved to it once.
function migrateAction({ projectDir, board, flags, deps, emit, who }) {
  if (flags.to !== "github") throw new Error("usage: kj hu migrate --to github [--dry-run]");
  if (board.backend !== "github") throw new Error("the shared board is off in this repo: turn it on first with kj hu backend github");
  return migrateToTeamBoard({ projectDir, repo: board.repo, who, dryRun: Boolean(flags.dryRun), deps, emit });
}

async function backendAction({ projectDir, args, flags, deps, emit }) {
  if (!args[0]) throw new Error("usage: kj hu backend <github | linear | local> [--team <key>]");
  const r = await (deps.setBackend ?? setBoardBackend)({ projectDir, backend: args[0], team: flags.team });
  const where = { github: `GitHub Issues of ${r.repo}`, linear: `Linear team ${r.linear?.team} (fill in ${r.file}: label and states)`, local: "the local board" }[r.backend];
  const files = r.gitignoreChanged ? `${r.file} and .gitignore` : r.file;
  const share = r.personal ? "personal mode, it stays in this clone" : `commit ${files} in a PR so the whole team inherits it`;
  const done = emit(r, `✓ HU Board: ${where} — ${share}`);
  // HU-5628: with --json, stdout holds the result document alone: the lines for the person (and the prompts) go to stderr.
  const note = (line) => (flags.json ? console.error(line) : console.log(line));
  // HU-5628: Linear needs the team's OAuth app client id before kj login linear can sign in.
  if (r.backend === "linear") await (deps.ensureLinearClientId ?? ensureLinearClientId)({ env: deps.env ?? process.env, print: note, promptTo: flags.json ? process.stderr : process.stdout });
  if (r.backend !== "local") {
    // HU-5617: no credentials yet does not undo the switch: it says how to get them.
    const loaded = await loadTeamManager(r, deps, projectDir).then((manager) => ({ manager }), (err) => (err.code === "MISSING_CREDENTIALS" ? { err } : Promise.reject(err)));
    if (loaded.err) {
      note(`⚠ ${loaded.err.message}`);
      return done;
    }
    const { manager } = loaded;
    for (const line of capabilityLines(manager)) note(line);
    const unset = missingCredentials(manager, deps.env ?? process.env);
    if (unset.length) note(`⚠ ${unset.join(", ")} ${unset.length === 1 ? "is" : "are"} not set: credentials come from the environment`);
  }
  return done;
}

// #2566: plans a lane saved under its own slug move to the main checkout's; loud, never blocking.
async function migrateLanePlansLoudly(projectDir) {
  const { moved, kept } = await migrateLanePlans(projectDir)
    .catch((err) => { console.warn(`⚠ plans from lanes not migrated: ${err.message}`); return { moved: [], kept: [] }; });
  const keptNote = kept.length ? `, ${kept.length} kept (name taken, compare and delete): ${kept.join(", ")}` : "";
  if (moved.length || kept.length) console.warn(`plans from lanes: ${moved.length} moved to the main checkout${keptNote}`);
}

// HU-4769: a card that came without what the listing prints shows "?" there and is named in a
// warning after the listing; the id falls back to `id`. Never a throw, never a silent skip.
function printableCard(card) {
  const id = card.short_id || card.id;
  const missing = [!id && "short_id", !card.status && "status"].filter(Boolean);
  return { id: id || "?", status: card.status || "?", missing };
}
function warnIncompleteCards(cards, where) {
  for (const card of cards) {
    const { missing } = printableCard(card);
    if (missing.length) console.warn(`⚠ a card of ${where} came without ${missing.join(" and ")}: ${card.short_id || card.id || card.title}`);
  }
}

async function listTeam({ projectDir, key, flags, deps }) {
  const { source, rows: hus, updatedAt } = await listWithCache({ projectDir, file: key.cacheFile, list: deps.manager.list });
  if (source === "cache") console.warn(`⚠ ${key.service} did not answer: this is the local copy of the board from ${updatedAt}`);
  // KJC-TSK-1166: what the manager answered is what kj board shows, as a read-only plan.
  else await writeTeamMirror(projectDir, hus, { repo: key.place, key });
  const rows = hus.map((h) => ({ ...h, id: h.short_id, plan: key.name }));
  if (flags.json) { console.log(JSON.stringify(rows)); return rows; }
  for (const h of hus) {
    const held = h.claimed_by ? " · held by " + h.claimed_by : "";
    const { id, status } = printableCard(h);
    console.log(`${id.padEnd(28)} ${status.padEnd(8)} ${h.title}  [${key.place}${held}]`);
  }
  if (rows.length === 0) console.log("no HUs yet — create one with: kj hu add \"<story>\"");
  warnIncompleteCards(hus, "the shared board");
  return rows;
}

async function moveTeamOrQueue({ projectDir, args, flags, deps, emit, who, key }) {
  try {
    return await moveOnTeamBoard({ projectDir, args, flags, deps, emit, who, key });
  } catch (err) {
    // Offline: the move waits in the queue; the manager still decides when it is applied.
    // KJC-TSK-1880 (ADR 0073): kj hu take is never queued: offline, it stops.
    if (!isOffline(err) || flags.noQueue) throw err;
    const id = canonicalIdOf(deps.manager, args[0]);
    queueMove({ projectDir, file: key.cacheFile, id, status: args[1], who, release: Boolean(flags.release) });
    console.warn(`⚠ ${key.service} did not answer: ${id} → ${args[1]} queued, applied when ${key.service} answers again`);
    return emit({ id, status: args[1], queued: true }, `⏳ ${id} → ${args[1]} (queued)`);
  }
}

// KJC-TSK-1457 (ADR 0050): the card trace kj stage reads; a lost line is said on this console.
const warnHere = (m) => console.warn(m);
function tracedAdd(projectDir, args, added) {
  traceCard(projectDir, { action: "add", id: added.short_id || added.id, title: args[0], status: added.status }, warnHere);
  return added;
}
function tracedMove(projectDir, args, moved) {
  traceCard(projectDir, { action: "move", id: args[0], status: moved.status, queued: moved.queued }, warnHere);
  return moved;
}
// HU-5720: a card closed loses its notebook; what kj could not remove is said, never blocking the move.
function dropNotebookOnDone(projectDir, id, status) {
  if (status !== "done") return;
  const left = removeCardNotebook(projectDir, id);
  if (left) console.warn(`⚠ ${left}`);
}

// KJC-TSK-1047 (TEAM-A): who works this clone, the one a started card is reserved to.
const workerOf = (projectDir) => readIdentity(projectDir)?.gh_user || effectiveGitEmail(projectDir) || null;

/** HU-4285 (#4166): an existing GitHub issue becomes a card, not a twin; the gates see it at once through the mirror. */
async function adoptAction({ projectDir, board, key, args, flags = {}, deps, emit }) {
  if (board.backend !== "github") throw new Error("kj hu adopt is for GitHub Issues boards: turn it on first with kj hu backend github");
  if (!/^[1-9]\d*$/.test(String(args[0] ?? ""))) throw new Error("usage: kj hu adopt <issue number>");
  const card = await deps.manager.adopt(Number(args[0]), { acceptanceCriteria: linesOf(flags.ac) });
  await (deps.writeMirror ?? writeTeamMirror)(projectDir, await deps.manager.list(), { repo: key.place, key });
  return emit({ ...card, board: key.name, repo: key.place }, `✓ HU adopted: ${card.short_id} (${card.status}) from ${key.describe(card)}`);
}

// HU-5428: a ref stays on the local board, even with the shared one on, when it is a legacy id or one
// the shared board's manager does not recognize as its own (a local card's canonical id).
const staysLocal = (ref, manager) => isLegacyLocal(ref) || !manager?.isId(ref);

// A plain `kj hu move` still refuses an id foreign to the shared board; the move a take or start
// makes follows the board its card was found on (deps.routeLocal, internal, never a CLI flag).
const movesLocally = (ref, deps) => isLegacyLocal(ref) || deps.routeLocal === true;

const onLocalBoard = ({ deps, shared, args }) => !shared || staysLocal(args?.[0], deps.manager);

const cardFinder = (ctx) =>
  ctx.deps.findCard ?? (onLocalBoard(ctx) ? findLocalCard(ctx.projectDir) : findSharedCard(ctx.deps));

const moveDepsOf = (ctx) => ({ ...ctx.deps, routeLocal: onLocalBoard(ctx) });

// KJC-TSK-1372 (#2853): card, lane, running, in that order.
function startOnBoard(ctx) {
  const { config, args, flags, deps, who, emit } = ctx;
  // HU-5583: with --json the move to running stays silent, so stdout holds the start's one JSON document.
  const move = () => huCommand({ config, action: "move", args: [args[0], "running"], flags: { json: flags.json, silent: flags.json }, deps: moveDepsOf(ctx) });
  return startAction({ config, args, flags, deps: { ...deps, findCard: cardFinder(ctx) }, move, who, emit });
}

// KJC-TSK-1880 (ADR 0073): the card kj works is in progress, or kj stops.
function takeOnBoard(ctx) {
  const { config, args, flags, who, emit, key } = ctx;
  const move = () => huCommand({ config, action: "move", args: [args[0], "running"], flags: { json: flags.json, noQueue: true, silent: true }, deps: moveDepsOf(ctx) });
  return takeAction({ ref: args[0], findCard: cardFinder(ctx), move, who, emit, service: key?.service, replicaBoard: externalBoardOf(config), replicaMcp: replicaMcpOf(config) });
}

// KJC-TSK-1886: a manager whose list() is read once; the held check of the real move reuses that read.
const listedOnce = (manager) => {
  let read;
  return Object.assign(Object.create(manager), { list: () => (read ??= manager.list()) });
};

// KJC-TSK-1886 (ADR 0073): a pending card closed with done is first running, reserved to its closer.
// A card not found, or a board offline, is left to the real move, which reports or queues it.
// Returns the deps the real move uses: the read-once manager, or the original ones once the board changed.
async function startBeforeDone(ctx) {
  const { config, action, args, flags, deps } = ctx;
  if (action !== "move" || args[1] !== "done") return deps;
  // Routed as the final move is: a move it refuses writes nothing first.
  const local = !ctx.shared || movesLocally(args[0], deps);
  const readOnce = deps.manager ? { ...deps, manager: listedOnce(deps.manager) } : deps;
  const findCard = deps.findCard ?? (local ? findLocalCard(ctx.projectDir) : findSharedCard(readOnce));
  const card = await findCard(args[0]).catch((err) => { if (isOffline(err)) { return null; } throw err; });
  if (card?.status !== "pending") return readOnce;
  await huCommand({ config, action: "move", args: [args[0], "running"], flags: { json: flags.json, silent: true, release: flags.release }, deps: { ...deps, routeLocal: local } });
  return deps;
}

const CARD_ACTIONS = { start: startOnBoard, take: takeOnBoard };

/** HU-5923 (ADR 0090): the hops of the card's cycle; --follow prints each as it happens (a JSON line with --json) and ends when the chain stops. */
async function eventsAction({ projectDir, flags }) {
  if (!flags.card) throw new Error("usage: kj hu events --card <id> [--follow] [--json]");
  const format = flags.json ? (event) => JSON.stringify(event) : formatCardEvent;
  if (flags.follow) return followCardEvents({ projectDir, cardId: flags.card, format, print: (line) => console.log(line) });
  const events = readCardEvents(projectDir, flags.card);
  console.log(flags.json ? JSON.stringify(events) : events.map(formatCardEvent).join("\n") || `${flags.card}: no events yet`);
  return events;
}

const emitterOf = (flags) => (obj, human) => {
  if (!flags.silent) {
    console.log(flags.json ? JSON.stringify(obj) : human);
  }
  return obj;
};

export async function huCommand({ config = null, action, args = [], flags = {}, deps = {} }) {
  const projectDir = config?.projectDir || process.cwd();
  const emit = emitterOf(flags);
  if (action === "move") renameOldRefused(projectDir, { warn: (m) => console.error(m) }); // HU-6264: stderr, so --json keeps stdout to its document

  // KJC-TSK-1163/1164 (ADR 0025): the repo's board; with the shared one on, add/list/move go to GitHub.
  // The repo turns its board on once; the file travels in a PR. Before reading it: it may be what is fixed.
  if (action === "backend") return backendAction({ projectDir, args, flags, deps, emit });
  if (action === "events") return eventsAction({ projectDir, flags }); // HU-5923: the card's own events, no board read
  const board = await (deps.boardConfig ?? readBoardConfig)(projectDir);
  const shared = board.backend !== "local";
  // HU-3336: the manager board.yml names, loaded once (loud when its package is missing or invalid).
  // HU-3386: the core drives any manager through it; the offline cache, queue, mirror and claim rule stay here.
  // Marker for #3387: the gate that refuses `kj hu backend linear` until its manager is installed is not here.
  if (shared) deps = { ...deps, manager: await loadTeamManager(board, deps, projectDir) };
  const key = shared ? boardKey(board) : null;
  // KJC-TSK-1186 + KJC-BUG-0406: with an identity declared, every gh call of the command goes out as
  // that account (GH_TOKEN pinned before the first one), whatever another session switches to.
  if (board.backend === "github") (deps.pinGhIdentity ?? pinGhIdentity)({ projectDir });
  const who = deps.who === undefined ? workerOf(projectDir) : deps.who;
  if (action === "adopt") return adoptAction({ projectDir, board, key, args, flags, deps, emit });
  if (action === "migrate") return migrateAction({ projectDir, board, flags, deps, emit, who });
  // HU-6236: the card already met is closed on its board with its reason; then its contract goes.
  if (action === "move" && flags.alreadyMet !== undefined) return alreadyMetMove({ config, projectDir, args, flags, say: console, run: (moveFlags) => huCommand({ config, action, args, flags: moveFlags, deps }) });
  // KJC-TSK-1165 (TEAM-GH-D): moves made without network go first, once the manager answers.
  if (shared) await applyQueuedMoves({ projectDir, key, deps });
  if (action === "list") await migrateLanePlansLoudly(projectDir);
  if (shared && action === "list") return listTeam({ projectDir, key, flags, deps });
  const legacyLocal = movesLocally(args[0], deps);
  const moveDeps = await startBeforeDone({ config, action, args, flags, deps, shared, projectDir, who, emit, key });
  // KJC-TSK-1457 (ADR 0050): every add and move, on either board (queued ones too), leaves its card trace.
  if (shared && action === "move" && !legacyLocal) return tracedMove(projectDir, args, await moveTeamOrQueue({ projectDir, args, flags, deps: moveDeps, emit, who, key }));

  // KJC-TSK-1257: one function per action on the local board (add also routes to the shared one).
  if (action === "list") return listLocal({ projectDir, flags });
  if (action === "add" && flags.from) {
    const addCard = async (title, cardFlags) => tracedAdd(projectDir, [title], await addAction({ projectDir, board, args: [title], flags: cardFlags, deps, emit: emitterOf(cardFlags), externalBoard: externalBoardOf(config) }));
    return addFromRequest({ config, projectDir, shared, args, flags, deps, addCard }); // HU-5935: the card-writer role writes the cards
  }
  if (action === "add") return tracedAdd(projectDir, args, await addAction({ projectDir, board, args, flags, deps, emit, externalBoard: externalBoardOf(config) }));
  if (action === "move") return tracedMove(projectDir, args, await moveLocal({ projectDir, args, flags, deps: moveDeps, emit }));
  if (CARD_ACTIONS[action]) return CARD_ACTIONS[action]({ config, args, flags, deps, shared, projectDir, who, emit, key });

  // HU-3533: the tier a card was planned with, whatever board keeps it (the Sentinel asks this).
  if (action === "tier") {
    if (!args[0]) throw new Error("usage: kj hu tier <id>");
    const card = await (deps.findBoardHu ?? findBoardHu)(projectDir, args[0], deps);
    const tier = tierOfHu(card);
    return emit({ id: card.short_id || card.id, tier }, `${args[0]}: ${tier ?? "no tier (kj hu add --tier gives one)"}`);
  }
  throw new Error(`unknown action "${action}" — use: add | adopt | move | list | start | take | tier | backend | events`);
}

async function listLocal({ projectDir, flags }) {
  const plans = await listPlans(projectDir);
  const rows = [];
  for (const meta of plans) {
    const plan = await loadPlan(projectDir, meta.planId);
    for (const h of plan.hus || []) {
      rows.push({
        id: h.id, short_id: h.short_id, title: h.title, status: h.status,
        plan: plan.alias || plan.planId,
        // KJC-TSK-0661: provenance — where a card came from is part of
        // the card. Older HUs predate the stamp: shown as "?".
        created_by: h.created_by || null, created_at: h.createdAt || null,
        external_ref: h.external_ref || null,
        claimed_by: h.claimed_by || null, claimed_at: h.claimed_at || null,
      });
    }
  }
  if (flags.json) { console.log(JSON.stringify(rows)); return rows; }
  for (const r of rows) {
    const reserved = r.status === "running" && r.claimed_by ? `reserved by ${r.claimed_by}` : null;
    const suffixes = [r.created_at?.slice(0, 10), r.external_ref, reserved].filter(Boolean).map((s) => ` · ${s}`).join("");
    const origin = `${r.plan} · by ${r.created_by || "?"}${suffixes}`;
    const { id, status } = printableCard(r);
    console.log(`${id.padEnd(28)} ${status.padEnd(8)} ${r.title}  [${origin}]`);
  }
  if (rows.length === 0) console.log("no HUs yet — create one with: kj hu add \"<story>\"");
  else console.log("→ work one: ask your agent · discard one: kj hu move <id> skipped");
  warnIncompleteCards(rows, "the local board");
  return rows;
}

/** Cross-plan title dedup (KJC-TSK-0675) — checked BEFORE creating anything. */
async function refuseDuplicateTitle(projectDir, title) {
  const allHus = [];
  for (const meta of await listPlans(projectDir)) {
    const p = await loadPlan(projectDir, meta.planId);
    for (const h of p.hus || []) allHus.push({ ...h, plan: p.alias || p.name || p.planId });
  }
  const { identical, similar } = findTitleMatches(title, allHus);
  if (identical.length > 0) {
    const ref = identical[0];
    throw new Error(
      `An HU with this title already exists: ${ref.short_id || ref.id} (status: ${ref.status}, plan: ${ref.plan}). `
      + `HUs are never duplicated — work that card, move it with: kj hu move ${ref.short_id || ref.id} <status>, `
      + `or run kj hu list before adding.`
    );
  }
  if (similar.length > 0) {
    const plural = similar.length === 1 ? "" : "s";
    const candidates = similar.map((h) => `  · ${h.short_id || h.id} (${h.status}, plan: ${h.plan}) "${h.title}"`).join("\n");
    console.warn(`⚠ possible duplicate${plural} — check before working it:\n${candidates}`);
  }
}

/** Lowest free HU-#### in this plan — ids are permanent, never reused. */
function nextHuRef(plan) {
  const taken = new Set((plan.hus || []).map((h) => h.short_id).filter(Boolean));
  let n = 1;
  while (taken.has(`HU-${String(n).padStart(4, "0")}`)) n += 1;
  return `HU-${String(n).padStart(4, "0")}`;
}

// KJC-TSK-0678 (issue #1296): complete HUs in ONE call. --ac / --tests
// are repeatable AND accept multiline strings; --criteria stays as the
// legacy single-criterion alias.

// HU-5771: the Sentinel reads the card from the branch name, so an --id it cannot
// read whole (a letter glued to the number) would block the lane's first write.
function assertCardId(id) {
  const base = String(id).replace(/-[A-Z]$/, ""); // the split suffix of a card (HU-3502)
  if (CARD_REF_RE.exec(base)?.[0] === base) return;
  throw new Error(
    `--id "${id}" is not a card id a branch can reference: use letter groups ending in a number `
    + "(HU-1136, HU-XXX-1136), with an optional split letter after a dash (HU-XXX-1136-B)"
  );
}

function assertAddFlags(plan, flags) {
  if (flags.id) assertCardId(flags.id);
  // KJC-TSK-0669 (absolute rule): cards are permanent. The delete-and-
  // recreate "fix" an agent improvises loses history and duplicates ids —
  // refuse it with the norm spelled out.
  const dup = flags.id ? (plan.hus || []).find((h) => h.short_id === flags.id) : null;
  if (dup) {
    throw new Error(
      `HU "${flags.id}" already exists (status: ${dup.status}). HUs are never deleted or recreated — `
      + `update its state with: kj hu move ${flags.id} <pending|running|done|failed|skipped>, `
      + `or discard it with: kj hu move ${flags.id} skipped`
    );
  }
  assertTaskType(flags.taskType);
}

// HU-6078: the same check for the local and the shared board, before any write.
function assertTaskType(taskType) {
  if (taskType && !TASK_TYPES.includes(taskType)) {
    throw new Error(`invalid --task-type "${taskType}" — valid: ${TASK_TYPES.join(", ")}`);
  }
}

async function addAction({ projectDir, board, args, flags, deps, emit, externalBoard }) {
  const title = args[0];
  if (!title || !title.trim()) throw new Error("kj hu add requires a title: kj hu add \"<story>\"");
  // KJC-TSK-1163 (ADR 0025): with the shared board on, the HU is an issue and GitHub gives its id.
  if (board.backend !== "local") return addToTeamBoard({ projectDir, key: boardKey(board), title, flags, deps, emit });
  assertHasCriteria(flags);
  await refuseDuplicateTitle(projectDir, title);
  const plan = await backlogPlan(projectDir);
  assertAddFlags(plan, flags);
  const tier = tierOfNewHu({ title, acceptanceCriteria: [...linesOf(flags.ac), ...linesOf(flags.criteria)], tier: flags.tier, tierReason: flags.tierReason });
  if (!tier) console.warn(NO_TIER_HINT);
  const hu = addHu(plan, {
    title,
    // KJC-BUG-0189: the card-first gate demands a branch that references a
    // card, and it is this command the gate sends the agent to. The
    // canonical plan id (hu_plan-<stamp>-<rand>_001) does not match
    // CARD_REF_RE, so without an explicit --id the card kj just created
    // could not satisfy kj's own gate. Sequential HU-#### does.
    short_id: flags.id || nextHuRef(plan),
    acceptance_criteria: [...linesOf(flags.ac), ...linesOf(flags.criteria)],
    acceptance_tests: linesOf(flags.tests),
    scope: flags.scope || null,
    task_type: flags.taskType || undefined,
  });
  hu.created_by = creatorLabel();
  if (flags.ref) hu.external_ref = String(flags.ref).trim();
  if (flags.written) Object.assign(hu, { story: flags.written.story, estimate: flags.written.estimate, written_by: flags.written.writtenBy }); // HU-5935
  // HU-3533: the shape kj plan wrote and the coder routing reads (story.complexity.tier).
  if (tier) hu.complexity = { tier: tier.level, reason: tier.reason };
  await savePlan(projectDir, plan);
  if (externalBoard && !hu.external_ref) {
    console.log(`→ replicate it in ${externalBoard} through your agent's MCP/tools and link both: kj hu add ... --ref <id in ${externalBoard}>`);
  }
  const missing = [];
  if (hu.acceptance_tests.length === 0) missing.push("tests (--tests \"...\")");
  if (missing.length > 0) {
    console.warn(`⚠ incomplete spec — kj run's spec review will flag it. Missing: ${missing.join(", ")}`);
  }
  return emit({
    id: hu.id, short_id: hu.short_id, status: hu.status, created_by: hu.created_by,
    acceptance_criteria: hu.acceptance_criteria, acceptance_tests: hu.acceptance_tests,
    scope: hu.scope, task_type: hu.task_type, external_ref: hu.external_ref || null, tier,
  }, `✓ HU created: ${hu.short_id || hu.id} (pending, by ${hu.created_by}) — it shows up in \`kj board\``);
}

/**
 * Exact canonical id wins outright (it IS the disambiguator); only then
 * fall back to short_id matches — which can repeat between plans, so
 * silently moving the first hit could move the wrong card.
 */
export async function findHuToMove(projectDir, ref) {
  const byId = [];
  const byShort = [];
  const running = [];
  for (const meta of await listPlans(projectDir)) {
    const plan = await loadPlan(projectDir, meta.planId);
    for (const hu of plan.hus || []) {
      if (hu.id === ref) byId.push({ plan, hu });
      else if (hu.short_id === ref) byShort.push({ plan, hu });
      if (hu.status === "running") running.push(hu);
    }
  }
  const matches = byId.length > 0 ? byId : byShort;
  if (matches.length === 0) throw new Error(`HU "${ref}" not found — see kj hu list`);
  if (matches.length > 1) {
    const ids = matches.map((m) => m.hu.id).join(", ");
    throw new Error(`"${ref}" is ambiguous (${matches.length} matches: ${ids}) — use the full id`);
  }
  return { ...matches[0], running };
}

// KJC-TSK-1372: a card as `kj hu start` reads it, from either board; null when there is none.
const findSharedCard = (deps) => async (ref) => {
  const rows = await deps.manager.list();
  const id = String(canonicalIdOf(deps.manager, ref)).toLowerCase();
  const row = rows.find((r) => r.short_id.toLowerCase() === id);
  return row ? { id: row.short_id, title: row.title, status: row.status, claimed_by: row.claimed_by, external_ref: row.ref ?? null } : null;
};
const findLocalCard = (projectDir) => async (ref) => {
  const found = await findHuToMove(projectDir, ref).catch((err) => {
    if (/not found/.test(err.message)) return null;
    throw err;
  });
  if (!found) return null;
  const { hu } = found;
  return { id: hu.short_id || hu.id, title: hu.title, status: hu.status, claimed_by: hu.status === "running" ? hu.claimed_by ?? null : null, external_ref: hu.external_ref ?? null };
};

async function moveLocal({ projectDir, args, flags, deps, emit }) {
  const [ref, status] = args;
  if (!ref || !status) throw new Error("usage: kj hu move <id> <status>");
  if (!HU_STATUSES.includes(status)) {
    throw new Error(`invalid status "${status}" — valid: ${HU_STATUSES.join(", ")}`);
  }
  const { plan, hu, running } = await findHuToMove(projectDir, ref);
  // KJC-TSK-0688 (MG-C): the nudge fires AT the deviation — a second
  // concurrent task belongs in its own lane, not in the shared tree.
  const others = running.filter((r) => r.id !== hu.id);
  if (status === "running" && hu.status !== "running" && others.length > 0) {
    const slug = String(hu.short_id || hu.id).toLowerCase();
    console.warn(
      `⚠ ${others.map((r) => r.short_id || r.id).join(", ")} ${others.length === 1 ? "is" : "are"} already running — `
      + `a second concurrent task should live in its own lane: kj worktree start ${slug}`
    );
  }
  // KJC-TSK-1047 (TEAM-A): a running card reserved by someone else moves only with --release.
  const who = deps.who === undefined ? workerOf(projectDir) : deps.who;
  const label = hu.short_id || hu.id;
  // An unidentified caller is not the one who reserved it.
  const takenOver = hu.status === "running" && hu.claimed_by && hu.claimed_by !== who;
  if (takenOver && !flags.release) {
    throw new Error(`${label} is reserved by ${hu.claimed_by} since ${hu.claimed_at} — releasing it is explicit: kj hu move ${ref} ${status} --release`);
  }
  const starting = status === "running" && hu.status !== "running";
  // A running card nobody reserved is reserved by who moves it there again, once kj knows who.
  const unclaimedRunning = status === "running" && !hu.claimed_by && who;
  updateHuStatus(plan, hu.id, status);
  if (flags.doneReason) hu.done_reason = flags.doneReason; // HU-6236: why the card was closed as already met
  // Starting it, or releasing it to any status, rewrites the reservation: who did it, or nobody.
  if (starting || takenOver || unclaimedRunning) Object.assign(hu, { claimed_by: who ?? null, claimed_at: who ? new Date().toISOString() : null });
  if (starting && !who) console.warn(`⚠ ${label} is not reserved: kj cannot tell who works this clone — declare it with kj identity set`);
  await savePlan(projectDir, plan);
  dropNotebookOnDone(projectDir, label, status);
  // KJC-TSK-1065: the host session starts the card here; it learns which skills apply and where to read them.
  if (starting && !flags.json) await printStartSkills({ projectDir, hu, label, deps });
  return emit({ id: hu.id, status, claimed_by: hu.claimed_by ?? null }, `✓ ${label} → ${status}`);
}

async function printStartSkills({ projectDir, hu, label, deps }) {
  const text = [hu.title, hu.scope, ...(Array.isArray(hu.acceptance_criteria) ? hu.acceptance_criteria : [])].filter(Boolean).join(" ");
  const { skills } = await (deps.skills ?? roleSkills)({ role: "coder", task: text, projectDir });
  const where = (s) => (s.path ? ": read " + s.path : " (native)");
  if (skills.length) console.log([`skills for ${label} (read them before you start):`, ...skills.map((s) => "- " + s.name + where(s))].join("\n"));
}
