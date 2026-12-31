/**
 * `kj harden` — install the quality harness (git hooks) into any repo.
 *
 * Thin CLI layer over harden-engine (KJC-TSK-0555): resolves stack-aware
 * lint/format/test commands, runs the installer and reports. Config files
 * (eslint/prettier) and CI gates land in later slices (H-C / H-D).
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { loadConfig } from "../config.js";
import { resolveBaseBranch as resolveBase } from "../config/base-branch.js";
import { ownTestWorkflow, resolveTestOnPush, runsTests } from "../harden/test-on-push.js";
import { compareHarden, formatAdvisoryReport } from "../harden/advisory.js";
import { interactiveHarden } from "../harden/interactive.js";
import { createWizard, isTTY } from "../utils/wizard.js";
import { sandboxNotice } from "../checks/sandbox-state.js";
import { commitSupervisorRegeneration } from "../harden/supervisor-commit.js";
import { readSecurityLevel } from "../harden/security-level.js";
import { installConfigsForRoots } from "../harden/config-engine.js";
import { readHardenConfig } from "../harden/harden-scope.js";
import { installGuidelines } from "../harden/guidelines-engine.js";
import { migrationLine } from "../environment/agents-md.js";
import { commitConventionOf } from "../gates/summary.js";
import { detectRulesync, maybeRulesyncGenerate } from "../utils/rulesync.js";
import { agentGuide } from "../harden/agent-guide.js";
import { checkSteps, leftOutNote } from "../harden/check-only-script.js";
import { commandsForLanguage } from "../harden/hook-commands.js";
import { hookTestCommands } from "../harden/hook-test-commands.js";
import { makefileCommands, makefileNotes } from "../harden/makefile-targets.js";
import { HOOK_STEPS, pinnedCommands } from "../harden/pinned-commands.js";
import { installHooks } from "../harden/harden-engine.js";
import { enableRerere, logRerere } from "../harden/rerere.js";
import { basePinOf } from "../harden/critical-seal.js";
import { installHarnessHooks } from "../harden/harness-hooks.js";
import { installSentinelHooks } from "../harden/sentinel-hooks.js";
import { installTransversalWiring, isTransversalParent, uninstallTransversalWiring } from "../harden/transversal-install.js";
import { installSandbox } from "../harden/sandbox.js";
import { ensureContractBlockPresent, ensureGateTrackable, excludeLocalArtifacts, PERSONAL_EXCLUDES } from "../review/gate-gitignore.js";
import { assertNothingTracked, isPersonalMode, PERSONAL_NO_INTERACTIVE, PERSONAL_NOTICE, PERSONAL_REASON } from "../harden/personal-mode.js";
import { detectStackRoots } from "../harden/stack-roots.js";
import { detectPackageManager, installWorkflows, plannedQualityBody, resolveKjPin } from "../harden/workflow-engine.js";
import { adviseBranchProtection, baseBranchRequiredChecks } from "../harden/branch-protection.js";
import { adviseEventPolicy } from "../harden/event-policy.js";
import { printManualSteps } from "../harden/manual-steps.js";
import { detectTestFramework } from "../utils/project-detect.js";
import { ensureIdentity } from "../identity/bootstrap.js";
import { commitContractReviewed, contractChanges } from "../environment/contract-commit.js";
import { withoutKjRules } from "../environment/contract-generated.js";
import { reviewContractCommit } from "../harden/contract-review.js";
import { recordPendingSeal } from "../harden/pending-seal.js";

// How each package manager runs a package.json script in a hook (`bun test` is bun's own runner, not the script).
export const HOOK_RUNNERS = {
  npm: { run: (s) => `npm run -s ${s}`, test: "npm test", exec: "npx" },
  pnpm: { run: (s) => `pnpm run -s ${s}`, test: "pnpm test", exec: "pnpm exec" },
  yarn: { run: (s) => `yarn run ${s}`, test: "yarn test", exec: "yarn" },
  bun: { run: (s) => `bun run ${s}`, test: "bun run test", exec: "bunx" },
};

const JS_TEST_CMD = {
  vitest: "npx vitest run",
  jest: "npx jest",
  mocha: "npx mocha",
};

/**
 * Resolve the hook's lint/format/test commands for the primary language.
 * Non-JS stacks use their native toolchain (go/ruff/…); JS/TS is built from
 * the project's own package.json scripts so no npm command is ever assumed.
 */
