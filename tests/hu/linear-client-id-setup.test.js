// HU-5628 (ADR 0079): choosing Linear as the board (kj init, kj hu backend linear) asks on a TTY
// for the team Linear app client_id when LINEAR_CLIENT_ID and stored client_id are absent, stores it
// in linear-credentials.json of the Karajan home (mode 0600), never writes it to any yml or repo
// file, offers to run kj login linear after saving, and without a TTY does not ask and points to
// LINEAR_CLIENT_ID or kj login linear --client-id <id>.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/wizard.js", () => ({ createWizard: vi.fn(), isTTY: vi.fn(() => false) }));
vi.mock("../../packages/board-linear/src/oauth-login.js", async (importOriginal) => ({
  ...(await importOriginal()),
  loginLinear: vi.fn(async () => ({ expires_at: Date.now() + 3_600_000 })),
}));
vi.mock("../../src/utils/agent-detect.js", () => ({
  detectHostAgent: vi.fn(() => null),
  detectAvailableAgents: vi.fn(async () => [
    { name: "claude", available: true, version: "2.0.0", install: "" },
    { name: "codex", available: true, version: "1.0.0", install: "" },
  ]),
  checkBinary: vi.fn(),
  KNOWN_AGENTS: [],
}));
vi.mock("../../src/commands/init-atril.js", () => ({ installKarajanCommands: vi.fn(() => ({ installed: 0, synced: false })) }));
vi.mock("../../src/utils/ai-trash.js", () => ({ setupAiTrash: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/utils/rulesync-adopt.js", () => ({ offerRulesyncAdoption: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/utils/telemetry.js", () => ({ buildTelemetryPayload: vi.fn(() => ({})), sendTelemetryEvent: vi.fn().mockResolvedValue(undefined) }));

import { readLinearCredentials } from "../../packages/board-linear/src/credentials.js";
import { loginLinear } from "../../packages/board-linear/src/oauth-login.js";
import { huCommand } from "../../src/commands/hu.js";
import { initCommand } from "../../src/commands/init.js";
import { createWizard, isTTY } from "../../src/utils/wizard.js";

const KJ_BIN = resolve(process.cwd(), "bin/kj.js");
const INIT_FLAGS = { global: true, harden: false, ollama: false, rtk: false, squeezr: false, qmd: false, rulesync: false, sonar: false };

// Runtime-built sentinel values with MARKER_ prefix so secret scanners never flag them.
const marker = (...parts) => ["MARKER", ...parts, "HU5628"].join("_");
const [CLIENT_BACKEND, CLIENT_INIT, CLIENT_ENV, CLIENT_STORED] = [
  marker("CLIENT", "BACKEND"), marker("CLIENT", "INIT"), marker("CLIENT", "ENV"), marker("CLIENT", "STORED"),
];

function makeGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

function collectFiles(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, acc);
    else if (entry.isFile()) acc.push({ path: full, content: readFileSync(full, "utf8") });
  }
  return acc;
}

const filesContaining = (dir, needle) => collectFiles(dir).filter((f) => f.content.includes(needle)).map((f) => f.path);
const ymlFilesContaining = (dir, needle) => collectFiles(dir).filter((f) => /\.ya?ml$/i.test(f.path) && f.content.includes(needle)).map((f) => f.path);
const readJsonIfExists = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);

function seedCredentials(dir, data) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "linear-credentials.json");
  writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  return file;
}

