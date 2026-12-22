// HU-5619: kj login linear / kj logout linear — browser OAuth 2.0 with PKCE S256 and loopback redirect
// on http://localhost:41917/callback; client_id comes from --client-id, LINEAR_CLIENT_ID, linear-credentials.json,
// or TTY prompt (never shipped in kj nor written to any repo/yml file); tokens saved with mode 0600 in HU-5618 shape.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as linear from "../../packages/board-linear/src/index.js";
import { freePort } from "../_helpers/free-port.js";

const AUTHORIZE_URL = "https://linear.app/oauth/authorize";
const TOKEN_URL = "https://api.linear.app/oauth/token";
const KJ_BIN = resolve(process.cwd(), "bin/kj.js");

// Runtime-built sentinel values so no literal resembles a credential to secret scanners.
const marker = (...parts) => ["MARKER", ...parts, "HU5619"].join("_");
const [CLIENT_TEAM, CLIENT_FLAG, CLIENT_STORED, CLIENT_TTY] = [
  marker("CLIENT", "TEAM"), marker("CLIENT", "FLAG"), marker("CLIENT", "STORED"), marker("CLIENT", "TTY"),
];
const [AUTH_CODE, ACCESS_VAL, REFRESH_VAL, WRONG_STATE] = [
  marker("CODE", "AUTH"), marker("ACCESS", "GRANT"), marker("REFRESH", "GRANT"), marker("STATE", "WRONG"),
];

const jsonResponse = (data, init = {}) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" }, ...init });
const tokenOkResponse = (overrides = {}) => jsonResponse({ access_token: ACCESS_VAL, refresh_token: REFRESH_VAL, expires_in: 3600, token_type: "Bearer", ...overrides });
const parseFormBody = (body) => (body instanceof URLSearchParams ? new URLSearchParams(body) : new URLSearchParams(typeof body === "string" ? body : ""));

function recordingFetch(responder = () => tokenOkResponse()) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    const ct = headers.get("content-type") ?? "";
    const call = {
      url: String(url),
      method: (init.method ?? "GET").toUpperCase(),
      auth: headers.get("authorization"),
      isFormEncoded: ct.toLowerCase().includes("application/x-www-form-urlencoded") || init.body instanceof URLSearchParams,
      params: parseFormBody(init.body),
    };
    calls.push(call);
    return responder(call);
  };
  return { fetch, calls };
}

function makeCallbackOpener(buildTarget) {
  const opened = [];
  let responsePromise = null;
  const openBrowser = async (url) => {
    opened.push(String(url));
    if (!buildTarget) return;
    const target = buildTarget(new URL(url));
    responsePromise = new Promise((resolveRes) => {
      setTimeout(async () => {
        try {
          const res = await globalThis.fetch(target);
          resolveRes({ status: res.status, text: await res.text(), err: null });
        } catch (err) {
          resolveRes({ status: null, text: "", err });
        }
      }, 15);
    });
  };
  return { openBrowser, opened, callbackRes: () => responsePromise };
}

const okOpener = () => makeCallbackOpener((u) => `${u.searchParams.get("redirect_uri")}?code=${AUTH_CODE}&state=${u.searchParams.get("state")}`);

function seedCredentials(dir, data) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "linear-credentials.json");
  writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  return file;
}

async function runLogin(options) {
  try {
    return { result: await linear.loginLinear({ print: () => {}, isTTY: false, timeoutMs: 3000, port, ...options }), err: null };
  } catch (err) {
    return { result: null, err };
  }
}

function probePortFree(port) {
  return new Promise((resolveProbe) => {
    const server = createServer();
    server.once("error", () => resolveProbe(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolveProbe(true)));
  });
}

function runKjCli(args, { cwd, env }) {
  const childEnv = { ...process.env, ...env, NO_UPDATE_NOTIFIER: "1" };
  delete childEnv.LINEAR_CLIENT_ID;
  delete childEnv.LINEAR_API_KEY;
  if (env.LINEAR_CLIENT_ID !== undefined) childEnv.LINEAR_CLIENT_ID = env.LINEAR_CLIENT_ID;
  const res = spawnSync(process.execPath, [KJ_BIN, ...args], { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 15_000 });
  return { status: res.status, output: `${res.stdout ?? ""}\n${res.stderr ?? ""}` };
}

let root, home, kjHome, port;

