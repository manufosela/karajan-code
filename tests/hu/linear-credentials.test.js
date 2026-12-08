// HU-5617: the Linear connector uses an OAuth token stored in the kj home (~/.karajan/linear-credentials.json)
// when LINEAR_API_KEY is unset; LINEAR_API_KEY wins when exported; credentials are stored atomically with 0600
// and can be deleted for logout; missing credentials point to LINEAR_API_KEY or `kj login linear`; the token
// never leaks into an error message.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as linear from "../../packages/board-linear/src/index.js";
import { huCommand } from "../../src/commands/hu.js";
import { createTaskManagerCheck } from "../../src/checks/task-manager.js";

const OAUTH_VAL = "MARKER_LINEAR_OAUTH_HU5617";
const OAUTH_NEXT = "MARKER_LINEAR_OAUTH_NEXT_HU5617";
const REFRESH_VAL = "MARKER_LINEAR_REFRESH_HU5617";
const API_VAL = "MARKER_LINEAR_API_HU5617";

const states = { pending: "Todo", running: "In Progress", done: "Done", failed: "Canceled", skipped: "Backlog" };
const config = { team: "TRI", label: "kj:hu", states };

const jsonResponse = (data, init = {}) => new Response(JSON.stringify(data), { status: 200, ...init });
const emptyIssuesResponse = () => jsonResponse({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });

function recordingFetch(responder = emptyIssuesResponse) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, auth: new Headers(init?.headers).get("authorization") });
    return responder(url, init);
  };
  return { fetch, calls };
}

function seedCredentialsFile(dir, data) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "linear-credentials.json");
  writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data), { mode: 0o600 });
  return file;
}

let root, home, kjHome;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kj-linear-creds-"));
  home = join(root, "home");
  kjHome = join(home, ".karajan");
  mkdirSync(home, { recursive: true });
  vi.stubEnv("LINEAR_API_KEY", "");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("HU-5617: Linear stored OAuth token precedence and header", () => {
  it("sends Authorization: Bearer <token> from ~/.karajan/linear-credentials.json when LINEAR_API_KEY is unset", async () => {
    seedCredentialsFile(kjHome, { access_token: OAUTH_VAL });
    const { fetch, calls } = recordingFetch();
    const result = await (async () => {
      const manager = linear.createManager({ config, env: { HOME: home }, fetch });
      return manager.list();
    })().then((hus) => ({ hus, err: null }), (err) => ({ hus: null, err }));
    expect(result.err).toBeNull();
    expect(result.hus).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0].auth).toBe(`Bearer ${OAUTH_VAL}`);
  });

  it("reads linear-credentials.json from KARAJAN_HOME when set and LINEAR_API_KEY is unset", async () => {
    const customHome = join(root, "custom-kj-home");
    seedCredentialsFile(customHome, { access_token: OAUTH_VAL });
    const { fetch, calls } = recordingFetch();
    const result = await (async () => {
      const manager = linear.createManager({ config, env: { KARAJAN_HOME: customHome }, fetch });
      return manager.list();
    })().then((hus) => ({ hus, err: null }), (err) => ({ hus: null, err }));
    expect(result.err).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].auth).toBe(`Bearer ${OAUTH_VAL}`);
  });

  it("prefers LINEAR_API_KEY over a stored token and sends it without Bearer as today", async () => {
    seedCredentialsFile(kjHome, { access_token: OAUTH_VAL });
    const { fetch, calls } = recordingFetch();
    const manager = linear.createManager({ config, env: { KARAJAN_HOME: kjHome, LINEAR_API_KEY: API_VAL }, fetch });
    await manager.list();
    expect(calls).toHaveLength(1);
    expect(calls[0].auth).toBe(API_VAL);
    expect(calls[0].auth).not.toContain(OAUTH_VAL);
  });
});

