// HU-5579 (ADR 0077): a tracked .karajan/kj.config.yml is reported with kj doctor's untrack command (HU-5564); kj never runs it.
import { untrackConfigCommand } from "../checks/kj-config-hygiene.js";
import { runCommand } from "../utils/process.js";

const PROJECT_CONFIG = ".karajan/kj.config.yml";

export const reportTrackedConfig = {
  id: "2026-12-report-tracked-kj-config",
  /** @param {string} projectDir @returns {Promise<string[]>} */
  async run(projectDir) {
    // LC_ALL=C: git's own words tell "not a git repository" apart from a git that failed.
    const res = await runCommand("git", ["-C", projectDir, "ls-files", "-z", "--", PROJECT_CONFIG], { env: { LC_ALL: "C" } });
    if (res?.exitCode !== 0 && /not a git repository/i.test(res?.stderr ?? "")) return [];
    if (res?.exitCode !== 0) throw new Error("git ls-files failed");
    if (!res.stdout) return [];
    return [`${projectDir}: git tracks ${PROJECT_CONFIG}; kj leaves it to you, stop tracking it (the file stays on disk): ${untrackConfigCommand(projectDir)}`];
  },
};
