#!/usr/bin/env node
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command, Help } from "commander";
import { isAtrilRun } from "./commands/atril.js";
import { loadConfig } from "./config.js";
import { closeHandoffsOfAct } from "./harden/handoff.js";
import { attempted, actIdOf } from "./harden/human-act.js";
import { logAct, logActsEnd, typedReason } from "./harden/acts-log.js";
import { isAdvancedCommand } from "./cli/advanced-commands.js";
import { registerPipeline } from "./cli/register-pipeline.js";
import { registerPlan } from "./cli/register-plan.js";
import { registerRolesSkills } from "./cli/register-roles-skills.js";
import { registerMeta } from "./cli/register-meta.js";
import { registerSonar } from "./cli/register-sonar.js";
import { registerLogin } from "./cli/register-login.js";
import { registerRetired } from "./cli/retired-commands.js";
import { printUpdateNotice } from "./utils/update-check.js";
import { printNodeReminder } from "./utils/node-reminder.js";
import { printEventPolicyReminder } from "./utils/event-policy-reminder.js";
import { printModelsNotice } from "./models/model-choices.js";
import { startClaudeProbe } from "./models/claude-probe.js";
import { printWelcomeScreen } from "./utils/welcome.js";
import { migrateKjToKarajan } from "./utils/home-migration.js";
import { migrateCurrentProject } from "./migrations/governed.js";
import { pinGitDiffFormat } from "./utils/git-diff-format.js";
import { pinGhAccount } from "./utils/gh-account.js";
import { explainGhError } from "./utils/gh-pin.js";
import { applyDeclaredGhConfig } from "./hu/gh-identity.js";
import { cwdExists, isDeletedCwdError, DELETED_CWD_REASON } from "./utils/cwd-state.js";

// HU-6157: asked once; without a folder the start steps that need one are skipped, and one warning says why.
const HAS_CWD = cwdExists();
if (!HAS_CWD) process.stderr.write(`kj: ${DELETED_CWD_REASON}\n`);

// KJC-BUG-0408: every git kj runs prints a/ and b/, whatever the user's gitconfig says.
pinGitDiffFormat();

const PKG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../package.json");
const PKG_VERSION = JSON.parse(readFileSync(PKG_PATH, "utf8")).version;

// Non-blocking update check (runs in background, prints after command output)
printUpdateNotice(PKG_VERSION).catch(() => {});
// Daily Node 24 reminder: stderr only, so --json and stdout-parsing hooks stay clean (KJC-BUG-0389)
printNodeReminder();
if (HAS_CWD) printEventPolicyReminder(); // HU-5005: not awaited, never throws
printModelsNotice(); // HU-5437: once a day, stderr only, never throws
startClaudeProbe(); // HU-6333: once a day, detached, never throws

const program = new Command();
program
  .name("kj")
  .description("Karajan Code CLI")
  // Tell Commander to surface "did you mean…?" + a help pointer on every
  // CLI error (typo'd subcommand, missing required arg, etc.). Propagates
  // automatically to subcommands.
  .showSuggestionAfterError(true)
  .showHelpAfterError("(usa 'kj --help' para ver los comandos disponibles)")
  // Accept unknown options + extra positional args at the ROOT only.
  // Without these two, typing `kj generate plan --task-file SPEC.md`
  // errors with "unknown option --task-file" or "too many arguments"
  // before the welcome action ever sees that 'generate' wasn't a valid
  // subcommand. With them, both are captured and the welcome action
  // gets a chance to emit a useful "no such command" message. Subcommands
  // keep their own strict checking because both flags are per-command,
  // not inherited.
  .allowUnknownOption(true)
  .allowExcessArguments(true);

// KJC-TSK-0582: the flat list had grown to 37 commands. Show only the core
// basics in `kj --help`; the advanced/specialized ones live under
// `kj advanced`. The filter applies to the ROOT help only — subcommand help
// keeps listing its own subcommands untouched.
// HU-4480: a root option wins wherever it appears, so a root --version would never let it reach atril.
if (!isAtrilRun(process.argv)) program.version(PKG_VERSION);

program.configureHelp({
  visibleCommands(cmd) {
    const cmds = Help.prototype.visibleCommands.call(this, cmd);
    if (cmd !== program) return cmds;
    return cmds.filter((c) => !isAdvancedCommand(c.name()));
  },
});

// KJC-TSK-0571/0582: orient a newcomer to the few commands they need and
// point them at `kj advanced` for everything else.
program.addHelpText(
  "after",
  `
Getting started (the basics — start here):
  kj init             Set up Karajan in this project (run once)
  kj hu add "<title>" Put a piece of work on the board before it starts
  kj review --staged  Have another AI review the diff you are about to commit
  kj doctor           Check your environment is ready
  kj harden           Add quality git hooks + CI to any repo

  kj advanced         List every advanced/specialized command, grouped by area`
);

registerPipeline(program, { pkgVersion: PKG_VERSION });
registerPlan(program, { pkgVersion: PKG_VERSION });
registerRolesSkills(program, { pkgVersion: PKG_VERSION });
registerMeta(program, { pkgVersion: PKG_VERSION });
registerSonar(program);
registerLogin(program);
registerRetired(program);

