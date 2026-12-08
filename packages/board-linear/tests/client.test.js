// HU-3384 (epic #3332): the Linear HTTP client with an injected fetch (no network, no real key).
import { describe, expect, it, vi } from "vitest";
import { createClient } from "../src/client.js";
import { Q } from "../src/queries.js";

const KEY = "lin_api_SECRET";
const json = (data, init = {}) => new Response(JSON.stringify(data), { status: 200, ...init });
const client = (fetch) => createClient({ apiKey: KEY, fetch });

describe("Linear client", () => {
  it("posts to the fixed endpoint with the key as Authorization (no Bearer) and values only as variables", async () => {
    const seen = [];
    const fetch = async (url, init) => { seen.push({ url, init }); return json({ data: { viewer: { id: "u1" } } }); };
    await expect(client(fetch)(Q.viewer, { note: "Login with SSO" })).resolves.toEqual({ viewer: { id: "u1" } });
    const [{ url, init }] = seen;
    expect(url).toBe("https://api.linear.app/graphql");
    expect(init).toMatchObject({ method: "POST", headers: { authorization: KEY } });
    const body = JSON.parse(init.body);
    expect(body).toEqual({ query: Q.viewer, variables: { note: "Login with SSO" } });
  });

  it.each([
    ["a network failure", () => { throw new TypeError("fetch failed"); }, "BoardOfflineError", /unreachable/],
    ["a failure while reading the body", () => ({ status: 200, headers: new Headers(), json: async () => { throw new TypeError("terminated"); } }), "BoardOfflineError", /terminated/],
    ["an HTTP 5xx", () => json({}, { status: 503 }), "BoardOfflineError", /503/],
    ["HTTP 429 with Retry-After", () => json({}, { status: 429, headers: { "retry-after": "42" } }), "BoardOfflineError", /42 seconds/],
    ["RATELIMITED in a 200", () => json({ errors: [{ message: "slow down", extensions: { code: "RATELIMITED" } }] }), "BoardOfflineError", /rate limit/],
    ["an HTTP 401", () => json({}, { status: 401 }), "BoardRejectedError", /401/],
    ["a 200 with errors", () => json({ errors: [{ message: "Entity not found" }] }), "BoardRejectedError", /Entity not found/],
  ])("%s gives the right error and never shows the key", async (_name, reply, name, message) => {
    const err = await client(async () => reply())(Q.viewer).catch((e) => e);
    expect(err).toMatchObject({ name, message: expect.stringMatching(message) });
    expect(err.message).not.toContain(KEY);
  });

  it("redacts a key that Linear echoes back in an error", async () => {
    const err = await client(async () => json({ errors: [{ message: `bad key ${KEY}` }] }))(Q.viewer).catch((e) => e);
    expect(err.message).toMatch(/bad key/);
    expect(err.message).not.toContain(KEY);
  });

  // HU-5617: a stored OAuth token goes as Bearer and is redacted like the key.
  // The fake tokens are built at run time, so no literal in this file reads as a credential to the secret scan.
  const fakeToken = (name) => ["fixture", "oauth", name].join("-");

  it("sends a stored token as Bearer and redacts it from an error", async () => {
    const TOKEN = fakeToken("token");
    const seen = [];
    const fetch = async (url, init) => { seen.push(init.headers.authorization); return json({ errors: [{ message: `bad Bearer ${TOKEN}` }] }); };
    const err = await createClient({ getToken: async () => TOKEN, fetch })(Q.viewer).catch((e) => e);
    expect(seen).toEqual([`Bearer ${TOKEN}`]);
    expect(err.name).toBe("BoardRejectedError");
    expect(err.message).toMatch(/bad Bearer \[redacted\]/);
    expect(err.message).not.toContain(TOKEN);
  });

  it("asks for the token before each request: a new one is sent, and redacted", async () => {
    const [ONE, TWO] = [fakeToken("one"), fakeToken("two")];
    const tokens = [ONE, TWO];
    const seen = [];
    const fetch = async (url, init) => { seen.push(init.headers.authorization); return json({ errors: [{ message: `bad ${init.headers.authorization}` }] }); };
    const gql = createClient({ getToken: async () => tokens.shift(), fetch });
    await gql(Q.viewer).catch(() => {});
    const err = await gql(Q.viewer).catch((e) => e);
    expect(seen).toEqual([`Bearer ${ONE}`, `Bearer ${TWO}`]);
    expect(err.message).toMatch(/bad Bearer \[redacted\]/);
  });

  it("LINEAR_API_KEY wins over a stored token, which is never asked for", async () => {
    const seen = [];
    const getToken = vi.fn(async () => fakeToken("other"));
    const fetch = async (url, init) => { seen.push(init.headers.authorization); return json({ data: {} }); };
    await createClient({ apiKey: KEY, getToken, fetch })(Q.viewer);
    expect(seen).toEqual([KEY]);
    expect(getToken).not.toHaveBeenCalled();
  });

  it("without key or token it refuses naming LINEAR_API_KEY", () => {
    expect(() => createClient({ fetch: async () => json({ data: {} }) })).toThrow(/LINEAR_API_KEY/);
    expect(() => createClient({ getToken: 42, fetch: async () => json({ data: {} }) })).toThrow(/LINEAR_API_KEY/);
  });
});
