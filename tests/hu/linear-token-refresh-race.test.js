// HU-5618: one kj spends the stored refresh token once (a second 401 joins the refresh in flight or retries with the saved
// pair; a kj whose refresh another kj spent takes its token), and a refresh never undoes a sign-in or sign-out made meanwhile.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createManager, deleteLinearCredentials, writeLinearCredentials } from "../../packages/board-linear/src/index.js";
import { storedTokenGetter } from "../../packages/board-linear/src/token-refresh.js";

const [ACCESS_OLD, ACCESS_NEW, REFRESH_OLD, REFRESH_NEW] = ["ACCESS_OLD", "ACCESS_NEW", "REFRESH_OLD", "REFRESH_NEW"].map((name) => `MARKER_${name}_RACE_HU5618`);
const [OLD, NEW] = [`Bearer ${ACCESS_OLD}`, `Bearer ${ACCESS_NEW}`];
const config = { team: "TRI", label: "kj:hu", states: { pending: "Todo", running: "In Progress", done: "Done", failed: "Canceled", skipped: "Backlog" } };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const emptyIssues = () => json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
const refreshed = () => json({ access_token: ACCESS_NEW, refresh_token: REFRESH_NEW, expires_in: 3600 });
// Linear's side: the first refresh rotates the pair and later ones are refused; the second 401 for the old token waits for `releaseOn`.
function fakeLinear(releaseOn) {
  const calls = [];
  const { promise: held, resolve: release } = Promise.withResolvers();
  return { calls, fetch: async (url, init) => {
    const call = url === "https://api.linear.app/oauth/token" ? "oauth" : new Headers(init.headers).get("authorization");
    calls.push(call);
    if (call === releaseOn) release();
    if (call === "oauth") return calls.filter((c) => c === "oauth").length === 1 ? refreshed() : json({ error: "invalid_grant" }, 400);
    if (call === NEW) return emptyIssues();
    if (calls.filter((c) => c === OLD).length === 2) await held;
    return json({}, 401);
  } };
}
let kjHome, file, env;
beforeEach(() => { kjHome = mkdtempSync(join(tmpdir(), "kj-linear-refresh-race-")); file = join(kjHome, "linear-credentials.json"); env = { KARAJAN_HOME: kjHome }; });
afterEach(() => rmSync(kjHome, { recursive: true, force: true }));
const seed = (expires_at) => writeFileSync(file, JSON.stringify({ access_token: ACCESS_OLD, refresh_token: REFRESH_OLD, expires_at, client_id: "MARKER_CLIENT_RACE_HU5618" }), { mode: 0o600 });

it.each([
  ["joins the refresh in flight when it arrives during that refresh", "oauth"],
  ["retries with the saved token when it arrives after the refreshed pair was saved", NEW],
])("HU-5618: a second 401 for the same stored token never spends the refresh token twice: it %s", async (_label, releaseOn) => {
  seed(Date.now() + 3600_000);
  const { fetch, calls } = fakeLinear(releaseOn);
  const manager = createManager({ config, env, fetch });
  await expect(Promise.all([manager.list(), manager.list()])).resolves.toEqual([[], []]);
  expect(calls).toEqual([OLD, OLD, "oauth", NEW, NEW]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ access_token: ACCESS_NEW, refresh_token: REFRESH_NEW });
});

// Two kj on one file: the first refresh's answer lands 50 ms after Linear refused the second, which spent the same token.
it("HU-5618: a kj whose refresh another kj already spent waits for that one's saved token instead of failing", async () => {
  seed(Date.now() - 10_000);
  const { promise: secondRefused, resolve: refuseSecond } = Promise.withResolvers();
  const fetch = vi.fn().mockImplementationOnce(() => secondRefused.then(() => delay(50)).then(refreshed))
    .mockImplementationOnce(async () => { refuseSecond(); return json({ error: "invalid_grant" }, 400); });
  await expect(Promise.all([0, 1].map(() => storedTokenGetter({ env, fetch })()))).resolves.toEqual([ACCESS_NEW, ACCESS_NEW]);
  expect(fetch.mock.calls.map(([, init]) => new URLSearchParams(init.body).get("refresh_token"))).toEqual([REFRESH_OLD, REFRESH_OLD]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ access_token: ACCESS_NEW, refresh_token: REFRESH_NEW });
});
// While the expired seed's refresh POST is pending, `change` saves a newer sign-in (nothing shared with the seed) or signs out.
const [ACCESS_SIGNIN, REFRESH_SIGNIN] = ["ACCESS", "REFRESH"].map((name) => `MARKER_${name}_SIGNIN_RACE_HU5618`);
const SIGN_IN = { access_token: ACCESS_SIGNIN, refresh_token: REFRESH_SIGNIN, expires_at: Date.now() + 3600_000, client_id: "MARKER_CLIENT_SIGNIN_RACE_HU5618" };
const refreshWhile = (change) => { seed(Date.now() - 10_000); return storedTokenGetter({ env, fetch: async () => { await change(); return refreshed(); } })(); };
it("HU-5618: a sign-in saved while the refresh POST is pending is the one used and stays on disk untouched", async () => {
  await expect(refreshWhile(() => writeLinearCredentials(SIGN_IN, { env }))).resolves.toBe(SIGN_IN.access_token);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(SIGN_IN);
});
it("HU-5618: a sign-out while the refresh POST is pending is not undone: kj stops with 'run kj login linear again'", async () => {
  await expect(refreshWhile(() => deleteLinearCredentials({ env }))).rejects.toThrow(/run kj login linear again/);
  expect(existsSync(file)).toBe(false);
});
// Linear throttles the refresh (HTTP 429) and judges no token: kj says when to retry, and the next try refreshes the stored pair.
it("HU-5618: a throttled refresh is retryable, not a refused sign-in, and leaves the stored sign-in usable", async () => {
  seed(Date.now() - 10_000);
  const fetch = vi.fn().mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "30" } })).mockResolvedValueOnce(refreshed());
  const getToken = storedTokenGetter({ env, fetch });
  await expect(getToken()).rejects.toMatchObject({ name: "BoardOfflineError", message: expect.stringMatching(/retry in 30 seconds/) });
  await expect(getToken()).resolves.toBe(ACCESS_NEW);
  expect(fetch.mock.calls.map(([, init]) => new URLSearchParams(init.body).get("refresh_token"))).toEqual([REFRESH_OLD, REFRESH_OLD]);
});
