// HU-7: on ARM64 the SonarQube server being up is not enough. Without the native
// sonar-scanner every scan runs the amd64 image emulated, so install-tools asks for it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const machine = vi.hoisted(() => ({ managers: ["brew"], serverUp: true, ran: [] }));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal()),
  execFile: vi.fn((bin, args, _opts, done) => {
    const answer = (stdout) => done(null, { stdout, stderr: "" });
    if (bin === "docker" && args[0] === "ps") return answer(machine.serverUp ? "karajan-sonarqube\n" : "");
    if (args[0] === "--version" || args[0] === "version") return machine.managers.includes(bin) ? answer("1.0.0") : done(new Error("ENOENT"));
    machine.ran.push([bin, ...args].join(" "));
    return answer("");
  }),
}));
vi.mock("../../src/config.js", () => ({ loadConfig: vi.fn() }));

import { loadConfig } from "../../src/config.js";
import { installToolsCommand } from "../../src/commands/install-tools.js";
import { resetPackageManagerCache } from "../../src/utils/install-hints.js";

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const said = () => [...logger.info.mock.calls, ...logger.warn.mock.calls].flat().join("\n");

const installSonar = ({ arch = "arm64", bin = null, ...opts } = {}) =>
  installToolsCommand({ only: "sonar", yes: true, logger, scannerDeps: { arch, findNativeSonarScanner: async () => bin }, ...opts });

describe("kj install-tools — the native sonar-scanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPackageManagerCache();
    Object.assign(machine, { managers: ["brew"], serverUp: true, ran: [] });
    loadConfig.mockResolvedValue({ config: {} });
  });

  it("on ARM64 without it, says it is missing and installs it with the server already up", async () => {
    const { results, exitCode } = await installSonar();
    expect(results).toEqual([
      { tool: "sonar", action: "already-installed" },
      { tool: "sonar-scanner", action: "installed", command: "brew install sonar-scanner", manager: "brew" },
    ]);
    expect(machine.ran).toEqual(["brew install sonar-scanner"]);
    expect(said()).toMatch(/sonar-scanner: .*not found on PATH.*emulated/);
    expect(exitCode).toBe(0);
  });

  it("asks for it also when the server is not up yet", async () => {
    machine.serverUp = false;
    const { results } = await installSonar({ dryRun: true });
    expect(results.map((r) => [r.tool, r.action])).toEqual([["sonar", "manual"], ["sonar-scanner", "dry-run"]]);
  });

  it("dry-run plans the command and installs nothing", async () => {
    const { results } = await installSonar({ dryRun: true });
    expect(results[1]).toMatchObject({ tool: "sonar-scanner", action: "dry-run", command: "brew install sonar-scanner" });
    expect(machine.ran).toEqual([]);
  });

  it("without a known package manager, leaves the manual URL pending", async () => {
    machine.managers = [];
    const { pending, exitCode } = await installSonar();
    expect(pending.map((r) => r.tool)).toEqual(["sonar-scanner"]);
    expect(exitCode).toBe(3);
    expect(said()).toMatch(/see https:\/\/docs\.sonarsource\.com\//);
    expect(said()).not.toMatch(/brew/);
  });

  it("asks nothing with the binary, on x64 or with docker forced in the config", async () => {
    const serverOnly = [{ tool: "sonar", action: "already-installed" }];
    expect((await installSonar({ bin: "/opt/homebrew/bin/sonar-scanner" })).results).toEqual(serverOnly);
    expect((await installSonar({ arch: "x64" })).results).toEqual(serverOnly);
    expect(loadConfig).not.toHaveBeenCalled();

    loadConfig.mockResolvedValue({ config: { sonarqube: { scanner: { command: "docker" } } } });
    expect((await installSonar()).results).toEqual(serverOnly);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("a config that cannot be read is said, and the scanner is still offered", async () => {
    loadConfig.mockRejectedValue(new Error("no global config exists"));
    const { results } = await installSonar({ dryRun: true });
    expect(results[1]).toMatchObject({ tool: "sonar-scanner", action: "dry-run" });
    expect(said()).toMatch(/no global config exists/);
  });

  it("other tools do not bring it in", async () => {
    const { results } = await installSonar({ only: "git", dryRun: true });
    expect(results.map((r) => r.tool)).toEqual(["git"]);
  });
});
