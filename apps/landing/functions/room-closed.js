/**
 * HU-5314: rooms are closed until their new sign-in. Boards still send the user's GitHub token
 * to roomJoin, so the handler answers 410 before it reads the method, headers or body, and
 * logs nothing about the request. index.js wraps it with onRequest.
 */

const CLOSED_MESSAGE = 'rooms are closed until their new sign-in; update kj';

/** Answers 410 Gone for every method. Touches neither headers nor body. */
export const roomClosed = (req, res) => {
  res.status(410).set('Cache-Control', 'no-store').json({ error: CLOSED_MESSAGE });
};
