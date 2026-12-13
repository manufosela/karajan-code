// HU-5657: kj names the current branch to SonarCloud on every analysis and read, whatever kj's own base branch is:
// SonarCloud files it under its main branch only when that is the name, so kj never guesses which branch that is.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/process.js", async (importOriginal) => ({ runCommand: vi.fn((await importOriginal()).runCommand) }));
const { runCommand } = await import("../../src/utils/process.js");
const { sonarcloudQuery, sonarcloudScope } = await import("../../src/sonar/sonarcloud-scope.js");

const config = (extra = {}) => ({ projectDir: "/repo", ...extra, sonarcloud: { enabled: true, organization: "acme.org", project_key: "acme_app" } });
const headIs = (stdout, exitCode = 0) => runCommand.mockResolvedValue({ exitCode, stdout, stderr: "" });

describe("the branch kj names to SonarCloud (HU-5657)", () => {
  beforeEach(() => { runCommand.mockReset(); });

  it.each([
    ["kj's base branch, which is not SonarCloud's main branch", "develop", { base_branch: "develop" }],
    ["the default base branch", "main", {}],
    ["a feature branch", "feat/a+b", { base_branch: "main" }],
  ])("is the current one on %s, for the scan and for every read", async (_case, branch, extra) => {
    headIs(`refs/heads/${branch}\n`);
    expect(await sonarcloudScope(config(extra))).toEqual({ organization: "acme.org", branch });
    expect(await sonarcloudQuery(config(extra))).toBe(`&organization=acme.org&branch=${encodeURIComponent(branch)}`);
    expect(runCommand).toHaveBeenCalledWith("git", ["symbolic-ref", "--quiet", "HEAD"], { cwd: "/repo" });
  });

  it.each([["a detached HEAD", "", 1], ["a directory that is not a git repo", "", 128], ["a HEAD on a tag, not a branch", "refs/tags/release\n", 0]])("is refused on %s", async (_case, stdout, exitCode) => {
    headIs(stdout, exitCode);
    await expect(sonarcloudScope(config())).rejects.toThrow("kj cannot tell the current branch (detached HEAD or not a git repo), so it would analyse over SonarCloud's main branch; check out a branch first.");
  });

  it("is the plain name of a branch a tag shares, never git's disambiguated heads/<name>", async () => {
    const cwd = mkdtempSync(`${tmpdir()}/kj-hu5657-scope-`);
    for (const args of [["init", "-b", "release"], ["commit", "--allow-empty", "-m", "init"], ["tag", "release"]]) await runCommand("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
    await expect(sonarcloudScope(config({ projectDir: cwd }))).resolves.toEqual({ organization: "acme.org", branch: "release" }).finally(() => rmSync(cwd, { recursive: true, force: true }));
  });
});