export async function resolveCmds(projectDir, language, scope = {}) {
  // HU-3521: the fallback detection takes the same --only/--exclude as the run, or an excluded root comes back.
  const lang = language ?? detectStackRoots(projectDir, scope)[0]?.language ?? null;
  const cmds = commandsForLanguage(lang, projectDir);
  if (lang !== "javascript" && lang !== "typescript") return withMakefileTargets(cmds, projectDir);

  const pkgPath = join(projectDir, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const scripts = JSON.parse(readFileSync(pkgPath, "utf8")).scripts ?? {};
      // KJC-BUG-0450 (#2789): the project's own package manager, as the workflows use it.
      const pm = HOOK_RUNNERS[detectPackageManager(projectDir)] ?? HOOK_RUNNERS.npm;
      Object.assign(cmds, checkSteps(scripts, pm));
      if (scripts.test) cmds.test = pm.test;
    } catch {
      /* unreadable package.json → fall back to framework detection */
    }
  }
  if (!cmds.test) {
    const { framework } = await detectTestFramework(projectDir);
    if (framework && JS_TEST_CMD[framework]) cmds.test = JS_TEST_CMD[framework];
  }
  return withMakefileTargets(cmds, projectDir);
}

/** ADR 0051 (#3763): the project's Makefile targets win over the commands detected for its stack. */
const withMakefileTargets = (cmds, projectDir) => ({ ...cmds, ...makefileCommands(projectDir) });

/** The hook commands; HU-4036: per stack root, from its dir, unless the top is the only root (or none). A `kj hooks set` pin wins repo-wide. */
export async function resolveHookCmds(projectDir, roots, scope = {}) {
  const pinned = await pinnedCommands(projectDir);
  if (roots.every((r) => r.dir === ".")) return { ...(await resolveCmds(projectDir, roots[0]?.language ?? null, scope)), ...pinned };
  const perRoot = await Promise.all(roots.map(async ({ dir, language }) => {
    const found = await resolveCmds(join(projectDir, dir), language);
    const steps = Object.fromEntries(HOOK_STEPS.filter((s) => found[s] && !pinned[s]).map((s) => [s, found[s]]));
    return { dir, language, ...steps, ...(found.testNote && { testNote: found.testNote }), ...(found.leftOut && { leftOut: found.leftOut }) };
  }));
  return { ...pinned, roots: perRoot };
}

/** HU-6335: says each step left out, unless a pin or a Makefile target gave it a command; `leftOut` never reaches the seal. */
function sayLeftOut(cmds, logger) {
  for (const site of cmds.roots ?? [cmds]) {
    for (const step of site.leftOut ?? []) {
      if (!site[step] && !cmds[step]) logger.warn?.(`⚠ kj harden: ${leftOutNote(step, site.dir)}`);
    }
    delete site.leftOut;
  }
}

/**
 * KJC-BUG-0538 (#3763): the commit convention kj resolves for the project (its kj config and
 * history), written into commit-msg so the hook keeps it when kj is not on the PATH.
 */
export async function resolveCommitConvention(projectDir, load = loadConfig) {
  let config = null;
  try {
    config = (await load(projectDir))?.config ?? null;
  } catch {
    /* no kj config: the convention comes from the project's own signals */
  }
  return commitConventionOf({ config, projectDir });
}

/** HU-4268: the resolver lives in config/base-branch.js (same behaviour); the positional signature stays. */
export const resolveBaseBranch = (projectDir, load = loadConfig, logger = {}) => resolveBase(projectDir, { load, logger, label: "kj harden" });

