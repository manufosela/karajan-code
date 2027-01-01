import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));

import { fetchOriginBase } from "../../src/hu/base-fetch.js";
import { runCommand } from "../../src/utils/process.js";

const projectDir = "/tmp/MARKER_PROJECT_HU6384";
const success = { exitCode: 0, stdout: "", stderr: "" };

beforeEach(() => vi.resetAllMocks());

describe("fetchOriginBase", () => {
  it("fetches the requested branch into its tracking ref", async () => {
    runCommand.mockResolvedValue(success);

    const result = await fetchOriginBase({ projectDir, base: "feature/other" });

    expect(result).toEqual({ fetched: true, reason: null, missingOnOrigin: false });
    expect(runCommand).toHaveBeenNthCalledWith(2, "git", [
      "-C", projectDir, "fetch", "-q", "origin",
      "+refs/heads/feature/other:refs/remotes/origin/feature/other",
    ], expect.any(Object));
  });

  it("returns the reason when the remote cannot be reached", async () => {
    runCommand.mockResolvedValueOnce(success).mockResolvedValueOnce({
      exitCode: 128, stdout: "", stderr: "fatal: MARKER_REMOTE_HU6384 does not exist\n",
    });

    const result = await fetchOriginBase({ projectDir, base: "main" });

    expect(result.fetched).toBe(false);
    expect(result.missingOnOrigin).toBe(false);
    expect(result.reason).toContain("MARKER_REMOTE_HU6384 does not exist");
  });

  it("distinguishes a branch missing on origin", async () => {
    runCommand.mockResolvedValueOnce(success).mockResolvedValueOnce({
      exitCode: 128, stdout: "", stderr: "fatal: couldn't find remote ref refs/heads/MARKER_BRANCH_HU6384\n",
    });

    const result = await fetchOriginBase({ projectDir, base: "MARKER_BRANCH_HU6384" });

    expect(result.fetched).toBe(false);
    expect(result.missingOnOrigin).toBe(true);
    expect(result.reason).toContain("MARKER_BRANCH_HU6384");
  });

  it("does not fetch or report a failure when origin is absent", async () => {
    runCommand.mockResolvedValueOnce({ exitCode: 2, stdout: "", stderr: "No such remote" });

    const result = await fetchOriginBase({ projectDir, base: "main" });

    expect(result).toEqual({ fetched: false, reason: null, missingOnOrigin: false });
    expect(runCommand).toHaveBeenCalledTimes(1);
  });
});