function makeScriptedWizard({ boardChoice = "linear", teamKey = "TRI", clientId = "", acceptLogin = false, onLoginConfirm } = {}) {
  const calls = { boardSelects: [], clientIdPrompts: [], loginConfirms: [] };
  const answerText = (question) => {
    const q = String(question ?? "");
    if (/client[\s_-]*id/i.test(q)) { calls.clientIdPrompts.push(q); return clientId; }
    return /team/i.test(q) ? teamKey : "";
  };
  return {
    select: vi.fn(async (question, options = []) => {
      const match = options.find((o) => (typeof o === "string" ? o === boardChoice : o?.value === boardChoice));
      if (match) {
        calls.boardSelects.push({ question: String(question ?? ""), options });
        return typeof match === "string" ? match : match.value;
      }
      const first = options[0];
      return typeof first === "string" ? first : first?.value;
    }),
    confirm: vi.fn(async (question, defaultValue) => {
      const q = String(question ?? "");
      if (/login\s+linear|log\s*in.*linear|sign\s*in.*linear/i.test(q)) {
        calls.loginConfirms.push({ question: q, defaultValue });
        onLoginConfirm?.();
        return acceptLogin;
      }
      return /enable the hu board|accept this panel proposal/i.test(q);
    }),
    ask: vi.fn(async (question) => answerText(question)),
    input: vi.fn(async (question) => answerText(question)),
    close: vi.fn(),
    calls,
  };
}

function runKjCli(args, { cwd, env }) {
  const childEnv = { ...process.env, ...env, NO_UPDATE_NOTIFIER: "1" };
  delete childEnv.LINEAR_CLIENT_ID;
  delete childEnv.LINEAR_API_KEY;
  if (env.LINEAR_CLIENT_ID !== undefined) childEnv.LINEAR_CLIENT_ID = env.LINEAR_CLIENT_ID;
  const res = spawnSync(process.execPath, [KJ_BIN, ...args], { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 15_000 });
  return { status: res.status, output: `${res.stdout ?? ""}\n${res.stderr ?? ""}` };
}

let root, home, kjHome, repo, origCwd;

const runBackendLinear = (env = { HOME: home, KARAJAN_HOME: kjHome }) =>
  huCommand({ config: { projectDir: repo }, action: "backend", args: ["linear"], flags: { team: "TRI" }, deps: { env } });

async function runInitInRepo() {
  const lines = [];
  const rec = (msg) => lines.push(String(msg));
  process.chdir(repo);
  await initCommand({ logger: { debug: rec, info: rec, warn: rec, error: rec }, flags: INIT_FLAGS });
  return lines.join("\n");
}

