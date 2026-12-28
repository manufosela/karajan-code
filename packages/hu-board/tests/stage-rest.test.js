// KJC-TSK-1398 (ADR 0046): on open, each piece shows its last real state.
import { describe, expect, it } from 'vitest';

import { acrossLanes, restState, withEvent } from '../public/stage/rest.js';

const NOW = Date.parse('2026-11-03T10:00:00Z');

describe('restState', () => {
  it('leaves every piece at rest in a project without records', () => {
    expect(restState({ denial: null, verdict: null, seal: null }, NOW)).toEqual({ lights: {}, lines: [], ordered: [] });
  });

  it('lights review and Ledger by their outcome and the Sentinel by its last denial', () => {
    const { lights, lines } = restState({
      denial: { at: '2026-11-03T09:58:00Z', tool: 'Bash', why: 'no' },
      verdict: { verdict: 'rejected', reviewer: 'agy', at: '2026-11-03T09:00:00Z' },
      seal: { decision: 'allow', chokepoint: 'commit', at: '2026-11-03T09:59:30Z' },
    }, NOW);
    expect(lights).toEqual({ sentinel: { gold: 0, red: 0.35 }, review: { gold: 0, red: 0.35 }, ledger: { gold: 1, red: 0 } });
    expect(lines).toEqual([
      'Sentinel: last denial 2 min ago (Bash)',
      'Review: rejected by agy, 60 min ago',
      'Ledger: allow at commit, just now',
    ]);
  });

  // KJC-TSK-1524: kj review's last check of TDD, Sonar and the Steward lights each and is told.
  it('lights and tells the last check of TDD, Sonar and the Steward', () => {
    let state = withEvent({}, { type: 'method-check', piece: 'tdd', outcome: 'pass', at: '2026-11-03T09:59:30Z' });
    state = withEvent(state, { type: 'method-check', piece: 'sonar', outcome: 'refuse', at: '2026-11-03T09:59:40Z' });
    const { lights, lines } = restState(state, NOW);
    // KJC-TSK-1853: TDD's light is one lamp of three (green here), with its amber off.
    expect(lights).toEqual({ tdd: { gold: 1, red: 0, amber: 0 }, sonar: { gold: 0, red: 0.35 } });
    expect(lines).toEqual(['TDD: passed, just now', 'SonarQube: refused, just now']);
  });

  it('opens with each check at its newest across lanes (KJC-TSK-1524)', () => {
    const { checks } = acrossLanes([
      { lane: 'main', checks: { tdd: { outcome: 'refuse', at: '2026-11-03T09:00:00Z' } } },
      { lane: 'feat-x', checks: { tdd: { outcome: 'pass', at: '2026-11-03T09:30:00Z' }, steward: { outcome: 'pass', at: '2026-11-03T09:10:00Z' } } },
    ]);
    expect(checks).toEqual({ tdd: { outcome: 'pass', at: '2026-11-03T09:30:00Z' }, steward: { outcome: 'pass', at: '2026-11-03T09:10:00Z' } });
  });

  it('an old denial no longer lights the Sentinel, but is still told', () => {
    const { lights, lines } = restState({ denial: { at: '2026-11-03T08:00:00Z', tool: 'Edit' }, verdict: null, seal: null }, NOW);
    expect(lights).toEqual({});
    expect(lines).toEqual(['Sentinel: last denial 120 min ago (Edit)']);
  });
});

