import { describe, expect, it, vi } from "vitest";
import { createNoOpSummary, handleTeamConfigSetup, loadPersonalConfig, teamRepoNotice } from "../../src/commands/init-team.js";
import { DEFAULTS } from "../../src/config/defaults.js";

const setup = (overrides = {}) => {
  const logger = { info: vi.fn() };
  const askPersonal = vi.fn(async () => ({ coder: "codex" }));
  const write = vi.fn(async () => undefined);
  const params = { config: { coder: "claude" }, configExists: false, interactive: true, configPath: "/home/x/.karajan/kj.config.yml", logger, adoptions: ["policy", "board"], askPersonal, write, ...overrides };
  return { params, logger, askPersonal, write };
};

describe("teamRepoNotice (HU-5403)", () => {
  it("names what the repo adopts in one line", () => {
    expect(teamRepoNotice(["policy", "review rules", "board", "git hooks"])).toBe(
      "This repo is already set up for Karajan by its team: adopting policy, review rules, board, git hooks.",
    );
  });

  it("without adoptions, says only that the team set it up", () => {
    expect(teamRepoNotice([])).toBe("This repo is already set up for Karajan by its team.");
  });
});

describe("loadPersonalConfig (HU-5403)", () => {
  it("puts the member's global file over the defaults", async () => {
    const config = await loadPersonalConfig({ loadGlobal: async () => ({ coder: "codex" }) });
    expect([config.coder, config.reviewer]).toEqual(["codex", DEFAULTS.reviewer]);
  });

  it("without global settings it is the defaults, and changing it leaves DEFAULTS untouched", async () => {
    const before = structuredClone(DEFAULTS);
    const config = await loadPersonalConfig({ loadGlobal: async () => ({}) });
    expect(config).toEqual(before);
    config.roles.coder.provider = "x";
    expect(DEFAULTS).toEqual(before);
  });
});

describe("handleTeamConfigSetup (HU-5403)", () => {
  it("with a personal config, asks nothing and writes nothing", async () => {
    const { params, logger, askPersonal, write } = setup({ configExists: true });
    await handleTeamConfigSetup(params);
    expect(logger.info.mock.calls.map(([line]) => line)).toEqual([
      "This repo is already set up for Karajan by its team: adopting policy, board.",
      "Using your personal config (/home/x/.karajan/kj.config.yml): nothing to ask.",
    ]);
    expect(askPersonal).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("interactive without a personal config, asks the personal choices and writes their result", async () => {
    const { params, logger, askPersonal, write } = setup();
    await handleTeamConfigSetup(params);
    expect(askPersonal).toHaveBeenCalledWith(params.config, logger);
    expect(write).toHaveBeenCalledWith(params.configPath, { coder: "codex" });
    expect(logger.info).toHaveBeenLastCalledWith(`Created ${params.configPath}`);
  });

  it("non-interactive without a personal config, writes the defaults without asking", async () => {
    const { params, askPersonal, write } = setup({ interactive: false });
    await handleTeamConfigSetup(params);
    expect(askPersonal).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledWith(params.configPath, params.config);
  });
});

describe("createNoOpSummary (HU-5411)", () => {
  it("prints the noted steps in one line, in order", () => {
    const summary = createNoOpSummary();
    summary.note("RTK");
    summary.note("Karajan's commands");
    const logger = { info: vi.fn() };
    summary.flush(logger);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith("Already in place: RTK, Karajan's commands.");
  });

  it("prints nothing when no step was noted", () => {
    const logger = { info: vi.fn() };
    createNoOpSummary().flush(logger);
    expect(logger.info).not.toHaveBeenCalled();
  });
});
