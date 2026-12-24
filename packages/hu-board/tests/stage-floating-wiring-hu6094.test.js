import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const source = (name) => readFileSync(new URL(`../public/stage/${name}`, import.meta.url), 'utf8');

it('passes reduced motion from live to both floors and gives the crew floaters', () => {
  const live = source('live.js');
  expect(live).toMatch(/createPlumbersFloor\([^;]*\bstill\b/);
  expect(live).toMatch(/createCoffeeFloor\([^;]*\bstill\b/);
  expect(live.match(/createFloater\s*\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
});

it('keeps individual floaters for plumbers and coffee carts', () => {
  for (const name of ['plumbers-floor.js', 'coffee-floor.js']) {
    const floor = source(name);
    expect(floor).toMatch(/createFloater\s*\(/);
    expect(floor).toMatch(/\.draw\s*\(/);
    expect(floor).not.toMatch(/hover\.position\.y\s*=\s*[^;]*Math\.sin/);
  }
});

it('does not make kaRAGan or kaWATCHan hop', () => {
  const live = source('live.js');
  expect(live).not.toMatch(/crew\.(?:rag|watch)\.hover\.position\.y\s*=\s*[^;]*Math\.sin/);
});
