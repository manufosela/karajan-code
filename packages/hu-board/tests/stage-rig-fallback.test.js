// KJC-TSK-1943 (HU-5725): if the glb fails to load or lacks a bone or material, the primitive robot stays
// and the console warns. The swap is only made after the rig loads, inside the try that warns on failure.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const main = readFileSync(new URL('../public/stage/main.js', import.meta.url), 'utf8');

describe('the Blender robot falls back to the primitive one', () => {
  it('swaps the maker only after the rig has loaded', () => {
    expect(main).toMatch(/const template = await loadRiggedRobot\(\);\s*useRobotMaker\(/);
  });

  it('warns in the console and keeps the cast robot when the rig fails', () => {
    expect(main).toMatch(/catch \(error\) \{\s*console\.warn\('kj stage: the rigged robot did not load, the cast robot stays', error\);/);
  });
});