export async function hardenCommand({
  projectDir = process.cwd(),
  profile = "standard",
  config = true,
  ci = true,
  guidelines = true,
  mutation = false,
  dryRun = false,
  json = false,
  report = false,
  interactive = false,
  only = [],
  exclude = [],
  commitSupervisor = false,
  sandbox = false,
  kjVersion = null,
  // KJC-BUG-0289: the contract files already dirty before anything was generated
  // (kj init captures them before writing its own). What is dirty NOW is the person's.
  contractBefore = null,
  fetchFn = fetch,
  contractReview = undefined, // HU-4316: injectable reviewer of the contract commit
  onWriting = () => {}, // HU-6277: told right before kj's first write (kj env install's journal)
  onWritten = () => {}, // HU-6277: and once its files are written, before their review
  leaveFirstCommit = false, // HU-6268: only kj env install, in a repo with no commit: it makes the one first commit at its end
  rerun = undefined, // HU-6389: only from kj env install and kj bootstrap: that command, which on another branch commits what this run leaves
  uninstallTransversal = false,
  logger = console,
} = {}) {
  const transversal = hardenTransversal({ projectDir, uninstallTransversal, dryRun, logger });
  if (transversal) return transversal;
  const dirtyBefore = contractBefore ?? contractChanges(projectDir);
  const repoCfg = readHardenConfig(projectDir);
  const onlyDirs = [...(repoCfg.only ?? []), ...only];
  const excludeDirs = [...(repoCfg.exclude ?? []), ...exclude];

  // HU-5001: read before --interactive, so no path writes team-versioned files in personal mode.
  // HU-5124: and before --report, which in personal mode leaves the team contract out.
  let personal;
  try {
    personal = await isPersonalMode(projectDir);
    if (personal && !report) assertNothingTracked(projectDir);
  } catch (err) {
    return failHarden(err.message, { json, logger });
  }

  // --report is read-only: compare against the kj standard and print/emit the
  // advisory (Advisory B, KJC-TSK-0566), honouring the same scope as an install
  // so it never proposes a root that `kj harden` would skip. Writes nothing.
  if (report) {
    const result = compareHarden({ projectDir, profile, only: onlyDirs, exclude: excludeDirs, personal });
    if (json) logger.info?.(JSON.stringify(result));
    else for (const line of formatAdvisoryReport(result)) logger.info?.(line);
    return { ok: true, report: true, ...result };
  }
  if (personal && interactive) return failHarden(PERSONAL_NO_INTERACTIVE, { json, logger });

  // --interactive: adopt the kj standard piece by piece, default-safe (keep the
  // user's own). Only meaningful with a TTY — without one (CI, --json) we fall
  // through to the normal seed-if-absent install so nothing breaks (KJC-TSK-0567).
  if (interactive && isTTY() && !json) {
    const wizard = createWizard();
    try {
      return await interactiveHarden({
        projectDir,
        profile,
        only: onlyDirs,
        exclude: excludeDirs,
        ask: (prompt, def) => wizard.confirm(prompt, def),
        logger,
      });
    } finally {
      wizard.close();
    }
  }

  if (personal) logger.info?.(PERSONAL_NOTICE);
  const scope = personal ? { config: false, ci: false, guidelines: false } : { config, ci, guidelines };
  const roots = detectStackRoots(projectDir, { only: onlyDirs, exclude: excludeDirs });
  const cmds = await resolveHookCmds(projectDir, roots, { only: onlyDirs, exclude: excludeDirs });
  sayLeftOut(cmds, logger);
  // KJC-TSK-0647: CI already running the suite per PR ⇒ pre-push drops its
  // test command (false-red source under local parallelism); opt back in
  // via package.json kj.harden.test_on_push.
  // KJC-BUG-0611: the CI this run installs counts, or the second run rewrites the sealed pre-push.
  const installsCiTests = scope.ci && profile !== "minimal" && runsTests(plannedQualityBody(projectDir, roots));
  const top = resolveTestOnPush({ projectDir, repoCfg, testCmd: cmds.test ?? cmds.roots?.find((r) => r.test)?.test, installsCiTests });
  if (top.reason) {
    logger.info?.(`kj harden: ${top.reason}`);
    cmds.test = undefined;
    for (const root of cmds.roots ?? []) delete root.test;
    cmds.testSkippedByCi = true;
  }
  for (const note of makefileNotes(projectDir, cmds, roots[0]?.language)) logger.warn?.(`⚠ kj harden: ${note}`);
  // KJC-TSK-0648: branch-first guard — the base branch only moves via PR.
  // Resolved from the project's kj config (default "main"); best-effort so
  // harden keeps working on repos that never ran kj init.
  const baseBranch = await resolveBaseBranch(projectDir, loadConfig, logger);
  const commitConvention = await resolveCommitConvention(projectDir);
  // HU-5181: only what renders the hooks gets the tolerant test; everything above read the plain command.
  const hookCmds = hookTestCommands(cmds, await pinnedCommands(projectDir));
  // HU-5032: resolved once; the workflows pin it and, on a base with no judges yet, it is the judge.
  const pin = scope.ci && profile !== "minimal" ? await resolveKjPin({ projectDir, fetchFn }) : null;
  onWriting();
  let result;
  try {
    result = await installSupervisor({ projectDir, profile, cmds: hookCmds,dryRun, baseBranch, commitConvention, commitSupervisor, sandbox, pin, personal, logger });
  } catch (err) {
    if (json) logger.info?.(JSON.stringify({ ok: false, error: err.message }));
    else logger.error?.(`kj harden: ${err.message}`);
    return { ok: false, error: err.message };
  }
  // HU-5580: rerere on in the repo config only, so conflict resolutions travel across lanes;
  // a setting that keeps it off (or rerere.autoupdate on) is warned about, never claimed as done.
  const rerere = enableRerere({ projectDir, dryRun });
  logRerere(rerere, logger);
  const out = { ok: true, ...result, rerere, ...(await installExtras({ projectDir, roots, profile, ...scope, mutation, dryRun, logger, baseBranch, pin })) };
  if (!dryRun) recordPendingSeal(projectDir, writtenSealFiles(out)); // HU-6213: what only a person commits, as kj wrote it
  // KJC-BUG-0289 (#1984): what kj harden generates, kj commits (KJC-BUG-0273's
  // path): only that, never on the base branch. Left to the agent, 3.2k generated
  // lines exceeded its own PR size and stayed untracked. The seal (--commit, ADR
  // 0009) stays a human act over the supervisor alone.
  if (!dryRun && personal) out.contract = await keepInClone(projectDir, logger);
  else if (!dryRun) {
    // HU-4393: a repo hardened by an older kj keeps its old .karajan block; complete it.
    if ((await ensureGateTrackable(projectDir)).changed) logger.info?.("kj harden: .gitignore .karajan block completed");
    // KJC-BUG-0609: a repo never kj-init'ed has no block at all; kj's runtime (.karajan/traces) stayed untracked.
    else if ((await ensureContractBlockPresent(projectDir)).changed) logger.info?.("kj harden: .gitignore .karajan block written");
    // HU-4361: the contract diff is reviewed BEFORE the commit, so the review gate finds its verdict.
    // HU-6277: onWritten once, when its files are all written (and formatted): as the review starts, else when a commit with none returns.
    let notified = false;
    const notifyWritten = () => { if (notified) return; notified = true; onWritten(); };
    const reviewStaged = ({ indexFile }) => { notifyWritten(); return reviewContractCommit({ projectDir, indexFile, say: (line) => logger.info?.(line), review: contractReview }); };
    // HU-6294: the rules files an earlier kj left loose and untouched are kj's; the person's are named, left out.
    const rules = await withoutKjRules(projectDir, dirtyBefore);
    for (const line of rules.leftOut) logger.warn?.(`⚠ kj harden: ${line}`);
    out.contract = leaveFirstCommit
      ? { committed: false, reason: "nothing committed by kj harden: kj env install makes the first commit" }
      : await commitContractReviewed({ projectDir, before: rules.dirty, baseBranch, reviewStaged, rerun });
    notifyWritten();
    if (out.contract.committed) {
      logger.info?.(`kj harden: contract committed by kj, ${out.contract.files.length} generated file(s)`);
      if (out.contract.review.command) logger.info?.(`kj harden: the contract commit has no verdict yet. Run later: ${out.contract.review.command}`);
    } else if (!out.contract.reason.startsWith("nothing")) logger.warn?.(`kj harden: the contract kj generated is NOT committed (${out.contract.reason})`);
  }

  if (json) {
    logger.info?.(JSON.stringify(out));
    return out;
  }

  printHardenSummary({ out, result, profile, dryRun, logger });
  if (result.sentinelHooks === "wired") printSandboxNotice({ projectDir, asked: sandbox, logger });
  if (!dryRun) await afterInstall({ out, result, projectDir, profile, commitSupervisor, kjVersion, personal, leaveFirstCommit, logger });
  if (!dryRun) await printManualSteps({ projectDir, logger });
  return out;
}

