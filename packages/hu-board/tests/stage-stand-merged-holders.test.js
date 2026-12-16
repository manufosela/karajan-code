// KJC-TSK-1976: each merged mesh of the atril hangs from what moves it: the fixed parts from the stand's
// group, one per arm from its shoulder, the eyes' from the eyes group.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

// The sheets and the plate paint on a canvas: a stand-in that only takes the calls.
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: (t, k) => t[k] ?? (() => {}), set: () => true }) }),
};
const { createStand } = await import('../public/stage/cast/stand.js');
const { mergeStand } = await import('../public/stage/stand-merge.js');

describe('where the merged meshes of the atril hang', () => {
  it('keeps the fixed parts on the group and each moving part on its own holder', () => {
    const stand = createStand('atril', [['atril', 'skills'], ['TDD', 'skill']]);
    mergeStand(stand);
    const holders = [];
    stand.group.traverse((o) => { if (o.isMesh && o.geometry.attributes.role) holders.push(o.parent); });
    expect(holders).toHaveLength(4);
    expect(new Set(holders).size).toBe(4);
    expect(holders.filter((h) => h === stand.group)).toHaveLength(1);
    expect(holders.every((h) => h instanceof THREE.Group)).toBe(true);
  });
});