beforeEach(() => {
  origCwd = process.cwd();
  root = mkdtempSync(join(tmpdir(), "kj-linear-setup-"));
  home = join(root, "home");
  kjHome = join(home, ".karajan");
  repo = makeGitRepo(join(root, "repo"));
  mkdirSync(home, { recursive: true });
  vi.clearAllMocks();
  isTTY.mockReturnValue(false);
  loginLinear.mockResolvedValue({ expires_at: Date.now() + 3_600_000 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("KARAJAN_HOME", kjHome);
  vi.stubEnv("LINEAR_CLIENT_ID", "");
  vi.stubEnv("LINEAR_API_KEY", "");
});

afterEach(() => {
  process.chdir(origCwd);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("HU-5628: kj hu backend linear — team client_id prompt and kj login linear offer", () => {
  it("on a TTY without LINEAR_CLIENT_ID nor stored client_id, saves client_id in KARAJAN_HOME (0600), keeps it out of board.yml/repo, and runs kj login linear when accepted", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    isTTY.mockReturnValue(true);
    let savedBeforeOffer = null;
    let savedBeforeLogin = null;
    const credFile = join(kjHome, "linear-credentials.json");
    const wizard = makeScriptedWizard({
      clientId: `  ${CLIENT_BACKEND}  `,
      acceptLogin: true,
      onLoginConfirm: () => { savedBeforeOffer = readJsonIfExists(credFile); },
    });
    createWizard.mockImplementation(() => wizard);
    loginLinear.mockImplementation(async () => {
      savedBeforeLogin = readJsonIfExists(credFile);
      return { expires_at: Date.now() + 3_600_000 };
    });

    await runBackendLinear();

    expect(wizard.calls.clientIdPrompts).toHaveLength(1);
    expect(savedBeforeOffer).toMatchObject({ client_id: CLIENT_BACKEND });
    expect(wizard.calls.loginConfirms).toHaveLength(1);
    expect(wizard.calls.loginConfirms[0].question).toMatch(/kj login linear/i);
    expect(loginLinear).toHaveBeenCalledTimes(1);
    expect(savedBeforeLogin).toMatchObject({ client_id: CLIENT_BACKEND });
    expect(existsSync(credFile)).toBe(true);
    if (process.platform !== "win32") expect(statSync(credFile).mode & 0o777).toBe(0o600);
    expect(readdirSync(kjHome)).toEqual(["linear-credentials.json"]);
    expect(await readLinearCredentials({ env: { KARAJAN_HOME: kjHome } })).toMatchObject({ client_id: CLIENT_BACKEND });

    const boardYml = readFileSync(join(repo, ".karajan", "board.yml"), "utf8");
    expect(boardYml).toMatch(/backend:\s*linear/);
    expect(boardYml).not.toContain(CLIENT_BACKEND);
    expect(boardYml).not.toMatch(/client[_-]?id/i);
    expect(filesContaining(repo, CLIENT_BACKEND)).toEqual([]);
    expect(ymlFilesContaining(kjHome, CLIENT_BACKEND)).toEqual([]);
  });

  it("keeps the saved client_id (0600) and skips login when the person declines the kj login linear offer", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    isTTY.mockReturnValue(true);
    const wizard = makeScriptedWizard({ clientId: CLIENT_BACKEND, acceptLogin: false });
    createWizard.mockImplementation(() => wizard);

    await runBackendLinear();

    const credFile = join(kjHome, "linear-credentials.json");
    expect(wizard.calls.clientIdPrompts).toHaveLength(1);
    expect(wizard.calls.loginConfirms).toHaveLength(1);
    expect(wizard.calls.loginConfirms[0].question).toMatch(/kj login linear/i);
    expect(loginLinear).not.toHaveBeenCalled();
    expect(existsSync(credFile)).toBe(true);
    if (process.platform !== "win32") expect(statSync(credFile).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(credFile, "utf8"))).toMatchObject({ client_id: CLIENT_BACKEND });
    expect(filesContaining(repo, CLIENT_BACKEND)).toEqual([]);
  });

  it("saves linear-credentials.json in ~/.karajan (mode 0600) when KARAJAN_HOME is unset", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("KARAJAN_HOME", "");
    isTTY.mockReturnValue(true);
    const wizard = makeScriptedWizard({ clientId: CLIENT_BACKEND, acceptLogin: false });
    createWizard.mockImplementation(() => wizard);

    await runBackendLinear({ HOME: home });

    const credFile = join(home, ".karajan", "linear-credentials.json");
    expect(wizard.calls.clientIdPrompts).toHaveLength(1);
    expect(existsSync(credFile)).toBe(true);
    if (process.platform !== "win32") expect(statSync(credFile).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(credFile, "utf8"))).toMatchObject({ client_id: CLIENT_BACKEND });
  });

  it("does not save anything or offer login when blank input is submitted at the client_id prompt", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    isTTY.mockReturnValue(true);
    const wizard = makeScriptedWizard({ clientId: "   ", acceptLogin: true });
    createWizard.mockImplementation(() => wizard);

    await runBackendLinear();

    const out = log.mock.calls.flat().join("\n");
    expect(wizard.calls.clientIdPrompts).toHaveLength(1);
    expect(existsSync(join(kjHome, "linear-credentials.json"))).toBe(false);
    expect(wizard.calls.loginConfirms).toHaveLength(0);
    expect(loginLinear).not.toHaveBeenCalled();
    expect(out).toMatch(/LINEAR_CLIENT_ID/);
    expect(out).toMatch(/kj login linear --client-id/);
  });

  it.each([
    ["LINEAR_CLIENT_ID is exported", { envClient: CLIENT_ENV, seededClient: null, markerVal: CLIENT_ENV }],
    ["linear-credentials.json already holds client_id", { envClient: null, seededClient: CLIENT_STORED, markerVal: CLIENT_STORED }],
  ])("does not ask for client_id on a TTY when %s", async (_label, { envClient, seededClient, markerVal }) => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    if (envClient) vi.stubEnv("LINEAR_CLIENT_ID", envClient);
    const credFile = seededClient ? seedCredentials(kjHome, { client_id: seededClient }) : null;
    isTTY.mockReturnValue(true);
    const wizard = makeScriptedWizard({ clientId: CLIENT_BACKEND, acceptLogin: false });
    createWizard.mockImplementation(() => wizard);

    await runBackendLinear(envClient ? { HOME: home, KARAJAN_HOME: kjHome, LINEAR_CLIENT_ID: envClient } : { HOME: home, KARAJAN_HOME: kjHome });

    expect(wizard.calls.clientIdPrompts).toHaveLength(0);
    if (credFile) expect(JSON.parse(readFileSync(credFile, "utf8"))).toMatchObject({ client_id: seededClient });
    expect(filesContaining(repo, markerVal)).toEqual([]);
    expect(readFileSync(join(repo, ".karajan", "board.yml"), "utf8")).not.toMatch(/client[_-]?id/i);
  });

  it("without a TTY (huCommand), does not ask and says to export LINEAR_CLIENT_ID or run kj login linear --client-id <id>", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    isTTY.mockReturnValue(false);

    await runBackendLinear();

    const out = log.mock.calls.flat().join("\n");
    expect(createWizard).not.toHaveBeenCalled();
    expect(loginLinear).not.toHaveBeenCalled();
    expect(existsSync(join(kjHome, "linear-credentials.json"))).toBe(false);
    expect(out).toMatch(/export\s+LINEAR_CLIENT_ID/i);
    expect(out).toMatch(/kj login linear --client-id/);
  });

  it("without a TTY (CLI: kj hu backend linear), does not ask and prints LINEAR_CLIENT_ID and kj login linear --client-id <id>", () => {
    const { status, output } = runKjCli(["hu", "backend", "linear", "--team", "TRI"], { cwd: repo, env: { HOME: home, KARAJAN_HOME: kjHome } });

    expect(status).toBe(0);
    expect(output).toMatch(/export\s+LINEAR_CLIENT_ID/i);
    expect(output).toMatch(/kj login linear --client-id/);
    expect(existsSync(join(kjHome, "linear-credentials.json"))).toBe(false);
    const boardYml = readFileSync(join(repo, ".karajan", "board.yml"), "utf8");
    expect(boardYml).toMatch(/backend:\s*linear/);
    expect(boardYml).not.toMatch(/client[_-]?id/i);
  });
});