beforeEach(async () => {
  port = await freePort();
  root = mkdtempSync(join(tmpdir(), "kj-linear-oauth-"));
  home = join(root, "home");
  kjHome = join(home, ".karajan");
  mkdirSync(home, { recursive: true });
  vi.stubEnv("LINEAR_CLIENT_ID", "");
  vi.stubEnv("LINEAR_API_KEY", "");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("HU-5619: Linear PKCE S256 OAuth login flow and token storage", () => {
  it("opens and prints the authorize URL with PKCE S256 and random state, exchanges the code without a secret, and saves 0600 credentials", async () => {
    expect(typeof linear.loginLinear).toBe("function");
    const { fetch, calls } = recordingFetch();
    const printed = [];
    const { openBrowser, opened, callbackRes } = okOpener();

    const before = Date.now();
    const { err } = await runLogin({ env: { KARAJAN_HOME: kjHome, LINEAR_CLIENT_ID: CLIENT_TEAM }, fetch, openBrowser, print: (line) => printed.push(String(line)) });
    const after = Date.now();
    const cb = await callbackRes();

    expect(err).toBeNull();
    expect(opened).toHaveLength(1);
    expect(printed.join("\n")).toContain(opened[0]);
    expect(cb?.err).toBeNull();
    expect(cb?.status).toBeGreaterThanOrEqual(200);
    expect(cb?.status).toBeLessThan(300);

    const authUrl = new URL(opened[0]);
    expect(`${authUrl.origin}${authUrl.pathname}`).toBe(AUTHORIZE_URL);
    expect(authUrl.searchParams.get("client_id")).toBe(CLIENT_TEAM);
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("scope")).toBe("read,write");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(`http://localhost:${port}/callback`);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("prompt")).toBe("consent");
    const challenge = authUrl.searchParams.get("code_challenge") ?? "";
    const state = authUrl.searchParams.get("state") ?? "";
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state.length).toBeGreaterThanOrEqual(16);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(TOKEN_URL);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].isFormEncoded).toBe(true);
    expect(calls[0].auth).toBeNull();
    expect(calls[0].params.get("grant_type")).toBe("authorization_code");
    expect(calls[0].params.get("code")).toBe(AUTH_CODE);
    expect(calls[0].params.get("redirect_uri")).toBe(`http://localhost:${port}/callback`);
    expect(calls[0].params.get("client_id")).toBe(CLIENT_TEAM);
    expect(calls[0].params.has("client_secret")).toBe(false);
    const verifier = calls[0].params.get("code_verifier") ?? "";
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(challenge);

    const file = join(kjHome, "linear-credentials.json");
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(kjHome)).toEqual(["linear-credentials.json"]);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved).toMatchObject({ access_token: ACCESS_VAL, refresh_token: REFRESH_VAL, client_id: CLIENT_TEAM });
    expect(saved.expires_at).toBeGreaterThanOrEqual(before + 3600_000);
    expect(saved.expires_at).toBeLessThanOrEqual(after + 3600_000);
    expect(await probePortFree(port)).toBe(true);
  });

  it("generates a fresh random state and PKCE challenge on each login", async () => {
    expect(typeof linear.loginLinear).toBe("function");
    const env = { KARAJAN_HOME: kjHome, LINEAR_CLIENT_ID: CLIENT_TEAM };
    const runOnce = async () => {
      const { fetch, calls } = recordingFetch();
      const { openBrowser, opened } = okOpener();
      const { err } = await runLogin({ env, fetch, openBrowser });
      const u = opened[0] ? new URL(opened[0]) : null;
      return { err, state: u?.searchParams.get("state"), challenge: u?.searchParams.get("code_challenge"), verifier: calls[0]?.params.get("code_verifier") };
    };
    const [first, second] = [await runOnce(), await runOnce()];

    expect(first.err).toBeNull();
    expect(second.err).toBeNull();
    expect(first.state).not.toBe(second.state);
    expect(first.challenge).not.toBe(second.challenge);
    expect(first.verifier).not.toBe(second.verifier);
  });

  it("saves credentials under ~/.karajan/linear-credentials.json (mode 0600) when KARAJAN_HOME is unset", async () => {
    expect(typeof linear.loginLinear).toBe("function");
    const { fetch } = recordingFetch();
    const { openBrowser } = okOpener();
    const { err } = await runLogin({ env: { HOME: home, LINEAR_CLIENT_ID: CLIENT_TEAM }, fetch, openBrowser });

    const file = join(home, ".karajan", "linear-credentials.json");
    expect(err).toBeNull();
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ access_token: ACCESS_VAL, refresh_token: REFRESH_VAL, client_id: CLIENT_TEAM });
  });
});

