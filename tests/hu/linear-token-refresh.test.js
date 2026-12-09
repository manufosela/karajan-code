// HU-5618: the stored Linear OAuth token refreshes itself via PKCE when expired (or within 60s),
// saves the refreshed pair atomically, retries a 401 once after refreshing, stops with
// "run kj login linear again" when refresh is refused, and never leaks access or refresh tokens.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as linear from "../../packages/board-linear/src/index.js";

const GRAPHQL_URL = "https://api.linear.app/graphql";
const OAUTH_URL = "https://api.linear.app/oauth/token";

const ACCESS_OLD = "MARKER_ACCESS_OLD_HU5618";
const ACCESS_NEW = "MARKER_ACCESS_NEW_HU5618";
const REFRESH_OLD = "MARKER_REFRESH_OLD_HU5618";
const REFRESH_NEW = "MARKER_REFRESH_NEW_HU5618";
const CLIENT_A = "MARKER_CLIENT_A_HU5618";
const CLIENT_B = "MARKER_CLIENT_B_HU5618";
const API_VAL = "MARKER_API_HU5618";

const states = { pending: "Todo", running: "In Progress", done: "Done", failed: "Canceled", skipped: "Backlog" };
const config = { team: "TRI", label: "kj:hu", states };

const jsonResponse = (data, init = {}) => new Response(JSON.stringify(data), {
  status: 200,
  headers: { "content-type": "application/json" },
  ...init,
});
const emptyIssuesResponse = () => jsonResponse({
  data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
});
const refreshOkResponse = (overrides = {}) => jsonResponse({
  access_token: ACCESS_NEW,
  refresh_token: REFRESH_NEW,
  expires_in: 3600,
  token_type: "Bearer",
  ...overrides,
});

const parseFormBody = (body) => (body instanceof URLSearchParams
  ? new URLSearchParams(body)
  : new URLSearchParams(typeof body === "string" ? body : ""));

function recordingFetch(responder) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    const contentType = headers.get("content-type") ?? "";
    const call = {
      url: String(url),
      method: (init.method ?? "GET").toUpperCase(),
      auth: headers.get("authorization"),
      isFormEncoded: contentType.toLowerCase().includes("application/x-www-form-urlencoded") || init.body instanceof URLSearchParams,
      params: parseFormBody(init.body),
    };
    calls.push(call);
    return responder(call, calls.length);
  };
  return { fetch, calls };
}

function seedCredentials(dir, overrides = {}) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "linear-credentials.json");
  const data = {
    access_token: ACCESS_OLD,
    refresh_token: REFRESH_OLD,
    expires_at: Date.now() - 10_000,
    client_id: CLIENT_A,
    ...overrides,
  };
  writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  return file;
}

async function runList(env, fetch) {
  try {
    const manager = linear.createManager({ config, env, fetch });
    return { hus: await manager.list(), err: null };
  } catch (err) {
    return { hus: null, err };
  }
}

