// KJC-TSK-1934 (the maintainer, 2026-12-14, ADR 0081 phase 0): before the stage is rebuilt, a
// reproducible measure of what each frame costs (draw calls, triangles, CPU ms) against a budget,
// so every later phase proves with numbers that it helps. Pure here; main.js feeds it each render.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { BUDGET, benchFrames, createProbe, summarise } from '../public/stage/bench.js';

const sample = (calls, triangles, cpuMs) => ({ calls, triangles, cpuMs });

describe('the budget', () => {
  it('is the one ADR 0081 sets: 150 draw calls, 150k triangles and 4 ms of CPU a frame', () => {
    expect(BUDGET).toEqual({ calls: 150, triangles: 150_000, cpuMs: 4 });
  });
});

describe('how many frames the address asks to measure', () => {
  it('reads a positive whole number from ?bench', () => {
    expect(benchFrames('?bench=120')).toBe(120);
    expect(benchFrames('?project=p&view=factory&bench=30')).toBe(30);
  });

  it('is 0, nothing measured, without ?bench or with a value that is not a positive whole number', () => {
    for (const search of ['', '?view=factory', '?bench=', '?bench=0', '?bench=-5', '?bench=abc', '?bench=2.5']) {
      expect(benchFrames(search)).toBe(0);
    }
  });

  it('never asks for more than 2000 frames, so a typo does not hold the page for ever', () => {
    expect(benchFrames('?bench=999999')).toBe(2000);
  });
});

describe('the summary of the measured frames', () => {
  it('gives the median, the 95th percentile (nearest rank) and the max of each measure', () => {
    const samples = Array.from({ length: 20 }, (_, i) => sample(100 + i, 1000 * (i + 1), (i + 1) / 10));
    const summary = summarise(samples);
    expect(summary.frames).toBe(20);
    expect(summary.calls).toEqual({ median: 109, p95: 118, max: 119 });
    expect(summary.triangles).toEqual({ median: 10_000, p95: 19_000, max: 20_000 });
    expect(summary.cpuMs.median).toBeCloseTo(1.0);
    expect(summary.cpuMs.p95).toBeCloseTo(1.9);
    expect(summary.cpuMs.max).toBeCloseTo(2.0);
  });

  it('does not depend on the order the frames came in', () => {
    const samples = [sample(3, 30, 3), sample(1, 10, 1), sample(2, 20, 2)];
    expect(summarise(samples)).toEqual(summarise(samples.toReversed()));
  });

  it('names, by their 95th percentile, the limits the frames go over', () => {
    const today = Array.from({ length: 10 }, () => sample(940, 304_000, 8.5));
    expect(summarise(today).over).toEqual(['calls', 'triangles', 'cpuMs']);
    const lean = Array.from({ length: 10 }, () => sample(150, 150_000, 4));
    expect(summarise(lean).over).toEqual([]);
  });

  it('lets one slow frame in twenty pass, as a 95th percentile does, but not two', () => {
    const one = [...Array.from({ length: 19 }, () => sample(10, 10, 1)), sample(10, 10, 50)];
    expect(summarise(one).over).toEqual([]);
    const two = [...Array.from({ length: 18 }, () => sample(10, 10, 1)), sample(10, 10, 50), sample(10, 10, 50)];
    expect(summarise(two).over).toEqual(['cpuMs']);
  });

  it('refuses to summarise no frames at all, instead of inventing numbers', () => {
    expect(() => summarise([])).toThrow();
  });
});

describe('the probe', () => {
  it('publishes the summary once, on the frame that completes the count, and then ignores the rest', () => {
    const published = [];
    const probe = createProbe(3, (summary) => published.push(summary));
    probe.record(sample(1, 10, 1));
    probe.record(sample(2, 20, 2));
    expect(published).toEqual([]);
    probe.record(sample(3, 30, 3));
    probe.record(sample(99, 990, 99));
    expect(published).toHaveLength(1);
    expect(published[0]).toEqual(summarise([sample(1, 10, 1), sample(2, 20, 2), sample(3, 30, 3)]));
  });
});

// codex on PR #5697: with reduced motion the stage runs no frame loop, so a probe would wait for ever.
describe('a probe that cannot measure', () => {
  it('says why, once, instead of never answering', () => {
    const published = [];
    const probe = createProbe(3, (result) => published.push(result));
    probe.cannot('reduced motion');
    probe.cannot('again');
    probe.record(sample(1, 10, 1));
    probe.record(sample(2, 20, 2));
    probe.record(sample(3, 30, 3));
    expect(published).toEqual([{ error: 'reduced motion' }]);
  });
});

describe('the stage', () => {
  const main = readFileSync(new URL('../public/stage/main.js', import.meta.url), 'utf8');

  it('measures only when the address asks for it, from the frames it really draws', () => {
    expect(main).toMatch(/from '\.\/bench\.js'/);
    expect(main).toMatch(/benchFrames\(location\.search\)/);
    expect(main).toMatch(/renderer\.info\.render\.calls/);
    expect(main).toMatch(/renderer\.info\.render\.triangles/);
  });

  // codex on HU-5695: the budget is the CPU of a frame, so the probe times the whole frame (the scene's
  // update and its render), in the loop that draws them, not renderer.render() alone.
  it('times the whole frame, update and render, in the loop that draws it', () => {
    const start = main.indexOf('const frame = (ms) =>');
    const loop = main.slice(start, main.indexOf('\n  };', start));
    expect(start).toBeGreaterThan(-1);
    expect(loop).toMatch(/play\(ms\)/);
    expect(loop).toMatch(/scene\.render\(\)/);
    expect(loop).toMatch(/probe/);
    expect(loop.indexOf('performance.now()')).toBeLessThan(loop.indexOf('play(ms)'));
  });

  it('with reduced motion, where no loop draws frames, answers that it cannot measure', () => {
    expect(main).toMatch(/still[^\n]*probe[^\n]*\.cannot\(|probe[^\n]*still[^\n]*\.cannot\(/);
  });

  it('leaves the result where a script or a person can read it', () => {
    expect(main).toMatch(/__stageBench/);
  });
});
