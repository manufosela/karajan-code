// HU-5204: the board answers only requests addressed to it (DNS rebinding, cross-site POSTs).
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import express from 'express';
import { request } from 'node:http';
import { hostname } from 'node:os';
import { WebSocket } from 'ws';
import { hostGuard, isHostAllowed } from '../src/host-guard.js';
import { attachTerminalWs } from '../src/terminal-wire.js';

let server;
let port;
beforeAll(async () => {
  const app = express();
  app.use(hostGuard());
  app.all(['/x', '/api/x', '/'], (_req, res) => res.send('ok'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  port = server.address().port;
  attachTerminalWs(server, { attach: () => () => {} });
});
afterAll(() => server.close());
afterEach(() => { delete process.env.HU_BOARD_ALLOWED_HOSTS; });

const call = (headers = {}, method = 'GET', path = '/x') => new Promise((resolve, reject) => {
  request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
    let body = '';
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  }).on('error', reject).end();
});

const upgrade = (headers) => new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/ws?termId=t`, ['kj-terminal', 'tok'], { headers });
  ws.on('open', () => { ws.close(); resolve('open'); });
  ws.on('error', () => resolve('destroyed'));
});

describe('Host rule', () => {
  it('allows the names the board is reached by', async () => {
    for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, '[::1]:4000', 'kj.localhost', hostname(), `${hostname()}.local`]) {
      expect((await call({ host })).status, host).toBe(200);
    }
  });

  it.each(['GET', 'POST'])('refuses a foreign host on %s with 421', async (method) => {
    const res = await call({ host: 'evil.example' }, method);
    expect(res.status).toBe(421);
    expect(res.body).toContain('HU_BOARD_ALLOWED_HOSTS');
  });

  it('refuses a missing or malformed Host', () => {
    for (const host of [undefined, '', 'evil.example@localhost', 'localhost/evil', 'a b']) {
      expect(isHostAllowed(host), String(host)).toBe(false);
    }
  });

  it('allows the arrival address and a bind host that is not a wildcard', () => {
    expect(isHostAllowed('192.168.1.5:4000', { localAddress: '::ffff:192.168.1.5' })).toBe(true);
    expect(isHostAllowed('board.lan', { bindHost: 'board.lan' })).toBe(true);
    expect(isHostAllowed('0.0.0.0:4000', { bindHost: '0.0.0.0' })).toBe(false);
  });

  it('allows a .ts.net name only to a tailnet peer', () => {
    const tailnet = { remoteAddress: '100.101.2.3', localAddress: '100.116.55.77' };
    expect(isHostAllowed('box.tail1.ts.net', tailnet)).toBe(true);
    expect(isHostAllowed('box.tail1.ts.net', { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' })).toBe(false);
  });

  it('allows the hosts listed in HU_BOARD_ALLOWED_HOSTS', async () => {
    process.env.HU_BOARD_ALLOWED_HOSTS = ' board.example , Other.example:4000';
    expect((await call({ host: 'board.example' })).status).toBe(200);
    expect((await call({ host: 'other.example' })).status).toBe(200);
    expect((await call({ host: 'evil.example' })).status).toBe(421);
  });
});

describe('Origin rule on state-changing methods', () => {
  const host = 'localhost:4000';
  it('passes without Origin and with the same one', async () => {
    expect((await call({ host }, 'POST')).status).toBe(200);
    expect((await call({ host, origin: `http://${host}` }, 'POST')).status).toBe(200);
    expect((await call({ host: 'localhost:80', origin: 'http://localhost' }, 'POST')).status).toBe(200);
  });

  it.each(['http://evil.example', 'http://localhost:5000', 'null'])('refuses Origin %s with 403', async (origin) => {
    expect((await call({ host, origin }, 'POST')).status).toBe(403);
    expect((await call({ host, origin }, 'DELETE')).status).toBe(403);
  });

  it('refuses a cross-site POST and leaves a cross-site GET alone', async () => {
    expect((await call({ host, 'sec-fetch-site': 'cross-site' }, 'POST')).status).toBe(403);
    expect((await call({ host, 'sec-fetch-site': 'cross-site' })).status).toBe(200);
  });
});

describe('Origin rule on /api, whatever the method', () => {
  const host = 'localhost:4000';
  const api = (headers, method = 'GET') => call({ host, ...headers }, method, '/api/x');

  it.each(['cross-site', 'same-site'])('refuses a GET with Sec-Fetch-Site %s', async (site) => {
    expect((await api({ 'sec-fetch-site': site })).status).toBe(403);
  });

  it.each(['same-origin', 'none'])('passes a GET with Sec-Fetch-Site %s', async (site) => {
    expect((await api({ 'sec-fetch-site': site })).status).toBe(200);
  });

  it('refuses a GET with a foreign Origin and passes the board own one', async () => {
    expect((await api({ origin: 'http://evil.example' })).status).toBe(403);
    expect((await api({ origin: `http://${host}` })).status).toBe(200);
  });

  it('passes a GET with neither header', async () => {
    expect((await api({})).status).toBe(200);
  });

  it.each(['/API/x', '/Api/x'])('treats %s as /api, as Express routes it', async (path) => {
    const headers = { host, 'sec-fetch-site': 'cross-site' };
    expect((await call(headers, 'GET', path)).status).toBe(403);
  });

  it('leaves a cross-site GET of a page alone', async () => {
    expect((await call({ host, 'sec-fetch-site': 'cross-site' }, 'GET', '/')).status).toBe(200);
  });
});

describe('terminal WebSocket upgrade', () => {
  it('opens with an allowed Host and its own Origin', async () => {
    expect(await upgrade({ origin: `http://127.0.0.1:${port}` })).toBe('open');
  });

  it.each([
    ['a foreign Host', { host: 'evil.example', origin: 'http://evil.example' }],
    ['a foreign Origin', { origin: 'http://evil.example' }],
    ['a null Origin', { origin: 'null' }],
    ['no Origin', {}],
  ])('destroys the socket with %s', async (_label, headers) => {
    expect(await upgrade(headers)).toBe('destroyed');
  });
});
