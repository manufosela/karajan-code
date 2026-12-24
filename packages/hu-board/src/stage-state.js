/**
 * KJC-TSK-1405 (ADR 0046): the last real state of each stage piece, so the
 * stage opens on what already happened and nothing is simulated. The shapes
 * are the stream's events (stage-feed.js).
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { MAIN_LANE, listLanes } from './lanes.js';
import { branchFacts } from './lane-branch.js';
import { laneNote } from './lane-note.js';
import { deriveLaneState } from './lane-state.js';
import { boardStatuses, withBoardCache } from './stage-board-cache.js';
import { debateOf } from './stage-debate.js';
import { lastRelease } from './stage-release.js';
import { sessionName, sessionWait, withSessionName } from './session-names.js';
import { pendingHandoffs, pendingMail } from './stage-mail.js';
import { TRACE_DIRS, activityEvent, cardEvent, decisionEvent, denialEvent, gateEvent, methodEvent, testRunEvent, verdictEvent } from './stage-feed.js';
// The scene folds the live card events with this same function (ADR 0050).
import { atHome, mergeCards, withCard } from '../public/stage/cards.js';
import { laneStatus } from '../public/stage/lane-status.js';

/** A start older than this with no end is a run that died without saying so, not work. */
const STALE_START_MS = 30 * 60 * 1000;

/** The parseable lines of a jsonl as events, oldest first, reading at most its last `tailBytes`. */
function tailRecords(file, toEvent, tailBytes) {
  let size;
  try { size = statSync(file).size; } catch { return []; }
  const length = Math.min(size, tailBytes);
  const buf = Buffer.alloc(length);
  const fd = openSync(file, 'r');
  try { readSync(fd, buf, 0, length, size - length); } finally { closeSync(fd); }
  const lines = buf.toString('utf8').split('\n');
  if (length < size) lines.shift(); // the first line of the tail may be cut
  return lines.map((raw) => raw.trim() && toEvent(raw)).filter(Boolean);
}

/**
 * KJC-BUG-0527: the records of one trace across every trace folder, in time order. The
 * oldest folder goes first so that, at the same instant, the newer location wins.
 */
