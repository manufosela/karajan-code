// KJC-TSK-1858 (the maintainer, 2026-11-30): "El muro es simbólico, deben mostrarse los últimos, no puede
// crecer al infinito. 1 muro, pegado al máximo a la derecha no puede tapar/obstaculizar". One wall of
// SHELF_SIZE slabs at the right end of the hall, always in the same place, with the latest stored lanes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { CAMERA } from '../public/stage/camera-fit.js';
import { LINE, lineGroups } from '../public/stage/line-layout.js';
import { WORKSHOP, workshopAt } from '../public/stage/layout.js';
import { RACK, SHELF_SIZE, activityOf, floorFor, lastActive, rackSpot, rackWidth, rackX, shelfNow } from '../public/stage/warehouse.js';

const COUNTS = [1, 2, 3, 5, 9];
const spots = Array.from({ length: SHELF_SIZE }, (_, i) => rackSpot(i));
const lanes = (n) => Array.from({ length: n }, (_, i) => `l${i}`);

describe('the warehouse is one wall', () => {
  it('has a fixed size, one slab deep, none on another', () => {
    expect(SHELF_SIZE).toBe(RACK.high * RACK.wide);
    expect(SHELF_SIZE).toBe(12);
    expect(new Set(spots.map((s) => s.z)).size).toBe(1);
    expect(new Set(spots.map((s) => `${s.x.toFixed(2)}|${s.y.toFixed(2)}`)).size).toBe(SHELF_SIZE);
    expect(Math.max(...spots.map((s) => s.x)) + RACK.w / 2).toBeLessThanOrEqual(rackX() + rackWidth() / 2 + 1e-9);
    expect(Math.min(...spots.map((s) => s.x)) - RACK.w / 2).toBeGreaterThanOrEqual(rackX() - rackWidth() / 2 - 1e-9);
  });

  it('ends where the hall ends at the right, clear of the workshops, with the floor under it', () => {
    for (const n of COUNTS) {
      const mailbox = lineGroups(n).find((g) => g.id === 'mailbox');
      const right = Math.max(...lanes(n).map((_, i) => workshopAt(i, n).x)) + WORKSHOP.width / 2;
      expect(rackX() + rackWidth() / 2).toBeLessThanOrEqual(mailbox.to);
      expect(rackX() + rackWidth() / 2).toBeGreaterThan(mailbox.to - 0.5);
      expect(rackX() - rackWidth() / 2).toBeGreaterThan(right + 2);
      const floor = floorFor(n);
      expect(floor.x + floor.width / 2).toBeGreaterThan(rackX() + rackWidth() / 2 + 1);
    }
  });

  it('hides nothing of the back row from the camera', () => {
    const top = Math.max(...spots.map((s) => s.y)) + RACK.h / 2;
    const back = spots[0].z - RACK.d / 2;
    const hidden = back - top / Math.tan((CAMERA.elevation * Math.PI) / 180);
    expect(hidden).toBeGreaterThan(LINE.z + 1.5);
  });

  it('never grows: live.js asks shelfNow for the slabs, whatever is stored', () => {
    const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');
    expect(live).toContain('shelfNow(');
    expect(live).not.toContain('takeSlot(');
  });
});

describe('the lanes on the wall', () => {
  const at = (lane) => Number(lane.slice(1));

  it('are the latest ones', () => {
    const shelf = shelfNow([], lanes(60), at);
    expect(shelf).toHaveLength(SHELF_SIZE);
    expect(shelf.toSorted((a, b) => at(a) - at(b))).toEqual(lanes(60).slice(-SHELF_SIZE));
    expect(shelfNow([], ['l3'], at).filter(Boolean)).toEqual(['l3']);
    expect(shelfNow([], [], at).filter(Boolean)).toEqual([]);
  });

  it('keep their place: a newer lane takes the place of the oldest, one that leaves is replaced', () => {
    const shelf = shelfNow([], lanes(20), at);
    const next = shelfNow(shelf, lanes(21), at);
    expect(next.indexOf('l20')).toBe(shelf.indexOf('l8'));
    expect(next.filter((lane) => lane !== 'l20')).toEqual(shelf.filter((lane) => lane !== 'l8'));
    const left = shelfNow(shelf, lanes(20).filter((lane) => lane !== 'l15'), at);
    expect(left.indexOf('l7')).toBe(shelf.indexOf('l15'));
  });

  it('by the newest of their traces; a lane without any is the oldest', () => {
    expect(lastActive({ denial: { at: '2026-11-01T00:00:00Z' }, verdict: null, seal: { at: '2026-11-03T00:00:00Z' },
      checks: { tdd: { at: '2026-11-02T00:00:00Z' } }, cards: [{ id: 'a', at: '2026-11-04T00:00:00Z' }] })).toBe(Date.parse('2026-11-04T00:00:00Z'));
    expect(lastActive({ gate: { at: '2026-11-05T00:00:00Z' }, checks: {}, cards: [] })).toBe(Date.parse('2026-11-05T00:00:00Z'));
    expect(lastActive({})).toBe(0);
    expect(lastActive(undefined)).toBe(0);
  });

  // #5160 (codex): a lane's card moved from the main checkout is recorded there, not in the lane.
  it('counts the board\'s cards at their own lane, whichever checkout recorded them', () => {
    const state = {
      lanes: [{ lane: 'HU-2-old', seal: { at: '2026-11-03T00:00:00Z' } }, { lane: 'HU-9-new', cards: [] }],
      cards: [{ id: 'HU-9', lane: 'main', at: '2026-11-08T00:00:00Z' }, { id: 'HU-2', lane: 'main', at: '2026-11-01T00:00:00Z' }],
    };
    const active = activityOf(state, ['HU-2-old', 'HU-9-new', 'HU-5-none']);
    expect(active('HU-9-new')).toBe(Date.parse('2026-11-08T00:00:00Z'));
    expect(active('HU-2-old')).toBe(Date.parse('2026-11-03T00:00:00Z'));
    expect(active('HU-5-none')).toBe(0);
    expect(activityOf({}, ['HU-2-old'])('HU-2-old')).toBe(0);
  });
});
