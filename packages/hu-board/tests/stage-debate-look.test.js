// HU-6187: how notebook debates are picked, drawn, seated and placed on the stage floor.
import { describe, expect, it } from 'vitest';

import { DEBATE, debateAt, debateLook, seatDebates, shownDebates } from '../public/stage/debate.js';
import { WORKSHOP, workshopAt } from '../public/stage/layout.js';
import { lineGroups } from '../public/stage/line-layout.js';

const PANEL = [
  { role: 'tester', agent: 'codex', model: null },
  { role: 'coder', agent: 'claude', model: 'MARKER_MODEL' },
  { role: 'reviewer', agent: 'agy', model: null },
];
const WITH_SOLOMON = [
  { role: 'coder', agent: 'claude', model: null },
  { role: 'reviewer', agent: 'codex', model: null },
  { role: 'solomon', agent: 'agy', model: null },
];

const fullRound = (panel, agrees = false) => panel.map(({ role }) => ({ role, agree: agrees, items: [] }));
const debate = (overrides = {}) => ({
  card: 'HU-1',
  panel: PANEL,
  rounds: [fullRound(PANEL)],
  contract: [],
  ended: null,
  state: 'debating',
  turn: 'tester',
  ...overrides,
});
const card = (id, status, title = `MARKER_${id}`) => ({ id, title, status, lane: 'main', at: '2026-12-20T10:00:00Z' });

describe('shownDebates', () => {
  it('returns an empty list when there are no lanes or no debates', () => {
    expect(shownDebates([], [])).toEqual([]);
    expect(shownDebates(null, [])).toEqual([]);
    expect(shownDebates(undefined, [])).toEqual([]);
    expect(shownDebates([{ lane: 'main', debate: null }, { lane: 'feat-a' }], [])).toEqual([]);
  });

  it('shows debating lanes even without a card in progress, and ended ones only while their card is doing', () => {
    const dLive = debate({ card: 'HU-1', state: 'debating' });
    const dSignedDoing = debate({ card: 'HU-2', state: 'signed', ended: 'signed', turn: null });
    const dSignedDone = debate({ card: 'HU-3', state: 'signed', ended: 'signed', turn: null });
    const dStoppedPending = debate({ card: 'HU-4', state: 'stopped', ended: 'stopped', turn: null });
    const dStoppedFailed = debate({ card: 'HU-5', state: 'stopped', ended: 'stopped', turn: null });
    const dStoppedMissing = debate({ card: 'HU-6', state: 'stopped', ended: 'stopped', turn: null });
    const lanes = [
      { lane: 'l-done', debate: dSignedDone },
      { lane: 'l-pending', debate: dStoppedPending },
      { lane: 'l-failed', debate: dStoppedFailed },
      { lane: 'l-missing', debate: dStoppedMissing },
      { lane: 'l-live', debate: dLive },
      { lane: 'l-doing', debate: dSignedDoing },
    ];
    const cards = [
      card('HU-2', 'running', 'MARKER_DOING'),
      card('HU-3', 'done', 'MARKER_DONE'),
      card('HU-4', 'pending', 'MARKER_TODO'),
      card('HU-5', 'failed', 'MARKER_FAILED'),
    ];
    expect(shownDebates(lanes, cards)).toEqual([
      { lane: 'l-live', title: null, debate: dLive },
      { lane: 'l-doing', title: 'MARKER_DOING', debate: dSignedDoing },
    ]);
  });

  it('orders debating first, then stopped, then signed, in lane order, capped at two', () => {
    const dSigned = debate({ card: 'HU-1', state: 'signed', ended: 'signed', turn: null });
    const dStopped1 = debate({ card: 'HU-2', state: 'stopped', ended: 'stopped', turn: null });
    const dStopped2 = debate({ card: 'HU-3', state: 'stopped', ended: 'stopped', turn: null });
    const dLive1 = debate({ card: 'HU-4', state: 'debating' });
    const dLive2 = debate({ card: 'HU-5', state: 'debating' });
    const dLive3 = debate({ card: 'HU-6', state: 'debating' });
    const cards = ['HU-1', 'HU-2', 'HU-3', 'HU-4', 'HU-5', 'HU-6'].map((id) => card(id, 'running', id === 'HU-4' ? null : `MARKER_${id}`));

    expect(shownDebates([
      { lane: 'a', debate: dSigned },
      { lane: 'b', debate: dStopped1 },
      { lane: 'c', debate: dLive1 },
    ], cards)).toEqual([
      { lane: 'c', title: null, debate: dLive1 },
      { lane: 'b', title: 'MARKER_HU-2', debate: dStopped1 },
    ]);

    expect(shownDebates([
      { lane: 'a', debate: dLive1 },
      { lane: 'b', debate: dLive2 },
      { lane: 'c', debate: dLive3 },
    ], cards).map((entry) => entry.lane)).toEqual(['a', 'b']);

    expect(shownDebates([
      { lane: 'a', debate: dSigned },
      { lane: 'b', debate: dStopped1 },
      { lane: 'c', debate: dStopped2 },
    ], cards).map((entry) => entry.lane)).toEqual(['b', 'c']);
  });
});

