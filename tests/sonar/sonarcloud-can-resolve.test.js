// HU-5656: with SonarCloud enabled, whether a project key can be resolved depends only on the key written, never on the git remote.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));

import { runCommand } from "../../src/utils/process.js";
import { canResolveSonarProjectKey, resolveSonarProjectKey } from "../../src/sonar/project-key.js";
import { resolveSonarTarget } from "../../src/sonar/config-resolver.js";
import { requiredSonarcloudSetting } from "../../src/sonar/sonarcloud.js";
beforeEach(() => { vi.clearAllMocks(); runCommand.mockResolvedValue({ exitCode: 0, stdout: "git@github.com:Acme/Repo.git\n", stderr: "" }); });
describe("canResolveSonarProjectKey with SonarCloud (HU-5656)", () => {
  it("is true with sonarcloud.project_key or options.projectKey, without probing git", async () => {
    expect(await canResolveSonarProjectKey({ sonarcloud: { enabled: true, project_key: " Acme_Repo " } })).toBe(true);
    expect(await canResolveSonarProjectKey({ sonarcloud: { enabled: true } }, { projectKey: "Acme_Repo" })).toBe(true);
    expect(runCommand).not.toHaveBeenCalled();
  });
  it("is false with no SonarCloud key even when a remote and a SonarQube key exist", async () => {
    const config = { sonarqube: { project_key: "sq-key" }, sonarcloud: { enabled: true, project_key: "   " } };
    expect(await canResolveSonarProjectKey(config)).toBe(false);
    expect(runCommand).not.toHaveBeenCalled();
  });
  it("is false for a non-string project key, the same one the resolver rejects", async () => {
    const config = { sonarcloud: { enabled: true, project_key: "Acme_Repo" } };
    expect(await canResolveSonarProjectKey({ sonarcloud: { enabled: true, project_key: 42 } })).toBe(false);
    expect(await canResolveSonarProjectKey(config, { projectKey: 42 })).toBe(false);
    await expect(resolveSonarProjectKey(config, { projectKey: 42 })).rejects.toThrow(/sonarcloud\.project_key/);
  });
  it.each(["Acme_App -javaagent:/usr/src/payload.jar", "-Dsonar.verbose", "'Acme'", "1234", "Acmé"])("is false for the key %j, the same one the resolver rejects naming the key, never the value", async (bad) => {
    const config = { sonarcloud: { enabled: true, organization: "AcmeOrg", project_key: "Acme_Repo" } }, names = (key) => (err) => err.message.includes(`sonarcloud.${key}`) && !err.message.includes(String(bad));
    expect([await canResolveSonarProjectKey({ sonarcloud: { enabled: true, project_key: bad } }), await canResolveSonarProjectKey(config, { projectKey: bad })]).toEqual([false, false]);
    await expect(resolveSonarProjectKey(config, { projectKey: bad })).rejects.toSatisfy(names("project_key"));
    await expect(resolveSonarTarget({ sonarcloud: { ...config.sonarcloud, organization: bad } })).rejects.toSatisfy(names("organization"));
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("keeps the SonarQube answer when SonarCloud is not enabled", async () => {
    expect(await canResolveSonarProjectKey({ sonarcloud: { enabled: false } })).toBe(true);
    expect(runCommand).toHaveBeenCalledTimes(1);
  });
});

describe("requiredSonarcloudSetting (HU-5656)", () => {
  it("returns the trimmed value and fails naming the key for a blank or non-string one", () => {
    expect(requiredSonarcloudSetting("  AcmeOrg ", "sonarcloud.organization")).toBe("AcmeOrg");
    expect(() => requiredSonarcloudSetting(42, "sonarcloud.organization")).toThrow(/sonarcloud\.organization/);
  });
});