describe("HU-5617: Linear credentials file storage (atomic 0600 write and delete)", () => {
  it("resolves linear-credentials.json under ~/.karajan or KARAJAN_HOME", () => {
    expect(typeof linear.linearCredentialsPath).toBe("function");
    expect(linear.linearCredentialsPath({ env: { HOME: home } })).toBe(join(home, ".karajan", "linear-credentials.json"));
    expect(linear.linearCredentialsPath({ env: { KARAJAN_HOME: kjHome } })).toBe(join(kjHome, "linear-credentials.json"));
  });

  it("writes the credentials file with mode 0600, leaves no temp files, and reads it back", async () => {
    expect(typeof linear.writeLinearCredentials).toBe("function");
    expect(typeof linear.readLinearCredentials).toBe("function");
    const env = { KARAJAN_HOME: kjHome };
    await linear.writeLinearCredentials({ access_token: OAUTH_VAL, refresh_token: REFRESH_VAL, expires_at: 1800000000000 }, { env });
    const file = join(kjHome, "linear-credentials.json");
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(kjHome)).toEqual(["linear-credentials.json"]);
    expect(await linear.readLinearCredentials({ env })).toMatchObject({
      access_token: OAUTH_VAL,
      refresh_token: REFRESH_VAL,
      expires_at: 1800000000000,
    });
  });

  it("replaces an existing credentials file atomically (new inode) and enforces mode 0600", async () => {
    expect(typeof linear.writeLinearCredentials).toBe("function");
    const file = seedCredentialsFile(kjHome, { access_token: OAUTH_VAL });
    chmodSync(file, 0o644);
    const oldIno = statSync(file).ino;
    await linear.writeLinearCredentials({ access_token: OAUTH_NEXT }, { env: { KARAJAN_HOME: kjHome } });
    expect(statSync(file).ino).not.toBe(oldIno);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(kjHome)).toEqual(["linear-credentials.json"]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ access_token: OAUTH_NEXT });
  });

  it("deletes the credentials file for logout and succeeds when already absent", async () => {
    expect(typeof linear.writeLinearCredentials).toBe("function");
    expect(typeof linear.readLinearCredentials).toBe("function");
    expect(typeof linear.deleteLinearCredentials).toBe("function");
    const env = { KARAJAN_HOME: kjHome };
    await linear.writeLinearCredentials({ access_token: OAUTH_VAL }, { env });
    const file = join(kjHome, "linear-credentials.json");
    expect(existsSync(file)).toBe(true);
    await linear.deleteLinearCredentials({ env });
    expect(existsSync(file)).toBe(false);
    expect(await linear.readLinearCredentials({ env })).toBeNull();
    await expect(linear.deleteLinearCredentials({ env })).resolves.toBeUndefined();
  });
});

