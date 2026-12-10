// HU-5656: only a missing <karajan home>/sonarcloud.token holds no token. One kj cannot read is never written
// over: it could hold a token that differs from the yml's, so the migration fails and leaves both as they were.
import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLocalConfigPath } from "../../src/config/loader.js";
import { migrateProjectSecrets } from "../../src/sonar/migrate-secrets.js";
import { sonarcloudTokenFilePath } from "../../src/sonar/sonarcloud.js";

const HELD = "MARKER_CLOUD_HELD", YML = "MARKER_CLOUD_YML";
let tmp, repo;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kj-sonarcloud-unreadable-"));
  repo = join(tmp, "repo");
  mkdirSync(join(tmp, "home"));
  mkdirSync(join(repo, ".karajan"), { recursive: true });
  vi.stubEnv("KARAJAN_HOME", join(tmp, "home"));
  for (const key of ["KJ_HOME", "KJ_SONARCLOUD_TOKEN"]) vi.stubEnv(key, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe("a sonarcloud.token file kj cannot read (HU-5656)", () => {
  it("fails a repo migration naming the file, never the value, and leaves the file and the yml as they were", async () => {
    const file = sonarcloudTokenFilePath(), localYml = getLocalConfigPath(repo), localText = `sonarcloud:\n  token: ${YML}\n`;
    writeFileSync(file, `${HELD}\n`, { mode: 0o600 });
    writeFileSync(localYml, localText);
    const read = fs.readFileSync; // the file exists and its directory lets kj replace it, but reading it fails (not ENOENT)
    vi.spyOn(fs, "readFileSync").mockImplementation((target, ...rest) => {
      if (target === file) throw Object.assign(new Error(`EACCES: permission denied, open '${target}'`), { code: "EACCES" });
      return read(target, ...rest);
    });
    const err = await migrateProjectSecrets(repo).then(() => null, (e) => e);
    vi.restoreAllMocks();
    expect(err).toHaveProperty("message", expect.stringContaining(`${file} (EACCES)`));
    expect(err.message).not.toContain(YML);
    expect(readFileSync(file, "utf8")).toBe(`${HELD}\n`);
    expect(readFileSync(localYml, "utf8")).toBe(localText);
  });
});
