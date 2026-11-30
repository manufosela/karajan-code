// KJC-TSK-1858 (the maintainer, 2026-11-30): "El muro es simbólico, deben mostrarse los últimos, no puede
// crecer al infinito. 1 muro, pegado al máximo a la derecha no puede tapar/obstaculizar". One wall of
// SHELF_SIZE slabs at the right end of the hall, always in the same place, with the latest stored lanes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { CAMERA, fitWidth, framingOffset } from '../public/stage/camera-fit.js';
import { LINE, lineGroups } from '../public/stage/line-layout.js';
import { VIEW_Z, WORKSHOP, viewCentre } from '../public/stage/layout.js';
import { RACK, SHELF_SIZE, activityOf, floorFor, lastActive, levelY, rackDepth, rackSpot, rackWidth, rackX, shelfNow } from '../public/stage/warehouse.js';

const COUNTS = [1, 2, 3, 5, 9];
const spots = Array.from({ length: SHELF_SIZE }, (_, i) => rackSpot(i));
const lanes = (n) => Array.from({ length: n }, (_, i) => `l${i}`);

describe('the warehouse is one wall', () => {
  // KJC-TSK-1861 (the maintainer, 2026-11-30): "el muro si estuviera girado 90 grados, en perspectiva horizontal
  // se vería todo... como estaba antes estaba perfecto. Solo que pegado al máximo a la derecha": one slab
  // wide, its bays one behind another, as it was before KJC-TSK-1857.
  it('has a fixed size and runs in depth, one slab wide, none on another', () => {
    expect([RACK.high, RACK.deep]).toEqual([6, 4]);
    expect(SHELF_SIZE).toBe(RACK.high * RACK.deep);
    expect(new Set(spots.map((s) => s.x))).toEqual(new Set([rackX()]));
    expect(new Set(spots.map((s) => `${s.z.toFixed(2)}|${s.y.toFixed(2)}`)).size).toBe(SHELF_SIZE);
    expect(rackWidth()).toBeGreaterThanOrEqual(RACK.w);
    expect(rackDepth()).toBeGreaterThan(2 * rackWidth());
  });

  it('fills the front bay first, from its bottom shelf, and goes on to the back', () => {
    for (let i = 1; i < RACK.high; i += 1) {
      expect(spots[i].y).toBeGreaterThan(spots[i - 1].y);
      expect(spots[i].z).toBe(spots[0].z);
    }
    for (const [i, spot] of spots.entries()) expect(spot.y).toBe(levelY(i % RACK.high)); // on its shelf's plank
    expect(spots[RACK.high].z).toBeCloseTo(spots[0].z - RACK.bay);
    expect(spots[RACK.high].y).toBe(spots[0].y);
  });

  it('stands beside the first workshop row, its front level with it, as far back as Karajan\'s row', () => {
    expect(spots[0].z + RACK.d / 2).toBeCloseTo(WORKSHOP.z + WORKSHOP.depth / 2);
    expect(spots.at(-1).z - RACK.d / 2).toBeGreaterThan(LINE.z - 1);
  });

  it('stands right of both rows, with the floor under it: from any height of the camera it hides nothing', () => {
    for (const n of COUNTS) {
      const left = rackX() - rackWidth() / 2;
      const others = lineGroups(n).filter((g) => g.id !== 'warehouse').map((g) => g.to);
      expect(left).toBeGreaterThanOrEqual(Math.max(...others));
      expect(left).toBeLessThan(Math.max(...others) + 0.5);
      expect(left).toBeGreaterThan(viewCentre(n)); // what it hides is behind it, further right
      const floor = floorFor(n);
      expect(floor.x + floor.width / 2).toBeGreaterThan(rackX() + rackWidth() / 2 + 1);
    }
  });

  it('is seen whole in the default view', () => {
    for (const n of COUNTS) for (const aspect of [1.6, 16 / 9, 2]) {
      const o = framingOffset(fitWidth(n), aspect);
      const distance = Math.hypot(o.y, o.z);
      const top = Math.max(...spots.map((s) => s.y)) + RACK.h / 2;
      const front = WORKSHOP.z + WORKSHOP.depth / 2 - VIEW_Z;
      const depth = distance - (top * o.y + front * o.z) / distance;
      const reach = depth * Math.tan((CAMERA.fov / 2) * (Math.PI / 180)) * aspect;
      expect(rackX() + rackWidth() / 2 - viewCentre(n)).toBeLessThan(reach);
    }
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
    const total = SHELF_SIZE + 8;
    const [oldest, older, newer, middle] = ['l8', 'l7', `l${total}`, 'l15'];
    const shelf = shelfNow([], lanes(total), at);
    const next = shelfNow(shelf, lanes(total + 1), at);
    expect(next.indexOf(newer)).toBe(shelf.indexOf(oldest));
    expect(next.filter((lane) => lane !== newer)).toEqual(shelf.filter((lane) => lane !== oldest));
    const left = shelfNow(shelf, lanes(total).filter((lane) => lane !== middle), at);
    expect(left.indexOf(older)).toBe(shelf.indexOf(middle));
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
