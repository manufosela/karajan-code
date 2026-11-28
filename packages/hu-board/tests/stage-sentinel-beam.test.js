// KJC-TSK-1843 (the maintainer, 2026-11-28: "el sentinel para vigilar podría lanzar unos rayos
// láser/microondas de radar, de vigía cuando observa"): while the Sentinel checks a host's tool call
// it shines a watch beam from its post to that host; on a denial the beam turns red and stays while
// it answers. Pure: live.js and sentinel-beam-mesh.js draw it.
import { describe, expect, it } from 'vitest';

import { SENTINEL_POST, WORKSHOP } from '../public/stage/layout.js';
import { BEAM_MS, beamAt } from '../public/stage/sentinel-beam.js';
import { withWatch } from '../public/stage/sentinel-watch.js';
import { spotOf } from '../public/stage/workers.js';

const xOf = (lane) => ({ main: -12, a: -4 })[lane];
const zOf = () => WORKSHOP.z;
const beat = (lane) => ({ type: 'agent-activity', role: 'host', phase: 'start', lane });
const deny = (lane) => ({ type: 'sentinel-deny', lane, tool: 'Bash' });

describe('the Sentinel\'s watch beam', () => {
  it('shines nothing while it checks nothing', () => {
    expect(beamAt({}, 1000, xOf, zOf)).toBeNull();
  });

  it('shines from its post to the host whose call it checks, then fades', () => {
    const watch = withWatch({}, beat('a'), 1000);
    const beam = beamAt(watch, 1000 + BEAM_MS / 2, xOf, zOf);
    expect(beam).toMatchObject({ tone: 'watch' });
    expect(beam.from.x).toBeCloseTo(SENTINEL_POST.x);
    expect(beam.from.y).toBeGreaterThanOrEqual(SENTINEL_POST.height);
    const host = spotOf('host', xOf('a'), 0, zOf('a'));
    expect(beam.to.x).toBeCloseTo(host.x);
    expect(beam.to.z).toBeCloseTo(host.z);
    expect(beam.strength).toBeGreaterThan(0);
    expect(beamAt(watch, 1000 + BEAM_MS + 1, xOf, zOf)).toBeNull();
  });

  // #5091 (codex): two hosts in one lane sit at different seats; the beam finds the one it checks.
  it('aims at the seat of the very session it checks, the second host of a lane too', () => {
    const seatOf = (sid) => ({ h1: 0, h2: 1 })[sid];
    const watch = withWatch({}, { ...beat('a'), id: 'h2' }, 1000);
    const beam = beamAt(watch, 1000 + BEAM_MS / 2, xOf, zOf, seatOf);
    expect(beam.to.x).toBeCloseTo(spotOf('host', xOf('a'), 1, zOf('a')).x);
    const denied = withWatch(watch, { ...deny('a'), sid: 'h2' }, 5000);
    expect(beamAt(denied, 6000, xOf, zOf, seatOf).to.x).toBeCloseTo(spotOf('host', xOf('a'), 1, zOf('a')).x);
  });

  it('turns red on a denial and stays on that host while it answers', () => {
    const watch = withWatch(withWatch({}, beat('main'), 0), deny('a'), 5000);
    const beam = beamAt(watch, 5000 + 2000, xOf, zOf);
    expect(beam).toMatchObject({ tone: 'deny' });
    expect(beam.to.x).toBeCloseTo(spotOf('host', xOf('a'), 0, zOf('a')).x);
  });
});
