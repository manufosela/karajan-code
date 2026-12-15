// KJC-TSK-1944 (ADR 0081 phase 2): scripts/build-robot.sh builds both rigged glbs, the pilot robot and the
// agent figure, each from its own parts file and with the same pinned bpy build script.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const script = readFileSync(new URL('../scripts/build-robot.sh', import.meta.url), 'utf8');
const code = script.split('\n').filter((line) => !line.startsWith('#')).join('\n');

describe('build-robot.sh', () => {
  it('builds the robot and the figure with build_robot.py, each from its own parts file', () => {
    expect(code).toMatch(/build_robot\.py "\$WORK\/parts\.json" public\/stage\/board-only\/robot\.glb/);
    expect(code).toMatch(/robot-parts\.mjs "\$WORK\/figure\.json" figure/);
    expect(code).toMatch(/build_robot\.py "\$WORK\/figure\.json" public\/stage\/board-only\/agent-figure\.glb/);
  });

  it('pins bpy for both builds and names both glbs in its header', () => {
    expect(code.match(/bpy==5\.0\.1/g)).toHaveLength(2);
    const header = script.split('\n').filter((line) => line.startsWith('#')).join('\n');
    expect(header).toContain('robot.glb');
    expect(header).toContain('agent-figure.glb');
  });
});