describe("HU-5617: missing credentials guidance in connector, kj hu backend linear, and kj doctor", () => {
  it("connector fails with a refusal naming LINEAR_API_KEY and kj login linear when neither exists", async () => {
    const err = await (async () => {
      const manager = linear.createManager({ config, env: { KARAJAN_HOME: kjHome }, fetch: recordingFetch().fetch });
      return manager.list();
    })().then(() => null, (e) => e);
    expect(err).not.toBeNull();
    expect(linear.isRefusal(err)).toBe(true);
    expect(err.message).toMatch(/LINEAR_API_KEY/);
    expect(err.message).toMatch(/kj login linear/);
  });

  it("kj hu backend linear says to export LINEAR_API_KEY or run kj login linear when neither exists", async () => {
    vi.stubEnv("KARAJAN_HOME", kjHome);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const setBackend = vi.fn(async ({ backend, team }) => ({
      backend,
      linear: { team: team ?? "TRI", label: "kj:hu", states },
      file: ".karajan/board.yml",
      gitignoreChanged: false,
    }));
    const err = await huCommand({
      config: { projectDir: root },
      action: "backend",
      args: ["linear"],
      flags: { team: "TRI" },
      deps: { setBackend, env: { KARAJAN_HOME: kjHome } },
    }).then(() => null, (e) => e);
    expect(err).toBeNull();
    const out = log.mock.calls.map((c) => c[0]).join("\n");
    expect(out).toMatch(/export\s+LINEAR_API_KEY/i);
    expect(out).toMatch(/kj login linear/);
  });

  it("kj hu backend linear does not warn about missing credentials when a stored token exists", async () => {
    vi.stubEnv("KARAJAN_HOME", kjHome);
    seedCredentialsFile(kjHome, { access_token: OAUTH_VAL });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const setBackend = vi.fn(async ({ backend, team }) => ({
      backend,
      linear: { team: team ?? "TRI", label: "kj:hu", states },
      file: ".karajan/board.yml",
      gitignoreChanged: false,
    }));
    const err = await huCommand({
      config: { projectDir: root },
      action: "backend",
      args: ["linear"],
      flags: { team: "TRI" },
      deps: { setBackend, env: { KARAJAN_HOME: kjHome } },
    }).then(() => null, (e) => e);
    expect(err).toBeNull();
    const out = log.mock.calls.map((c) => c[0]).join("\n");
    expect(out).not.toMatch(/not set|kj login linear/);
    expect(out).not.toContain(OAUTH_VAL);
  });

  it("kj doctor warns to export LINEAR_API_KEY or run kj login linear when neither exists", async () => {
    vi.stubEnv("KARAJAN_HOME", kjHome);
    const check = createTaskManagerCheck({
      projectDir: root,
      boardConfig: async () => ({ backend: "linear", linear: config }),
      env: { KARAJAN_HOME: kjHome },
    });
    const result = await check.detect().catch((err) => ({ threw: err }));
    expect(result.threw).toBeUndefined();
    expect(result).toMatchObject({ ok: false, severity: "warn" });
    const text = `${result.detail ?? ""}\n${result.fix ?? ""}`;
    expect(text).toMatch(/export\s+LINEAR_API_KEY/i);
    expect(text).toMatch(/kj login linear/);
  });

  it("kj doctor passes when a stored OAuth token exists and never exposes the token", async () => {
    vi.stubEnv("KARAJAN_HOME", kjHome);
    seedCredentialsFile(kjHome, { access_token: OAUTH_VAL });
    const check = createTaskManagerCheck({
      projectDir: root,
      boardConfig: async () => ({ backend: "linear", linear: config }),
      env: { KARAJAN_HOME: kjHome },
    });
    const result = await check.detect().catch((err) => ({ threw: err }));
    expect(result.threw).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain(OAUTH_VAL);
  });
});

describe("HU-5617: the stored token never appears in an error message", () => {
  it.each([
    ["HTTP 401", () => jsonResponse({}, { status: 401 })],
    ["HTTP 403", () => jsonResponse({}, { status: 403 })],
    ["GraphQL error echoing raw token", () => jsonResponse({ errors: [{ message: `rejected ${OAUTH_VAL}` }] })],
    ["GraphQL error echoing Bearer header", () => jsonResponse({ errors: [{ message: `rejected Bearer ${OAUTH_VAL}` }] })],
    ["network failure echoing raw token", () => { throw new TypeError(`connect failed for ${OAUTH_VAL}`); }],
    ["body read failure echoing Bearer header", () => ({ status: 200, headers: new Headers(), json: async () => { throw new TypeError(`stream aborted: Bearer ${OAUTH_VAL}`); } })],
  ])("%s never leaks the stored OAuth token", async (_label, responder) => {
    seedCredentialsFile(kjHome, { access_token: OAUTH_VAL });
    const { fetch, calls } = recordingFetch(responder);
    const err = await (async () => {
      const manager = linear.createManager({ config, env: { KARAJAN_HOME: kjHome }, fetch });
      return manager.list();
    })().then(() => null, (e) => e);
    expect(calls).toHaveLength(1);
    expect(calls[0].auth).toBe(`Bearer ${OAUTH_VAL}`);
    expect(err).not.toBeNull();
    expect(err.message).not.toContain(OAUTH_VAL);
  });

  it("a malformed linear-credentials.json never leaks its token in any error message", async () => {
    seedCredentialsFile(kjHome, `{"access_token":"${OAUTH_VAL}"`);
    const err = await (async () => {
      const manager = linear.createManager({ config, env: { KARAJAN_HOME: kjHome }, fetch: recordingFetch().fetch });
      return manager.list();
    })().then(() => null, (e) => e);
    expect(err).not.toBeNull();
    expect(err.message).not.toContain(OAUTH_VAL);
  });
});
