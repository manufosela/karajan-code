// HU-5403: detect a team repo, one whose Karajan governance is versioned in git, so
// `kj init` can adopt the team setup instead of asking for it again. A detection, not a gate:
// a folder that is not a repo (or a failing git) simply has no team setup to adopt.
import { execFileSync } from "node:child_process";

const TEAM_MARKERS = [":(top).karajan/policy.yml", ":(top).karajan/review-gate"];

/** Tracked team files and the label each brings, in the order they are reported. */
const ADOPTIONS = [
  { label: "policy", matches: (file) => file === ".karajan/policy.yml" },
  { label: "rules", matches: (file) => file === ".karajan/rules.yml" },
  { label: "review rules", matches: (file) => file === ".karajan/review-rules.md" },
  { label: "coder rules", matches: (file) => file === ".karajan/coder-rules.md" },
  { label: "board", matches: (file) => file === ".karajan/board.yml" },
  { label: "git hooks", matches: (file) => file.startsWith(".karajan/hooks/") },
];

/**
 * Paths (relative to the repo top) tracked by git under the given pathspecs.
 * @param {string} projectDir
 * @param {string[]} pathspecs
 * @returns {string[]} empty when projectDir is not a git repo or git fails
 */
function trackedFiles(projectDir, pathspecs) {
  try {
    const out = execFileSync("git", ["ls-files", "--full-name", "--", ...pathspecs], {
      cwd: projectDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * True when `.karajan/policy.yml` or `.karajan/review-gate` is tracked at the repo top.
 * @param {string} projectDir any directory inside the repo
 * @returns {boolean}
 */
export function isTeamRepo(projectDir) {
  return trackedFiles(projectDir, TEAM_MARKERS).length > 0;
}

/**
 * Short human labels of what the repo's tracked `.karajan/` brings, in a fixed order.
 * @param {string} projectDir any directory inside the repo
 * @returns {string[]}
 */
export function teamAdoptions(projectDir) {
  const files = trackedFiles(projectDir, [":(top).karajan"]);
  return ADOPTIONS.filter(({ matches }) => files.some(matches)).map(({ label }) => label);
}
