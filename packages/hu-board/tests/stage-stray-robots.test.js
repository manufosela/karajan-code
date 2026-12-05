// KJC-BUG-0699 (the maintainer, 2026-12-05, a screenshot): "se movió un bloque y se quedó un agente en tierra de
// nadie". The floor keeps each robot by its worker's visitKey and only took it away on a frame where that worker
// had no pose. A worker that changes key (a host with no id given its id, KJC-TSK-1610) or leaves the list without
// that frame left its robot frozen where it stood. Now every frame takes away the robots with no worker left.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { strayKeys, visitKey, withActivity } from '../public/stage/workers.js';

const floor = readFileSync(new URL('../public/stage/agents-floor.js', import.meta.url), 'utf8');

const start = (extra) => ({ type: 'agent-activity', agent: 'claude', role: 'host', phase: 'start', lane: 'a', at: 't', ...extra });

describe('the robots with no worker left', () => {
  it('are the keys no worker has any more; the others stay', () => {
    const workers = withActivity([], start({ id: 's1' }), 0);
    const key = visitKey(workers[0]);
    expect(strayKeys([key, 'claude:host:gone:0'], workers)).toEqual(['claude:host:gone:0']);
    expect(strayKeys([], workers)).toEqual([]);
    expect(strayKeys([key], [])).toEqual([key]);
  });

  it('include the robot of a host that was given its id: it is drawn again under its new key', () => {
    const before = withActivity([], start({ tool: 'Bash' }), 0);
    const oldKey = visitKey(before[0]);
    const after = withActivity(before, start({ id: 's1', tool: 'Bash' }), 10);
    expect(after).toHaveLength(1);
    expect(visitKey(after[0])).not.toBe(oldKey);
    expect(strayKeys([oldKey], after)).toEqual([oldKey]);
  });

  it('are taken out of the scene on every frame', () => {
    expect(floor).toMatch(/strayKeys\(\[\.\.\.robots\.keys\(\)\], workers\)/);
  });
});