describe("HU-5628: kj init — picking Linear asks for team client_id, never writes it to yml/repo, and offers kj login linear", () => {
  it("saves client_id in linear-credentials.json (0600), keeps it out of board.yml, kj.config.yml and the repo, and runs kj login linear when accepted", async () => {
    isTTY.mockReturnValue(true);
    let savedBeforeOffer = null;
    let savedBeforeLogin = null;
    const credFile = join(kjHome, "linear-credentials.json");
    const wizard = makeScriptedWizard({
      boardChoice: "linear", teamKey: "TRI", clientId: `  ${CLIENT_INIT}  `, acceptLogin: true,
      onLoginConfirm: () => { savedBeforeOffer = readJsonIfExists(credFile); },
    });
    createWizard.mockImplementation(() => wizard);
    loginLinear.mockImplementation(async () => {
      savedBeforeLogin = readJsonIfExists(credFile);
      return { expires_at: Date.now() + 3_600_000 };
    });

    await runInitInRepo();

    expect(wizard.calls.boardSelects.length).toBeGreaterThanOrEqual(1);
    expect(wizard.calls.clientIdPrompts).toHaveLength(1);
    expect(savedBeforeOffer).toMatchObject({ client_id: CLIENT_INIT });
    expect(wizard.calls.loginConfirms).toHaveLength(1);
    expect(wizard.calls.loginConfirms[0].question).toMatch(/kj login linear/i);
    expect(loginLinear).toHaveBeenCalledTimes(1);
    expect(savedBeforeLogin).toMatchObject({ client_id: CLIENT_INIT });
    expect(existsSync(credFile)).toBe(true);
    if (process.platform !== "win32") expect(statSync(credFile).mode & 0o777).toBe(0o600);
    expect(await readLinearCredentials({ env: { KARAJAN_HOME: kjHome } })).toMatchObject({ client_id: CLIENT_INIT });

    const kjConfig = readFileSync(join(kjHome, "kj.config.yml"), "utf8");
    expect(kjConfig).not.toContain(CLIENT_INIT);
    expect(kjConfig).not.toMatch(/client[_-]?id/i);
    const boardYml = readFileSync(join(repo, ".karajan", "board.yml"), "utf8");
    expect(boardYml).toMatch(/backend:\s*linear/);
    expect(boardYml).not.toContain(CLIENT_INIT);
    expect(boardYml).not.toMatch(/client[_-]?id/i);
    expect(filesContaining(repo, CLIENT_INIT)).toEqual([]);
    expect(ymlFilesContaining(kjHome, CLIENT_INIT)).toEqual([]);
  });

  it("keeps the saved client_id (0600) and does not run login when the person declines the kj login linear offer in kj init", async () => {
    isTTY.mockReturnValue(true);
    const wizard = makeScriptedWizard({ boardChoice: "linear", teamKey: "TRI", clientId: CLIENT_INIT, acceptLogin: false });
    createWizard.mockImplementation(() => wizard);

    await runInitInRepo();

    const credFile = join(kjHome, "linear-credentials.json");
    expect(wizard.calls.boardSelects.length).toBeGreaterThanOrEqual(1);
    expect(wizard.calls.clientIdPrompts).toHaveLength(1);
    expect(wizard.calls.loginConfirms).toHaveLength(1);
    expect(wizard.calls.loginConfirms[0].question).toMatch(/kj login linear/i);
    expect(loginLinear).not.toHaveBeenCalled();
    expect(existsSync(credFile)).toBe(true);
    if (process.platform !== "win32") expect(statSync(credFile).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(credFile, "utf8"))).toMatchObject({ client_id: CLIENT_INIT });
    expect(filesContaining(repo, CLIENT_INIT)).toEqual([]);
    expect(ymlFilesContaining(kjHome, CLIENT_INIT)).toEqual([]);
  });

  it.each([
    ["LINEAR_CLIENT_ID is exported", { envClient: CLIENT_ENV, seededClient: null, markerVal: CLIENT_ENV }],
    ["linear-credentials.json already holds client_id", { envClient: null, seededClient: CLIENT_STORED, markerVal: CLIENT_STORED }],
  ])("picking Linear in kj init does not ask for client_id when %s", async (_label, { envClient, seededClient, markerVal }) => {
    if (envClient) vi.stubEnv("LINEAR_CLIENT_ID", envClient);
    if (seededClient) seedCredentials(kjHome, { client_id: seededClient });
    isTTY.mockReturnValue(true);
    const wizard = makeScriptedWizard({ boardChoice: "linear", teamKey: "TRI", clientId: CLIENT_INIT, acceptLogin: false });
    createWizard.mockImplementation(() => wizard);

    await runInitInRepo();

    expect(wizard.calls.boardSelects.length).toBeGreaterThanOrEqual(1);
    expect(wizard.calls.clientIdPrompts).toHaveLength(0);
    expect(filesContaining(repo, markerVal)).toEqual([]);
    expect(ymlFilesContaining(kjHome, markerVal)).toEqual([]);
  });
});
