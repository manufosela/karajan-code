/**
 * ADR 0075 (2): a hardened GitHub repo needs two steps only a person can take.
 * kj harden ends by naming them, each with its link and how kj confirms it;
 * kj init shows the same lines. Informative, never a warning.
 */
import { runCommand } from "../utils/process.js";
import { GITHUB_REMOTE } from "./branch-protection.js";

const PAT_URL = "https://github.com/settings/personal-access-tokens";

async function actionsSettingsUrl(projectDir, run) {
  const remote = await run("git", ["-C", projectDir, "remote", "get-url", "origin"]).catch(() => null);
  const match = remote?.exitCode === 0 ? GITHUB_REMOTE.exec(remote.stdout.trim()) : null;
  const slug = match ? `${match[1]}/${match[2]}` : "<owner>/<repo>";
  return `https://github.com/${slug}/settings/actions`;
}

/** The lines naming the two manual steps, the repo's own link when origin is on GitHub. */
export async function manualStepsLines({ projectDir, run = runCommand }) {
  return [
    "Two manual steps finish a hardened GitHub repo:",
    `  • agent token: a fine-grained token without admin (ADR 0037), created at ${PAT_URL}; kj doctor's agent-token check confirms it`,
    `  • event policy: allow pull_request_target at ${await actionsSettingsUrl(projectDir, run)}; kj confirms it by the pull_request_target workflow runs of its workflows`,
  ];
}

export async function printManualSteps({ projectDir, logger, run }) {
  for (const line of await manualStepsLines({ projectDir, run })) logger.info?.(line);
}
