// KJC-TSK-1948: paintNote draws a card note inside a cell of a bigger canvas; cardNote keeps drawing it whole.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cardNote, paintNote } from '../public/stage/wall-drone-mesh.js';

const recorder = () => {
  const calls = [];
  const ctx = {
    fillRect: (...args) => calls.push(['rect', ...args]),
    fillText: (...args) => calls.push(['text', ...args]),
    measureText: () => ({ width: 10 }),
  };
  return { calls, ctx };
};

afterEach(() => vi.unstubAllGlobals());

describe('paintNote', () => {
  it('fills its own cell and centres the id lines in it', () => {
    const { calls, ctx } = recorder();
    paintNote(ctx, 'KJC-TSK-0042', 256, 160, 256, 160);
    expect(calls[0]).toEqual(['rect', 256, 160, 256, 160]);
    const texts = calls.filter((c) => c[0] === 'text');
    expect(texts.length).toBeGreaterThan(0);
    for (const [, , x, y] of texts) {
      expect(x).toBe(384);
      expect(y).toBeGreaterThan(160);
    }
  });

  it('is what cardNote draws, over the whole 256 x 160 canvas', () => {
    const { calls, ctx } = recorder();
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    cardNote('KJC-TSK-0042');
    expect(calls[0]).toEqual(['rect', 0, 0, 256, 160]);
  });
});