describe("HU-5619: callback refusals, token exchange errors, and timeout", () => {
  it.each([
    ["wrong state", (u) => `${u.searchParams.get("redirect_uri")}?code=${AUTH_CODE}&state=${WRONG_STATE}`],
    ["OAuth error", (u) => `${u.searchParams.get("redirect_uri")}?error=access_denied&error_description=denied&state=${u.searchParams.get("state")}`],
    ["missing authorization code", (u) => `${u.searchParams.get("redirect_uri")}?state=${u.searchParams.get("state")}`],
  ])("refuses a callback with %s, saves nothing, and frees the port", async (_label, buildTarget) => {
    expect(typeof linear.loginLinear).toBe("function");
    const { fetch, calls } = recordingFetch();
    const { openBrowser, callbackRes } = makeCallbackOpener(buildTarget);
    const { err } = await runLogin({ env: { KARAJAN_HOME: kjHome, LINEAR_CLIENT_ID: CLIENT_TEAM }, fetch, openBrowser, timeoutMs: 2000 });
    const cb = await callbackRes();

    expect(err).not.toBeNull();
    expect(cb?.status).toBeGreaterThanOrEqual(400);
    expect(cb?.status).toBeLessThan(500);
    expect(calls).toHaveLength(0);
    expect(existsSync(join(kjHome, "linear-credentials.json"))).toBe(false);
    expect(await probePortFree(port)).toBe(true);
  });

  it("times out and frees its loopback port if the browser never comes back", async () => {
    expect(typeof linear.loginLinear).toBe("function");
    const { fetch, calls } = recordingFetch();
    const { openBrowser, opened } = makeCallbackOpener(null);
    const { err } = await runLogin({ env: { KARAJAN_HOME: kjHome, LINEAR_CLIENT_ID: CLIENT_TEAM }, fetch, openBrowser, timeoutMs: 120 });

    expect(opened).toHaveLength(1);
    expect(err).not.toBeNull();
    expect(err.message).toMatch(/timed?\s*out/i);
    expect(calls).toHaveLength(0);
    expect(existsSync(join(kjHome, "linear-credentials.json"))).toBe(false);
    expect(await probePortFree(port)).toBe(true);
  });

  it("refuses when the token exchange endpoint fails and saves nothing", async () => {
    expect(typeof linear.loginLinear).toBe("function");
    const { fetch } = recordingFetch(() => jsonResponse({ error: "invalid_grant" }, { status: 400 }));
    const { openBrowser } = okOpener();
    const { err } = await runLogin({ env: { KARAJAN_HOME: kjHome, LINEAR_CLIENT_ID: CLIENT_TEAM }, fetch, openBrowser });

    expect(err).not.toBeNull();
    expect(existsSync(join(kjHome, "linear-credentials.json"))).toBe(false);
  });
});