// HU-6213: the hooks and workflows this run wrote; one left as it was (unchanged, the person's own, not written) is not.
const HOOKS_KEPT = new Set(["unchanged", "kept-edited"]);
const WORKFLOWS_KEPT = new Set(["unchanged", "skipped", "left", "deferred", "removed"]);
const writtenSealFiles = (out) => [
  ...out.hooks.filter((h) => !HOOKS_KEPT.has(h.action)).map((h) => `.karajan/hooks/${h.hook}`),
  ...out.workflows.filter((w) => !WORKFLOWS_KEPT.has(w.action)).map((w) => w.file.split("\\").join("/")),
];

/** A harden that stops before writing anything: the reason, said once, and ok:false (exit 1). */
function failHarden(error, { json, logger }) {
  if (json) logger.info?.(JSON.stringify({ ok: false, error }));
  else logger.error?.(`kj harden: ${error}`);
  return { ok: false, error };
}

/** ADR 0055 step 4: a marked transversal parent gets only the hook wiring. null = not one, carry on. */
function hardenTransversal({ projectDir, uninstallTransversal, dryRun, logger }) {
  const parent = isTransversalParent(projectDir);
  if (!parent && !uninstallTransversal) return null;
  if (!parent) {
    const error = `--uninstall-transversal solo vale en un padre marcado con .claude-transversal (no ${projectDir})`;
    logger.error?.(`kj harden: ${error}`);
    return { ok: false, error };
  }
  if (dryRun) {
    logger.info?.(`kj harden (dry-run): padre transversal, ${uninstallTransversal ? "retiraría" : "cablearía"} los hooks de kj en .claude/settings.local.json`);
    return { ok: true, transversal: true, dryRun: true };
  }
  return (uninstallTransversal ? uninstallTransversalWiring : installTransversalWiring)({ parent: projectDir, logger });
}

