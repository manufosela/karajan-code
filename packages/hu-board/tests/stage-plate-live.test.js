// KJC-TSK-1865, after the review: a live event of a session never takes its name and account off its lane's plate.
import { describe, expect, it } from 'vitest';

import { createSessionAccount } from '../src/session-accounts.js';
import { laneStatuses, statusLine } from '../public/stage/lane-status.js';
import { acrossLanes, withEvent } from '../public/stage/rest.js';

const opened = (working) => acrossLanes([{ lane: 'l', branch: { upstream: null, gone: false, ahead: 1 }, working }]);
const live = (phase, extra) => ({ type: 'agent-activity', agent: 'claude', role: 'host', lane: 'l', id: 's1', at: 't2', phase, name: null, ...extra });
const plate = (state, event) => statusLine(laneStatuses(['l'], withEvent(state, event), new Map()).get('l'));

describe('the plate of a session at work, live', () => {
  it('keeps the name and account the stage opened with, and takes those a new session\'s event brings', () => {
    const known = opened([{ agent: 'claude', role: 'host', at: 't1', id: 's1', name: 'KJ-LANDING', account: 'claude-tribbu' }]);
    expect(plate(known, live('start', { tool: 'Bash' }))).toBe('KJ-LANDING · claude-tribbu');
    expect(plate(known, live('end', { waits: 'person' }))).toBe('KJ-LANDING waits for you');
    expect(plate(opened([]), live('start', { name: 'KJ2', account: 'claude' }))).toBe('KJ2 · claude');
  });
});

describe('sessionAccount', () => {
  it('reads the sessions folders again only once 30 s have passed', () => {
    let [clock, reads] = [0, 0];
    const accountOf = createSessionAccount({ read: () => { reads += 1; return new Map([['s1', `claude-${reads}`]]); }, now: () => clock });
    const at = (ms, id = 's1') => { clock = ms; return accountOf(id); };
    expect([at(0), at(0, 's2'), at(29_999), at(30_000)]).toEqual(['claude-1', null, 'claude-1', 'claude-2']);
  });
});
