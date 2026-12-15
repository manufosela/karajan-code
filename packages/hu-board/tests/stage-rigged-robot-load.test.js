// KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082): the board loads the pilot robot with loadRiggedRobot behind
// ?rig=1 and keeps the cast's robot when it rejects (main.js). A template the stage could not pose is refused
// there, naming everything it lacks, and never later, when the factory builds its first robot.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadRiggedRobot } from '../public/stage/board-only/rigged-robot.js';

// The bones the stage poses: the body's, then each arm's pivot, swing and hand.
const POSED = ['hover', 'head', 'eyes', 'armL', 'armLSwing', 'armLHand', 'armR', 'armRSwing', 'armRHand'];
// A valid glTF the loader parses: its one node is named like the hover bone, but is no bone.
const boneless = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'hover' }] });

afterEach(() => vi.unstubAllGlobals());

describe('loading the rigged robot the board serves', () => {
  it('refuses a template without the bones the stage poses, naming every one it lacks', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(boneless)));
    const refusal = await loadRiggedRobot().then(() => null, (error) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal.message.match(/\w+/g)).toEqual(expect.arrayContaining(POSED));
  });
});
