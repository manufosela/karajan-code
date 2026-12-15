// KJC-TSK-1938 (ADR 0082): the factory casts the film's shadow type, a name the film copy
// exports too, so the landing factory page and the stage draw the same shadows.
import { describe, expect, it } from 'vitest';

import * as film from '../public/stage/three.min.js';
import { createFactory } from '../public/stage/factory.js';

describe("the factory's shadows", () => {
  // The floor paints a canvas texture (no document under node), so the map's floorless factory is built.
  it("use PCFShadowMap, the film copy's shadow type", () => {
    const renderer = { shadowMap: {} };
    createFactory(renderer, { floor: false });
    expect(film.PCFShadowMap).toBeDefined();
    expect(renderer.shadowMap).toEqual({ enabled: false, type: film.PCFShadowMap });
  });
});
