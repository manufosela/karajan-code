// KJC-TSK-1843 (#5091): the watch keeps the very session it checks, so the beam finds its seat.
import { describe, it, expect } from 'vitest';
import { withWatch } from '../public/stage/sentinel-watch.js';

const beat = { type: 'agent-activity', role: 'host', phase: 'start', lane: 'a', id: 'h2' };
const deny = { type: 'sentinel-deny', lane: 'a', sid: 'h1' };

describe('the watch keeps who it checks', () => {
  it('a host\'s start beat keeps that host\'s id', () => {
    expect(withWatch({}, beat, 1000)).toMatchObject({ lane: 'a', sid: 'h2', checked: 1000 });
  });

  it('a denial keeps the stopped session on the watch and on its stop', () => {
    expect(withWatch(withWatch({}, beat, 1000), deny, 2000)).toMatchObject({ sid: 'h1', stop: { lane: 'a', sid: 'h1', at: 2000 } });
  });
});
