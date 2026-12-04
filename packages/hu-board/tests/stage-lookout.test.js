// KJC-TSK-1873 (the maintainer, 2026-12-04): "sacarlos entonces de la fila y crear un mirador para sentinel, steward y
// ledger". A raised lookout at the left of the pieces' stretch of the back row holds the three that watch from afar;
// the row keeps the AI review, Solomon and the Git gates. The Sentinel's post is its spot on the lookout, so its watch
// and its beam work as before. three.js only loads in the browser: the meshes are checked on their sizes and calls.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { LOOKOUT, LOOKOUT_PIECES, ROW_POSTS, SENTINEL_POST, lookoutAt, postX } from '../public/stage/layout.js';
import { LINE, lineGroups } from '../public/stage/line-layout.js';
import { CARDS } from '../public/stage/legend.js';
import { cardsIn } from '../public/stage/legend-es.js';

const crew = readFileSync(new URL('../public/stage/crew.js', import.meta.url), 'utf8');
const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');
const pieces = lineGroups(1).find((g) => g.id === 'pieces');

describe('the lookout', () => {
  it('holds the Sentinel, the Ledger and the Steward; the row keeps the review, Solomon and the gates', () => {
    expect(LOOKOUT_PIECES).toEqual(['sentinel', 'ledger', 'steward']);
    expect(ROW_POSTS).toEqual(['review', 'solomon', 'gates']);
  });

  it('stands raised at the left of the pieces stretch, its three spots a figure apart, and the posts after it', () => {
    const spots = LOOKOUT_PIECES.map(lookoutAt);
    expect(LOOKOUT.height).toBeGreaterThan(1.2);
    for (const spot of spots) {
      expect(spot.z).toBe(LINE.z);
      expect(spot.height).toBe(LOOKOUT.height);
      expect(spot.x).toBeGreaterThan(pieces.from);
      expect(spot.x).toBeLessThan(pieces.from + LOOKOUT.width);
    }
    for (const [a, b] of spots.slice(1).map((s, i) => [spots[i], s])) expect(b.x - a.x).toBeGreaterThanOrEqual(1);
    for (const id of ROW_POSTS) expect(postX(id)).toBeGreaterThan(pieces.from + LOOKOUT.width);
    expect(pieces.to - pieces.from).toBeCloseTo(LOOKOUT.width + ROW_POSTS.length * 1.1);
  });

  it("is where the Sentinel's post is, so its watch and its beam start there", () => {
    expect(SENTINEL_POST).toEqual(lookoutAt('sentinel'));
  });
});

describe('the scene builds and keeps it', () => {
  it('builds the platform and puts the three pieces on it', () => {
    expect(crew).toMatch(/import \{ createLookout \} from '\.\/lookout\.js'/);
    expect(crew).toMatch(/LOOKOUT_PIECES\.includes\(id\)/);
    expect(crew).toMatch(/lookoutAt\(id\)/);
  });

  it('keeps them at the lookout height while they gesture', () => {
    expect(live).toMatch(/lookoutAt\(id\)/);
    expect(live).toMatch(/pose\.y \?\? 0/);
  });
});

describe('the legend tells the lookout', () => {
  const when = (cards, id) => cards.find((c) => c.id === id).when.toLowerCase();

  it('for the three, in English and Spanish, and no post', () => {
    for (const id of LOOKOUT_PIECES) {
      expect(when(CARDS, id), id).toContain('lookout');
      expect(when(CARDS, id), id).not.toMatch(/\bpost\b/);
      expect(when(cardsIn('es'), id), id).toContain('mirador');
      expect(when(cardsIn('es'), id), id).not.toContain('puesto');
    }
  });
});
