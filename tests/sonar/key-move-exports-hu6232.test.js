import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { derivedSonarqubeKeys, resolveSonarqubeProjectKey } from "../../src/sonar/project-key.js";
import { sonarKeyMoveNotice } from "../../src/sonar/key-move.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { removeFolder } from "../_helpers/remove-folder.js";

let root, dir;
const config = () => ({ sonarqube: {} });
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv(), stdio: "pipe" });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hu6232-exports-"));
  dir = path.join(root, "repo");
  fs.mkdirSync(dir);
  git("init", "-q");
  vi.stubEnv("KARAJAN_HOME", path.join(root, "home"));
  vi.stubEnv("KJ_SONAR_PROJECT_KEY", "");
  for (const [name, value] of Object.entries(isolatedGitEnv())) {
    if (name.startsWith("GIT_CONFIG_")) vi.stubEnv(name, value);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  removeFolder(root);
});

describe("HU-6232 derived SonarQube keys", () => {
  it.each(["git@github.com:Acme/Repo.git", "https://github.com/acme/repo.git"])("derives both keys after adding %s", async (url) => {
    const before = await derivedSonarqubeKeys(config(), dir);
    git("remote", "add", "origin", url);
    const after = await derivedSonarqubeKeys(config(), dir);
    expect(before.localKey).toMatch(/^kj-local-[0-9a-f]{12}$/);
    expect(before.remoteKey).toBeNull();
    expect(after.localKey).toBe(before.localKey);
    expect(after.remoteKey).toBe(await resolveSonarqubeProjectKey(config(), { cwd: dir }));
    expect(after.remoteKey).not.toBe(after.localKey);
  });

  it.each(["configured", "declared"])("does not derive keys when %s", async (kind) => {
    git("remote", "add", "origin", "https://github.com/acme/repo.git");
    const settings = config();
    if (kind === "configured") settings.sonarqube.project_key = "configured-by-hand";
    else fs.writeFileSync(path.join(dir, "sonar-project.properties"), "sonar.projectKey=MARKER_DECLARED\n");
    expect(await derivedSonarqubeKeys(settings, dir)).toEqual({ localKey: null, remoteKey: null });
  });
});

describe("HU-6232 sonar key move notice", () => {
  it("returns a line naming both keys exactly once after a local analysis", async () => {
    const { localKey } = await derivedSonarqubeKeys(config(), dir);
    const initial = await sonarKeyMoveNotice(config(), { projectKey: localKey, cwd: dir });
    git("remote", "add", "origin", "git@github.com:Acme/Repo.git");
    const { remoteKey } = await derivedSonarqubeKeys(config(), dir);
    const notice = await sonarKeyMoveNotice(config(), { projectKey: remoteKey, cwd: dir });
    const later = await sonarKeyMoveNotice(config(), { projectKey: remoteKey, cwd: dir });
    expect(initial).toBeNull();
    expect(notice).toContain(localKey);
    expect(notice).toContain(remoteKey);
    expect(notice.split("\n")).toHaveLength(1);
    expect(later).toBeNull();
  });

  it("returns no notice for a project that started with a remote", async () => {
    git("remote", "add", "origin", "https://github.com/acme/repo.git");
    const { remoteKey } = await derivedSonarqubeKeys(config(), dir);
    expect(await sonarKeyMoveNotice(config(), { projectKey: remoteKey, cwd: dir })).toBeNull();
  });

  it("returns no notice when a local project moves folders", async () => {
    const { localKey } = await derivedSonarqubeKeys(config(), dir);
    await sonarKeyMoveNotice(config(), { projectKey: localKey, cwd: dir });
    const moved = path.join(root, "moved");
    fs.renameSync(dir, moved);
    const next = await derivedSonarqubeKeys(config(), moved);
    expect(next.localKey).not.toBe(localKey);
    expect(next.remoteKey).toBeNull();
    expect(await sonarKeyMoveNotice(config(), { projectKey: next.localKey, cwd: moved })).toBeNull();
  });
});
