// HU-5904: board sync refuses an ambiguous local card id without writing any board,
// and pins the clone's declared GitHub identity (pinGhIdentity) before writing to GitHub.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { nextCommand } from "../../src/commands/next.js";
import { syncCardBoard } from "../../src/hu/board-sync.js";
import { loadPlan, savePlan } from "../../src/plan/plan-store.js";

const PR_URL = "https://github.com/acme/app/pull/5904";
const MERGED_PR = { state: "merged", number: 5904, url: PR_URL, mergedAt: "2026-12-20T01:00:00Z" };
const GH_AUTH_MARKER = "MARKER_GH_AUTH_DECLARED_HU5904";
const GITHUB_CFG = { backend: "github", repo: "acme/app" };
const LOCAL_CFG = { backend: "local" };
const LINEAR_CFG = {
  backend: "linear",
  linear: { team: "ENG", label: "kj:hu", states: { pending: "Todo", running: "In Progress", done: "Done", failed: "Canceled", skipped: "Backlog" } },
};
const PG_CONFIG = { state_backend: "planning-game", planning_game: { enabled: true, project: "KJC" } };

let dir, plansDir, ghDir, binDir, ghLog, headHash, logger;
let env0;

const mkTmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const put = (rel, body) => {
  fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};
const git = (...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], {
    env: isolatedGitEnv(),
    encoding: "utf8",
  });
const makeManager = () => ({ move: vi.fn(async (id, status) => ({ short_id: id, status })) });
const seedPlan = (planId, hus, createdAt = "2026-12-20T00:00:00Z") =>
  savePlan(dir, { planId, version: 2, createdAt, hus });
const declareIdentity = (ghUser) =>
  put(".karajan/identity.local.yml", `gh_user: ${ghUser}\ngit_email: dev@example.test\n`);
const writeHosts = (activeUser) =>
  fs.writeFileSync(
    path.join(ghDir, "hosts.yml"),
    `github.com:\n    users:\n        declared-dev:\n        other-account:\n    user: ${activeUser}\n    git_protocol: ssh\n`,
  );
const installFakeGh = ({ authValue = null } = {}) => {
  const ghBin = path.join(binDir, "gh");
  const script = [
    "#!/bin/sh",
    `printf '%s\\n' "$*" >> '${ghLog}'`,
    'if [ "$1" = "auth" ] && [ "$2" = "token" ]; then',
    authValue
      ? `  case "$*" in *"--user declared-dev"*) printf '%s\\n' '${authValue}'; exit 0 ;; esac`
      : "  :",
    "  exit 1",
    "fi",
    "printf '[]\\n'",
    "exit 0",
  ].join("\n");
  fs.writeFileSync(ghBin, `${script}\n`, { mode: 0o755 });
  process.env.PATH = `${binDir}${path.delimiter}${env0.PATH ?? ""}`;
};
const mergedPrRunner = (cardId) =>
  vi.fn(async () => JSON.stringify({
    state: "MERGED",
    number: 5904,
    url: PR_URL,
    mergedAt: "2026-12-20T01:00:00Z",
    title: `feat: MARKER_PR_HU5904 (${cardId})`,
    body: "",
    commits: [{
      oid: headHash,
      messageHeadline: "feat: MARKER_COMMIT_HU5904",
      messageBody: "",
      authoredDate: "2026-12-20T00:30:00Z",
      authors: [{ name: "tester" }],
    }],
  }));