/**
 * Find subcommands whose name is "close enough" to a typo. Used by the
 * fallback action below so `kj generate plan` suggests `kj plan`. Cheap
 * heuristic — same first letter OR substring match OR Levenshtein ≤ 2 —
 * which is all we need for the small set of commands kj exposes.
 */
function suggestSimilarCommands(bad, known) {
  const lower = bad.toLowerCase();
  const out = new Set();
  for (const name of known) {
    const n = name.toLowerCase();
    if (n.includes(lower) || lower.includes(n)) out.add(name);
    else if (n[0] === lower[0] && Math.abs(n.length - lower.length) <= 2) out.add(name);
    else if (levenshtein(n, lower) <= 2) out.add(name);
  }
  return [...out].slice(0, 3);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const m = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i += 1) m[i][0] = i;
  for (let j = 0; j <= b.length; j += 1) m[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + cost);
    }
  }
  return m[a.length][b.length];
}

// Default action — fires when no subcommand matched. Two cases:
//   1. No args at all  → friendly welcome screen (preserved behaviour).
//   2. Args were given → user typed an unknown command. Print a clear
//      error pointing at WHICH word was wrong, suggest a close match,
//      list every valid command, and exit non-zero. Commander's own
//      "unknown option" error never fires for these because we set
//      allowUnknownOption(true) on the root above.
program.action(async (_opts, command) => {
  if (command.args.length > 0) {
    const bad = command.args[0];
    const known = program.commands.filter((c) => !c._hidden).map((c) => c.name()).sort();
    process.stderr.write(`error: '${bad}' no es un comando válido de kj\n`);
    const suggestions = suggestSimilarCommands(bad, known);
    if (suggestions.length > 0) {
      const list = suggestions.map((s) => `'${s}'`).join(suggestions.length === 2 ? " o " : ", ");
      process.stderr.write(`\n¿Quisiste decir ${list}?\n`);
    }
    process.stderr.write("\nComandos disponibles:\n");
    for (const c of known) process.stderr.write(`  ${c}\n`);
    process.stderr.write("\nUsa 'kj --help' para más información, o 'kj <comando> --help' para detalles de un subcomando.\n");
    process.exit(1);
  }
  const { config } = await loadConfig().catch(() => ({ config: null }));
  printWelcomeScreen({ version: PKG_VERSION, config });
});

// KJC-BUG-0458 (ADR 0040): every gh kj runs uses the repo's account, not whichever another
// session left active. A broken config is each command's to report; here it only means the
// account comes from the remote. Kept in a top-level try: the SEA build wraps from here on.
try {
  if (HAS_CWD) {
    const { config } = await loadConfig().catch(() => ({ config: null }));
    const githubAccount = config?.review?.github_account ?? null;
    applyDeclaredGhConfig({ projectDir: process.cwd() });
    const ghPin = pinGhAccount({ account: githubAccount });
    if (githubAccount && ghPin.reason) console.warn(`\x1b[33m[warn]\x1b[0m review.github_account: ${ghPin.reason}`);
  }
} catch (err) {
  console.warn(`\x1b[33m[warn]\x1b[0m gh account not pinned: ${err.message}`);
}

// One-shot ~/.kj/ → ~/.karajan/ consolidation. Idempotent via marker
// file; failures non-blocking. See src/utils/home-migration.js.
// Static import — the migrator runs on every kj invocation, no
// lazy-load benefit + the architectural dynamic-imports budget would
// otherwise grow by one for a permanent caller.
try {
  await migrateKjToKarajan();
} catch (err) {
  console.warn(`\x1b[33m[warn]\x1b[0m home migration skipped: ${err.message}`);
}

// HU-5558: a project whose migrations are pending is migrated before the command's own work (stderr only).
try {
  if (HAS_CWD) await migrateCurrentProject();
} catch (err) {
  console.warn(`\x1b[33m[warn]\x1b[0m project migrations skipped: ${err.message}`);
}

try {
  await program.parseAsync();
  // HU-4306: the one place every human act passes through once it has succeeded.
  if (!process.exitCode) {
    try {
      logActsEnd([...attempted].map(actIdOf), process.exitCode);
      for (const label of attempted) closeHandoffsOfAct({ projectDir: process.cwd(), label, args: process.argv.slice(2) });
    } catch (err) {
      console.warn(`\x1b[33m[warn]\x1b[0m the act succeeded but its handoff was not closed: ${err.message}`);
    }
  } else logActsEnd([...attempted].map(actIdOf), process.exitCode); // HU-5262: a non-zero exit code without a throw is a failed act too
} catch (error) {
  for (const label of attempted) logAct({ act: actIdOf(label), step: "error", outcome: "failed", reason: error.typed ? typedReason(error.typed) : error.message });
  // HU-6157: the start warning already gave the reason of a deleted folder; it is not printed twice.
  if (HAS_CWD || !isDeletedCwdError(error)) console.error(explainGhError(error.message)); // HU-5350: a rejected pinned gh token says how to renew it
  process.exit(1);
}
