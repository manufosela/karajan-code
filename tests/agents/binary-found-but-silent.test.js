import { describe, expect, it, vi, beforeEach } from "vitest";
import { checkBinary } from "../../src/utils/agent-detect.js";
import { getBinaryChecks } from "../../src/checks/binaries.js";
import { runCommand } from "../../src/utils/process.js";
import { resolveBin } from "../../src/agents/resolve-bin.js";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));
vi.mock("../../src/agents/resolve-bin.js", () => ({ resolveBin: vi.fn() }));

const TIMEOUT = { exitCode: 143, stdout: "", stderr: "Command timed out after 5000ms", timedOut: true };
const SPAWN_ERROR = { exitCode: 1, stdout: "", stderr: "spawn git ENOENT", spawnError: "ENOENT" };

const resolvesTo = (dir) => resolveBin.mockImplementation((name) => `${dir}${name}`);
const detect = (name) => getBinaryChecks().find((c) => c.name === name).detect({ config: {} });

beforeEach(() => {
  vi.resetAllMocks();
  resolvesTo("/usr/bin/");
});

describe("checkBinary reports why the version probe failed", () => {
  it("says a resolved binary timed out", async () => {
    runCommand.mockResolvedValue(TIMEOUT);
    expect(await checkBinary("git")).toMatchObject({
      ok: false, found: true, reason: "timed out after 5000ms", path: "/usr/bin/git",
    });
  });

  it("marks an unresolved binary as not found and keeps the spawn error", async () => {
    resolvesTo("");
    runCommand.mockResolvedValue(SPAWN_ERROR);
    expect(await checkBinary("git")).toMatchObject({ ok: false, found: false, reason: "ENOENT: spawn git ENOENT" });
  });

  it("gives the exit code and the first non-empty stderr line", async () => {
    runCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "\n  broken install  \nstack trace" });
    expect((await checkBinary("git")).reason).toBe("exited with 1: broken install");
  });

  it("leaves a successful probe without a reason", async () => {
    runCommand.mockResolvedValue({ exitCode: 0, stdout: "git version 2.43.0\n", stderr: "" });
    const result = await checkBinary("git");
    expect(result).toEqual({ ok: true, found: true, version: "git version 2.43.0", path: "/usr/bin/git" });
  });
});

describe("doctor binary checks", () => {
  it.each(["git", "docker", "agent:claude", "audit-tool:semgrep"])(
    "%s says it was found but did not answer",
    async (name) => {
      const bin = name.split(":").at(-1);
      runCommand.mockResolvedValue(TIMEOUT);
      const result = await detect(name);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain(`Found at /usr/bin/${bin}, but "${bin} --version" timed out after 5000ms`);
    },
  );

  it("still says Not found for an unresolved binary", async () => {
    resolvesTo("");
    runCommand.mockResolvedValue(SPAWN_ERROR);
    expect((await detect("git")).detail).toBe("Not found");
  });
});