function traceRecords(root, name, toEvent, tailBytes) {
  const all = TRACE_DIRS.toReversed().flatMap((dir) => tailRecords(join(root, dir, name), toEvent, tailBytes));
  return all.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const lastOf = (records) => records.at(-1) ?? null;
const lastRecord = (file, toEvent, tailBytes) => lastOf(tailRecords(file, toEvent, tailBytes));

/** KJC-TSK-1435: the host beats at least once a minute while it works, so a silent host has stopped sooner. */
const STALE_HOST_MS = 5 * 60 * 1000;
/** KJC-TSK-1606: how long a host that ended its turn waiting is still drawn as waiting. */
// KJC-BUG-0583: two hours, not twelve; a session closed while waiting is not drawn for the day.
const WAITING_HOST_MS = 2 * 60 * 60 * 1000;
/**
 * KJC-TSK-1699: the host beats only before a tool, so one inside a long tool (tests, a review, the
 * CI) goes silent though its turn has not ended. The lane's latest host stays that long, marked long.
 */
const LONG_HOST_MS = 30 * 60 * 1000;

/**
 * KJC-TSK-1430: the agents whose last trace is a recent start, by agent and role;
 * KJC-TSK-1435: by id when the trace names one (the host's session, each subagent).
 */
function hostsAtWork(records, now, waitOf) {
  const last = new Map();
  for (const ev of records) last.set(ev.id ?? `${ev.agent}:${ev.role}`, ev);
  const fresh = (ev) => now - Date.parse(ev.at) < (ev.role === 'host' ? STALE_HOST_MS : STALE_START_MS);
  // KJC-TSK-1606: a host whose turn ended waiting for the person or a process is still there, for a while.
  // KJC-BUG-0583: and only the lane's latest host: one that another host followed has gone.
  const hosts = [...last.values()].filter((ev) => ev.role === 'host').map((ev) => Date.parse(ev.at));
  const latest = Math.max(...hosts);
  const recent = (ev) => now - Date.parse(ev.at) < WAITING_HOST_MS && Date.parse(ev.at) >= latest;
  const waiting = (ev) => (ev.phase === 'end' && ev.role === 'host' && ev.id && recent(ev) ? waitOf(ev.id) : null);
  const long = (ev) => ev.phase === 'start' && ev.role === 'host' && !fresh(ev) && now - Date.parse(ev.at) < LONG_HOST_MS && Date.parse(ev.at) >= latest;
  return [...last.values()]
    .map((ev) => ({ ev, wait: waiting(ev), long: long(ev) }))
    .filter(({ ev, wait, long: inLongTool }) => wait || inLongTool || (ev.phase === 'start' && fresh(ev)))
    // KJC-TSK-1536: and the model and effort it was launched with, when its start said them.
    .map(({ ev: { agent, role, at, id, tool, kind, model, effort }, wait, long: inLongTool }) => ({
      agent, role, at, ...(id ? { id, tool, kind } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(wait ? { waiting: wait } : {}),
      ...(inLongTool ? { long: true } : {}),
    }));
}

/** KJC-TSK-1715: how long an open session with no pid to ask is still open, from its last line. */
const OPEN_HOST_MS = 12 * 60 * 60 * 1000;
const PRESENCE = new Set(['open', 'close']);

/** Whether a process lives; EPERM is one that lives under another user. */
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/**
 * KJC-TSK-1715: who works (hostsAtWork, from the work lines), less the sessions the Sentinel closed
 * after their last line, plus the sessions it says are open (HU-4745), waiting at their desk.
 */
function agentsAtWork(records, now, waitOf, alive) {
  const lastAt = new Map();
  const presence = new Map();
  for (const ev of records.filter((r) => r.role === 'host' && r.id)) {
    lastAt.set(ev.id, ev.at);
    if (PRESENCE.has(ev.phase)) presence.set(ev.id, ev);
  }
  const closed = (id) => presence.get(id)?.phase === 'close' && presence.get(id).at === lastAt.get(id);
  const open = (ev) => ev.phase === 'open' && (Number.isInteger(ev.pid) ? alive(ev.pid) : now - Date.parse(lastAt.get(ev.id)) < OPEN_HOST_MS);
  const busy = hostsAtWork(records.filter((r) => !PRESENCE.has(r.phase)), now, waitOf).filter((w) => !closed(w.id));
  const listed = new Set(busy.map((w) => w.id));
  const idle = [...presence.values()].filter((ev) => open(ev) && !listed.has(ev.id))
    .map(({ agent, role, at, id }) => ({ agent, role, at, id, waiting: waitOf(id) ?? 'rest' })); // KJC-TSK-1805: asking nothing, it rests
  return [...busy, ...idle];
}

/** KJC-TSK-1718: a query not answered in this long is one whose answer was lost, not one still running. */
const QUERY_MS = 2 * 60 * 1000;

/** KJC-TSK-1718: one of kj rag's json notes in `root`/harness, or null. */
function ragNote(root, name) {
  try { return JSON.parse(readFileSync(join(root, 'harness', name), 'utf8')); } catch { return null; }
}

/**
 * KJC-TSK-1718: whether the lane's kaRAGan indexes (a reindex started and not ended, half an hour at
 * most, like any start) or answers (a query newer than its last answer, two minutes at most).
 */
export function ragNow(root, now) {
  const index = ragNote(root, 'rag-index.json');
  const query = ragNote(root, 'rag-query.json');
  const answer = ragNote(root, 'rag-answer.json');
  const recent = (note, ms) => typeof note?.at === 'number' && now - note.at < ms;
  // An answer at the query's very millisecond or later has answered it.
  const answered = typeof answer?.at === 'number' && typeof query?.at === 'number' && answer.at >= query.at;
  return {
    indexing: index?.phase === 'start' && recent(index, STALE_START_MS),
    answering: query?.phase === 'start' && recent(query, QUERY_MS) && !answered,
  };
}

function newestVerdict(dir) {
  let names;
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return null; }
  // kj prunes old verdicts, so a file listed here may be gone a moment later.
  const read = (fn) => { try { return fn(); } catch { return null; } };
  const newest = names
    .map((n) => ({ file: join(dir, n), at: read(() => statSync(join(dir, n)).mtimeMs) }))
    .filter((v) => v.at !== null)
    .toSorted((a, b) => b.at - a.at);
  for (const { file } of newest) {
    const event = verdictEvent(read(() => readFileSync(file, 'utf8')));
    if (event) return event;
  }
  return null;
}

export function lastStageState(projectDir, { tailBytes = 64 * 1024, now = Date.now(), lane = 'main', nameOf = sessionName, waitOf = sessionWait, alive = pidAlive } = {}) {
  const root = join(projectDir, '.karajan');
  // KJC-TSK-1458 (ADR 0050): the factory's board opens on the last line of each card of the lane.
  const trace = (name, toEvent) => traceRecords(root, name, toEvent, tailBytes);
  // KJC-BUG-0546: a line that names its lane (written from it into the main checkout) keeps it.
  const cards = trace('cards.jsonl', cardEvent).reduce((all, ev) => withCard(all, { lane, ...ev }), []);
  return {
    cards,
    denial: lastOf(trace('denials.jsonl', denialEvent)),
    verdict: newestVerdict(join(root, 'reviews')),
    seal: lastRecord(join(root, 'policy-decisions.jsonl'), decisionEvent, tailBytes),
    gate: lastOf(trace('commit-gate.jsonl', gateEvent)),
    // KJC-TSK-1524: the last check kj review made of each of TDD, Sonar and the Steward.
    // KJC-TSK-1825: and each test run of the lane counts as a TDD check; the newest of each piece wins.
    checks: Object.fromEntries([...trace('method.jsonl', methodEvent), ...trace('tests.jsonl', testRunEvent)].toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at)).map(({ piece, outcome, at }) => [piece, { outcome, at }])),
    working: agentsAtWork(trace('agent-activity.jsonl', activityEvent), now, waitOf, alive).map((w) => withSessionName(w, nameOf)),
    mail: pendingMail(projectDir),
    handoffs: pendingHandoffs(projectDir), // KJC-TSK-1638: what the mail asks
    rag: ragNow(root, now), // KJC-TSK-1718: whether its kaRAGan indexes or answers
    debate: debateOf(projectDir), // KJC-TSK-2040 (ADR 0076): its notebook's debate, or null
  };
}

