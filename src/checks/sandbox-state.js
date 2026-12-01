/**
 * Host sandbox state (HU-5234; ADR 0014, 0015, 0071). The Sentinel reads the text of
 * a Bash command, so a script run by its path is not seen: only the host sandbox stops
 * what it writes. Informational: the sandbox is opt-in, but kj says what is not covered.
 */
import { GOVERNING_WIRING } from "../harden/sentinel-hooks.js";
import { wiringState } from "../harden/harness-hooks.js";
import { probeSandbox } from "../harden/sandbox.js";
import { sandboxCovers } from "../harden/sentinel/sentinel-bash-write.mjs";
import { detectHostAgent } from "../utils/agent-detect.js";
import { STRATEGY } from "./types.js";

export const SANDBOX_OFF = "off: the Sentinel reads the text of a Bash command, not what a script does, so nothing stops a script from writing in another lane; the commit and push hooks, CI, the seal and the verdicts still hold";

/** The Sentinel's own rule (enabled, not bypassable, denies the paths): no path asked leaves only "on". */
export const sandboxDenies = (projectDir, paths = []) => {
  try {
    return sandboxCovers(projectDir, paths);
  } catch {
    return false; // a malformed sandbox block covers nothing
  }
};

const fixFor = (probe) => {
  try {
    const { ok, reason, remedy } = probe();
    if (ok) return "kj harden --sandbox";
    return remedy ? `${reason}; ${remedy}` : reason;
  } catch (err) {
    return `could not check whether it starts here: ${err.message}`;
  }
};

/** Null when the sandbox is on, else what is not covered and how to turn it on. Never throws. */
export const sandboxNotice = ({ projectDir, probe = probeSandbox }) =>
  sandboxDenies(projectDir) ? null : { detail: SANDBOX_OFF, fix: fixFor(probe) };

export function createSandboxStateCheck({ projectDir = process.cwd(), deps = {} } = {}) {
  const wired = () => wiringState({ projectDir, entries: GOVERNING_WIRING }).missing.length === 0;
  return {
    name: "sandbox-state",
    label: "Host sandbox",
    strategy: STRATEGY.MANUAL,
    async detect() {
      try {
        const { detectHost = detectHostAgent, sentinelWired = wired, probe } = deps;
        if (detectHost() !== "claude" || !sentinelWired()) return { ok: true, hidden: true, detail: "not Claude Code with the Sentinel wired" };
        const notice = sandboxNotice({ projectDir, probe });
        if (!notice) return { ok: true, severity: "info", detail: "on: it also limits what a script writes" };
        // Plain kj doctor prints the fix of a warn or fail only: an ok check says it in its detail.
        return { ok: true, severity: "info", detail: `${notice.detail}; turn it on: ${notice.fix}`, fix: notice.fix };
      } catch (err) {
        return { ok: true, severity: "info", detail: `could not be checked: ${err.message}` };
      }
    },
  };
}