describe('debateLook', () => {
  it('maps each panel seat in order with three round marks and a round title while debating', () => {
    const d = debate({
      state: 'debating',
      turn: 'coder',
      rounds: [
        [
          { role: 'tester', agree: false, items: [] },
          { role: 'coder', agree: false, items: [] },
          { role: 'reviewer', agree: true, items: [] },
        ],
        [{ role: 'tester', agree: true, items: [] }],
      ],
    });
    expect(debateLook(d)).toEqual({
      title: 'round 2 of 3',
      tone: 'debating',
      turn: 'coder',
      judge: false,
      rows: [
        { role: 'tester', agent: 'codex', marks: ['adds', 'agrees', null] },
        { role: 'coder', agent: 'claude', marks: ['adds', null, null] },
        { role: 'reviewer', agent: 'agy', marks: ['agrees', null, null] },
      ],
    });
  });

  it('starts at round 1 of 3 before any turn is recorded and keeps arbitrary panel roles', () => {
    const custom = [
      { role: 'architect', agent: 'agy', model: null },
      { role: 'auditor', agent: 'codex', model: null },
    ];
    expect(debateLook(debate({ panel: custom, rounds: [], state: 'debating', turn: 'architect' }))).toEqual({
      title: 'round 1 of 3',
      tone: 'debating',
      turn: 'architect',
      judge: false,
      rows: [
        { role: 'architect', agent: 'agy', marks: [null, null, null] },
        { role: 'auditor', agent: 'codex', marks: [null, null, null] },
      ],
    });
  });

  it('distinguishes signed, early stopped and full three-round no agreement', () => {
    const signed = debate({ state: 'signed', ended: 'signed', turn: null, rounds: [fullRound(PANEL, true)] });
    const stoppedEarly = debate({
      state: 'stopped',
      ended: 'stopped',
      turn: null,
      rounds: [fullRound(PANEL), fullRound(PANEL), fullRound(PANEL).slice(0, 2)],
    });
    const noAgreement = debate({
      state: 'stopped',
      ended: 'stopped',
      turn: null,
      rounds: [fullRound(PANEL), fullRound(PANEL), fullRound(PANEL)],
    });

    expect(debateLook(signed)).toMatchObject({ title: 'signed', tone: 'signed', turn: null, judge: false });
    expect(debateLook(stoppedEarly)).toMatchObject({ title: 'stopped', tone: 'stopped', turn: null, judge: false });
    expect(debateLook(noAgreement)).toMatchObject({ title: 'no agreement', tone: 'stopped', turn: null, judge: true });
  });

  it('sets judge to true only on no agreement when solomon is not already in the panel', () => {
    const withSolomon = debate({
      panel: WITH_SOLOMON,
      state: 'stopped',
      ended: 'stopped',
      turn: null,
      rounds: [fullRound(WITH_SOLOMON), fullRound(WITH_SOLOMON), fullRound(WITH_SOLOMON)],
    });
    const debatingR3 = debate({
      panel: PANEL,
      state: 'debating',
      turn: 'reviewer',
      rounds: [fullRound(PANEL), fullRound(PANEL), fullRound(PANEL).slice(0, 2)],
    });

    expect(debateLook(withSolomon)).toMatchObject({ title: 'no agreement', tone: 'stopped', judge: false });
    expect(debateLook(debatingR3)).toMatchObject({ title: 'round 3 of 3', tone: 'debating', judge: false });
  });
});

describe('seatDebates', () => {
  const item = (lane, cardId, state = 'debating') => ({ lane, title: `MARKER_${cardId}`, debate: debate({ card: cardId, state }) });

  it('keeps seated debates in their seat with updated content, fills free seats and frees departed ones', () => {
    const a1 = item('lane-a', 'HU-1');
    const b1 = item('lane-b', 'HU-2');
    const b2 = item('lane-b', 'HU-2', 'signed');
    const c1 = item('lane-c', 'HU-3');

    const first = seatDebates([null, null], [a1, b1]);
    expect(first).toEqual([a1, b1]);

    const afterALeft = seatDebates(first, [b2]);
    expect(afterALeft).toEqual([null, b2]);

    const afterCArrived = seatDebates(afterALeft, [c1, b2]);
    expect(afterCArrived).toEqual([c1, b2]);

    expect(seatDebates(afterCArrived, [])).toEqual([null, null]);
  });

  it('identifies a seated debate by both lane and card and does not mutate its arguments', () => {
    const oldSeat = item('lane-a', 'HU-1');
    const otherCard = item('lane-a', 'HU-9');
    const otherLane = item('lane-b', 'HU-1');

    const prevSeats = Object.freeze([null, oldSeat]);
    const nextShown = Object.freeze([otherCard]);
    expect(seatDebates(prevSeats, nextShown)).toEqual([otherCard, null]);
    expect(prevSeats).toEqual([null, oldSeat]);
    expect(nextShown).toEqual([otherCard]);

    expect(seatDebates([null, oldSeat], [otherLane])).toEqual([otherLane, null]);
  });
});

describe('debateAt and DEBATE', () => {
  it('places both 1.75 m rugs apart on the free floor between workshops and warehouse, forward of the back row', () => {
    expect(DEBATE.radius).toBe(1.75);
    const spots = [debateAt(0), debateAt(1)];
    for (const spot of spots) {
      expect(spot).toEqual({ x: expect.any(Number), z: expect.any(Number) });
      expect(Number.isFinite(spot.x) && Number.isFinite(spot.z)).toBe(true);
      expect(spot.z).toBeGreaterThanOrEqual(5);
    }
    expect(Math.hypot(spots[0].x - spots[1].x, spots[0].z - spots[1].z)).toBeGreaterThan(2 * DEBATE.radius);

    for (const n of [1, 2, 3, 6, 12]) {
      const workshopsRight = workshopAt(1, n).x + WORKSHOP.width / 2;
      const warehouseLeft = lineGroups(n).find((g) => g.id === 'warehouse').from;
      for (const spot of spots) {
        expect(spot.x - DEBATE.radius).toBeGreaterThan(workshopsRight);
        expect(spot.x + DEBATE.radius).toBeLessThan(warehouseLeft);
      }
    }
  });
});
