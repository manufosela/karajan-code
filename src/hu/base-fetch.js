/**
 * HU-6384: origin's base fetched before a lane is cut from it or judged against it. Never asks for a password, never hangs and never throws.
 */
import { runCommand } from "../utils/process.js";

const FETCH_TIMEOUT_MS = 30_000;
// C locale: missingOnOrigin reads git's message. An empty GIT_ASKPASS also silences core.askPass and SSH_ASKPASS.
const QUIET_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", LC_ALL: "C" };

/** git's reason in one line, without whatever a URL carries before its host. */
function reasonOf(stderr) {
  const lines = String(stderr).split("\n").map((l) => l.trim()).filter(Boolean);
  // Over ssh or a missing path the cause is split: the first line names it and "Could not read" follows.
  const causes = lines.filter((l) => /^(fatal|error|ssh):/.test(l));
  const line = (causes.length > 0 ? causes : lines).join(" ") || "git fetch failed";
  return line.replaceAll(/:\/\/[^\s'"]*@/g, "://");
}

/**
 * By an explicit refspec: `fetch origin <base>` leaves the tracking ref stale when remote.origin.fetch omits the base.
 * @returns {Promise<{fetched: boolean, reason: string|null, missingOnOrigin: boolean}>} all falsy with no origin remote
 */
export async function fetchOriginBase({ projectDir, base }) {
  const git = (args, options) => runCommand("git", ["-C", projectDir, ...args], options);
  if ((await git(["remote", "get-url", "origin"])).exitCode !== 0) return { fetched: false, reason: null, missingOnOrigin: false };
  const res = await git(["fetch", "-q", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`], { env: QUIET_ENV, timeout: FETCH_TIMEOUT_MS });
  if (res.exitCode === 0) return { fetched: true, reason: null, missingOnOrigin: false };
  const reason = reasonOf(res.stderr);
  return { fetched: false, reason, missingOnOrigin: reason.includes("couldn't find remote ref") };
}
