// KJC-TSK-1977: absorberOf serves both kinds; the figure has no baton, so absorbing with nothing hung leaves
// its body, its roles and its shadow as they were, and the robot still takes its own baton in.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { createRiggedFigure, parseRiggedFigure } from '../public/stage/board-only/rigged-robot.js';

const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

let template;
beforeAll(async () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/agent-figure.glb', import.meta.url));
  template = await parseRiggedFigure(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
});

describe('a rigged agent figure absorbing nothing', () => {
  it('answers no looks and keeps its body vertices, since it has no baton to take in', () => {
    const figure = createRiggedFigure(template, { color: 0xd97757, name: 'claude' });
    const body = figure.root.getObjectByName('body');
    const before = body.geometry.attributes.position.count;
    const looks = figure.absorb(() => {});
    expect(looks.size).toBe(0);
    expect(body.geometry.attributes.position.count).toBe(before);
  });
});
