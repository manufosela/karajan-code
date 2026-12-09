/**
 * HU-5580: kj doctor warns (never fails) when git rerere is not on for the repo, so a conflict
 * resolved in one lane is not replayed in the others, or when rerere.autoupdate is on, so a
 * replayed resolution would be staged without going through `kj review --staged`.
 */
import { AUTOUPDATE_OFF_COMMAND, RERERE_COMMAND, rerereState } from "../harden/rerere.js";
import { STRATEGY } from "./types.js";

const PROBLEMS = [
  { applies: (s) => !s.enabled, fix: RERERE_COMMAND, detail: "rerere.enabled is not true: a conflict resolved in one lane is solved again by hand in the others" },
  { applies: (s) => s.autoupdate, fix: AUTOUPDATE_OFF_COMMAND, detail: "rerere.autoupdate is true: a replayed resolution is staged on its own, without kj review --staged" },
];

export function getRerereChecks({ projectDir = process.cwd() } = {}) {
  return [{
    name: "git-rerere",
    label: "git rerere (conflict resolutions shared across lanes)",
    strategy: STRATEGY.MANUAL,
    async detect() {
      const state = rerereState(projectDir);
      if (state === null) return { ok: true, severity: "info", detail: "not a git repository, rerere does not apply" };
      const found = PROBLEMS.filter((p) => p.applies(state));
      if (found.length === 0) return { ok: true, severity: "info", detail: "rerere.enabled is true and rerere.autoupdate is off" };
      return {
        ok: false,
        severity: "warn",
        detail: found.map((p) => p.detail).join("; "),
        fix: `${found.map((p) => p.fix).join(" && ")} (or run kj harden)`,
      };
    },
  }];
}