/** HU-5001: personal mode commits no contract and keeps the whole of .karajan/ in the clone's exclude, never .gitignore. */
async function keepInClone(projectDir, logger) {
  await excludeLocalArtifacts(projectDir, undefined, PERSONAL_EXCLUDES);
  try {
    quietGit(projectDir)(["check-ignore", "-q", ".karajan/hooks/pre-commit"]);
  } catch {
    logger.warn?.("⚠ kj harden: .karajan/ is not in .git/info/exclude, so git status shows it; add the line .karajan/ there by hand");
  }
  return { committed: false, reason: PERSONAL_REASON };
}

/** git's stdout; its stderr kept off the terminal (a path missing on the base is no error here). */
const quietGit = (projectDir) => (args) => execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** HU-5032: the kj judging the next seal PR: the base's judges, else the pin kj writes into them. */
const judgeVersionOf = (projectDir, baseBranch, pin) =>
  basePinOf(quietGit(projectDir), baseBranch ?? undefined) ?? (pin?.version ? pin.version.split(".").slice(0, 3).map(Number) : null);

/** The git hooks and, from standard up, the tool gate, the Sentinel and the optional sandbox. */
async function installSupervisor({ projectDir, profile, cmds, dryRun, baseBranch, commitConvention, commitSupervisor, sandbox, pin, personal, logger }) {
  const judgeVersion = judgeVersionOf(projectDir, baseBranch, pin);
  const result = await installHooks({ projectDir, profile, cmds, dryRun, baseBranch, commitConvention, judgeVersion });
  // KJC-TSK-0710 — the TOOL gate: rules imposed at tool time (Claude Code
  // PreToolUse). Standard+ only; minimal stays hooks-lite.
  if (profile === "minimal" || dryRun) return result;
  // HU-5124: in personal mode the shared settings.json is the team's, so kj's hooks are not moved out of it.
  const moveShared = !personal;
  const hh = installHarnessHooks({ projectDir, logger, moveShared });
  result.harnessHooks = hh.wired ? "wired" : "script-only";
  // KJC-TSK-0713 — the Sentinel: method state + Stop gate (turn cannot
  // end red). Same Claude-only harness surface as the tool gate.
  // KJC-BUG-0193: solo un humano avanza lo que un humano selló. Sin
  // --commit, un guardia sellado se queda como está en lugar de quedarse
  // sin sello, que es como una sesión se dejaba sin herramientas.
  const sh = installSentinelHooks({ projectDir, logger, human: commitSupervisor, moveShared });
  result.sentinelHooks = sh.wired ? "wired" : "script-only";
  // HU-6168: a Sentinel the installer refused (its record not git-ignored) is said, never taken for wired.
  if (sh.reason) logger.warn?.(`⚠ kj harden: ${sh.reason}`);
  // KJC-TSK-1092/1241: the host sandbox, only when asked (kj harden --sandbox):
  // inside it kj run cannot push, open the PR or reach Sonar on localhost.
  if (sandbox) result.sandbox = installSandbox({ projectDir, logger }).state;
  return result;
}

