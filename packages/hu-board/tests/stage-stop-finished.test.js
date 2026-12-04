// KJC-TSK-1866: the other ways a stop line says the work is finished, beyond the card's contract
// (stage-idle-off.test.js), and the waits that only look like them.
import { describe, expect, it } from 'vitest';

import { waitOf } from '../src/stop-reason.js';

describe('a finished stop, in its other words', () => {
  it('is done with "hecha", "completado", plurals and "hemos"', () => {
    expect(waitOf('Me paro por tarea hecha.')).toBe('done');
    expect(waitOf('Me paro por tareas completadas.')).toBe('done');
    expect(waitOf('Me paro porque hemos acabado.')).toBe('done');
  });

  it('is not done when the finishing is what it waits for', () => {
    expect(waitOf('Me paro por esperar a que acabe la tarea.')).toBe('process');
    expect(waitOf('Me paro por esperar a que completes la tarea.')).toBe('person');
  });
});
