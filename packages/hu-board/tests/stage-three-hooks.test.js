// KJC-TSK-1938, ADR 0082: Node scripts load the stage's modules through a resolve hook that sends the bare
// `three` to the stage's own bundle, as vitest.config.js aliases it, and leaves every other specifier alone.
import { describe, expect, it, vi } from 'vitest';

import { resolve } from '../scripts/three-hooks.mjs';

const BUNDLE = new URL('../public/stage/three-stage.min.js', import.meta.url).href;

describe('three resolve hook', () => {
  it("resolves the bare `three` to the stage's bundle, without asking the next hook", async () => {
    const nextResolve = vi.fn();
    await expect(resolve('three', {}, nextResolve)).resolves.toEqual({ url: BUNDLE, shortCircuit: true });
    expect(nextResolve).not.toHaveBeenCalled();
  });

  it('hands every other specifier to the next hook, untouched', async () => {
    const context = { parentURL: 'file:///x.mjs' };
    const nextResolve = vi.fn(async () => ({ url: 'node:fs' }));
    await expect(resolve('node:fs', context, nextResolve)).resolves.toEqual({ url: 'node:fs' });
    expect(nextResolve).toHaveBeenCalledWith('node:fs', context);
    await resolve('three/addons/x.js', context, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith('three/addons/x.js', context);
  });
});
