import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = new URL('../scripts/bench-stage.mjs', import.meta.url);
const wsModule = import.meta.resolve('ws');

// A small Chrome stand-in: the evaluation runs against a page, not canned expression matches.
const fakeChrome = `#!/usr/bin/env node
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { WebSocketServer } from ${JSON.stringify(wsModule)};

writeFileSync(process.env.MARKER_ARGS_FILE, JSON.stringify(process.argv.slice(2)));
const available = process.env.MARKER_WEBGL === 'yes';
const measure = (value) => ({ median: value, p95: value, max: value });
const summary = process.env.MARKER_OVER === 'yes'
  ? { frames: 1, calls: measure(151), triangles: measure(1), cpuMs: measure(1), over: ['calls'] }
  : { frames: 1, calls: measure(12), triangles: measure(34), cpuMs: measure(1), over: [] };
const page = {
  document: { createElement: () => ({ getContext: (name) => name === 'webgl2' && available ? {} : null }) },
  __stageBench: available ? summary : null,
};
page.window = page;
const server = createServer((request, response) => {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify([{ type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:' + server.address().port + '/page' }]));
});
const sockets = new WebSocketServer({ server });
sockets.on('connection', (socket) => socket.on('message', (data) => {
  const command = JSON.parse(data);
  let result = {};
  if (command.method === 'Runtime.evaluate') {
    try {
      const value = runInNewContext(command.params.expression, page);
      result = { result: { type: typeof value, value } };
    } catch (error) {
      result = { result: { type: 'object', subtype: 'error', description: error.message }, exceptionDetails: { text: error.message } };
    }
  }
  socket.send(JSON.stringify({ id: command.id, result }));
}));
server.listen(0, '127.0.0.1', () => {
  process.stderr.write('DevTools listening on ws://127.0.0.1:' + server.address().port + '/browser\\n');
});
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 200).unref();
`;

function runBench({ webgl = 'yes', over = 'no' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'stage-bench-test-'));
  const chrome = join(dir, 'chrome.mjs');
  const argsFile = join(dir, 'args.json');
  try {
    writeFileSync(chrome, fakeChrome);
    chmodSync(chrome, 0o755);
    const started = Date.now();
    const run = spawnSync(process.execPath, [script.pathname, 'http://127.0.0.1:9/stage.html', '1'], {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, CHROME_PATH: chrome, MARKER_ARGS_FILE: argsFile, MARKER_WEBGL: webgl, MARKER_OVER: over },
    });
    return { ...run, elapsed: Date.now() - started, args: JSON.parse(readFileSync(argsFile, 'utf8')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('stage benchmark with a headless Chrome', () => {
  it('enables software WebGL in Chrome', () => {
    const run = runBench();
    expect(run.args).toContain('--enable-unsafe-swiftshader');
  });

  it('fails promptly and names WebGL2 when the page cannot create a context', () => {
    const run = runBench({ webgl: 'no' });
    expect(run.signal).toBeNull();
    expect(run.status).toBe(2);
    expect(run.elapsed).toBeLessThan(5000);
    expect(run.stderr).toMatch(/webgl2/i);
  }, 7000);

  it('prints the published measure and succeeds within the limits', () => {
    const run = runBench();
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/calls\s+median 12/);
    expect(run.stdout).toContain('all limits hold');
  });

  it('keeps reporting an over-budget measure with exit code 1', () => {
    const run = runBench({ over: 'yes' });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/calls\s+median 151/);
    expect(run.stdout).toContain('over budget: calls');
  });
});