describe('acrossLanes (ADR 0048)', () => {
  const empty = { denial: null, verdict: null, seal: null, gate: null, working: [] };
  it('keeps the newest record of every lane and everyone at work with their lane', () => {
    const state = acrossLanes([
      { ...empty, lane: 'main', denial: { at: '2026-11-03T09:00:00Z', tool: 'Edit' } },
      { ...empty, lane: 'kj-stage', denial: { at: '2026-11-03T09:30:00Z', tool: 'Bash' }, working: [{ agent: 'codex', role: 'reviewer', at: 'x' }] },
    ]);
    expect(state.denial.tool).toBe('Bash');
    expect(state.verdict).toBeNull();
    expect(restState(state, NOW).lines).toEqual(['Sentinel: last denial 30 min ago (Bash)','At work: codex reviewing in kj-stage']);
  });

  it('tells the host with the tool it uses and each subagent by its id and type (KJC-TSK-1435)', () => {
    const ev = (role, phase, id, extra) => ({ type: 'agent-activity', agent: 'claude', role, phase, id, lane: 'kj-stage', at: 'x', ...extra });
    let state = withEvent({ working: [] }, ev('host', 'start', 's1', { tool: 'Bash' }));
    state = withEvent(state, ev('subagent', 'start', 'a1', { kind: 'Explore' }));
    state = withEvent(state, ev('subagent', 'start', 'a2', { kind: 'Plan' }));
    state = withEvent(state, ev('subagent', 'end', 'a1'));
    expect(restState(state, NOW).lines).toEqual(['At work: claude working (Bash) in kj-stage, claude subagent Plan in kj-stage']);
  });

  // KJC-TSK-1458 (ADR 0050): one board for the factory, from every lane, live too.
  it('merges the cards of every lane, moves them live and tells the board', () => {
    const state = acrossLanes([
      { ...empty, lane: 'main', cards: [{ id: 'HU-1', title: 'Login', status: 'pending', lane: 'main', at: '2026-11-03T09:00:00Z' }] },
      { ...empty, lane: 'kj-stage', cards: [{ id: 'HU-2', title: 'Logout', status: 'pending', lane: 'kj-stage', at: '2026-11-03T09:10:00Z' }] },
    ]);
    const moved = withEvent(state, { type: 'card', action: 'move', id: 'HU-1', title: null, status: 'running', lane: 'kj-stage', at: '2026-11-03T09:20:00Z', queued: false });
    expect(moved.cards.map((c) => [c.id, c.status, c.lane])).toEqual([['HU-2', 'pending', 'kj-stage'], ['HU-1', 'running', 'kj-stage']]);
    expect(restState(moved, NOW).lines).toEqual(['Board: 1 to do, 1 in progress, 0 done']);
  });

  it('a live start and end only touch the robot of their own lane', () => {
    const at = (lane, phase) => ({ type: 'agent-activity', agent: 'codex', role: 'reviewer', phase, lane, at: 'x' });
    let state = withEvent(withEvent({ working: [] }, at('a', 'start')), at('b', 'start'));
    state = withEvent(state, at('a', 'end'));
    expect(state.working.map((w) => w.lane)).toEqual(['b']);
  });
});

// KJC-TSK-1670 (the maintainer, 2026-11-17): the factory shows who is coder, reviewer and solomon,
// and when one stands in for another for lack of quota.
// KJC-TSK-1685: the panel left the status for a card of its own on top (governance-card.js).
describe('the governance panel', () => {
  it('is no longer a line of the status', () => {
    const panel = { coder: 'claude', reviewer: 'agy', solomon: 'copilot', substitutions: {} };
    expect(restState({ panel }, NOW).lines).toEqual([]);
  });
});

