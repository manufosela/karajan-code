// KJC-TSK-1893, step 2 (the maintainer, 2026-12-06): the map of every factory draws at the same
// pace as one factory (30 frames a second while something moves, about 6 at rest, none in a
// hidden tab) and at no more than 1.5 times the screen's resolution.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const map = readFileSync(new URL('../public/stage/map.js', import.meta.url), 'utf8');
const loop = map.slice(map.indexOf('const loop = (ms) =>'), map.indexOf('tellAll();', map.indexOf('const loop = (ms) =>')));

describe('the map of every factory', () => {
  it('caps the resolution at the pacer\'s limit', () => {
    expect(map).toMatch(/import \{[^}]*MAX_PIXEL_RATIO[^}]*\} from '\.\/frame-pace\.js'/);
    expect(map).toMatch(/setPixelRatio\(Math\.min\(devicePixelRatio, MAX_PIXEL_RATIO\)\)/);
    expect(map).not.toMatch(/devicePixelRatio, 2\)/);
  });

  it('wakes the pace on every event, on the pointer, on the wheel and while the camera flies', () => {
    expect(map).toMatch(/const pacer = createPacer\(\)/);
    expect(map).toMatch(/pacer\.wake\(performance\.now\(\), EVENT_BUSY_MS\)/);
    expect(map).toMatch(/'pointermove'/);
    expect(map).toMatch(/'wheel'/);
    expect(map).toMatch(/if \(step\(ms\)\) pacer\.wake\(ms, INPUT_BUSY_MS\)/);
  });

  it('only draws the frames the pace lets through, and none while the tab is hidden', () => {
    expect(loop).toMatch(/requestAnimationFrame\(loop\)/);
    expect(loop).toMatch(/if \(pacer\.due\(ms, document\.hidden\)\) draw\(ms\)/);
  });
});
