// KJC-TSK-1539 (issue 3853): what a lane is doing, from facts only: its agents at work, its
// pending handoffs, its cards and its branch against its upstream. A pushed branch stands for
// its open pull request, whose pipeline the board reads (HU-4029). Pure, so the board (to open on it) and
// the scene (live) decide it the same way.
import { atHome } from './cards.js';
import { isIdle } from './idle-waits.js';

/** The main checkout, as src/lanes.js names it: it has no branch of its own to wait on. */
const MAIN_LANE = 'main';
const PIPELINE = {
  running: { state: 'waiting-merge', why: 'pipeline running' },
  failed: { state: 'failed', why: 'pipeline failed' },
  passed: { state: 'waiting-merge', why: 'pipeline passed, waits for merge' },
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** HU-4101: a lane resting detached is done with its work, not broken (running cards keep their wording). */
function detachedStatus({ clean, atBase, base = 'main', oid }, running) {
  if (!clean) return { state: 'idle', why: 'detached with uncommitted changes' };
  if (running.length) return { state: 'idle', why: `${running.map((c) => c.id).join(', ')} running, no activity` };
  if (atBase) return { state: 'idle', why: `resting at origin/${base}, no open card` };
  return { state: 'idle', why: `resting, detached at ${String(oid).slice(0, 7)}` };
}

/**
 * @param {{ lane: string, working?: object[], mail?: number, branch?: {upstream: string|null, gone: boolean, ahead: number}|null, pipeline?: 'running'|'failed'|'passed'|null }} lane
 * @param {Array<{id: string, status: string, lane: string}>} cards the factory's cards; those of other lanes are skipped
 * @returns {{ state: 'working'|'waiting-person'|'finished'|'waiting-merge'|'failed'|'idle'|'unknown', why: string|null }}
 */
export function laneStatus({ lane, working = [], mail = 0, branch, pipeline = null, remote, owner, title, remoteWorking }, cards = []) {
  // KJC-TSK-1564 (ADR 0056): a teammate's card has no branch here; its owner's status tells.
  if (remote) return { state: working.length || remoteWorking ? 'working' : 'idle', why: `@${owner}: ${title}`, owner };
  const hosts = hostsStatus(working, mail);
  if (hosts) return hosts;
  if (branch?.gone) return { state: 'finished', why: 'branch merged' };
  // HU-4029: an open pull request says how its pipeline stands (null: no open pull request).
  if (pipeline && PIPELINE[pipeline]) return PIPELINE[pipeline];
  const mine = cards.filter((c) => c.lane === lane);
  if (mine.length && mine.every((c) => c.status === 'done')) return { state: 'finished', why: `${mine.map((c) => c.id).join(', ')} done` };
  const running = mine.filter((c) => c.status === 'running');
  return (lane === MAIN_LANE ? null : branchStatus(branch, running)) ?? restStatus(running);
}

/** What the ones at work in a lane, and its mail, say; null when they say nothing. */
function hostsStatus(working, mail) {
  // KJC-TSK-1607: a lane whose only work is a host waiting for the person waits for the person.
  if (working.length && working.every((w) => w.waiting) && working.some((w) => w.waiting === 'person')) return { state: 'waiting-person', why: 'its host waits for you' };
  // KJC-TSK-1805: a lane whose only hosts rest, open with nothing to do, is idle, unless its mail waits;
  // KJC-TSK-1811: so is one whose hosts have no work left.
  const idle = working.length > 0 && working.every(isIdle);
  if (working.length && !idle) return { state: 'working', why: null };
  if (mail > 0) return { state: 'waiting-person', why: `waits for you: ${plural(mail, 'handoff')}` };
  if (!idle) return null;
  return { state: 'idle', why: working.every((w) => w.waiting === 'done') ? 'its host is done' : 'its host rests' };
}

/** What a lane's own branch says, null when it says nothing (a branch of its own, unlike main). */
function branchStatus(branch, running) {
  if (!branch) return { state: 'unknown', why: 'branch unreadable' };
  if (branch.upstream && branch.ahead === 0) return { state: 'waiting-merge', why: 'pushed, waits for merge' };
  return branch.detached ? detachedStatus(branch, running) : null;
}

/** A lane with no one at work and nothing else to tell. */
function restStatus(running) {
  if (running.length) return { state: 'idle', why: `${running.map((c) => c.id).join(', ')} running, no activity` };
  return { state: 'idle', why: 'no activity' };
}

/** KJC-TSK-1564: what a lane's plate says: a teammate's card without its owner, who goes under it. */
export const plateName = (lane) => lane.split('@')[0];

/**
 * KJC-TSK-1540: the status of each lane of the hall, live: `state` is the scene's last state
 * (its lanes with their branch, everyone at work, the cards) and `box` the mailbox by lane.
 * A lane born after the stage opened has no branch read yet.
 */
export function laneStatuses(names, { lanes = [], working: listed = [], cards = [] }, box, floor = []) {
  // KJC-BUG-0581: and every robot the scene has at work, so a lane never says nobody works in it
  // while one of its robots types.
  const working = [...listed, ...floor];
  const byLane = new Map(lanes.map((l) => [l.lane, l]));
  // KJC-TSK-1586: each card counts in the lane its id names, whichever lane moved it.
  const homed = atHome(cards, [...new Set([...names, ...lanes.map((l) => l.lane)])]);
  return new Map(names.map((lane) => {
    // KJC-TSK-1577: a teammate's lane that came live, before the board lists it, is theirs too.
    const { remote, owner, title, remoteWorking } = byLane.get(lane) ?? (lane.includes('@') ? { remote: true, owner: lane.split('@')[1], title: plateName(lane) } : {});
    const mine = working.filter((w) => (w.lane ?? MAIN_LANE) === lane);
    const status = laneStatus({
      lane,
      remote, owner, title, remoteWorking,
      branch: byLane.get(lane)?.branch,
      pipeline: byLane.get(lane)?.pipeline,
      working: mine,
      mail: box.get(lane) ?? 0,
    }, homed);
    // KJC-TSK-1865: the sessions in the lane, for its plate (kj code and subagents are no session).
    const sessions = onceById(mine.filter((w) => w.role === 'host'));
    // KJC-TSK-1546: what someone wrote it waits for (kj worktree note), kept as text.
    const note = byLane.get(lane)?.note;
    // HU-4211: and how many unread link messages wait for it.
    const unread = byLane.get(lane)?.unread;
    return [lane, { ...status, ...(note ? { note } : {}), ...(unread === undefined ? {} : { unread }), ...(sessions.length ? { sessions } : {}) }];
  }));
}

/** KJC-TSK-1865: each session once by id, the first seen kept (the board's, with name and account); no id, kept. */
function onceById(hosts) {
  const seen = new Set();
  return hosts.filter((h) => {
    if (h.id === undefined) return true;
    if (seen.has(h.id)) return false;
    seen.add(h.id);
    return true;
  });
}

/**
 * The line under a lane's name: nothing while it works; its note, quoted, when it has one;
 * what it waits for; else its state and why.
 */
export function statusLine({ state, why, note, owner, unread = 0, sessions = [] }) {
  // HU-4211: the unread link messages that wait for the lane close the line.
  const mail = unread > 0 ? `${unread} unread` : '';
  return [baseLine({ state, why, note, owner, sessions }), mail].filter(Boolean).join(' · ');
}

/** KJC-TSK-1865: what the first session waits for, said after its name only when the lane's state agrees. */
const SESSION_WAITS = { person: ['waiting-person', 'waits for you'], rest: ['idle', 'rests'], done: ['idle', 'is done'] };

/** KJC-TSK-1865: the first session's name and how many more; each account once, in order. */
function sessionParts(sessions) {
  const [first] = sessions;
  const more = sessions.length > 1 ? ` +${sessions.length - 1}` : '';
  const who = first?.name ? `${first.name}${more}` : '';
  const accounts = [...new Set(sessions.map((s) => s.account).filter(Boolean))].join(', ');
  return { who, accounts };
}

function baseLine({ state, why, note, owner, sessions }) {
  const { who, accounts } = sessionParts(sessions);
  if (state === 'working') return owner ? `@${owner}` : [who, accounts].filter(Boolean).join(' · ');
  if (note) return `“${note}”`;
  const [agrees, waits] = SESSION_WAITS[sessions[0]?.waiting] ?? [];
  if (who && state === agrees && (state === 'idle' || why === 'its host waits for you')) return `${who} ${waits}`;
  return state.startsWith('waiting-') ? why : `${state}: ${why}`;
}