describe("HU-5619: client_id resolution, persistence, and isolation from repo files", () => {
  it.each([
    ["prefers --client-id over LINEAR_CLIENT_ID and stored client_id", { clientId: CLIENT_FLAG, envClient: CLIENT_TEAM, expected: CLIENT_FLAG }],
    ["prefers LINEAR_CLIENT_ID over stored client_id when --client-id is absent", { clientId: undefined, envClient: CLIENT_TEAM, expected: CLIENT_TEAM }],
    ["reads stored client_id from linear-credentials.json when flag and env are absent", { clientId: undefined, envClient: undefined, expected: CLIENT_STORED }],
  ])("%s and persists it with mode 0600", async (_label, { clientId, envClient, expected }) => {
    expect(typeof linear.loginLinear).toBe("function");
    const file = seedCredentials(kjHome, { client_id: CLIENT_STORED });
    const { fetch, calls } = recordingFetch();
    const { openBrowser, opened } = okOpener();
    const env = envClient ? { KARAJAN_HOME: kjHome, LINEAR_CLIENT_ID: envClient } : { KARAJAN_HOME: kjHome };
    const { err } = await runLogin({ clientId, env, fetch, openBrowser });

    expect(err).toBeNull();
    expect(new URL(opened[0]).searchParams.get("client_id")).toBe(expected);
    expect(calls[0].params.get("client_id")).toBe(expected);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8")).client_id).toBe(expected);
  });

  it("prompts for client_id in a TTY when missing and saves it in linear-credentials.json", async () => {
    expect(typeof linear.loginLinear).toBe("function");
    const prompt = vi.fn(async () => `  ${CLIENT_TTY}  `);
    const { fetch, calls } = recordingFetch();
    const { openBrowser, opened } = okOpener();
    const { err } = await runLogin({ env: { KARAJAN_HOME: kjHome }, fetch, openBrowser, prompt, isTTY: true });

    const file = join(kjHome, "linear-credentials.json");
    expect(err).toBeNull();
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(new URL(opened[0]).searchParams.get("client_id")).toBe(CLIENT_TTY);
    expect(calls[0].params.get("client_id")).toBe(CLIENT_TTY);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8")).client_id).toBe(CLIENT_TTY);
  });

  it("refuses an empty client_id entered at the TTY prompt without opening the browser", async () => {
    expect(typeof linear.loginLinear).toBe("function");
    const prompt = vi.fn(async () => "   ");
    const { fetch, calls } = recordingFetch();
    const { openBrowser, opened } = makeCallbackOpener(null);
    const { err } = await runLogin({ env: { KARAJAN_HOME: kjHome }, fetch, openBrowser, prompt, isTTY: true, timeoutMs: 1000 });

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(err).not.toBeNull();
    expect(opened).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(existsSync(join(kjHome, "linear-credentials.json"))).toBe(false);
  });

  it("ships no default client_id and without a TTY stops pointing to LINEAR_CLIENT_ID and --client-id", async () => {
    expect(typeof linear.loginLinear).toBe("function");
    const { fetch, calls } = recordingFetch();
    const { openBrowser, opened } = makeCallbackOpener(null);
    const { err } = await runLogin({ env: { KARAJAN_HOME: kjHome }, fetch, openBrowser, isTTY: false, timeoutMs: 1000 });

    expect(err).not.toBeNull();
    expect(err.message).toMatch(/LINEAR_CLIENT_ID/);
    expect(err.message).toMatch(/kj login linear --client-id/);
    expect(opened).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(existsSync(join(kjHome, "linear-credentials.json"))).toBe(false);
  });

  it("never writes the client_id to kj.config.yml, board.yml, or any file in the repo", async () => {
    expect(typeof linear.loginLinear).toBe("function");
    const repo = join(root, "repo");
    mkdirSync(join(repo, ".karajan"), { recursive: true });
    const kjConfig = "coder: claude\nreviewer: codex\n";
    const boardYml = "backend: linear\nlinear:\n  team: TRI\n";
    writeFileSync(join(repo, "kj.config.yml"), kjConfig);
    writeFileSync(join(repo, ".karajan", "board.yml"), boardYml);

    const { fetch } = recordingFetch();
    const { openBrowser } = okOpener();
    const prevCwd = process.cwd();
    let err;
    try {
      process.chdir(repo);
      ({ err } = await runLogin({ clientId: CLIENT_FLAG, env: { KARAJAN_HOME: kjHome }, fetch, openBrowser }));
    } finally {
      process.chdir(prevCwd);
    }

    expect(err).toBeNull();
    expect(readFileSync(join(repo, "kj.config.yml"), "utf8")).toBe(kjConfig);
    expect(readFileSync(join(repo, ".karajan", "board.yml"), "utf8")).toBe(boardYml);
    expect(readdirSync(repo).toSorted()).toEqual([".karajan", "kj.config.yml"]);
    expect(readdirSync(join(repo, ".karajan"))).toEqual(["board.yml"]);
  });
});

describe("HU-5619: logoutLinear and kj login/logout linear CLI commands", () => {
  it("logoutLinear deletes the stored credentials file and succeeds when already absent", async () => {
    expect(typeof linear.logoutLinear).toBe("function");
    const file = seedCredentials(kjHome, { access_token: ACCESS_VAL, client_id: CLIENT_TEAM });
    const env = { KARAJAN_HOME: kjHome };
    await linear.logoutLinear({ env });
    expect(existsSync(file)).toBe(false);
    await expect(linear.logoutLinear({ env })).resolves.toBeUndefined();
  });

  it("kj login linear (CLI, non-TTY) stops with LINEAR_CLIENT_ID and --client-id instructions when missing", () => {
    const { status, output } = runKjCli(["login", "linear"], { cwd: root, env: { HOME: home, KARAJAN_HOME: kjHome } });
    expect(status).not.toBe(0);
    expect(output).toMatch(/LINEAR_CLIENT_ID/);
    expect(output).toMatch(/kj login linear --client-id/);
  });

  it("kj login linear --help exposes the --client-id flag", () => {
    const { status, output } = runKjCli(["login", "linear", "--help"], { cwd: root, env: { HOME: home, KARAJAN_HOME: kjHome } });
    expect(status).toBe(0);
    expect(output).toMatch(/--client-id/);
  });

  it("kj logout linear (CLI) deletes linear-credentials.json in KARAJAN_HOME and succeeds when absent", () => {
    const file = seedCredentials(kjHome, { access_token: ACCESS_VAL, client_id: CLIENT_TEAM });
    const first = runKjCli(["logout", "linear"], { cwd: root, env: { HOME: home, KARAJAN_HOME: kjHome } });
    expect(first.status).toBe(0);
    expect(existsSync(file)).toBe(false);
    const second = runKjCli(["logout", "linear"], { cwd: root, env: { HOME: home, KARAJAN_HOME: kjHome } });
    expect(second.status).toBe(0);
  });
});