let root, kjHome;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kj-linear-refresh-"));
  kjHome = join(root, ".karajan");
  vi.stubEnv("LINEAR_API_KEY", "");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("HU-5618: proactive refresh of an expired stored Linear OAuth token", () => {
  it("refreshes an expired token with PKCE form-encoded POST and saves the new pair", async () => {
    const file = seedCredentials(kjHome);
    const { fetch, calls } = recordingFetch((call) => (call.url === OAUTH_URL ? refreshOkResponse() : emptyIssuesResponse()));
    const before = Date.now();
    const { hus, err } = await runList({ KARAJAN_HOME: kjHome }, fetch);
    const after = Date.now();

    expect(err).toBeNull();
    expect(hus).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe(OAUTH_URL);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].isFormEncoded).toBe(true);
    expect(calls[0].auth).toBeNull();
    expect(calls[0].params.get("grant_type")).toBe("refresh_token");
    expect(calls[0].params.get("refresh_token")).toBe(REFRESH_OLD);
    expect(calls[0].params.get("client_id")).toBe(CLIENT_A);
    expect(calls[0].params.has("client_secret")).toBe(false);
    expect(calls[1].url).toBe(GRAPHQL_URL);
    expect(calls[1].auth).toBe(`Bearer ${ACCESS_NEW}`);

    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(kjHome)).toEqual(["linear-credentials.json"]);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved).toMatchObject({ access_token: ACCESS_NEW, refresh_token: REFRESH_NEW, client_id: CLIENT_A });
    expect(saved.expires_at).toBeGreaterThanOrEqual(before + 3600_000);
    expect(saved.expires_at).toBeLessThanOrEqual(after + 3600_000);
  });

  it("uses the client_id stored in linear-credentials.json rather than a hard-coded id", async () => {
    seedCredentials(kjHome, { client_id: CLIENT_B });
    const { fetch, calls } = recordingFetch((call) => (call.url === OAUTH_URL ? refreshOkResponse() : emptyIssuesResponse()));
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);
    const saved = await linear.readLinearCredentials({ env: { KARAJAN_HOME: kjHome } });

    expect(err).toBeNull();
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe(OAUTH_URL);
    expect(calls[0].params.get("client_id")).toBe(CLIENT_B);
    expect(saved.client_id).toBe(CLIENT_B);
  });

  it("treats a token expiring within 60 seconds as expired and refreshes it before the request", async () => {
    seedCredentials(kjHome, { expires_at: Date.now() + 59_000 });
    const { fetch, calls } = recordingFetch((call) => (call.url === OAUTH_URL ? refreshOkResponse() : emptyIssuesResponse()));
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);

    expect(err).toBeNull();
    expect(calls.map((c) => c.url)).toEqual([OAUTH_URL, GRAPHQL_URL]);
    expect(calls[1].auth).toBe(`Bearer ${ACCESS_NEW}`);
  });

  it("does not refresh a token with more than 60 seconds remaining", async () => {
    seedCredentials(kjHome, { expires_at: Date.now() + 65_000 });
    const { fetch, calls } = recordingFetch(() => emptyIssuesResponse());
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);

    expect(err).toBeNull();
    expect(calls.map((c) => c.url)).toEqual([GRAPHQL_URL]);
    expect(calls[0].auth).toBe(`Bearer ${ACCESS_OLD}`);
  });

  it("reuses the saved refreshed token on a subsequent request without refreshing again", async () => {
    seedCredentials(kjHome);
    const { fetch, calls } = recordingFetch((call) => (call.url === OAUTH_URL ? refreshOkResponse() : emptyIssuesResponse()));
    const manager = linear.createManager({ config, env: { KARAJAN_HOME: kjHome }, fetch });
    const first = await manager.list();
    const second = await manager.list();

    expect(first).toEqual([]);
    expect(second).toEqual([]);
    expect(calls.map((c) => c.url)).toEqual([OAUTH_URL, GRAPHQL_URL, GRAPHQL_URL]);
    expect(calls[1].auth).toBe(`Bearer ${ACCESS_NEW}`);
    expect(calls[2].auth).toBe(`Bearer ${ACCESS_NEW}`);
  });
});

