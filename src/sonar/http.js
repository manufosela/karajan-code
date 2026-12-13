// HU-5657: the one way kj reads a Sonar server with a token. The token travels in the Authorization header of an
// in-process request, never in a process's arguments, where another local user could read it while the process starts.

/**
 * GET `url` as the token's user. Rejects when the server cannot be reached or the time limit runs out.
 * @param {string} url
 * @param {string} token
 * @param {number} [timeoutMs=0] 0 = no time limit
 * @returns {Promise<{status: number, body: string}>}
 */
export async function sonarGet(url, token, timeoutMs = 0) {
  const login = Buffer.from(`${token}:`).toString("base64");
  const limit = timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {};
  const res = await fetch(url, { headers: { Authorization: `Basic ${login}` }, ...limit });
  return { status: res.status, body: await res.text() };
}