beforeEach(() => {
  env0 = {
    KJ_PLANS_DIR: process.env.KJ_PLANS_DIR,
    PATH: process.env.PATH,
    GH_TOKEN: process.env.GH_TOKEN,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
  };
  dir = mkTmp("kj-hu5904-repo-");
  plansDir = mkTmp("kj-hu5904-plans-");
  ghDir = mkTmp("kj-hu5904-gh-");
  binDir = mkTmp("kj-hu5904-bin-");
  ghLog = path.join(ghDir, "gh-calls.log");
  process.env.KJ_PLANS_DIR = plansDir;
  process.env.GH_CONFIG_DIR = ghDir;
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  logger = createNoopLoggerWithContext();

  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("README.md", "MARKER_BASE_HU5904\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "feat/HU-5904-board-sync-identity");
  put("src.js", "export const MARKER_CODE_HU5904 = 1;\n");
  git("add", "src.js");
  git("commit", "-qm", "feat: MARKER_COMMIT_HU5904");
  headHash = git("rev-parse", "HEAD").trim();
});

afterEach(() => {
  for (const [k, v] of Object.entries(env0)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.restoreAllMocks();
  for (const tmp of [dir, plansDir, ghDir, binDir]) fs.rmSync(tmp, { recursive: true, force: true });
});

describe("AC1: ambiguous local short id is refused without writing any board (HU-5904)", () => {
  it("kj next --card <short id> on a merged PR writes no local plan, names both candidates and asks for the canonical id", async () => {
    await seedPlan("p-5904-a", [{ id: "hu_plan_a_001", short_id: "HU-5904", title: "MARKER_CARD_A", status: "running" }], "2026-12-20T00:01:00Z");
    await seedPlan("p-5904-b", [{ id: "hu_plan_b_001", short_id: "HU-5904", title: "MARKER_CARD_B", status: "pending" }], "2026-12-20T00:02:00Z");
    const lines = [];
    const next = await nextCommand({ config: { projectDir: dir }, flags: { card: "HU-5904", base: "main" }, log: (l) => lines.push(l), runGh: mergedPrRunner("HU-5904") });
    const planA = await loadPlan(dir, "p-5904-a");
    const planB = await loadPlan(dir, "p-5904-b");
    const output = lines.join("\n");

    expect(next.state).toBe("merged");
    expect(planA.hus[0].status).toBe("running");
    expect(planA.hus[0].card_state).toBeUndefined();
    expect(planA.hus[0].pr).toBeUndefined();
    expect(planB.hus[0].status).toBe("pending");
    expect(planB.hus[0].card_state).toBeUndefined();
    expect(planB.hus[0].pr).toBeUndefined();
    expect(next.warning).toMatch(/ambiguous/i);
    expect(next.warning).toContain("hu_plan_a_001");
    expect(next.warning).toContain("hu_plan_b_001");
    expect(next.warning).toMatch(/full id|canonical/i);
    expect(output).toContain("hu_plan_a_001");
    expect(output).toContain("hu_plan_b_001");
  });

  it("when another board is active beside the HU Board, an ambiguous local short id writes no board at all", async () => {
    await seedPlan("p-0104-a", [{ id: "hu_legacy_a_001", short_id: "HU-0104", title: "MARKER_LEGACY_A", status: "running" }], "2026-12-20T00:01:00Z");
    await seedPlan("p-0104-b", [{ id: "hu_legacy_b_001", short_id: "HU-0104", title: "MARKER_LEGACY_B", status: "pending" }], "2026-12-20T00:02:00Z");
    const [github, planningGame] = [makeManager(), makeManager()];
    const deps = { boardConfig: async () => GITHUB_CFG, loadManager: vi.fn(async () => github), planningGame };
    const res = await syncCardBoard({ projectDir: dir, cardId: "HU-0104", state: "merged", base: "main", pr: MERGED_PR, config: PG_CONFIG, logger, deps });
    const planA = await loadPlan(dir, "p-0104-a");
    const planB = await loadPlan(dir, "p-0104-b");
    const warnings = res.warnings.join("\n");

    expect(res.blocked).toBe(false);
    expect(planningGame.move).not.toHaveBeenCalled();
    expect(github.move).not.toHaveBeenCalled();
    expect(planA.hus[0].status).toBe("running");
    expect(planB.hus[0].status).toBe("pending");
    expect(warnings).toMatch(/ambiguous/i);
    expect(warnings).toContain("hu_legacy_a_001");
    expect(warnings).toContain("hu_legacy_b_001");
    expect(warnings).toMatch(/full id|canonical/i);
  });

  it("passing the canonical id disambiguates across plans and moves only that card", async () => {
    await seedPlan("p-5904-a", [{ id: "hu_plan_a_001", short_id: "HU-5904", title: "MARKER_CARD_A", status: "running" }], "2026-12-20T00:01:00Z");
    await seedPlan("p-5904-b", [{ id: "hu_plan_b_001", short_id: "HU-5904", title: "MARKER_CARD_B", status: "pending" }], "2026-12-20T00:02:00Z");
    const res = await syncCardBoard({ projectDir: dir, cardId: "hu_plan_b_001", state: "merged", base: "main", pr: MERGED_PR, config: {}, logger, deps: { boardConfig: async () => LOCAL_CFG } });
    const planA = await loadPlan(dir, "p-5904-a");
    const planB = await loadPlan(dir, "p-5904-b");

    expect(res.warnings).toEqual([]);
    expect(planA.hus[0].status).toBe("running");
    expect(planA.hus[0].card_state).toBeUndefined();
    expect(planB.hus[0].status).toBe("done");
    expect(planB.hus[0].card_state).toBe("merged");
    expect(planB.hus[0].pr).toMatchObject({ number: 5904, url: PR_URL });
    expect(planB.hus[0].commits).toEqual(expect.arrayContaining([expect.objectContaining({ hash: headHash })]));
  });
});

describe("AC2: GitHub board sync pins the declared identity and warns without blocking on pin failure (HU-5904)", () => {
  it("pins the declared gh account before writing to GitHub when another account is active", async () => {
    writeHosts("other-account");
    declareIdentity("declared-dev");
    installFakeGh({ authValue: GH_AUTH_MARKER });
    let seenGhAuth;
    const github = {
      move: vi.fn(async (id, status) => {
        seenGhAuth = process.env.GH_TOKEN;
        return { short_id: id, status };
      }),
    };
    const deps = { boardConfig: async () => GITHUB_CFG, loadManager: vi.fn(async () => github) };
    const res = await syncCardBoard({ projectDir: dir, cardId: "HU-5904", state: "approved", config: {}, logger, deps });

    expect(res.blocked).toBe(false);
    expect(res.warnings).toEqual([]);
    expect(github.move).toHaveBeenCalledWith("HU-5904", "running", expect.objectContaining({ state: "approved" }));
    expect(seenGhAuth).toBe(GH_AUTH_MARKER);
  });

  it("when pinGhIdentity fails, skips GitHub write, warns naming GitHub, blocks no step and still moves other active boards", async () => {
    writeHosts("other-account");
    declareIdentity("declared-dev");
    installFakeGh({ authValue: null });
    const [github, planningGame] = [makeManager(), makeManager()];
    const deps = { boardConfig: async () => GITHUB_CFG, loadManager: vi.fn(async () => github), planningGame };
    const res = await syncCardBoard({ projectDir: dir, cardId: "HU-5904", state: "code_written", config: PG_CONFIG, logger, deps });

    expect(res.blocked).toBe(false);
    expect(github.move).not.toHaveBeenCalled();
    expect(planningGame.move).toHaveBeenCalledWith("HU-5904", "running", expect.objectContaining({ state: "code_written" }));
    expect(res.warnings).toEqual([expect.stringMatching(/github/i)]);
    expect(res.warnings[0]).toMatch(/declared-dev|no login/i);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/github/i));
  });

  it("kj next --card <id> on a merged PR with a failed GitHub pin does not block and warns naming GitHub without writing", async () => {
    put(".karajan/board.yml", "backend: github\nrepo: acme/app\n");
    writeHosts("other-account");
    declareIdentity("declared-dev");
    installFakeGh({ authValue: null });
    const lines = [];
    const next = await nextCommand({ config: { projectDir: dir }, flags: { card: "HU-5904", base: "main" }, log: (l) => lines.push(l), runGh: mergedPrRunner("HU-5904") });
    const ghCalls = fs.existsSync(ghLog) ? fs.readFileSync(ghLog, "utf8") : "";

    expect(next.state).toBe("merged");
    expect(next.warning).toMatch(/github/i);
    expect(next.warning).toMatch(/declared-dev|no login/i);
    expect(lines.join("\n")).toMatch(/github/i);
    expect(ghCalls).toMatch(/auth token/);
    expect(ghCalls).not.toMatch(/issue /);
  });
});

