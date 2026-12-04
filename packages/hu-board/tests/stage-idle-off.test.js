// KJC-TSK-1866 (the maintainer, 2026-12-04): "when an agent stops because it has nothing to do, instead of an
// hourglass turning and a coffee, leave the block off (the session is open) but with no agent". A session that
// rests or is done leaves no robot in its block, which is drawn off; a stop that says the work is finished is
// done, not a wait for a process.
import { describe, expect, it } from 'vitest';

import { waitOf } from '../src/stop-reason.js';
import { onFloor } from '../public/stage/idle-waits.js';

describe('a stop that says the work is finished', () => {
  it('is done, however it says it', () => {
    expect(waitOf('Me paro por tarea terminada.')).toBe('done');
    expect(waitOf('Me paro por tarea terminada; el commit lo hace el pipeline tras la revisión.')).toBe('done');
    expect(waitOf('Me paro por haber terminado lo que pide la card.')).toBe('done');
    expect(waitOf('Me paro porque he terminado la tarea.')).toBe('done');
    expect(waitOf('Me paro por trabajo acabado.')).toBe('done');
    expect(waitOf('Me paro por haber completado el encargo.')).toBe('done');
  });

  it('is still a wait when what it waits for has to finish', () => {
    expect(waitOf('Me paro por esperar a que termine el envío del punto 2.')).toBe('process');
    expect(waitOf('Me paro por esperar a que terminen los tests.')).toBe('process');
    expect(waitOf('Me paro por esperar a que termines la revisión.')).toBe('person');
  });

  it('never hides a wait for the person, nor a work not finished (PR #5334)', () => {
    expect(waitOf('Me paro porque no he terminado y necesito tu aprobación para continuar.')).toBe('person');
    expect(waitOf('Me paro por esperar a que confirmes la tarea terminada.')).toBe('person');
    expect(waitOf('Me paro porque no he terminado el despliegue.')).toBe('process');
  });
});

describe('onFloor', () => {
  const host = (waiting) => ({ role: 'host', agent: 'claude', id: `s-${waiting}`, ...(waiting ? { waiting } : {}) });

  it('leaves out the sessions that rest or are done; the others stay, in order', () => {
    const workers = [host(null), host('rest'), host('person'), host('done'), host('process'), { role: 'coder', agent: 'claude' }];
    expect(onFloor(workers).map((w) => w.waiting ?? w.role)).toEqual(['host', 'person', 'process', 'coder']);
  });

  it('keeps an agent that is not a session, whatever it says', () => {
    const sub = { role: 'subagent', agent: 'claude', waiting: 'rest' };
    expect(onFloor([sub])).toEqual([sub]);
  });
});
