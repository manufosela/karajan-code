// KJC-TSK-1853 (review fixes): the three bulbs sit inside the traffic light's housing.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// three.js only loads in the browser (import map), so the fit is checked on the numbers in the source.
const BULB_RADIUS = 0.1;
const source = readFileSync(new URL('../public/stage/piece-costume-mesh.js', import.meta.url), 'utf8');
const block = source.slice(source.indexOf('trafficlight: (robot)'), source.indexOf('trenchcoat:'));

describe('the TDD traffic light housing', () => {
  it('is tall enough to hold the three bulbs, red on top, green at the bottom', () => {
    const [, height, centre] = block.match(/BoxGeometry\(0\.26, ([\d.]+), 0\.2\), dark, 0, ([\d.]+), 0\)/).map(Number);
    const [red, amber, green] = ['red', 'amber', 'green'].map((name) => Number(block.match(new RegExp(`${name}: lamp\\(0x\\w+, ([\\d.]+)\\)`))[1]));
    expect(red).toBeGreaterThan(amber);
    expect(amber).toBeGreaterThan(green);
    expect(centre + height / 2).toBeGreaterThan(red + BULB_RADIUS);
    expect(centre - height / 2).toBeLessThan(green - BULB_RADIUS);
  });
});
