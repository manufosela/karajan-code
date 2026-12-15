// KJC-TSK-1938, from the review of #5718: a robot without a dispose of its own (the cast's robot) still
// leaves the floor freeing every geometry, material and map under its root, as it did before.
import { describe, expect, it, vi } from 'vitest';

import { dispose } from '../public/stage/agents-floor.js';

describe("the floor's dispose of a cast robot", () => {
  it('frees every geometry, material and map under its root', () => {
    const geometry = { dispose: vi.fn() };
    const map = { dispose: vi.fn() };
    const material = { map, dispose: vi.fn() };
    const mesh = { geometry, material };
    const root = { traverse: (visit) => { visit(root); visit(mesh); } };
    dispose({ root });
    for (const thing of [geometry, material, map]) expect(thing.dispose).toHaveBeenCalledOnce();
  });
});
