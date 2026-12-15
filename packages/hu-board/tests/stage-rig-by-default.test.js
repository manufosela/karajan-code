// KJC-TSK-1943 (ADR 0081 phase 2): after the pilot (KJC-TSK-1938) the board builds the family robots from
// the Blender glb by default, one skinned mesh each; ?rig=0 goes back to the primitive robot of cast/robot.js.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { rigWanted } from '../public/stage/robot-maker.js';

describe('the Blender robot on the board', () => {
  it('is the default, with no rig parameter', () => {
    expect(rigWanted('')).toBe(true);
    expect(rigWanted('?project=x&view=factory')).toBe(true);
  });

  it('is still asked for with ?rig=1', () => {
    expect(rigWanted('?rig=1')).toBe(true);
  });

  it('gives way to the primitive robot with ?rig=0', () => {
    expect(rigWanted('?rig=0')).toBe(false);
    expect(rigWanted('?project=x&rig=0')).toBe(false);
  });

  it('is what the board asks before loading the rig', () => {
    const main = readFileSync(new URL('../public/stage/main.js', import.meta.url), 'utf8');
    expect(main).toMatch(/rigWanted\(location\.search\)/);
  });
});