/** The CI workflows (standard+). HU-4645: kj-quality gives way to the repo's own CI only once no required check needs it. */
async function installCiWorkflows({ projectDir, baseBranch, pin, logger, ...opts }) {
  // KJC-BUG-0420: consumer CI installs kj from npm, so the workflows pin a published version.
  if (pin?.note) logger.warn?.(`⚠ ${pin.note}`);
  const requiredChecks = ownTestWorkflow(projectDir) ? await baseBranchRequiredChecks({ projectDir, branch: baseBranch }) : undefined;
  return installWorkflows({ projectDir, baseBranch, kjVersion: null, published: pin?.published, requiredChecks, ...opts });
}

/** Configs, workflows and guidelines (standard+), with the language detected for the first root. */
async function installExtras({ projectDir, roots, profile, config, ci, guidelines, mutation, dryRun, logger, baseBranch, pin }) {
  const full = profile !== "minimal";
  const language = roots[0]?.language ?? null;
  // Config (lint/format/commit) ships with standard+, per language root so a
  // fullstack monorepo is hardened on every side, not just one.
  const cfg = config && full ? installConfigsForRoots({ projectDir, roots, dryRun }) : null;
  const wf = ci && full ? await installCiWorkflows({ projectDir, language, roots, profile, mutation, dryRun, baseBranch, pin, logger }) : null;
  const withGuidelines = guidelines && full;
  // KJC-BUG-0199 (issue #1773): the same detected language the workflows and
  // the configs already use — a Python project must not be told to use `const`.
  let kjConfig = null;
  if (withGuidelines) {
    try { kjConfig = (await loadConfig(projectDir))?.config; } catch { /* no kj config: not opted in */ }
  }
  // KJC-BUG-0510: the guidelines name the commit convention the project really uses.
  const commitConvention = withGuidelines ? commitConventionOf({ config: kjConfig, projectDir }) : undefined;
  const gl = withGuidelines ? installGuidelines({ projectDir, language, dryRun, commitConvention }) : null;
  // HU-4574: the guide to working with Karajan lands as a project skill (Rulesync owns those).
  // HU-6020: no .gemini/settings.json any more: agy reads AGENTS.md by itself.
  gl?.guidelines.push(...(detectRulesync(projectDir) ? [] : agentGuide(projectDir, dryRun)));
  // KJC-TSK-0879: in a Rulesync repo, spread the rules only if the project opted in.
  if (withGuidelines && !dryRun) {
    maybeRulesyncGenerate({ projectDir, config: kjConfig, logger });
  }
  return { configs: cfg?.configs ?? [], workflows: wf?.workflows ?? [], guidelines: gl?.guidelines ?? [], migrated: gl?.migrated ?? [] };
}

