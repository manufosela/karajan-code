// KJC-TSK-1967: what opening the stage does when DevTools refuses, and that the commands of the
// interception and of the evaluations never take each other's answers.
import { describe, expect, it } from 'vitest';

import { evaluator, openStage } from '../scripts/bench-stage.mjs';

const STAGE = 'http://localhost:4000/stage.html';

class FakeSocket extends EventTarget {
  sent = [];
  constructor(answer) {
    super();
    this.answer = answer;
  }
  send(text) {
    const message = JSON.parse(text);
    this.sent.push(message);
    const reply = this.answer(message);
    if (reply) queueMicrotask(() => this.raise({ id: message.id, ...reply }));
  }
  raise(message) { this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(message) })); }
}

describe('opening the stage', () => {
  it('fails, saying which command, when DevTools answers with an error', async () => {
    const socket = new FakeSocket(() => ({ error: { message: 'not allowed' } }));
    await expect(openStage(socket, { url: STAGE, frames: 1, scene: '{"lanes":[]}' })).rejects.toThrow(/Fetch\.enable.*not allowed/);
    expect(socket.sent.map((m) => m.method)).toEqual(['Fetch.enable']);
  });

  it('fails when the page cannot be reached', async () => {
    const socket = new FakeSocket(() => ({ result: { errorText: 'net::ERR_CONNECTION_REFUSED' } }));
    await expect(openStage(socket, { url: STAGE, frames: 1, scene: null })).rejects.toThrow(/ERR_CONNECTION_REFUSED/);
  });

  it('numbers its commands and the evaluations from one count', async () => {
    const socket = new FakeSocket((m) => (m.method === 'Runtime.evaluate' ? null : { result: {} }));
    await openStage(socket, { url: STAGE, frames: 1, scene: '{"lanes":[]}' });
    evaluator(socket)('1', 20).catch(() => {});
    const ids = socket.sent.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
