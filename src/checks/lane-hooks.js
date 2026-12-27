/**
 * HU-6214: kj doctor fails in a lane that runs no git hooks (made before kj gave lanes the main checkout's
 * untracked hooks, or whose folder went missing): its commits skip every gate. The fix names the command.
 */
import { HOOKS_FIX, laneWithoutHooks } from "../hu/lane-hooks.js";
import { STRATEGY } from "./types.js";

export function getLaneHooksChecks({ projectDir = process.cwd() } = {}) {
  return [{
    name: "lane-hooks",
    label: "git hooks of this lane",
    strategy: STRATEGY.MANUAL,
    async detect() {
      const line = laneWithoutHooks(projectDir);
      if (!line) return { ok: true, severity: "info", detail: "not a lane, or the lane runs its git hooks" };
      return { ok: false, severity: "fail", detail: line, fix: HOOKS_FIX };
    },
  }];
}
