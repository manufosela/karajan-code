// KJC-TSK-1934 (the maintainer, 2026-12-14, ADR 0081 phase 0): `npm run bench:stage` opens the stage
// with ?bench=N in the system's Chrome, headless, waits for window.__stageBench and judges it against
// the budget. No new dependency: Chrome DevTools Protocol over Node's own WebSocket. Pure parts here.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { benchUrl, chromeBinary, evaluator, parseArgs, report } from '../scripts/bench-stage.mjs';

describe('what the runner is asked', () => {
  it('takes the stage address and, optionally, how many frames to measure (120 by default)', () => {
    expect(parseArgs(['http://localhost:4000/stage.html?project=p'])).toEqual({ url: 'http://localhost:4000/stage.html?project=p', frames: 120 });
    expect(parseArgs(['http://localhost:4000/stage.html', '30'])).toEqual({ url: 'http://localhost:4000/stage.html', frames: 30 });
  });

  it('refuses to run without an address, or with a frame count that is not a positive whole number', () => {
    expect(() => parseArgs([])).toThrow(/usage/i);
    expect(() => parseArgs(['not a url'])).toThrow();
    for (const frames of ['0', '-3', 'abc', '2.5']) expect(() => parseArgs(['http://localhost:4000/stage.html', frames])).toThrow();
  });
});

describe('the address it opens', () => {
  it('asks the stage for the frames, keeping the rest of the address', () => {
    const url = new URL(benchUrl('http://localhost:4000/stage.html?project=p&view=factory', 60));
    expect(url.searchParams.get('bench')).toBe('60');
    expect(url.searchParams.get('project')).toBe('p');
    expect(url.searchParams.get('view')).toBe('factory');
  });

  it('replaces a bench already in the address instead of adding a second one', () => {
    const url = new URL(benchUrl('http://localhost:4000/stage.html?bench=5', 60));
    expect(url.searchParams.getAll('bench')).toEqual(['60']);
  });
});

describe('which Chrome it runs', () => {
  it('uses CHROME_PATH when it is set', () => {
    expect(chromeBinary({ CHROME_PATH: '/opt/chrome/chrome' }, () => false)).toBe('/opt/chrome/chrome');
  });

  it('otherwise the first Chrome or Chromium installed in the usual places', () => {
    const installed = new Set(['/usr/bin/chromium']);
    expect(chromeBinary({}, (path) => installed.has(path))).toBe('/usr/bin/chromium');
  });

  it('says so, loudly, when there is none', () => {
    expect(() => chromeBinary({}, () => false)).toThrow(/CHROME_PATH/);
  });
});

describe('the verdict', () => {
  const summary = (over) => ({
    frames: 60,
    calls: { median: 1111, p95: 1111, max: 1111 },
    triangles: { median: 365_430, p95: 365_430, max: 365_430 },
    cpuMs: { median: 7.5, p95: 12.2, max: 1784.1 },
    over,
  });

  it('prints each measure with its budget and exits 1 when a limit is exceeded', () => {
    const { lines, code } = report(summary(['calls', 'triangles', 'cpuMs']));
    expect(code).toBe(1);
    const text = lines.join('\n');
    for (const fragment of ['1111', '150', '365430', '150000', '7.5', '12.2', '4']) expect(text).toContain(fragment);
    expect(text).toMatch(/over/i);
  });

  it('exits 0 when every limit holds', () => {
    expect(report(summary([])).code).toBe(0);
  });

  it('exits 2 and says why when the stage answers that it cannot measure (reduced motion)', () => {
    const { lines, code } = report({ error: 'reduced motion: the stage draws no frame loop to measure' });
    expect(code).toBe(2);
    expect(lines.join('\n')).toContain('reduced motion');
  });
});

// codex on HU-5695: an evaluation over the DevTools socket never waits past the measurement's deadline.
describe('asking the page over the DevTools socket', () => {
  class FakeSocket extends EventTarget {
    sent = [];
    send(text) { this.sent.push(JSON.parse(text)); }
    answer(id, value) { this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({ id, result: { result: { value } } }) })); }
  }

  it('resolves with the page\'s answer to that request', async () => {
    const socket = new FakeSocket();
    const evaluate = evaluator(socket);
    const asked = evaluate('1 + 1', 1000);
    socket.answer(socket.sent[0].id, 2);
    expect((await asked).result.result.value).toBe(2);
  });

  it('fails the pending requests when the socket closes or errors', async () => {
    for (const type of ['close', 'error']) {
      const socket = new FakeSocket();
      const asked = evaluator(socket)('globalThis.__stageBench', 60_000);
      socket.dispatchEvent(new Event(type));
      await expect(asked).rejects.toThrow();
    }
  });

  it('fails a request the page does not answer in time', async () => {
    const asked = evaluator(new FakeSocket())('globalThis.__stageBench', 20);
    await expect(asked).rejects.toThrow(/time/i);
  });

  it('fails at once, without asking, a request made after the socket closed', async () => {
    const socket = new FakeSocket();
    const evaluate = evaluator(socket);
    socket.dispatchEvent(new Event('close'));
    const asked = evaluate('globalThis.__stageBench', 60_000);
    expect(socket.sent).toHaveLength(0);
    await expect(asked).rejects.toThrow(/connection/i);
  });
});

describe('the package', () => {
  it('runs it as npm run bench:stage, and adds no dependency to do it', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(pkg.scripts['bench:stage']).toBe('node scripts/bench-stage.mjs');
    expect(Object.keys(pkg.devDependencies).toSorted()).toEqual(['supertest', 'vitest']);
  });
});