/** KJC-BUG-0697: when each host session was seen last in the lane's activity trace, by its id. */
function sessionsSeen(dir, tailBytes = 64 * 1024) {
  const seen = new Map();
  for (const ev of traceRecords(join(dir, '.karajan'), 'agent-activity.jsonl', activityEvent, tailBytes)) {
    if (ev.role === 'host' && ev.id) seen.set(ev.id, Math.max(seen.get(ev.id) ?? -Infinity, Date.parse(ev.at)));
  }
  return seen;
}

/** KJC-BUG-0697: each session id to the lane it was seen in last; on a tie, the first lane listed. */
function sessionHomes(seenByLane) {
  const homes = new Map();
  for (const [lane, seen] of seenByLane) {
    for (const [id, at] of seen) if (!homes.has(id) || at > homes.get(id).at) homes.set(id, { lane, at });
  }
  return homes;
}

/**
 * KJC-BUG-0697: a session works in one lane, so a host with a session id is drawn only in the lane
 * where it was seen last; the lanes it left keep no ghost of it while its pid lives.
 * The home is chosen only among the lanes whose own `working` draws the session.
 */
function keepSessionsAtHome(laneList, statesByLane, tailBytes) {
  const drawn = (lane) => new Set(statesByLane.get(lane).working.filter(isSessionHost).map((w) => w.id));
  const seenWhereDrawn = ({ lane, dir }) => {
    const ids = drawn(lane);
    return [lane, new Map([...sessionsSeen(dir, tailBytes)].filter(([id]) => ids.has(id)))];
  };
  const homes = sessionHomes(new Map(laneList.map(seenWhereDrawn)));
  const seenHere = (w, lane) => !isSessionHost(w) || homes.get(w.id)?.lane === lane;
  return (lane, state) => ({ ...state, working: state.working.filter((w) => seenHere(w, lane)) });
}

/** KJC-BUG-0697: a host working item that carries its session id. */
function isSessionHost(w) {
  return w.role === 'host' && Boolean(w.id);
}

/**
 * KJC-TSK-1432 (ADR 0048): the last state of every lane, the main checkout first.
 * KJC-BUG-0547: each card checked against the shared board's cache of the main checkout.
 */
export function laneStates(projectDir, { branchOf = branchFacts, readers = {}, ...options } = {}) {
  const statuses = boardStatuses(projectDir);
  const laneList = listLanes(projectDir);
  // KJC-BUG-0697: every lane's state first, so a session's home is one of the lanes that draw it.
  const statesByLane = new Map(laneList.map(({ lane, dir }) => [lane, lastStageState(dir, { ...options, lane })]));
  const withoutGhosts = keepSessionsAtHome(laneList, statesByLane, options.tailBytes);
  const lanes = laneList.map(({ lane, dir }) => {
    const state = withoutGhosts(lane, statesByLane.get(lane));
    // KJC-TSK-1539: the main checkout has no branch of its own to wait on.
    const branch = lane === MAIN_LANE ? undefined : branchOf(dir);
    // KJC-TSK-1541: and what it waits for, when someone left it a note.
    const note = lane === MAIN_LANE ? null : laneNote(projectDir, lane);
    const cards = withBoardCache(state.cards, statuses);
    // HU-3853: the lane's state, from facts. A reader that is missing or throws leaves its fact unread.
    const readFact = (name) => { try { return readers[name]?.({ lane, dir }) ?? null; } catch { return null; } };
    const facts = { working: state.working, cards, mail: state.mail, openPr: readFact('openPr'), merged: readFact('merged') };
    // HU-4029: how the pipeline of its open pull request stands.
    // HU-4211: and how many unread link messages wait for it, when someone could count them.
    const unread = readFact('unread');
    return { lane, ...state, cards, branch, note, pipeline: lane === MAIN_LANE ? null : readFact('pipeline'), ...(unread === null ? {} : { unread }), ...deriveLaneState(facts) };
  });
  // KJC-TSK-1525: the release the "Ready to release" table counts from, once, on the main checkout.
  lanes[0] = { ...lanes[0], release: lastRelease(projectDir) };
  // KJC-TSK-1539: a card's lane can be told in another lane's trace, so each lane reads the whole board.
  // KJC-TSK-1586: each card in the lane its id names, whichever lane moved it.
  const cards = atHome(mergeCards(lanes.map((l) => l.cards)), lanes.map((l) => l.lane));
  return lanes.map((l) => ({ ...l, status: { ...laneStatus(l, cards), ...(l.unread === undefined ? {} : { unread: l.unread }) } }));
}
