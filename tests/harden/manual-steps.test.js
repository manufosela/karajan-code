// HU-5471 (ADR 0075): the helper behind the manual-step lines of kj harden and kj init.
import { describe, expect, it, vi } from "vitest";
import { manualStepsLines, printManualSteps } from "../../src/harden/manual-steps.js";

const remote = (stdout, exitCode = 0) => vi.fn(async () => ({ exitCode, stdout, stderr: "" }));

describe("manualStepsLines (HU-5471)", () => {
  it("links the repo's own Actions settings when origin is on GitHub", async () => {
    const run = remote("https://github.com/acme/app.git\n");
    const lines = await manualStepsLines({ projectDir: "/repo", run });
    expect(run).toHaveBeenCalledWith("git", ["-C", "/repo", "remote", "get-url", "origin"]);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("https://github.com/settings/personal-access-tokens");
    expect(lines[2]).toContain("https://github.com/acme/app/settings/actions");
  });

  it("falls back to a placeholder link when origin is missing, not on GitHub or git fails", async () => {
    for (const run of [remote("", 2), remote("git@gitlab.com:acme/app.git"), vi.fn(async () => { throw new Error("no git"); })]) {
      const [, , policy] = await manualStepsLines({ projectDir: "/repo", run });
      expect(policy).toContain("https://github.com/<owner>/<repo>/settings/actions");
    }
  });

  it("prints every line as info, never as a warning", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    await printManualSteps({ projectDir: "/repo", logger, run: remote("git@github.com:acme/app.git") });
    expect(logger.info).toHaveBeenCalledTimes(3);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