describe('notebook debates in restState and withEvent (HU-6187)', () => {
  const panel = [
    { role: 'tester', agent: 'claude', model: null },
    { role: 'reviewer', agent: 'codex', model: null },
    { role: 'coder', agent: 'agy', model: null },
  ];
  const full = () => panel.map(({ role }) => ({ role, agree: false, items: [] }));
  const debate = (overrides = {}) => ({
    card: 'HU-2',
    panel,
    rounds: [full(), [{ role: 'tester', agree: true, items: [] }]],
    contract: [],
    ended: null,
    state: 'debating',
    turn: 'reviewer',
    ...overrides,
  });

  it('stores, updates and clears a lane debate without altering the rest of the state', () => {
    const verdict = { verdict: 'approved', reviewer: 'agy', at: '2026-11-03T09:50:00Z' };
    const existing = { lane: 'main', checks: { tdd: { outcome: 'pass', at: '2026-11-03T09:55:00Z' } } };
    const state = { verdict, lanes: [existing] };
    const d1 = debate();

    const setMain = withEvent(state, { type: 'debate', lane: 'main', debate: d1 });
    expect(setMain.verdict).toBe(verdict);
    expect(setMain.lanes).toEqual([{ ...existing, debate: d1 }]);
    expect(state.lanes).toEqual([existing]);

    const added = withEvent(setMain, { type: 'debate', lane: 'feat-x', debate: d1 });
    expect(added.lanes).toEqual([{ ...existing, debate: d1 }, { lane: 'feat-x', debate: d1 }]);

    const cleared = withEvent(added, { type: 'debate', lane: 'main', debate: null });
    expect(cleared.lanes).toEqual([{ ...existing, debate: null }, { lane: 'feat-x', debate: d1 }]);

    const created = withEvent({ verdict }, { type: 'debate', lane: 'feat-y', debate: d1 });
    expect(created).toEqual({ verdict, lanes: [{ lane: 'feat-y', debate: d1 }] });
  });

  it('reports debating, signed, no agreement and stopped lines with their tones', () => {
    const cards = [{ id: 'HU-2', title: 'MARKER_CARD', status: 'running', lane: 'feat', at: '2026-11-03T09:00:00Z' }];
    const live = restState({ cards, lanes: [{ lane: 'feat', debate: debate() }] }, NOW);
    expect(live.lines).toContain('Debate of HU-2: round 2 of 3, codex speaks as reviewer');
    expect(live.ordered.find((e) => e.text === 'Debate of HU-2: round 2 of 3, codex speaks as reviewer')?.tone).toBe('live');

    const signed = restState({ cards, lanes: [{ lane: 'feat', debate: debate({ state: 'signed', ended: 'signed', turn: null }) }] }, NOW);
    expect(signed.lines).toContain('Debate of HU-2: signed');
    expect(signed.ordered.find((e) => e.text === 'Debate of HU-2: signed')?.tone).toBe('pass');

    const noAgreement = restState({ cards, lanes: [{ lane: 'feat', debate: debate({ state: 'stopped', ended: 'stopped', turn: null, rounds: [full(), full(), full()] }) }] }, NOW);
    expect(noAgreement.lines).toContain('Debate of HU-2: no agreement');
    expect(noAgreement.ordered.find((e) => e.text === 'Debate of HU-2: no agreement')?.tone).toBe('info');

    const stopped = restState({ cards, lanes: [{ lane: 'feat', debate: debate({ state: 'stopped', ended: 'stopped', turn: null, rounds: [full()] }) }] }, NOW);
    expect(stopped.lines).toContain('Debate of HU-2: stopped');
    expect(stopped.ordered.find((e) => e.text === 'Debate of HU-2: stopped')?.tone).toBe('info');

    const two = restState({
      cards: [...cards, { id: 'HU-3', title: 'MARKER_OTHER', status: 'running', lane: 'other', at: '2026-11-03T09:05:00Z' }],
      lanes: [
        { lane: 'feat', debate: debate() },
        { lane: 'other', debate: debate({ card: 'HU-3', state: 'signed', ended: 'signed', turn: null }) },
      ],
    }, NOW);
    expect(two.lines.filter((line) => line.startsWith('Debate of '))).toEqual([
      'Debate of HU-2: round 2 of 3, codex speaks as reviewer',
      'Debate of HU-3: signed',
    ]);
  });

  it('hides ended debates whose card is not in progress and leaves states without debates unchanged', () => {
    const base = {
      verdict: { verdict: 'approved', reviewer: 'agy', at: '2026-11-03T09:50:00Z' },
      cards: [{ id: 'HU-2', title: 'MARKER_DONE', status: 'done', lane: 'feat', at: '2026-11-03T09:00:00Z' }],
    };
    const withoutDebates = restState(base, NOW);
    const withEndedDone = restState({
      ...base,
      lanes: [{ lane: 'feat', debate: debate({ state: 'signed', ended: 'signed', turn: null }) }],
    }, NOW);
    expect(withEndedDone.lines).toEqual(withoutDebates.lines);
    expect(withEndedDone.ordered).toEqual(withoutDebates.ordered);
  });
});