/** KJC-TSK-1257: what was installed, file by file, in the order it always had. */
function printHardenSummary({ out, result, profile, dryRun, logger }) {
  const verb = dryRun ? "would install" : "installed";
  logger.info?.(`kj harden (${profile}) — ${verb} ${result.hooks.length} hook(s) → ${result.hooksPath}`);
  for (const h of result.hooks) printHook(h, logger);
  const { folder, hooks, notes } = result.teamHooks;
  if (hooks.length) logger.info?.(`  • the team's hooks in ${folder} ${dryRun ? "would run" : "run"} through .git/hooks: ${hooks.join(", ")}`);
  for (const note of notes) logger.warn?.(`⚠ kj harden: ${note}`);
  for (const c of out.configs) {
    const note = c.note ? ` (${c.note})` : "";
    logger.info?.(`  • ${c.file}: ${c.action}${note}`);
  }
  for (const w of out.workflows) {
    logger.info?.(`  • ${w.file}: ${w.action}`);
    if (w.info) logger.info?.(`    ${w.info}`);
    // HU-6336: deferring to the repo's own CI is the expected outcome, not a warning.
    if (!w.note) continue;
    if (w.action === "deferred" || w.action === "removed") logger.info?.(`    ${w.note}`);
    else logger.warn?.(`⚠ ${w.note}`);
  }
  for (const g of out.guidelines) printGuideline(g, logger);
  // KJC-TSK-1504: an old agent file is gone; say where its words went.
  for (const m of out.migrated ?? []) logger.info?.(`  • ${migrationLine(m, dryRun)}`);
  if (!dryRun) logger.info?.("core.hooksPath set. Verify later with `kj check`.");
}

/** HU-5234: what the Sentinel does not see while the sandbox is off; asked for with --sandbox, its reason was already said. */
function printSandboxNotice({ projectDir, asked, logger }) {
  const notice = sandboxNotice({ projectDir });
  if (!notice) return;
  const remedy = asked ? "" : ` (${notice.fix})`;
  logger.info?.(`  • host sandbox ${notice.detail}${remedy}`);
}

function printHook({ hook, action, judgeVersion }, logger) {
  logger.info?.(`  • ${hook}: ${action}`);
  // HU-5032 (ADR 0069): the verifier first, the writer after.
  if (action === "deferred") logger.warn?.(`⚠ the ${hook} changes in two steps because the base branch's judges run kj ${judgeVersion}, which cannot verify the new one: merge this seal PR (it moves the judges to this kj), then run kj harden again to bring the new ${hook}.`);
  if (action !== "kept-edited") return;
  logger.warn?.(`⚠ ${hook} has a managed block edited by hand, so kj harden left it as it is. If kj generated something that does not fit this project, say it in .karajan/kj.config.yml (for example base_branch), then delete .karajan/hooks/${hook} and run kj harden: kj writes it again with your settings.`);
}

