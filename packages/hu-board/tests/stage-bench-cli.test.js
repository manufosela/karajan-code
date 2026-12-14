// KJC-TSK-1934 (the maintainer, 2026-12-14, ADR 0081 phase 0): run directly, the bench runner reports
// a failure on stderr and exits 2, apart from the exit 1 of "over budget".
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const script = new URL('../scripts/bench-stage.mjs', import.meta.url);

describe('the runner run from the command line', () => {
  it('exits 2 and prints the usage when it is given no stage address', () => {
    const run = spawnSync(process.execPath, [script.pathname], { encoding: 'utf8' });
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/usage: npm run bench:stage/);
  });

  // codex on HU-5695: a Chrome that fails to start emits no exit event; the runner must not wait for one.
  it('exits 2, without hanging, when CHROME_PATH points to no executable', () => {
    const run = spawnSync(process.execPath, [script.pathname, 'http://127.0.0.1:9/stage.html', '1'], {
      encoding: 'utf8', timeout: 10_000, env: { ...process.env, CHROME_PATH: '/nonexistent/chrome' },
    });
    expect(run.signal).toBeNull();
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/nonexistent|ENOENT/);
  });

  it('exits 2 when the frame count is not a positive whole number', () => {
    const run = spawnSync(process.execPath, [script.pathname, 'http://localhost:4000/stage.html', '0'], { encoding: 'utf8' });
    expect(run.status).toBe(2);
  });
});
