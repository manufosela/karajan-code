// HU-5314: while rooms are closed, roomJoin answers 410 Gone before reading anything from the request.
import { describe, expect, it } from 'vitest';

import { roomClosed } from '../../apps/landing/functions/room-closed.js';

/** A fake response that records what the handler set; every chained call returns the same object. */
function fakeResponse() {
  const res = { statusCode: undefined, headers: {}, body: undefined };
  res.status = (code) => Object.assign(res, { statusCode: code }) && res;
  res.set = (name, value) => Object.assign(res.headers, { [name]: value }) && res;
  res.json = (payload) => Object.assign(res, { body: payload }) && res;
  return res;
}

/** A request whose headers and body fail the test if the handler touches them. */
function touchyRequest(method) {
  const forbidden = (what) => () => {
    throw new Error(`roomClosed must not read ${what}`);
  };
  return {
    method,
    get headers() {
      return forbidden('headers')();
    },
    get body() {
      return forbidden('body')();
    },
  };
}

describe('roomClosed', () => {
  it('answers 410 to a POST without reading headers or body', () => {
    const res = fakeResponse();
    roomClosed(touchyRequest('POST'), res);
    expect(res.statusCode).toBe(410);
  });

  it('answers 410 to a GET too', () => {
    const res = fakeResponse();
    roomClosed(touchyRequest('GET'), res);
    expect(res.statusCode).toBe(410);
  });

  it('sends Cache-Control: no-store', () => {
    const res = fakeResponse();
    roomClosed(touchyRequest('POST'), res);
    expect(res.headers['Cache-Control']).toBe('no-store');
  });

  it('sends the closed-rooms JSON message', () => {
    const res = fakeResponse();
    roomClosed(touchyRequest('POST'), res);
    expect(res.body).toEqual({ error: 'rooms are closed until their new sign-in; update kj' });
  });
});
