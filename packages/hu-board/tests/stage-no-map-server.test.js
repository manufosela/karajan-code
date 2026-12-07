// KJC-BUG-0705, step 2 (the maintainer, 2026-12-06): with the map of every factory gone from the
// page, the board drops what only fed it: the map's endpoint and the stream of every factory at once.
// The projects panel keeps its light summary.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import * as stageMap from '../src/stage-map.js';
import * as team from '../src/room/team.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the board with no map of every factory', () => {
  it('keeps only the panel summary of every project', () => {
    expect(Object.keys(stageMap).toSorted()).toEqual(['stageSummary']);
    expect(team.listenEveryTeam).toBeUndefined();
  });

  it('serves no map and streams no factory but the one asked for', () => {
    expect(read('../src/routes/api/stage.js')).not.toMatch(/\/stage\/map/);
    const system = read('../src/routes/api/system.js');
    for (const word of ["map === '1'", 'watchMap', 'listenEveryTeam']) expect(system).not.toContain(word);
  });
});
