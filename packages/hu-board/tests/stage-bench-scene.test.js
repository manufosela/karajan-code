// KJC-TSK-1967 (ADR 0081 phase 0, reproducible benchmark): `npm run bench:stage -- --scene <file> <url>`
// measures a fixed factory instead of the live one, so each change shows what it saves. The bench
// opens Chrome on a blank page, turns DevTools request interception on, and only then opens the
// stage: /api/stage/state answers with the scene, /api/events never reaches the page, the rest of
// /api goes on as it is.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { acrossLanes } from '../public/stage/rest.js';
import { onFloor } from '../public/stage/idle-waits.js';
import { openStage, parseArgs, readScene } from '../scripts/bench-stage.mjs';

const STAGE = 'http://localhost:4000/stage.html?project=p&view=factory';
const SCENE_FILE = new URL('../scripts/bench-scene.json', import.meta.url);

/** A DevTools socket that answers every command at once and can raise the page's events. */
class FakeSocket extends EventTarget {
  sent = [];
  send(text) {
    const message = JSON.parse(text);
    this.sent.push(message);
    queueMicrotask(() => this.raise({ id: message.id, result: {} }));
  }
  raise(message) { this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(message) })); }
  paused(requestId, url) { this.raise({ method: 'Fetch.requestPaused', params: { requestId, request: { url, method: 'GET' } } }); }
}

/** The reply the bench sent to the last paused request, once its handler has run. */
const lastReply = async (socket) => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  return socket.sent.at(-1);
};

describe('what the runner is asked', () => {
  it('takes --scene <file> before the address, and keeps the frames', () => {
    expect(parseArgs(['--scene', 'scripts/bench-scene.json', STAGE, '30'])).toEqual({ url: STAGE, frames: 30, scene: 'scripts/bench-scene.json' });
  });

  it('refuses --scene without a file', () => {
    expect(() => parseArgs([STAGE, '--scene'])).toThrow(/scene/);
    expect(() => parseArgs(['--scene'])).toThrow();
  });

  it('without --scene, asks nothing new (the live factory, as before)', () => {
    expect(parseArgs([STAGE])).toEqual({ url: STAGE, frames: 120 });
  });
});

describe('the scene file', () => {
  it('is read as the factory state the board would answer', () => {
    const text = '{"lanes":[{"lane":"main"}]}';
    expect(JSON.parse(readScene(text))).toEqual({ lanes: [{ lane: 'main' }] });
  });

  it('fails, saying why, when it is not JSON or has no lanes', () => {
    expect(() => readScene('not json')).toThrow(/scene/i);
    expect(() => readScene('{"cards":[]}')).toThrow(/lanes/);
    expect(() => readScene('{"lanes":{}}')).toThrow(/lanes/);
  });
});

describe('opening the stage over a fixed scene', () => {
  const scene = '{"lanes":[{"lane":"main"}]}';

  it('turns interception on before it opens the stage with ?bench=N', async () => {
    const socket = new FakeSocket();
    await openStage(socket, { url: STAGE, frames: 30, scene });
    expect(socket.sent.map((m) => m.method)).toEqual(['Fetch.enable', 'Page.navigate']);
    const opened = new URL(socket.sent[1].params.url);
    expect(opened.searchParams.get('bench')).toBe('30');
    expect(opened.searchParams.get('project')).toBe('p');
  });

  it('answers the state with the scene, as JSON', async () => {
    const socket = new FakeSocket();
    await openStage(socket, { url: STAGE, frames: 30, scene });
    socket.paused('r1', 'http://localhost:4000/api/stage/state?project=p');
    const reply = await lastReply(socket);
    expect(reply.method).toBe('Fetch.fulfillRequest');
    expect(reply.params.requestId).toBe('r1');
    expect(reply.params.responseCode).toBe(200);
    expect(reply.params.responseHeaders).toContainEqual({ name: 'Content-Type', value: 'application/json' });
    expect(Buffer.from(reply.params.body, 'base64').toString('utf8')).toBe(scene);
  });

  it('keeps the live events away, so nothing moves the scene', async () => {
    const socket = new FakeSocket();
    await openStage(socket, { url: STAGE, frames: 30, scene });
    socket.paused('r2', 'http://localhost:4000/api/events?project=p&token=t');
    expect(await lastReply(socket)).toMatchObject({ method: 'Fetch.failRequest', params: { requestId: 'r2', errorReason: 'BlockedByClient' } });
  });

  it('lets the rest of /api through untouched', async () => {
    const socket = new FakeSocket();
    await openStage(socket, { url: STAGE, frames: 30, scene });
    for (const [id, url] of [['r3', 'http://localhost:4000/api/quota'], ['r4', 'http://localhost:4000/api/governance/panel?project=p']]) {
      socket.paused(id, url);
      expect(await lastReply(socket)).toEqual(expect.objectContaining({ method: 'Fetch.continueRequest', params: { requestId: id } }));
    }
  });

  it('without a scene, only opens the stage: nothing is intercepted', async () => {
    const socket = new FakeSocket();
    await openStage(socket, { url: STAGE, frames: 30, scene: null });
    expect(socket.sent.map((m) => m.method)).toEqual(['Page.navigate']);
    expect(new URL(socket.sent[0].params.url).searchParams.get('bench')).toBe('30');
  });
});

describe('the fixed factory of the package', () => {
  const text = readFileSync(SCENE_FILE, 'utf8');
  const state = acrossLanes(JSON.parse(readScene(text)).lanes);
  const hosts = state.working.filter((w) => w.role === 'host');

  it('has main and four more workshops', () => {
    expect(state.lanes.map((l) => l.lane)).toContain('main');
    expect(state.lanes).toHaveLength(5);
  });

  it('a host waiting for the person, one for a process, two at work, one with two subagents', () => {
    const waits = hosts.map((h) => h.waiting ?? 'working').toSorted();
    expect(waits).toEqual(expect.arrayContaining(['person', 'process', 'working', 'working']));
    const subagents = state.working.filter((w) => w.role === 'subagent');
    expect(subagents).toHaveLength(2);
    expect(new Set(subagents.map((s) => s.lane)).size).toBe(1);
    const busy = new Set(onFloor(state.working).map((w) => w.lane));
    expect(busy.size).toBe(4);
  });

  it('carries nothing personal: no e-mail, no home path, no real session id', () => {
    expect(text).not.toMatch(/@|\/home\/|\/Users\//);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  });
});
