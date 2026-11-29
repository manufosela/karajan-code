// KJC-TSK-1852: the row's posts reach live.js, which hides each one while its role works.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name) => readFileSync(new URL(`../public/stage/${name}`, import.meta.url), 'utf8');

describe('row posts wiring (KJC-TSK-1852)', () => {
  it('populate returns the agent posts as rowPosts', () => {
    expect(read('crew.js')).toMatch(/rowPosts: posts/);
  });

  it('main.js buildScene passes rowPosts through like showRowAgents', () => {
    const main = read('main.js');
    expect(main).toMatch(/const \{[^}]*showRowAgents, rowPosts[^}]*\} = buildFactory/);
    expect(main).toMatch(/return \{[^}]*showRowAgents, rowPosts[^}]*\};/);
  });

  it('live.js hides the review and Solomon posts while their role is busy', () => {
    const live = read('live.js');
    expect(live).toMatch(/real\.visible = !away && !busy\.has\('review'\)/);
    expect(live).toMatch(/rowPosts\.solomon\.group\.visible = !busy\.has\('solomon'\)/);
    expect(live).toMatch(/ghost\.visible = away;/);
  });
});
