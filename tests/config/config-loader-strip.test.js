import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";

import { writeConfig, getConfigPath, getProjectConfigPath, getLocalConfigPath } from "../../src/config/loader.js";

// =====================================================================
// KJC-BUG-0036 — `writeConfig` MUST strip runtime-only keys before
// serialising. Two such keys today:
//
//   1. `_deprecated`        — synthesised by the loader on every load
//                             when the user had a deprecated key set.
//                             Pure runtime metadata; persisting it
//                             "fossilises" the deprecation warning so
//                             it keeps firing even after the user
//                             cleans the offending source key.
//
//   2. `sonarqube.enabled`  — wizard-only hint (the init flow uses it
//                             to drive setupSonarQube during install,
//                             but the runtime ignored it from v2.7.4
//                             onwards). Persisting it re-triggers the
//                             deprecation warning on every kj run.
//
// Both bugs were observed during dogfooding 2026-05-07: the global
// kj.config.yml ended up with both keys baked in, making `kj run`
// noisy until cleaned up by hand.
// =====================================================================

let tmp;
let configPath;
let home;

// HU-5561: writeConfig keeps a stripped Sonar secret in the Karajan home, so each test gets its own
// home, never the developer's, and no Sonar env var decides what it keeps.
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kj-writeconfig-strip-"));
  configPath = join(tmp, "kj.config.yml");
  home = join(tmp, "home");
  vi.stubEnv("KARAJAN_HOME", home);
  for (const key of ["KJ_SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(key, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

describe("writeConfig — strip runtime-only keys (KJC-BUG-0036)", () => {
  it("removes the `_deprecated` block before serialising", async () => {
    await writeConfig(configPath, {
      coder: "claude",
      sonarqube: { host: "http://localhost:9000" },
      _deprecated: { sonarqubeEnabledKey: true },
    });
    const onDisk = yaml.load(readFileSync(configPath, "utf8"));
    expect(onDisk._deprecated).toBeUndefined();
    expect(onDisk.sonarqube.host).toBe("http://localhost:9000");
    expect(onDisk.coder).toBe("claude");
  });

  it("removes `sonarqube.enabled` while preserving sister non-secret sonar keys", async () => {
    await writeConfig(configPath, {
      coder: "claude",
      sonarqube: {
        enabled: true,
        host: "http://localhost:9000",
        token: "MARKER_SONAR_HU5557",
        container_name: "kj-sonar",
      },
    });
    const raw = readFileSync(configPath, "utf8");
    const onDisk = yaml.load(raw);
    expect("enabled" in onDisk.sonarqube).toBe(false);
    expect(onDisk.sonarqube.host).toBe("http://localhost:9000");
    expect(onDisk.sonarqube.token).toBeUndefined();
    expect(raw).not.toContain("MARKER_SONAR_HU5557");
    expect(onDisk.sonarqube.container_name).toBe("kj-sonar");
    // HU-5561: the stripped token stays in effect from this test's home, never from the yml.
    expect(JSON.parse(readFileSync(join(home, "sonar-credentials.json"), "utf8"))).toEqual({ token: "MARKER_SONAR_HU5557" });
  });

  it("strips both keys in the same pass when both are present", async () => {
    await writeConfig(configPath, {
      sonarqube: { enabled: false, host: "http://localhost:9000" },
      _deprecated: { sonarqubeEnabledKey: true },
    });
    const onDisk = yaml.load(readFileSync(configPath, "utf8"));
    expect(onDisk._deprecated).toBeUndefined();
    expect("enabled" in onDisk.sonarqube).toBe(false);
    expect(onDisk.sonarqube.host).toBe("http://localhost:9000");
  });

  it("is a no-op when neither key is present (regression pin)", async () => {
    await writeConfig(configPath, {
      coder: "claude",
      sonarqube: { host: "http://localhost:9000" },
      pipeline: { triage: { enabled: true } }, // unrelated `enabled`s survive
    });
    const onDisk = yaml.load(readFileSync(configPath, "utf8"));
    expect(onDisk.coder).toBe("claude");
    expect(onDisk.sonarqube.host).toBe("http://localhost:9000");
    expect(onDisk.pipeline.triage.enabled).toBe(true);
  });

  it("does NOT mutate the caller's config object (purity)", async () => {
    const original = {
      sonarqube: { enabled: true, host: "http://localhost:9000" },
      _deprecated: { sonarqubeEnabledKey: true },
    };
    await writeConfig(configPath, original);
    // The caller still sees the original in-memory hint — it's only
    // the on-disk YAML that gets cleaned.
    expect(original.sonarqube.enabled).toBe(true);
    expect(original._deprecated.sonarqubeEnabledKey).toBe(true);
  });

  it("creates the parent directory when missing", async () => {
    const nestedPath = join(tmp, "deep", "nested", "kj.config.yml");
    await writeConfig(nestedPath, { coder: "claude" });
    expect(existsSync(nestedPath)).toBe(true);
  });

  // HU-5557: no kj.config.yml (global, project, or local) ever receives secrets on write.
  it("strips sonarqube.token, sonarqube.admin_password and sonarcloud.token from global, project and local configs", async () => {
    const repoDir = join(tmp, "repo");
    const targets = [getConfigPath(), getProjectConfigPath(repoDir), getLocalConfigPath(repoDir)];
    const config = {
      coder: "claude",
      sonarqube: { host: "http://localhost:9000", token: "MARKER_SONAR_HU5557", admin_password: "MARKER_ADMIN_HU5557" },
      sonarcloud: { organization: "acme", token: "MARKER_CLOUD_HU5557" },
    };
    for (const target of targets) {
      const res = await writeConfig(target, config);
      const raw = readFileSync(target, "utf8");
      const onDisk = yaml.load(raw);
      expect(res.strippedSecrets, target).toEqual(["sonarqube.token", "sonarqube.admin_password", "sonarcloud.token"]);
      expect(onDisk.sonarqube, target).toEqual({ host: "http://localhost:9000" });
      expect(onDisk.sonarcloud, target).toEqual({ organization: "acme" });
      expect(raw, target).not.toContain("MARKER_SONAR_HU5557");
      expect(raw, target).not.toContain("MARKER_ADMIN_HU5557");
      expect(raw, target).not.toContain("MARKER_CLOUD_HU5557");
    }
    expect(config.sonarqube.token).toBe("MARKER_SONAR_HU5557");
    expect(config.sonarcloud.token).toBe("MARKER_CLOUD_HU5557");
  });

  // KJC-TSK-1234 (ADR 0032): the project config travels with the repo; SonarCloud's token too stays out.
  it("keeps the SonarCloud token out of a project config as well", async () => {
    const projectConfig = join(tmp, "repo", ".karajan", "kj.config.yml");
    // Only sonarcloud.token is a secret path: any other SonarCloud key is kept as written.
    const res = await writeConfig(projectConfig, { coder: "claude", sonarcloud: { organization: "acme", token: "sc_secret", admin_password: "kept" } });
    expect(yaml.load(readFileSync(projectConfig, "utf8")).sonarcloud).toEqual({ organization: "acme", admin_password: "kept" });
    expect(res.strippedSecrets).toEqual(["sonarcloud.token"]);
  });

  it("survives a config without a sonarqube block at all", async () => {
    await writeConfig(configPath, {
      coder: "claude",
      _deprecated: { sonarqubeEnabledKey: true },
    });
    const onDisk = yaml.load(readFileSync(configPath, "utf8"));
    expect(onDisk._deprecated).toBeUndefined();
    expect(onDisk.coder).toBe("claude");
    expect(onDisk.sonarqube).toBeUndefined();
  });
});