describe("HU-5618: retry once after HTTP 401 with a stored token", () => {
  it("refreshes and retries once when a GraphQL request with a stored token gets HTTP 401", async () => {
    seedCredentials(kjHome, { expires_at: Date.now() + 3600_000 });
    const { fetch, calls } = recordingFetch((call) => {
      if (call.url === OAUTH_URL) return refreshOkResponse();
      return call.auth === `Bearer ${ACCESS_NEW}` ? emptyIssuesResponse() : jsonResponse({}, { status: 401 });
    });
    const { hus, err } = await runList({ KARAJAN_HOME: kjHome }, fetch);
    const saved = await linear.readLinearCredentials({ env: { KARAJAN_HOME: kjHome } });

    expect(err).toBeNull();
    expect(hus).toEqual([]);
    expect(calls.map((c) => c.url)).toEqual([GRAPHQL_URL, OAUTH_URL, GRAPHQL_URL]);
    expect(calls[0].auth).toBe(`Bearer ${ACCESS_OLD}`);
    expect(calls[1].params.get("grant_type")).toBe("refresh_token");
    expect(calls[1].params.get("refresh_token")).toBe(REFRESH_OLD);
    expect(calls[1].params.get("client_id")).toBe(CLIENT_A);
    expect(calls[1].params.has("client_secret")).toBe(false);
    expect(calls[2].auth).toBe(`Bearer ${ACCESS_NEW}`);
    expect(saved).toMatchObject({ access_token: ACCESS_NEW, refresh_token: REFRESH_NEW, client_id: CLIENT_A });
  });

  it("stops after a single retry when the retried GraphQL request also gets HTTP 401", async () => {
    seedCredentials(kjHome, { expires_at: Date.now() + 3600_000 });
    const { fetch, calls } = recordingFetch((call) => (call.url === OAUTH_URL ? refreshOkResponse() : jsonResponse({}, { status: 401 })));
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);

    expect(err).not.toBeNull();
    expect(linear.isRefusal(err)).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([GRAPHQL_URL, OAUTH_URL, GRAPHQL_URL]);
    expect(calls[0].auth).toBe(`Bearer ${ACCESS_OLD}`);
    expect(calls[2].auth).toBe(`Bearer ${ACCESS_NEW}`);
    expect(err.message).not.toContain(ACCESS_OLD);
    expect(err.message).not.toContain(ACCESS_NEW);
    expect(err.message).not.toContain(REFRESH_OLD);
    expect(err.message).not.toContain(REFRESH_NEW);
  });

  it("does not refresh or retry on HTTP 401 when LINEAR_API_KEY is exported", async () => {
    seedCredentials(kjHome, { expires_at: Date.now() + 3600_000 });
    const { fetch, calls } = recordingFetch(() => jsonResponse({}, { status: 401 }));
    const { err } = await runList({ KARAJAN_HOME: kjHome, LINEAR_API_KEY: API_VAL }, fetch);

    expect(err).not.toBeNull();
    expect(linear.isRefusal(err)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(GRAPHQL_URL);
    expect(calls[0].auth).toBe(API_VAL);
  });

  it("does not refresh or retry on HTTP 403 with a stored token", async () => {
    seedCredentials(kjHome, { expires_at: Date.now() + 3600_000 });
    const { fetch, calls } = recordingFetch(() => jsonResponse({}, { status: 403 }));
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);

    expect(err).not.toBeNull();
    expect(linear.isRefusal(err)).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([GRAPHQL_URL]);
  });
});

