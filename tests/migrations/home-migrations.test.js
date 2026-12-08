// HU-5579: the runner's home migrations run once per home, recorded under the ledger's `home`; a git that fails is no silent pass.
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reportTrackedConfig } from "../../src/migrations/report-tracked-config.js";
import { runProjectMigrations } from "../../src/migrations/runner.js";

let tmp;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "kj-home-migrations-")));
  vi.stubEnv("KARAJAN_HOME", tmp); vi.stubEnv("KJ_HOME", "");
  return () => { vi.unstubAllEnvs(); rmSync(tmp, { recursive: true, force: true }); };
});

describe("home migrations (HU-5579)", () => {
  it("runs a home migration once across projects and records it under the ledger's home", async () => {
    let runs = 0;
    const options = { migrations: [], homeMigrations: [{ id: "h1", run: async (target) => { runs += 1; return [`MARKER_HOME ${target}`]; } }] };
    expect([await runProjectMigrations(tmp, options), await runProjectMigrations(tmp, options), runs])
      .toEqual([{ reports: ["MARKER_HOME undefined"], failures: [] }, { reports: [], failures: [] }, 1]);
    expect(Object.keys(JSON.parse(readFileSync(join(tmp, "migrations.json"), "utf8")).home)).toEqual(["h1"]);
  });

  it("throws, so the runner retries it, when git fails for a reason other than not being a repository", async () => {
    await expect(reportTrackedConfig.run(join(tmp, "gone"))).rejects.toThrow("git ls-files failed");
  });
});