function printGuideline(g, logger) {
  logger.info?.(`  • ${g.file}: ${g.action}`);
  if (g.note) logger.warn?.(`    ⚠ ${g.note}`);
  // KJC-BUG-0206: quitar reglas no puede leerse como "updated" y nada más.
  if (g.shrank) logger.warn?.(`    ⚠ ${g.file} queda con MENOS reglas que antes — revisa si el lenguaje detectado es el que crees (kj check lo dice)`);
  // KJC-BUG-0232: cuales. Si una es tuya, vivia dentro del bloque: va fuera.
  if (!g.removed?.length) return;
  for (const line of g.removed.slice(0, 10)) logger.warn?.(`      - ${line.length > 120 ? `${line.slice(0, 117)}...` : line}`);
  if (g.removed.length > 10) logger.warn?.(`      (+${g.removed.length - 10} más)`);
  logger.warn?.("      Si alguna es vuestra, estaba dentro del bloque gestionado: recuperadla de git y ponedla fuera de él.");
}

/**
 * KJC-TSK-1654 (ADR 0060, step 3): at critical, a seal of what kj generates renews itself;
 * what governs is left to `kj harden --commit` and said. Any other level: nothing happens here.
 */
async function renewSeal({ out, result, projectDir, profile, kjVersion, personal, logger }) {
  if (readSecurityLevel({ projectDir }).level !== "critical") return;
  try {
    const renewed = await commitSupervisorRegeneration({ projectDir, kjVersion: kjVersion ?? "unknown", generation: result.generation ?? { profile }, logger, renewal: true, personal });
    out.sealRenewal = renewed;
    if (renewed.committed || renewed.reason === PERSONAL_REASON) logger.info?.("kj harden: seal renewed by itself (critical level: only what kj generates changed)");
    else if (renewed.reason === "sin drift") logger.info?.("kj harden: the seal already covers what kj generates");
    else logger.warn?.(`kj harden: ${renewed.reason}; a person seals it with kj harden --commit`);
  } catch (err) {
    out.sealRenewal = { committed: false, reason: err.message };
    logger.warn?.(`kj harden: the seal did not renew itself (${err.message}); a person seals it with kj harden --commit`);
  }
}

/** After a real install: who works the clone, the branch protection advice and, if asked, the human seal. */
async function afterInstall({ out, result, projectDir, profile, commitSupervisor, kjVersion, personal, leaveFirstCommit, logger }) {
  // IDN-A (KJC-TSK-0762): a hardened clone declares who works it. Captured
  // only with a human confirming; headless runs get the pending command.
  const id = await ensureIdentity({ projectDir, logger });
  out.identity = id.declared ? id.identity : null;
  if (id.pending) {
    out.identityPending = id.pending;
    out.identityCommand = id.command;
  }
  // KJC-TSK-0928: the method's checks only stop a merge with branch protection; kj says the exact command.
  out.branchProtection = await adviseBranchProtection({ projectDir, branch: await resolveBaseBranch(projectDir), logger });
  // KJC-BUG-0532: public repos need an Actions event policy allowing pull_request_target (admin act).
  out.eventPolicy = await adviseEventPolicy({ projectDir, logger });
  // KJC-BUG-0161 / ADR 0009 (opción A): --commit versiona la regeneración
  // del supervisor con procedencia sellada. Acto humano — el guard vive en
  // commitSupervisorRegeneration y rechaza sesiones de agente.
  if (!commitSupervisor) {
    // HU-6268: a seal here, by kj or by the person, would be the first commit in place of the contract (personal mode commits none).
    if (personal || !leaveFirstCommit) await renewSeal({ out, result, projectDir, profile, kjVersion, personal, logger });
    return;
  }
  try {
    out.supervisorCommit = await commitSupervisorRegeneration({
      projectDir,
      kjVersion: kjVersion ?? "unknown",
      generation: result.generation ?? { profile },
      logger,
      personal,
    });
  } catch (err) {
    // Fallar ALTO (catch de codex): un --commit que no commitea no puede
    // devolver ok — quien lo pidió debe verlo, no descubrirlo después.
    logger.error?.(`kj harden: ${err.message}`);
    out.supervisorCommit = { committed: false, reason: err.message };
    out.ok = false;
  }
}