describe("HU-5618: refused refresh stops kj with run kj login linear again", () => {
  it.each([
    ["HTTP 400 invalid_grant", () => jsonResponse({ error: "invalid_grant", error_description: "revoked" }, { status: 400 })],
    ["HTTP 401 unauthorized", () => jsonResponse({ error: "unauthorized" }, { status: 401 })],
  ])("stops with 'run kj login linear again' when proactive refresh gets %s", async (_label, refreshReply) => {
    seedCredentials(kjHome);
    const { fetch, calls } = recordingFetch((call) => (call.url === OAUTH_URL ? refreshReply() : emptyIssuesResponse()));
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);

    expect(err).not.toBeNull();
    expect(linear.isRefusal(err)).toBe(true);
    expect(err.message).toMatch(/run kj login linear again/);
    expect(calls.map((c) => c.url)).toEqual([OAUTH_URL]);
  });

  it("stops with 'run kj login linear again' when a 401-triggered refresh is refused", async () => {
    seedCredentials(kjHome, { expires_at: Date.now() + 3600_000 });
    const { fetch, calls } = recordingFetch((call) => (
      call.url === OAUTH_URL ? jsonResponse({ error: "invalid_grant" }, { status: 400 }) : jsonResponse({}, { status: 401 })
    ));
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);

    expect(err).not.toBeNull();
    expect(linear.isRefusal(err)).toBe(true);
    expect(err.message).toMatch(/run kj login linear again/);
    expect(calls.map((c) => c.url)).toEqual([GRAPHQL_URL, OAUTH_URL]);
  });

  it.each([
    ["missing refresh_token", { refresh_token: undefined }],
    ["missing client_id", { client_id: undefined }],
  ])("stops with 'run kj login linear again' when expired credentials are %s", async (_label, overrides) => {
    seedCredentials(kjHome, overrides);
    const { fetch, calls } = recordingFetch(() => emptyIssuesResponse());
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);

    expect(err).not.toBeNull();
    expect(linear.isRefusal(err)).toBe(true);
    expect(err.message).toMatch(/run kj login linear again/);
    expect(err.message).not.toContain(ACCESS_OLD);
    expect(err.message).not.toContain(REFRESH_OLD);
    expect(calls).toHaveLength(0);
  });
});

describe("HU-5618: neither the access token nor the refresh token appears in an error message", () => {
  it.each([
    ["HTTP 400 echoing both tokens", () => jsonResponse({ error: "invalid_grant", error_description: `bad ${REFRESH_OLD} and ${ACCESS_OLD}` }, { status: 400 })],
    ["HTTP 401 text echoing both tokens", () => new Response(`denied ${REFRESH_OLD} ${ACCESS_OLD}`, { status: 401 })],
    ["HTTP 500 echoing both tokens", () => new Response(`boom ${REFRESH_OLD} ${ACCESS_OLD}`, { status: 500 })],
    ["network failure echoing both tokens", () => { throw new TypeError(`connect failed for ${REFRESH_OLD} and ${ACCESS_OLD}`); }],
    ["malformed 200 JSON echoing tokens", () => new Response(`{bad ${ACCESS_NEW} ${REFRESH_NEW} ${REFRESH_OLD}`, { status: 200 })],
    ["200 missing access_token echoing tokens", () => jsonResponse({ refresh_token: REFRESH_NEW, error: `${REFRESH_OLD} ${ACCESS_OLD}` })],
  ])("refresh failure (%s) never exposes access or refresh tokens", async (_label, refreshReply) => {
    seedCredentials(kjHome);
    const { fetch } = recordingFetch((call) => (call.url === OAUTH_URL ? refreshReply() : emptyIssuesResponse()));
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);

    expect(err).not.toBeNull();
    expect(err.message).not.toContain(ACCESS_OLD);
    expect(err.message).not.toContain(REFRESH_OLD);
    expect(err.message).not.toContain(ACCESS_NEW);
    expect(err.message).not.toContain(REFRESH_NEW);
  });

  it("retried GraphQL error after refresh never exposes access or refresh tokens", async () => {
    seedCredentials(kjHome, { expires_at: Date.now() + 3600_000 });
    const { fetch, calls } = recordingFetch((call) => {
      if (call.url === OAUTH_URL) return refreshOkResponse();
      if (call.auth === `Bearer ${ACCESS_OLD}`) return jsonResponse({}, { status: 401 });
      return jsonResponse({ errors: [{ message: `rejected Bearer ${ACCESS_NEW}` }] });
    });
    const { err } = await runList({ KARAJAN_HOME: kjHome }, fetch);

    expect(calls.map((c) => c.url)).toEqual([GRAPHQL_URL, OAUTH_URL, GRAPHQL_URL]);
    expect(err).not.toBeNull();
    expect(err.message).not.toContain(ACCESS_OLD);
    expect(err.message).not.toContain(ACCESS_NEW);
    expect(err.message).not.toContain(REFRESH_OLD);
    expect(err.message).not.toContain(REFRESH_NEW);
  });
});
