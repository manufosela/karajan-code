// KJC-BUG-0705 (the maintainer, 2026-12-06): "no quiero una vista de todas así, quiero la lista que te dije,
// no quiero animaciones con todas las fábricas, las fábricas una a una solamente". The 3D map of every
// factory is gone; the list view covers every project and each factory opens alone.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { groundAt } from '../public/stage/workshop-info.js';

const at = (path) => new URL(path, import.meta.url);
const read = (path) => readFileSync(at(path), 'utf8');

describe('the stage with no map of every factory', () => {
  it('has no map, map layout or flight between factories', () => {
    for (const gone of ['map.js', 'map-layout.js', 'flight.js']) expect(existsSync(at(`../public/stage/${gone}`))).toBe(false);
  });

  it('offers no Every factory link, on the stage or on the board', () => {
    const page = read('../public/stage.html');
    expect(page).not.toMatch(/map=1/);
    expect(page).not.toMatch(/Every factory/);
    expect(page).not.toMatch(/stage-unseen/);
    expect(read('../public/index.html')).not.toMatch(/Every factory/);
  });

  it('starts no map view and never mentions it', () => {
    const main = read('../public/stage/main.js');
    for (const word of ['wantsMap', 'startMapView', './map.js', '/api/stage/map', 'Every factory', 'stage-unseen']) expect(main).not.toContain(word);
    expect(main).toContain("tell(['Pick a project in the panel to open its factory.']);");
  });

  it('keeps finding the floor under the pointer, now beside the workshop lookup that reads it', () => {
    expect(groundAt({ x: 0, y: 10, z: 10 }, { x: 0, y: -1, z: -1 })).toEqual({ x: 0, z: 0 });
    expect(groundAt({ x: 2, y: 4, z: 0 }, { x: 1, y: -2, z: 0 })).toEqual({ x: 4, z: 0 });
    expect(groundAt({ x: 0, y: 10, z: 0 }, { x: 0, y: 1, z: 0 })).toBeNull();
    expect(groundAt({ x: 0, y: 10, z: 0 }, { x: 1, y: 0, z: 0 })).toBeNull();
  });
});