describe("AC3: every other case keeps HU-5834 board sync behavior (HU-5904)", () => {
  it("unique local card on kj next --card <id> moves to done with PR and commits without requiring a gh login", async () => {
    declareIdentity("declared-dev");
    installFakeGh({ authValue: null });
    await seedPlan("p-5904", [{ id: "hu_5904", short_id: "HU-5904", title: "MARKER_UNIQUE_LOCAL", status: "running" }]);
    const next = await nextCommand({ config: { projectDir: dir }, flags: { card: "HU-5904", base: "main" }, log: () => {}, runGh: mergedPrRunner("HU-5904") });
    const hu = (await loadPlan(dir, "p-5904")).hus[0];

    expect(next.state).toBe("merged");
    expect(next.warning).toBeNull();
    expect(hu.status).toBe("done");
    expect(hu.card_state).toBe("merged");
    expect(hu.pr).toMatchObject({ number: 5904, url: PR_URL });
    expect(hu.commits).toEqual(expect.arrayContaining([expect.objectContaining({ hash: headHash })]));
  });

  it("legacy local card on a GitHub repo and Linear board moves do not invoke GitHub pinning", async () => {
    declareIdentity("declared-dev");
    installFakeGh({ authValue: null });
    await seedPlan("p-0104", [{ id: "hu_0104", short_id: "HU-0104", title: "MARKER_LEGACY_LOCAL", status: "pending" }]);
    const [github, linear] = [makeManager(), makeManager()];
    const legacyRes = await syncCardBoard({
      projectDir: dir, cardId: "HU-0104", state: "code_written", config: {}, logger,
      deps: { boardConfig: async () => GITHUB_CFG, loadManager: vi.fn(async () => github) },
    });
    const linearRes = await syncCardBoard({
      projectDir: dir, cardId: "ENG-42", state: "approved", config: {}, logger,
      deps: { boardConfig: async () => LINEAR_CFG, loadManager: vi.fn(async () => linear) },
    });
    const legacyHu = (await loadPlan(dir, "p-0104")).hus[0];
    const ghCalls = fs.existsSync(ghLog) ? fs.readFileSync(ghLog, "utf8") : "";

    expect(legacyRes.warnings).toEqual([]);
    expect(legacyHu).toMatchObject({ status: "running", card_state: "code_written" });
    expect(github.move).not.toHaveBeenCalled();
    expect(linearRes.warnings).toEqual([]);
    expect(linear.move).toHaveBeenCalledWith("ENG-42", "running", expect.objectContaining({ state: "approved" }));
    expect(ghCalls).toBe("");
  });

  it("GitHub board without a declared clone identity still moves cleanly as HU-5834 left it", async () => {
    const github = makeManager();
    const deps = { boardConfig: async () => GITHUB_CFG, loadManager: vi.fn(async () => github) };
    const res = await syncCardBoard({ projectDir: dir, cardId: "HU-5904", state: "approved", config: {}, logger, deps });

    expect(res.blocked).toBe(false);
    expect(res.warnings).toEqual([]);
    expect(github.move).toHaveBeenCalledWith("HU-5904", "running", expect.objectContaining({ state: "approved" }));
  });
});
