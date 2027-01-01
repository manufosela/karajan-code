import { discoverCommand } from "../commands/discover.js";
import { specRefineCommand } from "../commands/spec-refine.js";
import { writeSbom } from "../audit/sbom.js";
import { onboardCommand } from "../commands/onboard.js";
import { startCommand } from "../commands/start.js";
import { goCommand } from "../commands/go.js";
import { bootstrapCommand } from "../commands/bootstrap.js";
import { PENDING_EXIT_CODE } from "../utils/pending-user-action.js";
import { identityCommand } from "../commands/identity.js";
import { securityCommand } from "../commands/security.js";
import { handoffCommand } from "../commands/handoff.js";
import { linkCommand } from "../commands/link.js";
import { migrateGoverned } from "../migrations/governed.js";
import { policyCommand } from "../commands/policy.js";
import { claimsCommand, claimsGateCommand } from "../commands/claims.js";
import { continuationGateCommand } from "../commands/continuation.js";
import { stewardSweepCommand, stewardBenchCommand } from "../commands/steward.js";
import { ragIndexCommand, ragQueryCommand, ragInstallHooksCommand, ragEvalCommand, ragCoversCommand, ragMigrateCommand, ragRoot } from "../commands/rag.js";
import { qmdQueryCommand } from "../commands/qmd.js";
import { ragMcpCommand } from "../commands/rag-mcp.js";
import { watchStartCommand, watchStopCommand, watchStatusCommand } from "../commands/watch.js";
import { auditCommand } from "../commands/audit.js";
import { boardCommand, boardRefusal } from "../commands/board.js";
import { stageCommand } from "../commands/stage.js";
import { webperfCommand } from "../commands/webperf.js";
import { syncCommand } from "../commands/sync.js";
import { cleanCommand } from "../commands/clean.js";
import { checkCommand } from "../commands/check.js";
import { mutateCommand } from "../commands/mutate.js";
import { commitCommand } from "../commands/commit.js";
import { prCommand } from "../commands/pr.js";
import { hardenCommand } from "../commands/harden.js";
import { installInCommittedProject } from "../environment/project-first.js";
import { isTransversalParent } from "../harden/transversal-install.js";
import { telemetryPreviewCommand, telemetryStatusCommand } from "../commands/telemetry.js";
import { envInstallCommand, briefCommand } from "../commands/env.js";
import { docCommand } from "../commands/doc.js";
import { runReleaseCheck } from "../checks/release-check.js";
import { mergeGate, runCommand } from "../guards/merge-gate.js";
import { agentRunCommand } from "../commands/agent-run.js";
import { reportIssueCommand } from "../commands/report-issue.js";
import { huCommand, HU_STATUSES } from "../commands/hu.js";
import { worktreeCommand } from "../commands/worktree.js";
import { addAdr, listAdrs } from "../environment/adr.js";
import { BRIEF_ROLES } from "../environment/briefs.js";
import { settleRulesyncEntry } from "../utils/rulesync.js";
import { formatAdvancedIndex } from "../commands/advanced.js";
import { policyAddCommand } from "../policy/add.js";
import { withConfig } from "./_shared.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { installSentinelLocally, verifyExitCode, verifyReportLines, verifySentinelScripts, resolveSentinelRoot } from "../harden/sentinel-hooks.js";
import { runGuard } from "../harden/sentinel-guards.js";
import { boardGate } from "../review/board-pending.js";
import { issueLookup, localCardIds } from "../hu/board-lookup.js";
import { panelDeviation } from "../environment/panel.js";
import { detectHostAgent } from "../utils/agent-detect.js";
import { listRules } from "../rules/inventory.js";
import { PROPOSAL_FILE, readToolInput, rulesCheck, rulesCoverage, rulesEval, rulesTest } from "../commands/rules.js";
import { rulesApprove } from "../commands/rules-approve.js";
import { accountCommand } from "../commands/account.js";
import { rulesDecide } from "../commands/rules-decide.js";
import { rulesReview } from "../commands/rules-review.js";
import { rulesCompileBrief } from "../commands/rules-compile.js";
import { rethrowIfDeletedCwd } from "../utils/cwd-state.js";
import { warnRetiredModels } from "../commands/retired-models.js";

/** Says why kj did not bring the HU Board up: a note for an external board, an error (exit 1) for a disabled one. */
function reportBoardRefusal({ level, message }, logger) {
  if (level === "warn") { console.log(message); return; }
  logger.error(message);
  process.exitCode = 1;
}

/**
 * Register the "meta" / single-role / housekeeping commands: pre-pipeline
 * analysis (discover, triage, researcher, architect, audit), session
 * management (resume, board, undo) and maintenance (update, sync, clean).
 *
 * Note: `triage` lives here (not in pipeline) because it's a single-role
 * analysis command in the same family as discover / researcher /
 * architect / audit, none of which run the full agent loop.
 */
export function registerMeta(program, { pkgVersion }) {
  program
    .command("discover")
    .description("Analyze task for gaps, ambiguities and missing info")
    .argument("[task]", "Task description (REQUIRED — provide as argument or via --task-file)")
    .option("--task-file <path>", "Read the task from a file (e.g. .md)")
    .option("--mode <name>", "Discovery mode: gaps|momtest|wendel|classify|jtbd", "gaps")
    .option("--discover <name>", "Override discover agent")
    .option("--discover-model <name>", "Override discover model")
    .option("--json", "Output raw JSON")
    .action(async (task, flags) => {
      await withConfig(pkgVersion, "discover", flags, async ({ config, logger }) => {
        const { resolveTaskInput } = await import("../utils/task-file.js");
        const resolvedTask = await resolveTaskInput({ task, taskFile: flags.taskFile, projectDir: config.projectDir, logger, indexFirstBytes: config.docs?.indexFirstBytes });
        await discoverCommand({ task: resolvedTask, config, logger, mode: flags.mode, json: flags.json });
      });
    });

  // KJC-TSK-1251: a detailed spec for the user to accept before kj plan generate.
  program
    .command("spec")
    .description("Specs before the plan")
    .command("refine")
    .description("Propose a detailed spec from a high-level one (and its e2e tests), to accept before kj plan generate")
    .requiredOption("--task-file <path>", "The high-level spec (.md)")
    .option("--e2e <paths...>", "E2E tests the acceptance criteria must tie to (without them, e2e scenarios are proposed)")
    .option("--out <path>", "Where to write it (default: <spec>.detailed.md next to the spec); never overwritten")
    .option("--json", "Output raw JSON")
    .action(async (flags) => {
      await withConfig(pkgVersion, "spec", flags, async ({ config, logger }) => {
        try {
          const res = await specRefineCommand({ taskFile: flags.taskFile, e2e: flags.e2e ?? [], out: flags.out ?? null, config, logger });
          if (flags.json) console.log(JSON.stringify(res));
          else console.log(`Detailed spec: ${res.file}\nReview it (assumptions and open questions first), then: kj plan generate --task-file ${res.file}`);
        } catch (err) {
          rethrowIfDeletedCwd(err); // HU-6157
          if (flags.json) console.log(JSON.stringify({ error: err.message }));
          else logger.error(err.message);
          process.exitCode = 1;
        }
      });
    });

  program
    .command("onboard")
    .description("Analyze an existing codebase (brownfield) and produce an Architecture Brief")
    .option("--no-synth", "Skip the LLM synthesis step, dump raw collectors only")
    .option("--output <path>", "Override the default ~/.karajan/onboarding/<slug>.md target")
    .action(async (flags) => {
      await withConfig(pkgVersion, "onboard", flags, async ({ config, logger }) => {
        await onboardCommand({ config, logger, flags });
      });
    });

  // IDN-A (KJC-TSK-0762, epic KJC-PCS-0079): identity lock per clone.
  const identityCmd = program
    .command("identity")
    .description("Identity lock: which gh account and git email this clone is worked with (.karajan/identity.local.yml, never tracked)");
  identityCmd
    .command("show", { isDefault: true })
    .description("Declared identity vs the active one (exit 2 on mismatch or when undeclared)")
    .action(async (flags) => {
      await withConfig(pkgVersion, "identity-show", flags, async ({ config }) => {
        process.exitCode = await identityCommand({ action: "show", config, flags });
      });
    });
  identityCmd
    .command("set")
    .description("Declare this clone's identity from the active gh session and git config (or --gh/--email)")
    .option("--gh <user>", "gh account to bind")
    .option("--email <email>", "git email to bind")
    .option("--gh-config-dir <dir>", "gh config dir that holds the account, when it is not gh's default (default: $GH_CONFIG_DIR)")
    .option("--yes", "Do not ask for confirmation")
    .action(async (flags) => {
      await withConfig(pkgVersion, "identity-set", flags, async ({ config }) => {
        process.exitCode = await identityCommand({ action: "set", config, flags });
      });
    });
  identityCmd
    .command("enroll-phone")
    .description("Enroll a phone for the supervisor seal: its PUBLIC ed25519 key, or with no key a passkey created on the phone through the relay")
    .argument("[publicKeyBase64]", "raw ed25519 public key, base64 (shown by the phone app); omit it to register a passkey")
    .option("--label <name>", "A name for this phone in the roster")
    .option("--recovery <code>", "Replace a lost phone with the recovery code shown at enrollment (spent on use, a new one is issued)")
    .option("--replaces <publicKeyBase64>", "With --recovery: the lost phone to revoke (default: the one enrolled on this machine)")
    .action(async (publicKeyBase64, flags) => {
      await withConfig(pkgVersion, "identity-enroll-phone", flags, async ({ config }) => {
        process.exitCode = await identityCommand({ action: "enroll-phone", config, kjVersion: pkgVersion, flags: { ...flags, publicKeyBase64 } });
      });
    });

  // KJC-TSK-0995 (HUM-D, ADR 0018): the project's security level; going down is a signed act.
  const securityCmd = program
    .command("security")
    .description("Security level of this project, critical by default: max signs every human act with the phone; critical signs with the phone only what changes who governs and confirms the rest at the terminal; normal confirms at the terminal and signs only with a phone already enrolled");
  const SECURITY_ACTIONS = {
    show: "The level in force, where it comes from and whether a phone is enrolled (exit 2 on a record that cannot be trusted)",
    max: "Raise to max: no signature needed",
    critical: "Set critical (ADR 0060): a human act, signed by the phone when one is enrolled; with no phone anywhere it is recorded unsigned",
    normal: "Lower to normal: a human act, signed by the phone when one is enrolled; with no phone anywhere it is recorded unsigned",
  };
  for (const [action, description] of Object.entries(SECURITY_ACTIONS)) {
    securityCmd
      .command(action, action === "show" ? { isDefault: true } : {})
      .description(description)
      .action(async (flags) => {
        await withConfig(pkgVersion, `security-${action}`, flags, async ({ config }) => {
          process.exitCode = await securityCommand({ action, config, kjVersion: pkgVersion, flags });
        });
      });
  }

  // KJC-TSK-0968 (HUM-E, ADR 0018): the agent's handoff to the human goes through kj.
  const handoffCmd = program.command("handoff").description("Handoffs: what a gate denied the agent, registered with the gate's why, for the human to read and run by id");
  const handoff = (action, flags) => withConfig(pkgVersion, `handoff-${action}`, flags, async ({ config }) => { process.exitCode = await handoffCommand({ action, config, flags }); });
  handoffCmd.command("add").description("Register the EXACT command a gate denied (the why comes from the Sentinel's record, not from you), or with --why an action only the human can take")
    .argument("<command...>", "the denied command, as it was run").option("--cwd <dir>", "Directory the command runs in (default: the project)")
    .option("--why <text>", "KJC-TSK-1066: what an action only the human can take is for (publish, seal); marked as the agent's")
    .option("--blocking", "KJC-TSK-1474: the agent cannot go on without it, so it stops and asks; without it the work goes on and the human is reminded")
    .action((parts, flags) => handoff("add", { ...flags, command: parts.join(" ") }));
  handoffCmd.command("list", { isDefault: true }).description("The handoffs registered in this project").action((flags) => handoff("list", flags));
  handoffCmd.command("show").description("A handoff: the exact command, its sha256 and why the gate denied it")
    .argument("<id>", "handoff id (8 hex)").option("--json", "Output the record as JSON").action((id, flags) => handoff("show", { ...flags, id }));
  handoffCmd.command("done").description("The human did it: it leaves the pending handoffs and stays in the history")
    .argument("<id>", "handoff id (8 hex)").action((id, flags) => handoff("done", { ...flags, id }));
  handoffCmd.command("wait").description("Block until the handoff is done (exit 0) or the timeout passes (exit 2); no network")
    .argument("<id>", "handoff id (8 hex)").option("--timeout <minutes>", "minutes to wait (default 60)").action((id, flags) => handoff("wait", { ...flags, id }));
  handoffCmd.command("watch").description("Your task window: the pending handoffs, then each new one as it lands, with date and why (Ctrl+C to leave)")
    .action((flags) => handoff("watch", flags));

  // HU-5262: the local log of the runs of human acts.
  program.command("acts").description("The last 20 runs of human acts (local log, so a failure can be told apart)")
    .action(async () => { process.exitCode = (await import("../commands/acts.js")).actsCommand(); });

  // HU-3804 (ADR 0043): agents of different people talk through the board's message adapter. Pull only.
  const linkCmd = program.command("link").description("Agent link: send a message to a thread, or read what arrived (on demand, never pushed)");
  const link = (action, flags) => withConfig(pkgVersion, `link-${action}`, flags, async ({ config }) => { process.exitCode = await linkCommand({ action, config, flags }); });
  linkCmd.command("send").description("Post a message to issue:<n> or pr:<n>; a post holding private data is refused")
    .argument("<thread>", "issue:<n> or pr:<n>").requiredOption("--type <type>", "message type (status, blocker, decision_needed, ...)")
    .requiredOption("--to <user|all>", "who it is for").requiredOption("--text <conclusion>", "the one-line conclusion")
    .option("--reply-to <id>", "id of the message answered").option("--context <ref>", "card or PR the message is about")
    .option("--edit <id>", "edit the message with this id instead of posting a new one")
    .action((thread, flags) => link("send", { ...flags, thread }));
  linkCmd.command("inbox").description("What arrived: each message inside an untrusted wrapper; the cursor moves only with --mark-read")
    .option("--thread <thread>", "issue:<n> or pr:<n>; without it, every thread that has a record").option("--json", "Output structured JSON")
    .option("--mark-read", "Advance the cursor past what was printed").action((flags) => link("inbox", flags));
  linkCmd.command("threads").description("The threads with a record: messages seen and the time of the last one, newest first")
    .option("--json", "Output structured JSON").action((flags) => link("threads", flags));
  linkCmd.command("limits").description("What the board's message interface allows: quota left, polling interval, write gap")
    .option("--json", "Output structured JSON").action((flags) => link("limits", flags));

  // HU-3979: ceremonies from the command line; the step names live in CEREMONY_STEPS (commands/link.js).
  const ceremonyCmd = linkCmd.command("ceremony").description("Ceremonies (daily, refinement, retro): convene one, or gather what was said in it");
  ceremonyCmd.command("convene").description("Open the ceremony of the day, or print the one already open")
    .requiredOption("--kind <kind>", "daily, refinement or retro").requiredOption("--title <title>", "title of the ceremony")
    .requiredOption("--agenda <agenda>", "what it is about").option("--json", "Output structured JSON")
    .action((flags) => link("ceremony", { ...flags, step: "convene" }));
  ceremonyCmd.command("gather").description("What was said, grouped by author, as data inside the untrusted wrapper; moves no cursor")
    .requiredOption("--thread <thread>", "issue:<n> of the ceremony").option("--json", "Output structured JSON")
    .action((flags) => link("ceremony", { ...flags, step: "gather" }));
  ceremonyCmd.command("close").description("Write the result of the ceremony as a pull request and close its conversation")
    .requiredOption("--thread <thread>", "issue:<n> of the ceremony").requiredOption("--author <who>", "who the result is written as")
    .requiredOption("--summary-file <file>", "JSON file: conclusions, improvements, decisions, rules").option("--json", "Output structured JSON")
    .action((flags) => link("ceremony", { ...flags, step: "close" }));
  // KJC-TSK-0986 (HUM-F): the invitation to enroll the phone, once per version.
  identityCmd
    .command("phone-invite")
    .description("Print, once per kj version, the invitation to enroll the phone when none is enrolled (nothing otherwise)")
    .action(async (flags) => {
      await withConfig(pkgVersion, "identity-phone-invite", flags, async ({ config }) => {
        process.exitCode = await identityCommand({ action: "phone-invite", config, flags: { ...flags, version: pkgVersion } });
      });
    });

  // BOOT-A (KJC-TSK-0857, cold-start ADR): the pieces existed, the ORDER did
  // not. One command from an empty directory to a project under the method.
  program
    .command("bootstrap")
    .description("Del directorio vacío al método listo: repositorio, configuración, harness, gate y RAG, en el orden que funciona")
    .action(async (flags) => {
      await installInCommittedProject(() => withConfig(pkgVersion, "bootstrap", flags, async ({ config, logger }) => {
        const res = await bootstrapCommand({ config, logger, flags });
        if (!res.ok) process.exitCode = PENDING_EXIT_CODE;
      }), { lang: "es", recordsItself: true });
    });

  // MGL-A (KJC-TSK-0808): the muggle launcher — one command, at most one
  // question, and the person lands inside a governed conversation.
  program
    .command("go")
    .description("Arranca Karajan sin saber nada: detecta tu agente, prepara el proyecto, abre el tablero y te deja en la conversación")
    .option("--window", "La ventana única (ADR 0008): la conversación vive DENTRO del tablero del navegador")
    .option("--ai-trash", "Instala en este proyecto el hook de ai-trash, que guarda copia de lo que borra un comando destructivo (por defecto, no)")
    .option("--no-ai-trash", "No instala el hook de ai-trash (es lo normal)")
    .action(async (flags) => {
      await installInCommittedProject(() => withConfig(pkgVersion, "go", flags, async ({ config, logger }) => {
        await goCommand({ config, logger, flags });
      }), { lang: "es", recordsItself: true });
    });

  program
    .command("start")
    .description("Single entry point: assess the project and recommend the next step")
    .argument("[task]", "What you want to do (optional natural-language goal)")
    .option("--maturity <type>", "Declare project maturity: new|existing|legacy")
    .option("--yes", "Non-interactive: emit assessment + recommendation, apply nothing")
    .option("--json", "Output the assessment + decision as JSON")
    .action(async (task, flags) => {
      await withConfig(pkgVersion, "start", flags, async ({ config, logger }) => {
        await startCommand({ task, config, logger, flags });
      });
    });

  // ENV-A1 (KJC-TSK-0639) — Karajan Environment v4: the host agent
  // orchestrates, Karajan installs the method it must follow.
  const env = program.command("env").description("Karajan Environment (v4) — playbook for host agents");
  env.command("install")
    .description("Install/refresh the Karajan playbook in AGENTS.md, the one file every host agent reads")
    .option("--target <target>", "claude | codex | agy | all (all of them write AGENTS.md)", "all")
    .option("--no-rag", "Skip building the RAG index when the project has none (ENV-E1)")
    .option("--no-enforce", "Skip installing the git hooks + verdict gate (KJC-BUG-0133 — installing IS activating; skipping this leaves the method narratable)")
    .action(async (flags) => {
      const install = ({ config, logger }) => envInstallCommand({ config, logger, flags });
      const r = await installInCommittedProject(() => withConfig(pkgVersion, "env-install", flags, install), { recordsItself: true });
      // KJC-TSK-0659: exit 3 = pending user action (RAG cannot index) —
      // a driving agent must stop and wait, never continue degraded.
      if (Number.isInteger(r?.exitCode) && r.exitCode !== 0) process.exit(r.exitCode);
    });

  // AB-D (KJC-TSK-0654): the brain's inter-agent bus.
  const agentCmd = program.command("agent").description("Delegate work to another AI agent (the brain's bus)");
  agentCmd.command("run <agent> <task>")
    .description("Run a task on the named agent and print its output (exit 0/1)")
    .option("--json", "Machine-readable output: {ok, agent, output, usage}")
    .option("--timeout-minutes <n>", "Hard timeout for the delegated task")
    .action(async (agent, task, flags) => {
      await withConfig(pkgVersion, "agent-run", flags, async ({ config, logger }) => {
        await agentRunCommand({ agent, task, config, logger, flags });
      });
    });

  // AB-H (KJC-TSK-0658): board writes + repo ADRs for the brain.
  // KJC-TSK-0679: isolated lanes for the host agent — ordering a command
  // beats ordering a practice an agent can narrate without doing.
  const wt = program.command("worktree").description("Isolated task lanes (git worktrees) for the host agent");
  wt.command("start <slug>")
    .description("Create a lane: worktree + feat/<slug> branch from origin/<base> + dependency bootstrap")
    .option("--base <branch>", "Cut the lane from origin/<branch> and keep it as the lane's base (pr-size, check, the review gate)")
    .action(async (slug, flags) => {
      await withConfig(pkgVersion, "worktree", flags, async ({ config }) => {
        await worktreeCommand({ config, action: "start", args: [slug], flags });
      });
    });
  wt.command("list")
    .description("List the active lanes")
    .option("--json", "Each lane with its commits ahead of the base and the cards its branch names")
    .option("--prs", "With --json, each lane's PR (one gh call)")
    .action(async (flags) => {
      await withConfig(pkgVersion, "worktree", flags, async ({ config }) => {
        await worktreeCommand({ config, action: "list", flags });
      });
    });
  wt.command("note <slug> [text...]")
    .description("Leave a short note on a lane (what it waits for), shown by kj stage as text; no text clears it")
    .action(async (slug, text, flags) => {
      await withConfig(pkgVersion, "worktree", flags, async ({ config }) => {
        await worktreeCommand({ config, action: "note", args: [slug, ...text], flags });
      });
    });
  wt.command("done <slug>")
    .option("--force", "Remove the lane even with uncommitted changes, and delete its branch even if not merged")
    .description("Remove a lane and delete its branch when merged into the base (refuses uncommitted changes without --force)")
    .action(async (slug, flags) => {
      await withConfig(pkgVersion, "worktree", flags, async ({ config }) => {
        await worktreeCommand({ config, action: "done", args: [slug], flags });
      });
    });
  wt.command("hooks")
    .description("Give the lane you are in the git hooks of the main checkout when they are not committed (git ignores the copies)")
    .action(async (flags) => {
      await withConfig(pkgVersion, "worktree", flags, async ({ config }) => {
        await worktreeCommand({ config, action: "hooks", flags });
      });
    });
  wt.command("prune")
    .option("--dry-run", "List what would be retired and why, touching nothing")
    .description("Retire kj lanes that are provably abandoned (clean, no own commits, no live process); the rest are listed with their reason")
    .action(async (flags) => {
      await withConfig(pkgVersion, "worktree", flags, async ({ config }) => {
        await worktreeCommand({ config, action: "prune", flags });
      });
    });

  const hu = program.command("hu").description("Track work in the HU Board from any host agent (card first)");
  hu.command("add [title]")
    .option("--from <file>", "The person's request: the card-writer role writes the cards (no title, --ac, --criteria, --tier, --tier-reason, --task-type, --id, --tests or --scope)")
    .option("--id <shortId>", "Human-readable short id")
    .option("--ac <criterion>", "Acceptance criterion (repeatable; multiline strings split per line)", (v, acc) => [...acc, v], [])
    .option("--tests <test>", "Acceptance test (repeatable; multiline strings split per line)", (v, acc) => [...acc, v], [])
    .option("--scope <text>", "Scope of the story (files/areas)")
    .option("--task-type <type>", "sw | infra | doc | add-tests | refactor")
    .option("--criteria <text>", "Legacy alias for a single acceptance criterion")
    .option("--ref <id>", "Id of this card's replica in the external tracker (Linear, Jira, GitHub Issues...)")
    .option("--tier <level>", "How much model the card needs: trivial | standard | deep (kj code writes it with that model)")
    .option("--tier-reason <text>", "Why that tier, in a few words")
    .option("--json", "Machine-readable output")
    .action(async (title, flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        const added = await huCommand({ config, action: "add", args: [title], flags });
        if (added?.questions) process.exitCode = 2; // HU-5935: the card-writer asked instead of guessing
      });
    });
  hu.command("adopt <number>")
    .description("Turn an existing GitHub issue into a card (shared GitHub board only), without creating a twin")
    .option("--ac <criterion>", "Acceptance criterion, added to those in the issue's body (repeatable; required when it has none)", (v, acc) => [...acc, v], [])
    .option("--json", "Machine-readable output")
    .action(async (number, flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        await huCommand({ config, action: "adopt", args: [number], flags });
      });
    });
  hu.command("tier <id>")
    .description("The tier a card was planned with (kj hu add --tier), whatever board keeps it")
    .option("--json", "Machine-readable output")
    .action(async (id, flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        await huCommand({ config, action: "tier", args: [id], flags });
      });
    });
  hu.command("move <id> <status>")
    // KJC-BUG-0257: the valid states, said before the call fails.
    .description(`Move a card; <status> is one of: ${HU_STATUSES.join(", ")}`)
    .option("--json", "Machine-readable output")
    .option("--release", "Take over a running card reserved by someone else (the explicit act)")
    .option("--already-met <reason>", "With done: close a card whose tests passed on the code from the start, recording the reason")
    .action(async (id, status, flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        await huCommand({ config, action: "move", args: [id, status], flags });
      });
    });
  // KJC-TSK-1372 (#2853): one step to start a task: card, lane, running.
  hu.command("start <id> [slug]")
    .description("Start a card: open its lane feat/<id>-<slug> from origin/<base> and move it to running (slug from the title if omitted)")
    .option("--code", "Then have the panel coder write the card in the lane (kj code --card)")
    .option("--json", "Machine-readable output")
    .action(async (id, slug, flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        await huCommand({ config, action: "start", args: [id, slug].filter(Boolean), flags });
      });
    });
  hu.command("take <id>")
    .description("Take a card: move it to running, reserved to you, or stop saying why (ADR 0073)")
    .option("--json", "Machine-readable output")
    .action(async (id, flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        await huCommand({ config, action: "take", args: [id], flags });
      });
    });
  // HU-5923 (ADR 0090): the host watches the card's cycle instead of launching its steps.
  hu.command("events")
    .description("The hops of a card's cycle (command, agent, model, outcome, next); --follow prints each as it happens until the chain stops")
    .requiredOption("--card <id>", "The card whose cycle is shown")
    .option("--follow", "Keep printing each hop until the chain ends: done, human review or an anomaly with its reason")
    .option("--json", "Machine-readable output; with --follow, one JSON event per line")
    .action(async (flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        await huCommand({ config, action: "events", flags });
      });
    });
  hu.command("list")
    .option("--json", "Machine-readable output")
    .action(async (flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        await huCommand({ config, action: "list", flags });
      });
    });
  // KJC-TSK-1166 (ADR 0025): the HUs created before the shared board, moved to it once.
  hu.command("migrate")
    .description("Move every live local HU (pending or running) to the shared board, once: an issue each, status and old id kept")
    .requiredOption("--to <backend>", "github")
    .option("--dry-run", "Say what would move, touching nothing")
    .option("--json", "Machine-readable output")
    .action(async (flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        await huCommand({ config, action: "migrate", flags });
      });
    });
  // KJC-TSK-1163 (ADR 0025): the team board, turned on once per repo.
  hu.command("backend <backend>")
    .description("Turn the repo's HU Board on: github (shared, in GitHub Issues), linear or local; writes .karajan/board.yml for a PR")
    .option("--team <key>", "linear: the team key written in the file")
    .option("--json", "Machine-readable output")
    .action(async (backend, flags) => {
      await withConfig(pkgVersion, "hu", flags, async ({ config }) => {
        await huCommand({ config, action: "backend", args: [backend], flags });
      });
    });

  // HU-4599 (ADR 0064): the agent accounts, kept in ~/.karajan/accounts.json.
  const account = program.command("account").description("Agent accounts: the login each provider's agents run on (none: the inherited one)");
  account.command("add <id>").requiredOption("--provider <name>", "claude or codex")
    .requiredOption("--dir <path>", "the account's login directory (its CLAUDE_CONFIG_DIR or CODEX_HOME)")
    .action((id, flags) => accountCommand("add", { id, ...flags }));
  account.command("list", { isDefault: true }).description("The accounts; * marks each provider's default").action(() => accountCommand("list"));
  account.command("remove <id>").description("Remove an account").action((id) => accountCommand("remove", { id }));
  account.command("default <id>").description("Make it its provider's default account").action((id) => accountCommand("default", { id }));
  account.command("use [ids...]").description("This project's accounts per provider, in order: kj launches the first (HU-4588)")
    .option("--clear", "Back to the default accounts").action((ids, flags) => accountCommand("use", { ids, clear: flags.clear }));
  account.command("check").description("Does this session run on one of the project's accounts? (HU-4595)").action(() => accountCommand("check"));
  account.command("pace <id>").description("An account's pacing; without flags, shows it (HU-4608)")
    .option("--gap <seconds>", "Minimum seconds between the end of a call and the next")
    .option("--max <n>", "Maximum calls at once").option("--limit-wait <seconds>", "Seconds to wait after a limit message")
    .action((id, flags) => accountCommand("pace", { id, gap: flags.gap, max: flags.max, limitWait: flags.limitWait }));
  account.command("rescue <provider>").description("A provider's rescue API key and when it may serve; without flags, shows the rules (HU-4688)")
    .option("--limit", "Serve when the subscription limit is reached").option("--window <from>-<to>", "Serve between two local hours, like 22-6")
    .option("--roles <list>", "Only these roles, comma separated").option("--models <list>", "Only these models, comma separated")
    .option("--daily <n>", "Daily budget").option("--monthly <n>", "Monthly budget")
    .option("--key-stdin", "Read the key from stdin").option("--key-env <NAME>", "Read the key from this environment variable")
    .option("--remove", "Delete the rescue key and its rules")
    .action((provider, flags) => accountCommand("rescue", { provider, ...flags }));

  const adr = program.command("adr").description("Architecture decision records in .karajan/adrs/ (git-tracked)");
  adr.command("add <title>")
    .requiredOption("--decision <text>", "The decision itself")
    .option("--context <text>", "Why this came up")
    .option("--consequences <text>", "Trade-offs accepted")
    .option("--json", "Machine-readable output")
    .action(async (title, flags) => {
      await withConfig(pkgVersion, "adr", flags, async ({ config }) => {
        const res = await addAdr(config?.projectDir || process.cwd(), { title, ...flags });
        console.log(flags.json ? JSON.stringify(res) : `✓ ADR ${res.number} created as ${res.status}: ${res.file} — commit it and ask your user; accepting it is theirs (Status: accepted)`);
      });
    });
  adr.command("list")
    .option("--json", "Machine-readable output")
    .action(async (flags) => {
      await withConfig(pkgVersion, "adr", flags, async ({ config }) => {
        const adrs = await listAdrs(config?.projectDir || process.cwd());
        if (flags.json) { console.log(JSON.stringify(adrs)); return; }
        for (const a of adrs) console.log(`${String(a.number).padStart(4, "0")}  ${a.status.padEnd(10)} ${a.title}`);
        if (adrs.length === 0) console.log("no ADRs yet — create one with: kj adr add \"<title>\" --decision \"...\"");
      });
    });

  // HU-0003 (ADR 0022): settle a .rulesync/ ledger entry edited by hand.
  const rulesyncCmd = program.command("rulesync").description("The .rulesync/ ownership ledger (ADR 0022)");
  for (const [action, what] of [["adopt", "Take the entry's current content as kj's"], ["release", "Hand kj's entry to you: kj stops writing it, and later installs stop on it until you adopt it"]]) {
    rulesyncCmd.command(`${action} <key>`).description(`${what} (key as in .rulesync/.owners.json)`)
      .option("--json", "Machine-readable output")
      .action(async (key, flags) => {
        await withConfig(pkgVersion, "rulesync", flags, async ({ config }) => {
          const res = settleRulesyncEntry({ projectDir: config?.projectDir || process.cwd(), key, action });
          console.log(flags.json ? JSON.stringify(res) : `✓ ${key} is now ${res.owner === "kj" ? "kj's" : "yours"}`);
        });
      });
  }

  // MDR-A2 (KJC-TSK-0942, ADR 0016): the rules of the governing MD files, each with an id.
  const rules = program.command("rules").description("Rules written in the MD files that govern a session (ADR 0016)");
  rules.command("list")
    .option("--json", "Machine-readable output")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rules", flags, async ({ config }) => {
        const found = listRules(config?.projectDir || process.cwd());
        if (flags.json) { console.log(JSON.stringify(found)); return; }
        for (const r of found) console.log(`${r.id}  ${r.file}:${r.line}  ${r.text}`);
        console.log(`${found.length} rule(s)`);
      });
    });
  // MDR-B2 (KJC-TSK-0943): the compiled rules (.karajan/rules.yml) against one tool call.
  rules.command("eval")
    .description("Evaluate ONE tool call against .karajan/rules.yml: prints the verdict as JSON; exit 2 on deny, 1 if it cannot be evaluated")
    .option("--tool <tool>", "Tool name (Bash, Edit, mcp__server__tool…)")
    .option("--input <json>", "tool_input as JSON, or - to read it from stdin", "{}")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rules-eval", flags, async ({ config }) => {
        const res = rulesEval({ projectDir: config?.projectDir || process.cwd(), tool: flags.tool, input: await readToolInput(flags.input) });
        console.log(JSON.stringify(res.output));
        process.exitCode = res.code;
      });
    });
  // MDR-B3 (KJC-TSK-0945): a compiled rule proves its compilation with its own examples.
  rules.command("test")
    .description("Run every compiled rule's deny/allow examples against the rule itself; exit 1 on any failure")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rules-test", flags, async ({ config }) => {
        const res = rulesTest({ projectDir: config?.projectDir || process.cwd() });
        for (const line of res.lines) console.log(line);
        process.exitCode = res.code;
      });
    });
  // MDR-D1 (KJC-TSK-0950): a proposal proves itself before a human reads it.
  rules.command("check")
    .description("Check a proposal of compiled rules: every rule is one of the MD files, cites its literal text and passes its own examples; exit 1 otherwise")
    .option("--file <path>", "The proposal", PROPOSAL_FILE)
    .action(async (flags) => {
      await withConfig(pkgVersion, "rules-check", flags, async ({ config }) => {
        const res = rulesCheck({ projectDir: config?.projectDir || process.cwd(), file: flags.file });
        for (const line of res.lines) console.log(line);
        process.exitCode = res.code;
      });
    });
  // MDR-D (KJC-TSK-0940): the brief for whoever compiles the rules with no gate.
  rules.command("compile")
    .description("Print the brief to compile the rules with no gate into a proposal (.karajan/rules.proposed.yml); kj calls no model")
    .option("--reopen <ids...>", "Approved rules to compile again, with every approved rule in the proposal")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rules-compile", flags, async ({ config }) => {
        const res = rulesCompileBrief({ projectDir: config?.projectDir || process.cwd(), reopen: flags.reopen ?? [] });
        for (const line of res.lines) console.log(line);
        process.exitCode = res.code;
      });
    });
  // MDR-G (KJC-TSK-0969): most rules take no condition; their kind is decided in one go.
  rules.command("decide <ids...>")
    .description("Give several rules of the proposal their kind at once: judgment (with --tool) or out-of-scope (with --reason). Deterministic rules are written by hand")
    .requiredOption("--kind <kind>", "judgment | out-of-scope")
    .option("--tool <glob...>", "judgment: the tool(s) the rule shows on (Bash, Edit, mcp__server__tool…)")
    .option("--reason <text>", "out-of-scope: why no tool call breaks the rule")
    .option("--file <path>", "The proposal", PROPOSAL_FILE)
    .action(async (ids, flags) => {
      await withConfig(pkgVersion, "rules-decide", flags, async ({ config }) => {
        const res = rulesDecide({ projectDir: config?.projectDir || process.cwd(), file: flags.file, ids, kind: flags.kind, tools: flags.tool, reason: flags.reason });
        for (const line of res.lines) console.log(line);
        process.exitCode = res.code;
      });
    });
  // MDR-F4 (KJC-TSK-0963): whoever proposes the compilation does not call it good.
  rules.command("review")
    .description("A DIFFERENT AI reviews a checked proposal, rule by rule: is each compilation as strong as its text? The verdict is tied to the proposal's exact content")
    .option("--file <path>", "The proposal", PROPOSAL_FILE)
    .option("--reviewer <name>", "The reviewing AI, as in kj review (never the host)")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rules-review", flags, async ({ config, logger }) => {
        const res = await rulesReview({ projectDir: config?.projectDir || process.cwd(), file: flags.file, config, logger });
        for (const line of res.lines) console.log(line);
        process.exitCode = res.code;
      });
    });
  // MDR-D3 (KJC-TSK-0952): the proposal becomes rules.yml by a human act only.
  rules.command("approve")
    .description("HUMAN act: show a checked and cross-reviewed proposal and install it as the project's rules; no agent session runs it (ADR 0009)")
    .option("--file <path>", "The proposal", PROPOSAL_FILE)
    .option("--all", "List the rules that stay as approved too, not only what changes")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rules-approve", flags, async ({ config }) => {
        const res = await rulesApprove({ projectDir: config?.projectDir || process.cwd(), file: flags.file, kjVersion: pkgVersion, all: Boolean(flags.all) });
        for (const line of res.lines) console.log(line);
        process.exitCode = res.code;
      });
    });
  // MDR-E (KJC-TSK-0941): which rules of the MD files have a gate, and which do not.
  rules.command("coverage")
    .description("Every rule of the MD files against .karajan/rules.yml: deterministic, judgment, out of scope, with no gate; and the stale compiled ones")
    .option("--strict", "Exit 1 while a rule has no gate or a compiled rule is stale")
    .option("--json", "Machine-readable output")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rules-coverage", flags, async ({ config }) => {
        const res = rulesCoverage({ projectDir: config?.projectDir || process.cwd(), strict: flags.strict });
        if (flags.json && res.output) console.log(JSON.stringify(res.output));
        else for (const line of res.lines) console.log(line);
        process.exitCode = res.code;
      });
    });

  // AB-F (KJC-TSK-0655): self-healing — the brain files kj frictions upstream.
  program
    .command("report-issue")
    .description("Report a kj bug/friction to the public repo (sanitized; publishing needs --publish)")
    .requiredOption("--title <text>", "One-line summary")
    .option("--description <text>", "What happened and what you expected")
    .option("--command <cmd>", "The kj command involved")
    .option("--error <text>", "The error output (it will be sanitized)")
    .option("--publish", "Create the issue via the gh CLI (confirm with your user first)")
    .option("--force", "Skip the similar-issues check")
    .option("--json", "Machine-readable output")
    .action(async (flags) => {
      await reportIssueCommand({ logger: console, flags });
    });

  // AB-C (KJC-TSK-0652): role briefs for the brain (any host agent).
  program
    .command("brief")
    .description("Print the method brief of a role for the agent that does the work (kj calls no model); with no role, list them")
    .argument("[role]", BRIEF_ROLES.join(" | "))
    .option("--json", "Machine-readable output")
    .action(async (role, flags) => {
      await withConfig(pkgVersion, "brief", flags, async ({ config }) => {
        briefCommand({ config, flags, role });
      });
    });

  // KJC-TSK-1183 — a long markdown document is read by index: the headings first, then only the
  // sections a task needs, each one whole and exactly as the file has it.
  const doc = program.command("doc").description("Read a markdown document by index: headings first, whole sections on demand");
  doc.command("index")
    .description("List the headings of a markdown file with their level and line (a heading inside a code block is text)")
    .argument("<file>", "Markdown file")
    .option("--json", "Machine-readable output")
    .action(async (file, flags) => {
      await withConfig(pkgVersion, "doc-index", flags, async () => {
        docCommand({ action: "index", file, flags });
      });
    });
  doc.command("section")
    .description("Print one section whole, as the file has it, up to the next heading of the same or a higher level; an unknown heading lists the available ones")
    .argument("<file>", "Markdown file")
    .argument("<heading>", "Heading title, exact or case-insensitive")
    .option("--json", "Machine-readable output")
    .action(async (file, heading, flags) => {
      await withConfig(pkgVersion, "doc-section", flags, async () => {
        docCommand({ action: "section", file, heading, flags });
      });
    });

  // KJC-TSK-0712 — memory is the reminder, the check is the guarantee.
  const release = program.command("release").description("Release ceremony helpers");
  release.command("check")
    .description("Verify the release checklist deterministically (manifest vs CHANGELOG vs tags, privacy scan of publishable files, plus the project's release_check.items); exit 1 lists exactly what is missing")
    .option("--json", "Machine-readable result")
    // KJC-BUG-0204: el guard pregunta POR un comando. Un item que declara
    // remedied_by no bloquea el comando que lo repara; publicar nunca se exime.
    .option("--for-command <cmd>", "Evaluate the checklist for this command: red items whose remedied_by is this command do not block it")
    .action(async (flags) => {
      await withConfig(pkgVersion, "release-check", flags, async ({ config }) => {
        const res = await runReleaseCheck({ projectDir: config?.projectDir || process.cwd(), config, forCommand: flags.forCommand ?? null });
        if (flags.json) process.stdout.write(`${JSON.stringify(res)}\n`);
        else {
          const mark = (c) => {
            if (!c.ok) return "✗";
            return c.warn ? "⚠" : "✓";
          };
          for (const c of res.checks) console.log(`  ${mark(c)} ${c.name}: ${c.detail}`);
          if (res.lifted?.length) console.log(`  ℓ no bloquean este comando porque es su remedio: ${res.lifted.join(", ")}`);
          console.log(res.ok ? `release check: ready to release ${res.version ?? ""}`.trim() : "release check: NOT ready — fix the red items first");
        }
        process.exitCode = res.ok ? 0 : 1;
      });
    });

  release.command("propose <version>")
    .description("Open the release issue: what goes out, what stays out, who answers and the 4 h deadline (ADR 0057)")
    .action(async (version) => {
      const { releaseProposeCommand } = await import("../commands/release-propose.js");
      const { sealRepoOf } = await import("../harden/seal-repo.js");
      await releaseProposeCommand({ repo: sealRepoOf(process.cwd()), version });
    });

  release.command("status <issue>")
    .description("Who confirmed the release, who holds, who is silent and whether it is ready; exit 1 when not ready (ADR 0057)")
    .option("--json", "Machine-readable result")
    .action(async (issue, flags) => {
      const { releaseStatusCommand } = await import("../commands/release-status.js");
      const { sealRepoOf } = await import("../harden/seal-repo.js");
      const print = flags.json ? () => {} : console.log;
      const result = await releaseStatusCommand({ repo: sealRepoOf(process.cwd()), issue: Number(issue), print });
      if (flags.json) console.log(JSON.stringify(result));
      if (!result.ready) process.exitCode = 1;
    });

  release.command("ack <issue> <decision>")
    .description("Answer the release issue (ok|hold|include) with a compatibility check on the candidate; exit 1 when an ok's check fails (ADR 0057)")
    .option("--why <text>", "Why (required for hold)")
    .option("--include <prs...>", "PR numbers to bring into the release (include)")
    .action(async (issue, decision, flags) => {
      const { releaseAckCommand } = await import("../commands/release-ack.js");
      const { sealRepoOf } = await import("../harden/seal-repo.js");
      const include = (flags.include ?? []).map(Number);
      const res = await releaseAckCommand({ repo: sealRepoOf(process.cwd()), issue: Number(issue), decision, why: flags.why, include, projectDir: process.cwd() });
      process.exitCode = res.exitCode;
    });

  release.command("approve <issue>")
    .description("Approve a ready release: signed on your phone, posted on the issue, then the candidate is tagged (ADR 0057)")
    .action(async (issue) => {
      const { releaseApproveCommand } = await import("../commands/release-approve.js");
      const { sealRepoOf } = await import("../harden/seal-repo.js");
      await releaseApproveCommand({ repo: sealRepoOf(process.cwd()), issue: Number(issue), projectDir: process.cwd(), kjVersion: pkgVersion });
    });

  release.command("verify <tag>")
    .description("CI gate: the tag's release issue is ready and carries a signed approval of its commit; exit 1 otherwise (ADR 0057)")
    .option("--json", "Machine-readable result")
    .action(async (tag, flags) => {
      const { releaseVerifyCommand } = await import("../commands/release-verify.js");
      const { sealRepoOf } = await import("../harden/seal-repo.js");
      const print = flags.json ? () => {} : console.log;
      const result = await releaseVerifyCommand({ repo: sealRepoOf(process.cwd()), tag, projectDir: process.cwd(), print });
      if (flags.json) console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    });

  // KJC-BUG-0494: the Sentinel asks before every gh pr merge; exit 2 means the PR's checks say no.
  program.command("merge-gate")
    .description("Whether a gh pr merge command may run now: exit 2, with the reason, while the PR's checks run or are red without a signed main-guard exception")
    .requiredOption("--for-command <cmd>", "The shell command about to run")
    .action((flags) => {
      let verdict;
      try { verdict = mergeGate({ command: flags.forCommand, run: runCommand }); }
      catch (err) { verdict = { ok: false, reason: `could not read the PR's checks: ${err.message}` }; }
      if (verdict.note) console.error(`merge-gate: ${verdict.note}`);
      if (!verdict.ok) {
        console.error(`merge-gate: ${verdict.reason}`);
        process.exitCode = 2;
      }
    });

  // KJC-TSK-0733 PL-A — policy as code: motor determinista en modo warn.
  // CLM-B (KJC-TSK-0802): the data the AI states, checked against what actually ran.
  const stewardCmd = program.command("steward").description("El Steward: gobierna el ESTADO del proyecto — invariantes con caducidad y cuatro veredictos (épica claims/steward)");
  stewardCmd.command("sweep")
    .description("Barrido read-only de los invariantes: deja el informe versionado en .karajan/steward/ (md + json) y sale con 1 solo si algo está ROTO — unknown y not-observable informan con su remedio")
    .option("--if-stale <days>", "Solo barre si el informe tiene más de N días — retomar trabajo con informe fresco no re-barre")
    .option("--json", "Machine-readable")
    .action(async (flags) => {
      await withConfig(pkgVersion, "steward-sweep", flags, async ({ config }) => {
        process.exitCode = await stewardSweepCommand({ flags, config });
      });
    });
  stewardCmd.command("bench")
    .description("Read-only: corre UN detector del Steward commit a commit sobre un rango y dice dónde dispara por primera vez y cuántas veces (issue #3604)")
    .requiredOption("--range <range>", "rango de git rev-list, p. ej. main..HEAD")
    .option("--detector <name>", "detector a medir", "phantom-coverage")
    .option("--repo <path>", "repositorio a leer (por defecto el actual)")
    .option("--json", "Machine-readable")
    .action((flags) => { process.exitCode = stewardBenchCommand({ flags }); });
  const claimsCmd = program.command("claims").description("Afirmaciones con fuente: comprueba los datos que la IA afirma en un turno contra las salidas de ese turno (ADR claims-with-evidence)");
  claimsCmd.command("check")
    .description("Cruza el mensaje final del turno con sus salidas — exit 2 solo si un dato está DESMENTIDO por su propia fuente; falla abierto si no puede leer el transcript")
    .requiredOption("--transcript <path>", "Ruta del transcript de la sesión (la que pasa el hook)")
    .option("--file <path>", "Cruza el contenido de este fichero (cuerpo de PR, card) en vez del mensaje final del turno")
    .option("--json", "Machine-readable")
    .action(async (flags) => { process.exitCode = await claimsCommand({ flags }); });
  claimsCmd.command("gate")
    .description("El mismo cruce, gobernado por method_gates.claims del proyecto (off|warn|block) — lo invocan los hooks; off = silencio, block = exit 2 solo con un dato desmentido")
    .requiredOption("--transcript <path>", "Ruta del transcript de la sesión")
    .option("--file <path>", "Cruza el contenido de este fichero (cuerpo de PR, card) en vez del mensaje final del turno")
    .action(async (flags) => {
      await withConfig(pkgVersion, "claims-gate", flags, async ({ config }) => {
        process.exitCode = await claimsGateCommand({ flags, config });
      });
    });
  // KJC-TSK-1651 (ADR 0059): the stop hook asks whether the turn may end with the session's cards waiting.
  program.command("continuation").description("ADR 0059: el turno no termina mientras queden cards de la sesión, salvo por un motivo que kj pueda comprobar")
    .command("gate")
    .description("Lo invoca el hook de parada: exit 2 retiene el turno (method_gates.continuation: block por defecto | warn | off)")
    .requiredOption("--transcript <path>", "Ruta del transcript de la sesión")
    .action(async (flags) => {
      await withConfig(pkgVersion, "continuation-gate", flags, async ({ config }) => {
        process.exitCode = await continuationGateCommand({ flags, config });
      });
    });

  const policyCmd = program.command("policy").description("Policy as code (.karajan/policy.yml, vocabulario cerrado): eval/check deterministas, grant con caducidad, anchor del decision log — deny en commit y CI");
  policyCmd.command("eval")
    .description("Evalúa UNA tool call: imprime {decision, rule_id, reason}; --strict devuelve exit 2 en deny (contrato para adaptadores de hooks)")
    .option("--role <role>", "Rol del agente", "coder")
    .option("--tool <tool>", "Tool (Write, Edit, Bash…)")
    .option("--input <json>", "tool_input en JSON")
    .option("--strict", "Exit 2 si deny")
    .action(async (flags) => {
      await withConfig(pkgVersion, "policy-eval", flags, async ({ config }) => {
        process.exitCode = await policyCommand({ action: "eval", config, flags });
      });
    });
  policyCmd.command("grant")
    .description("Concede una excepción PERMANENTE con caducidad a una regla NO-security: quién (identidad), regla exacta, justificación y hasta cuándo — GOV-B")
    .option("--rule <rule_id>", "Regla exacta (p.ej. roles.coder.write.deny)")
    .option("--until <iso>", "Caducidad ISO-8601 (p.ej. 2026-09-01T00:00:00Z)")
    .option("--reason <text>", "Justificación escrita en el momento")
    .option("--global", "Ámbito global (~/.karajan): vale para todos tus proyectos de esta máquina — KJC-TSK-0813")
    .action(async (flags) => {
      await withConfig(pkgVersion, "policy-grant", flags, async ({ config }) => {
        process.exitCode = await policyCommand({ action: "grant", config, flags, deps: { kjVersion: pkgVersion } });
      });
    });
  policyCmd.command("add")
    .description("Traduce una regla hablada al vocabulario cerrado de policy.yml — propone el diff y SOLO escribe con --yes (PL-C)")
    .argument("<text...>", "La regla en lenguaje natural")
    .option("--yes", "Aplicar el diff propuesto")
    .action(async (textParts, flags) => {
      await withConfig(pkgVersion, "policy-add", flags, async ({ config, logger }) => {
        process.exitCode = await policyAddCommand({ text: textParts.join(" "), config, flags, logger });
      });
    });
  policyCmd.command("anchor")
    .description("Verifica la cadena del decision log y sella su head-hash en .karajan/policy-anchor.json (trackeado) — anclaje temporal en la historia de git, GOV-C2")
    .action(async (flags) => {
      await withConfig(pkgVersion, "policy-anchor", flags, async ({ config }) => {
        process.exitCode = await policyCommand({ action: "anchor", config, flags });
      });
    });
  policyCmd.command("seal")
    .description("Sella en el decision log un escape KJ_ALLOW_* usado en tool-time (exempt, chokepoint=tool, identidad declarada del clon) — lo invoca el Sentinel, GOV-F")
    .option("--escape <name>", "Escape usado (p.ej. KJ_ALLOW_BOARD)")
    .option("--tool <tool>", "Tool que lo usó (Bash, Edit…)")
    // KJC-TSK-0868: el panel se sella igual, con su propio chokepoint.
    .option("--panel <coder>", "Coder declarado cuando el anfitrión escribió el código")
    .option("--host <agent>", "Anfitrión que escribió, para el asiento del panel")
    .option("--honoured", "El panel se CUMPLIÓ: escribió el coder declarado (KJC-TSK-0873)")
    .action(async (flags) => {
      await withConfig(pkgVersion, "policy-seal", flags, async ({ config }) => {
        process.exitCode = await policyCommand({ action: "seal", config, flags });
      });
    });
  policyCmd.command("report")
    .description("Informe determinista del decision log y las concesiones: avisos/denegaciones/exenciones por regla, denegaciones abiertas, concesiones vivas/vencidas/renovadas y señales — cadena rota = exit 1 (PL-E)")
    .option("--soon <days>", "Días para considerar una concesión 'próxima a vencer'", "7")
    .option("--json", "Machine-readable")
    .action(async (flags) => {
      await withConfig(pkgVersion, "policy-report", flags, async ({ config }) => {
        process.exitCode = await policyCommand({ action: "report", config, flags });
      });
    });
  policyCmd.command("check")
    .description("Comprueba el diff (staged, o base...head con --range) contra la policy — warn por defecto; --strict devuelve exit 2 si hay violación enforcement=deny (tier C, merge-blocking)")
    .option("--role <role>", "Rol del agente", "coder")
    .option("--range <ref>", "Evalúa un rango git (p.ej. origin/main...HEAD) en vez del staged (CI)")
    .option("--strict", "Exit 2 si hay violación con enforcement=deny")
    .option("--json", "Machine-readable")
    .action(async (flags) => {
      await withConfig(pkgVersion, "policy-check", flags, async ({ config }) => {
        process.exitCode = await policyCommand({ action: "check", config, flags });
      });
    });

  // KJC-TSK-0713 — the Sentinel: the method state the harness hooks record.
  const sentinel = program.command("sentinel").description("Deterministic method supervisor wired into the harness hooks (Claude Code)");
  sentinel.command("status")
    .description("Print the per-session method facts (sources/tests edited, escapes used) and any open violation the Stop gate would block on")
    .action(async () => {
      if (!existsSync(join(resolveSentinelRoot(), ".karajan", "harness"))) {
        console.log("sentinel: not installed in this project — run `kj harden` (standard profile or higher)");
        process.exitCode = 1;
        return;
      }
      // KJC-TSK-1208 (ADR 0030): the Stop guard of this kj, in its report mode.
      process.argv.push("--status");
      await runGuard("stop");
    });
  sentinel.command("verify")
    .description("Verify the harness scripts match this kj install — the root of trust is the installed package, not the project tree; exit 1 lists what was modified, exit 3 says the Sentinel was never installed")
    .option("--json", "Machine-readable result")
    .action((flags) => {
      const res = verifySentinelScripts();
      if (flags.json) process.stdout.write(`${JSON.stringify(res)}\n`);
      else console.log(verifyReportLines(res).join("\n"));
      process.exitCode = verifyExitCode(res);
    });
  // HU-5920: a checkout never wired is fixed here, without kj harden rewriting tracked files.
  sentinel.command("install")
    .description("Wire the Sentinel in this checkout writing only git-ignored local files (.claude/settings.local.json, .karajan/harness/sentinel-wired.json); never edits a tracked file")
    .action(() => {
      const res = installSentinelLocally();
      if (!res.wired) {
        console.log(`sentinel install: ${res.reason}`);
        process.exitCode = 1;
        return;
      }
      console.log(`sentinel install: guards wired in .claude/settings.local.json (git ignores it): ${res.guards.join(", ")}`);
    });
  // KJC-TSK-1204 (ADR 0030): the single-file binary has no kj-hook, so its
  // wiring runs the guards through here, from the same closed list.
  sentinel.command("hook <guard>")
    .description("Run one Sentinel guard from this kj install, reading the hook's input from stdin (the wiring of a single-file kj; npm installs use kj-hook)")
    .action(async (guard) => {
      await runGuard(guard);
    });
  // KJC-TSK-0868: el anfitrión escribiendo con otro coder declarado no se
  // bloquea, se registra. El Stop gate pregunta una vez por sesión.
  sentinel.command("panel-check")
    .description("Record in the decision log that the host wrote code while another coder is declared (chokepoint panel); prints nothing and records nothing when the panel was honoured")
    .requiredOption("--session <id>", "Host session id, for the record")
    .action(async (flags) => {
      await withConfig(pkgVersion, "sentinel-panel-check", flags, async ({ config }) => {
        const dev = panelDeviation(config, detectHostAgent());
        if (!dev) return;
        process.exitCode = await policyCommand({ action: "seal", config, flags: { panel: dev.coder, host: dev.host }, logger: { info: () => {}, error: console.error } });
        if (process.exitCode === 0) console.log(`ℓ panel: el coder declarado es ${dev.coder} y ha escrito ${dev.host} — registrado como excepción consciente (kj report lo cuenta)`);
      });
    });
  // KJC-BUG-0198: el guard pregunta, kj decide con un hecho comprobable (otra
  // PR abierta de la card), y exit 2 = bloquea.
  sentinel.command("board-gate")
    .description("Decide which pending board moves actually block: a card still being delivered in another open PR is carried, everything else blocks; exit 2 = blocked")
    .requiredOption("--session <id>", "Host session id whose pending moves are evaluated")
    .option("--json", "Machine-readable result")
    .action(async (flags) => {
      const projectDir = resolveSentinelRoot();
      // HU-6370: a local card may have a pull request's number; null (plans not read) keeps the doubt.
      const localCards = await localCardIds(projectDir).catch(() => null);
      const res = boardGate({ projectDir, sessionId: flags.session, localCards, ...(await issueLookup(projectDir)) });
      if (flags.json) process.stdout.write(`${JSON.stringify(res)}\n`);
      else {
        for (const c of res.carried) console.log(`ℓ board-sync: ${c.card} ${c.why} — se moverá al cerrarla`);
        for (const r of res.resolved ?? []) console.log(`ℓ board-sync: ${r.card}: ${r.why}`);
        for (const h of res.heldElsewhere ?? []) console.log(`ℓ board-sync: ${h.card}: ${h.why}`);
        for (const n of res.notCards ?? []) console.log(`ℓ board-sync: ${n.card}: ${n.why}`);
      }
      process.exitCode = res.blocking.length > 0 ? 2 : 0;
    });

  // KJC-TSK-0704 — the outbound privacy boundary: audit before anything ships.
  const privacy = program.command("privacy").description("Personal-data (PII) auditing of outbound boundaries: staged diffs, build outputs, docs trees");
  privacy.command("scan [paths...]")
    .description("Scan files/dirs for personal data, always masked in output: denylist hits (~/.karajan/privacy.yml) block with exit 1, generic PII (email/phone/DNI/NIE/IBAN/card via karajan-rag redactPII) warns")
    .option("--staged", "Scan the ADDED lines of the staged diff instead of paths")
    .option("--range <rev-range>", "Scan the ADDED lines of git diff <rev-range> (e.g. origin/main...HEAD), credentials included; exclusive with --staged and paths")
    .option("--json", "Machine-readable result (stdout carries exactly one JSON document)")
    .action(async (paths, flags) => {
      const { privacyScanCommand } = await import("../commands/privacy.js");
      await privacyScanCommand({ paths, flags });
    });

  // KJC-TSK-0910: the branch's size while it is written, same budget as CI.
  program.command("pr-size")
    .description("Lines this branch adds against its base, with the CI budget (committed, uncommitted and new files)")
    .option("--json", "Machine-readable result")
    .option("--base <branch>", "Base branch to measure against (default: the configured base_branch)")
    .option("--limit <lines>", "Fail (exit 1) when the net lines of code exceed this budget, as the CI gate does (with only --test-limit: the commit budget, 200; with neither: the PR ceiling, method_gates.pr_size_ceiling, 2000)")
    .option("--test-limit <lines>", "Fail (exit 1) when the net lines of tests exceed this budget (with only --limit: the commit test budget, 400; with neither: the PR ceiling, method_gates.pr_test_size_ceiling, 4000)")
    .action(async (flags) => {
      await withConfig(pkgVersion, "pr-size", flags, async ({ config, logger }) => {
        const { prSizeCommand } = await import("../commands/pr-size.js");
        const result = await prSizeCommand({ config, logger, flags });
        if (result.over && result.block) process.exitCode = 1;
      });
    });

  // HU-5829: the one command that comes next for a card; it writes only a merged card's boards (HU-5834).
  program.command("next")
    .description("The card's state and the one command that comes next (starts no agent; a merged card becomes done on its boards)")
    .requiredOption("--card <ref>", "Card/HU to read")
    .option("--base <branch>", "Base branch the card's commits are counted from (default: the configured base_branch)")
    .option("--json", "Machine-readable result")
    .action(async (flags) => {
      await withConfig(pkgVersion, "next", flags, async ({ config }) => {
        const { nextCommand } = await import("../commands/next.js");
        await nextCommand({ config, flags });
      });
    });

  // HU-5415 (ADR 0074): the model radar; HU-5437: accept|dismiss <agent> <role> <model> answers a proposal.
  program.command("models [action] [agent] [role] [model]")
    .description("Models each agent's CLI offers today, newer ones kj's tables could use (proposals) and table models no longer offered (retired); accept|dismiss <agent> <coder|reviewer> <model> answers a proposal; replace-retired replaces the retired pinned models whose replacement is known")
    .option("--json", "Machine-readable result")
    .action(async (action, agent, role, proposed, flags) => (await import("../commands/models.js")).modelsAction({ flags, action, choice: { agent, role, proposed } }));

  // KJC-TSK-1384 (ADR 0045): every rule, fixed and adjustable, with its value and origin.
  // KJC-TSK-1385: `kj gates set <rule> <value>`; the agent may tighten, only the human loosens.
  program.command("gates [action] [rule] [value]")
    .description("List the rules kj governs with (fixed, and each adjustable one with its value and who set it); set <rule> <value> changes an adjustable one")
    .option("--json", "Output the resolved rules as JSON")
    .option("--from-contributing <sentence>", "With set: the exact sentence of the project's CONTRIBUTING that justifies the value")
    .action(async (action, rule, value, flags) => {
      await withConfig(pkgVersion, "gates", flags, async ({ config }) => {
        const gates = await import("../commands/gates.js");
        const projectDir = config?.projectDir || process.cwd();
        const { project, conflicts, stale } = gates.projectSignals({ projectDir, config });
        if (action === "set" && flags.fromContributing) await gates.gatesFromContributingCommand({ rule, value, quote: flags.fromContributing, projectDir });
        else if (action === "set") await gates.gatesSetCommand({ config, project, rule, value, kjVersion: pkgVersion, projectDir });
        else if (action === "value") gates.gatesValueCommand({ config, project, rule });
        else if (action) throw new Error(`unknown action "${action}": kj gates, kj gates value <rule> or kj gates set <rule> <value>`);
        else gates.gatesCommand({ config, project, conflicts, stale, flags });
      });
    });

  // HU-3773 (ADR 0051): the command each hook step runs; set/unset pin it (human acts).
  program.command("hooks [action] [step] [command...]")
    .description("List the command each hook step runs and where it comes from; set <step> <command> pins one, unset <step> releases it")
    .action(async (action, step, command, flags) => {
      await withConfig(pkgVersion, "hooks", flags, async ({ config }) => {
        const hooks = await import("../commands/hooks.js");
        const projectDir = config?.projectDir || process.cwd();
        if (action === "set") await hooks.hooksSetCommand({ step, command: command.join(" "), kjVersion: pkgVersion, projectDir });
        else if (action === "unset") await hooks.hooksUnsetCommand({ step, kjVersion: pkgVersion, projectDir });
        else if (action) throw new Error(`unknown action "${action}": kj hooks, kj hooks set <step> <command> or kj hooks unset <step>`);
        else await hooks.hooksCommand({ projectDir });
      });
    });

  // HU-5244: what the repo's config makes kj run or contact; --approve is a human act.
  program.command("trust")
    .description("Show what this repo's config makes kj run or contact; a person approves it")
    .option("--approve", "Approve the values shown (a human act)")
    .option("--revoke", "Stop trusting this repo's config")
    .action(async (flags) => {
      await withConfig(pkgVersion, "trust", flags, async () => {
        const { trustCommand } = await import("../commands/trust.js");
        // No projectDir from the config: the config under judgement must not pick what is judged (it is cwd).
        await trustCommand({ flags, kjVersion: pkgVersion });
      });
    });

  // KJC-TSK-1369 (ADR 0037): the audit job on every push to the protected branch.
  program.command("main-guard")
    .description("Audit a push to the protected branch: merges without their required checks, and the protection (exit 1 with a markdown report)")
    .requiredOption("--repo <owner/repo>", "GitHub repository")
    .requiredOption("--before <sha>", "The branch tip before the push")
    .requiredOption("--after <sha>", "The branch tip after the push")
    .requiredOption("--require <checks...>", "Required checks that every merge must have passed")
    .option("--branch <name>", "Protected branch", "main")
    .action(async (flags) => {
      const { mainGuardCommand } = await import("../commands/main-guard.js");
      await mainGuardCommand({ flags });
    });
  // KJC-TSK-1402: the maintainer's signed exception for a merge past its required checks (human act).
  program.command("main-guard-except")
    .description("HUMAN act: sign on the phone an exception for a PR merged without its required checks, posted on the PR for main-guard")
    .argument("<pr>", "The pull request number")
    .requiredOption("--repo <owner/repo>", "GitHub repository")
    .requiredOption("--why <reason>", "Why the checks are skipped: it is signed and shown in main-guard's report")
    .action(async (pr, flags) => {
      const { mainGuardExceptCommand } = await import("../commands/main-guard-except.js");
      await mainGuardExceptCommand({ repo: flags.repo, pr, why: flags.why, kjVersion: pkgVersion });
    });

  const rag = program.command("rag").description("Retrieval-augmented search over Karajan plans, onboarding briefs and project code");
  rag.command("index")
    .description("Index plans + onboarding (and optionally project sources) into the local vector store")
    .option("--with-sources", "Also index the project's sources: every text file git versions, in any language")
    .option("--since <ref>", "Only re-index files changed since <ref> ('auto' uses the last indexed commit; falls back to full index if unset). KJC-TSK-0455.")
    .option("--file <paths...>", "Index exactly these files (a missing one leaves the index): the remedy for a file absent from the index")
    .option("--force", "Index even when another indexer holds the machine lease (otherwise exits 75)")
    .option("--json", "Output the totals as JSON")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rag-index", flags, async ({ config, logger }) => {
        await ragIndexCommand({ config, logger, flags });
      }, { projectDir: ragRoot(null) });
    });
  // KJC-BUG-0216: el gate rag-first no puede pedir lo imposible. Esto responde
  // si el RAG PUEDE hablar de un fichero, y si no, por que.
  // KJC-TSK-0888 (ADR 0011): el paso al indice por proyecto, sin reindexar.
  rag.command("migrate")
    .description("Copy this project's chunks from the machine-wide index into its own .karajan/rag.db, embeddings included (no re-embedding); the global index is left untouched")
    .option("--json", "Emit the result as JSON")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rag-migrate", flags, async ({ config }) => {
        await ragMigrateCommand({ config, flags });
      }, { projectDir: ragRoot(null) });
    });
  rag.command("covers <file>")
    .description("Whether the RAG can answer about a file: exit 0 when indexed, 1 with the reason it cannot (no adapter, skipped path, empty or stale index)")
    .option("--json", "Emit the state as JSON")
    .action(async (file, flags) => {
      await withConfig(pkgVersion, "rag-covers", flags, async ({ config, logger }) => {
        await ragCoversCommand({ file, config, logger, flags });
      }, { projectDir: ragRoot(null) });
    });
  rag.command("install-hooks")
    .description("Install the post-merge git hook so the RAG index auto-refreshes after pulls/merges (KJC-TSK-0455)")
    .option("--json", "Output the result as JSON")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rag-install-hooks", flags, async ({ config, logger }) => {
        await ragInstallHooksCommand({ config, logger, flags });
      }, { projectDir: ragRoot(null) });
    });
  rag.command("query <text>")
    .description("Run a semantic query against the indexed RAG corpus")
    .option("--no-rag-update", "Skip the pre-query drift delta-update (ENV-E1)")
    .option("--scope <scope>", "plans | code | onboarding | all (default: all)", "all")
    .option("--top-k <n>", "Number of hits to return (default: 5)", "5")
    .option("--project <slug>", "Filter by project slug. Pass 'all' to query across every indexed project. Default: cwd basename")
    // KJC-BUG-0070 — the global `--mode` flag maps to `review_mode` in
    // src/config/overrides.js. We expose the rag-specific knob under
    // `--rag-mode` to avoid the collision (which crashed the command on
    // first call). Internally we rebind to `flags.mode` so the handler
    // in src/commands/rag.js stays untouched.
    .option("--rag-mode <mode>", "hybrid (default) | semantic (cosine only) | keyword (BM25 only)", "hybrid")
    .option("--alpha <n>", "Deprecated: hybrid fusion is reciprocal rank since 4.63; tune rag.search.rrf_k (default 60) in kj.config.yml", "0.6")
    .option("--where <clause>", "Metadata filter: 'symbol=loadConfig', 'hu_id=HU-003 AND kind=plan', or a prefix with ~= such as 'source~=src/billing' (relative to the project)")
    .option("--lane <slug>", "Answer for a worktree lane (.kj/worktrees/<slug>): its own index and files, not the main checkout's")
    .option("--library", "Query the distilled engineering canon (pattern cards shipped with kj + ~/.karajan/library, in ~/.karajan/library.db) instead of the project corpus; a project's own .karajan/library cards live in its index and answer normal queries. Cards carry problem signatures, when-NOT-to-apply and canonical citations (KJC-TSK-0697).")
    .option("--rerank", "Re-score the top-N candidates with a cross-encoder (needs @huggingface/transformers; or rag.search.rerank.enabled in kj.config.yml)")
    .option("--rerank-top-n <n>", "Candidates the cross-encoder re-scores before the top-K is cut (default 40, or rag.search.rerank.top_n)")
    .option("--rerank-model <name>", "Cross-encoder model id. Default: Xenova/ms-marco-MiniLM-L-6-v2")
    .option("--json", "Output the hits as JSON")
    .action(async (text, flags) => {
      // Stash the rag-specific mode and remove it from the flags object so
      // applyScalarAndBooleanOverrides cannot see a `flags.mode` and write
      // out.review_mode = "hybrid" — that would fail the schema validator.
      const ragMode = flags.ragMode;
      delete flags.ragMode;
      await withConfig(pkgVersion, "rag-query", flags, async ({ config, logger }) => {
        await ragQueryCommand({ text, config, logger, flags: { ...flags, mode: ragMode } });
      }, { projectDir: ragRoot(null) });
    });
  // KJC-TSK-0483 — `kj rag eval` runs the golden-query harness and reports
  // recall@5/recall@10/MRR. `--min-recall` turns it into a CI gate.
  rag.command("eval")
    .description("Score the retriever against a golden query set (recall@k + MRR)")
    .option("--golden <path>", "Path to golden queries JSON (default: tests/rag/golden-queries.json)")
    .option("--top-k <n>", "Number of hits to retrieve per query (default: 10)", "10")
    .option("--min-recall <n>", "Fail (exit 1) if aggregated recall@5 falls below this threshold")
    .option("--save-baseline <path>", "Write recall@k, MRR and latency to this file as the frozen baseline")
    .option("--baseline <path>", "Fail (exit 1) if recall@k, MRR or p95 latency got worse than that baseline")
    .option("--project <slug>", "Filter by project slug. Pass 'all' to query across every indexed project.")
    .option("--rerank", "Measure with the cross-encoder rerank on (needs @huggingface/transformers)")
    .option("--rerank-top-n <n>", "Candidates the cross-encoder re-scores before the top-K is cut (default 40)")
    .option("--json", "Emit the full report as JSON")
    .action(async (flags) => {
      await withConfig(pkgVersion, "rag-eval", flags, async ({ config, logger }) => {
        await ragEvalCommand({ config, logger, flags });
      }, { projectDir: ragRoot(null) });
    });

  // KJC-TSK-0492 PR3 — `kj rag mcp` exposes the kj-rag-mcp binary under the
  // familiar `kj rag <subcommand>` surface so users discover it without
  // grepping bin/. The action dynamic-imports the binary, which takes over
  // stdio for MCP transport; the CLI process never returns.
  rag.command("mcp")
    .description("Start the standalone RAG MCP server (kj_rag_query + kj_rag_index only). Same as running `kj-rag-mcp` directly")
    .action(async () => {
      await ragMcpCommand();
    });

  // KJC-TSK-0509 — `kj qmd query` is a thin wrapper around the upstream
  // `qmd` binary that auto-resolves the project's collection (rag = agent
  // context; qmd = human wiki). One subcommand for now; index/add live in
  // `kj init` and `kj rag install-hooks` (post-merge reindex).
  const qmd = program.command("qmd").description("Semantic search over the per-project QMD wiki (docs/, .reviews/, .karajan/plans/)");
  qmd.command("query <text>")
    .description("Run a qmd query against the wiki collection of the current project")
    .option("--collection <name>", "Override the auto-resolved <slug>-<suffix> collection name")
    .option("--scope <name>", "docs (default) | reviews | plans", "docs")
    .option("--top-k <n>", "Number of hits to return (1..50, default 10)", "10")
    .option("--fast", "Skip the LLM reranker (faster, slightly noisier hits)")
    .option("--json", "Emit the raw JSON array for piping to jq")
    .action(async (text, flags) => {
      await withConfig(pkgVersion, "qmd-query", flags, async ({ config, logger }) => {
        await qmdQueryCommand({ text, config, logger, flags });
      });
    });

  // KJC-TSK-0441 — `kj watch [start|stop|status]` for live RAG re-index.
  const watch = program.command("watch").description("Live RAG re-index daemon");
  watch.command("start").description("Start the watcher daemon").option("--foreground", "Run in foreground (do not detach)").option("--with-sources", "Watch project source files too").action(async (flags) => {
    await withConfig(pkgVersion, "watch:start", flags, async ({ config, logger }) => watchStartCommand({ config, logger, flags }));
  });
  watch.command("stop").description("Stop the watcher daemon").action(async () => {
    await withConfig(pkgVersion, "watch:stop", {}, async ({ config, logger }) => watchStopCommand({ config, logger }));
  });
  watch.command("status").description("Report watcher daemon state").action(async () => {
    await withConfig(pkgVersion, "watch:status", {}, async ({ config, logger }) => watchStatusCommand({ config, logger }));
  });

  program
    .command("audit")
    .description("Analyze codebase health (read-only)")
    .argument("[task]", "Task description. If absent, defaults to a full-codebase analysis. Use --task-file to point at a .md.")
    .option("--task-file <path>", "Read the task from a file (e.g. .md)")
    .option("--dimensions <list>", "Comma-separated: security,quality,performance,architecture,testing,accessibility (default: all; accessibility auto-skipped on detected backend-only projects)", "all")
    .option("--json", "Output raw JSON")
    .option("--agent-readiness", "Score the repo for AI-agent readability (llms.txt, SKILL.md coverage, page token budgets, robots allowlist, heading hierarchy). LLM-free; uses [path] or cwd as the audit target. See issue #542.")
    .option("--path <dir>", "Path to audit (used with --agent-readiness; defaults to cwd)")
    .option("--no-sonar", "Skip the SonarQube findings collector (faster, less context). Sonar findings are also skipped automatically when SonarQube is unreachable.")
    .option("--no-osv", "Skip the OSV-Scanner vulnerability collector. Findings are also skipped automatically when osv-scanner is not installed.")
    .option("--no-semgrep", "Skip the Semgrep SAST collector. Findings are also skipped automatically when semgrep is not installed (install via 'pipx install semgrep' or 'brew install semgrep').")
    .option("--no-harness", "Skip the AI Harness Scorecard stage (Docker one-shot). Auto-skipped when Docker is unavailable. Each run is also persisted to .karajan/audit-history.db (KJC-TSK-0472) for diff/trend tracking.")
    .option("--no-ai-slop", "Skip the AI-slop tells collector (deterministic regex scan for tautologic comments, banner separators, boilerplate docstrings, magic fallbacks, redundant JSDoc). KJC-TSK-0503.")
    .option("--trend", "Append a sparkline of the harness score across the last 10 runs (uses .karajan/audit-history.db). KJC-TSK-0473.")
    .option("--report-file <path>", "Write the audit report to disk in addition to stdout. <path> may be a file (extension drives format: .md or .json) or a directory (creates audit-<ISO>.<md|json> inside). $KJ_AUDIT_REPORT_DIR env var is used as default directory if no --report-file is given.")
    .option("--deterministic-only", "Skip the LLM analysis entirely. Print/persist only the deterministic findings (basalCost, sonar, stack, growth-delta, webperf). Zero tokens spent. Compatible with --report-file and --json.")
    .option("--security", "Focused security pass: prompt-injection scan over the agent-context surface (CLAUDE.md/AGENTS.md/templates/.rulesync/.karajan) + OSV + Semgrep + Sonar, then always the AI pass restricted to the security dimension (spends tokens, never asks; needs an installed audit agent). Skips basal-cost, webperf, madge, knip, ai-slop and harness. Designed for agents to self-invoke when a task touches sensitive surface (KJC-TSK-0695).")
    .option("-y, --yes", "Auto-confirm the 'Continue with LLM analysis?' prompt. Useful in scripts that want the full audit non-interactively. CI/non-TTY paths already auto-confirm without this flag.")
    .option("--sbom <file>", "Only write the CycloneDX SBOM of the npm project's production dependencies to <file> (from package-lock.json) and stop. KJC-TSK-1255.")
    .action(async (task, flags) => {
      await withConfig(pkgVersion, "audit", flags, async ({ config, logger }) => {
        if (flags.sbom) {
          try {
            const res = await writeSbom({ projectDir: config.projectDir || process.cwd(), file: flags.sbom });
            if (flags.json) console.log(JSON.stringify(res));
            else console.log(`SBOM (CycloneDX, ${res.components} components): ${res.file}`);
          } catch (err) {
            rethrowIfDeletedCwd(err); // HU-6157
            if (flags.json) console.log(JSON.stringify({ error: err.message }));
            else logger.error(err.message);
            process.exitCode = 1;
          }
          return;
        }
        let resolvedTask = task;
        if (flags.taskFile) {
          const { readTaskFile } = await import("../utils/task-file.js");
          resolvedTask = await readTaskFile(flags.taskFile, { projectDir: config.projectDir });
        }
        // commander resolves --no-sonar to flags.sonar=false (negation flag).
        // We translate to the explicit `noSonar: true` shape AuditRole expects.
        await auditCommand({
          task: resolvedTask || "Analyze the full codebase",
          config, logger,
          dimensions: flags.dimensions, json: flags.json,
          agentReadiness: Boolean(flags.agentReadiness),
          path: flags.path,
          noSonar: flags.sonar === false,
          noOsv: flags.osv === false,
          noSemgrep: flags.semgrep === false,
          noHarness: flags.harness === false,
          noAiSlop: flags.aiSlop === false,
          reportFile: flags.reportFile || null,
          deterministicOnly: Boolean(flags.deterministicOnly),
          security: Boolean(flags.security),
          yes: Boolean(flags.yes),
          trend: Boolean(flags.trend),
        });
      });
    });

  program
    .command("webperf")
    .description("Run a Lighthouse web-perf scan against a URL — Core Web Vitals + opportunities")
    .argument("<url>", "Target URL (e.g. http://localhost:3000)")
    .option("--mobile", "Use the Lighthouse mobile preset (default: desktop)")
    .option("--json", "Output raw JSON")
    .option("--no-persist", "Don't write the result into ~/.karajan/webperf/<slug>/last.json (kj audit reads it from there)")
    .action(async (url, flags) => {
      await withConfig(pkgVersion, "webperf", flags, async ({ config, logger }) => {
        const result = await webperfCommand({
          url,
          config, logger,
          mobile: Boolean(flags.mobile),
          json: Boolean(flags.json),
          persist: flags.persist !== false,
        });
        // Exit with non-zero when the verdict is FAIL so CI can gate.
        if (result && result.ok === false) process.exitCode = 1;
      });
    });


  program
    .command("update")
    .description("Update karajan-code to the latest version from npm")
    .action(async () => {
      // Output-capturing self-update: npm's deprecation/allow-scripts/funding
      // warnings are hidden on success and only surfaced when the install fails.
      const { performSelfUpdate } = await import("../utils/update-check.js");
      const result = await performSelfUpdate({ currentVersion: pkgVersion });
      if (!result.ok) process.exit(1);
      // An install runs `migrate` with the new kj, which says them itself.
      if (result.alreadyLatest || result.newerThanRegistry || result.manual) await warnRetiredModels();
    });

  // HU-5558: kj update runs it with the kj it just installed, so the new kj's migrations run.
  program
    .command("migrate", { hidden: true })
    .description("Run the pending migrations on the Karajan home and every project it governs")
    .action(async () => {
      await migrateGoverned();
      await warnRetiredModels();
    });

  program
    .command("board [action]")
    .description("Manage HU Board (start|stop|status|open|cleanup) — SIN acción arranca un servidor persistente en segundo plano (equivale a `start`)")
    // KJC-BUG-0549: no default here, or it always beat hu_board.port (and a test's free port).
    .option("--port <number>", "Port (default: hu_board.port, else 4000)")
    .option("--bind <host>", "Bind host (default: 127.0.0.1; use 0.0.0.0 to expose on LAN — token auth auto-enforced)")
    .option("--force", "Arranca aunque hu_board.enabled sea false en kj.config.yml")
    .action(async (action = "start", opts) => {
      await withConfig(pkgVersion, "board", opts, async ({ config, logger }) => {
        // Only `start` (the bare command's default) is gated on hu_board.enabled, so status,
        // cleanup and open never lose the way to tidy up; `stop` is never refused.
        const refusal = boardRefusal(config, { action, force: opts.force, retry: `kj board ${action} --force` });
        if (refusal) { reportBoardRefusal(refusal, logger); return; }
        const port = Number(opts.port) || config.hu_board?.port || 4000;
        const bind = opts.bind || config.hu_board?.bind || "127.0.0.1";
        await boardCommand({ action, port, bind, logger });
      });
    });

  // KJC-TSK-1400 (ADR 0046): the live 3D stage of this project, a page of the HU Board.
  program
    .command("stage")
    .description("Open the live 3D stage of this project: what the Sentinel, kj review and the Ledger do, as it happens (starts the HU Board if needed)")
    .option("--port <number>", "HU Board port (default: hu_board.port, else 4000)")
    .option("--force", "Start the HU Board even when hu_board.enabled is false in kj.config.yml")
    .action(async (opts) => {
      await withConfig(pkgVersion, "stage", opts, async ({ config, logger }) => {
        const port = Number(opts.port ?? config.hu_board?.port ?? 4000);
        const result = await stageCommand({ projectDir: process.cwd(), port, logger, config, force: opts.force });
        if (result?.refusal) reportBoardRefusal(result.refusal, logger);
      });
    });

  program
    .command("sync")
    .description("Detect drift between code and the latest plan. Read-only by default; --apply writes a patch back to the Canvas.")
    .option("--plan <planId>", "Sync against a specific plan instead of the latest")
    .option("--json", "Emit machine-readable JSON instead of human output")
    .option("--apply", "Write the drift report into the source Canvas (creates a .bak backup)")
    .action(async (flags) => {
      await withConfig(pkgVersion, "sync", flags, async ({ config, logger }) => {
        await syncCommand({ config, logger, planId: flags.plan, json: flags.json, apply: Boolean(flags.apply) });
      });
    });

  // KJC-TSK-0496 — surface the exact telemetry payload without sending it,
  // and report whether telemetry is currently enabled. Read-only inspection
  // commands so users can audit the contract without grepping the source.
  const telemetry = program.command("telemetry").description("Inspect what Karajan telemetry sends and whether it's enabled (never opens a socket)");
  telemetry.command("preview")
    .description("Print the exact JSON payload for every event type (install, cli_command, pipeline_complete) — no network call")
    .option("--json", "Emit the full preview as JSON")
    .action(async (flags) => {
      await withConfig(pkgVersion, "telemetry:preview", flags, async ({ config, logger }) => {
        await telemetryPreviewCommand({ config, logger, version: pkgVersion, json: Boolean(flags.json) });
      });
    });
  telemetry.command("status")
    .description("Report whether telemetry is enabled and where the endpoint lives")
    .option("--json", "Emit the status as JSON")
    .action(async (flags) => {
      await withConfig(pkgVersion, "telemetry:status", flags, async ({ config, logger }) => {
        await telemetryStatusCommand({ config, logger, json: Boolean(flags.json) });
      });
    });

  program
    .command("clean")
    .description("Garbage-collect stale plans, sessions and HU batches (dry-run by default)")
    .option("--yes", "Actually delete — without this flag, only prints what would be removed")
    .option("--nuke", "Retention=0 everywhere + wipe HU board DB. \"I want it all gone\"")
    .option("--plan-days <n>", "Keep finalised plans (approved/rejected/executed) for N days (default: 30)")
    .option("--draft-days <n>", "Keep draft plans for N days (default: 60)")
    .option("--session-days <n>", "Keep finalised sessions for N days (default: 7)")
    .option("--hu-days <n>", "Keep HU story batches for N days (default: 14)")
    .option("--repo", "Also report repo-level candidates (merged branches, dist/, coverage/, *.tmp, *.bak)")
    .option("--repo-days <n>", "Age threshold for repo artifacts in days (default: 7)")
    .option("--repo-base <ref>", "Base ref to detect merged branches (default: origin/main)")
    .option("--vector-stores", "Also report orphan RAG vector-store entries in ~/.karajan/rag.db")
    .option("--project-roots <list>", "Colon-separated directories to scan for live projects (default: ~/ws_*, ~/projects, ~/code)")
    .option("--all", "Shortcut for --repo --vector-stores (full read-only cleanup audit)")
    .action(async (flags) => {
      const allOn = Boolean(flags.all);
      await cleanCommand({
        yes: Boolean(flags.yes),
        nuke: Boolean(flags.nuke),
        repo: Boolean(flags.repo) || allOn,
        repoDays: flags.repoDays ? Number(flags.repoDays) : undefined,
        repoBase: flags.repoBase || undefined,
        vectorStores: Boolean(flags.vectorStores) || allOn,
        projectRoots: flags.projectRoots ? flags.projectRoots.split(":").filter(Boolean) : undefined,
        planDays: flags.planDays ? Number(flags.planDays) : undefined,
        draftDays: flags.draftDays ? Number(flags.draftDays) : undefined,
        sessionDays: flags.sessionDays ? Number(flags.sessionDays) : undefined,
        huDays: flags.huDays ? Number(flags.huDays) : undefined,
      });
    });

  program
    .command("uninstall")
    .description("Show what kj wrote outside your projects (hooks, MCP entries, shell lines), its containers and daemons, and what stays; --yes removes it")
    .option("--yes", "Remove it, from your own terminal (without this flag nothing changes)")
    .action(async (flags) => {
      const { uninstallCommand } = await import("../commands/uninstall.js");
      const { failed } = await uninstallCommand({ yes: flags.yes === true });
      if (failed > 0) process.exitCode = 1;
    });

  program
    .command("harden")
    .description("Install the quality harness (git hooks) into this repo — idempotent")
    .option("--profile <name>", "minimal | standard | strict", "standard")
    .option("--no-config", "Skip lint/format/commit config files (hooks only)")
    .option("--no-ci", "Skip CI quality workflows")
    .option("--no-guidelines", "Skip AI-agent guideline files (AGENTS.md/CLAUDE.md)")
    .option("--sandbox", "Turn the host Bash sandbox on where it can start (off by default: it blocks gh, push and Sonar)")
    .option("--no-sandbox", "Leave the host Bash sandbox alone (the default; kept for existing scripts)")
    .option("--mutation", "Also seed an opt-in nightly/manual mutation CI job (never a PR gate)")
    .option("--only <dirs...>", "Harden only these language roots (e.g. frontend backend)")
    .option("--exclude <globs...>", "Skip language roots matching these globs (e.g. wrappers)")
    .option("--report", "Read-only: show what kj would add/improve, change nothing")
    .option("--interactive", "Adopt the kj standard piece by piece (default keeps yours)")
    .option("--dry-run", "Show what would change without writing")
    .option("--json", "Emit machine-readable JSON")
    .option("--commit", "Versiona la regeneración del supervisor con procedencia sellada (acto humano, ADR 0009)")
    .option("--uninstall-transversal", "In a .claude-transversal parent: remove kj's hooks from its settings.local.json")
    .action(async (flags) => {
      const harden = () => withConfig(pkgVersion, "harden", flags, async ({ logger }) => {
        const result = await hardenCommand({
          uninstallTransversal: Boolean(flags.uninstallTransversal),
          profile: flags.profile,
          commitSupervisor: flags.commit === true,
          kjVersion: pkgVersion,
          config: flags.config !== false,
          ci: flags.ci !== false,
          guidelines: flags.guidelines !== false,
          sandbox: flags.sandbox === true,
          mutation: Boolean(flags.mutation),
          only: flags.only ?? [],
          exclude: flags.exclude ?? [],
          report: Boolean(flags.report),
          interactive: Boolean(flags.interactive),
          dryRun: Boolean(flags.dryRun),
          json: Boolean(flags.json),
          logger,
        });
        // KJC-BUG-0601: a harden that failed (a --commit that did not seal) exits 1, so cli.js
        // does not close the seal's handoff as done and a script sees the failure.
        if (result?.ok === false) process.exitCode = 1;
      });
      // HU-6396: a read-only run installs nothing, and a transversal parent (ADR 0055) is no repository, only its hook wiring.
      const installs = !flags.report && !flags.dryRun && !flags.uninstallTransversal && !isTransversalParent(process.cwd());
      await (installs ? installInCommittedProject(harden, { json: flags.json }) : harden());
    });

  program
    .command("check")
    .description("Verify the quality harness installed by kj harden (drift gate)")
    .option("--profile <name>", "minimal | standard | strict", "standard")
    .option("--json", "Emit machine-readable JSON")
    .action(async (flags) => {
      const code = await withConfig(pkgVersion, "check", flags, async ({ logger }) =>
        checkCommand({ profile: flags.profile, json: Boolean(flags.json), logger })
      );
      if (Number.isInteger(code)) process.exit(code);
    });

  // HU-5936 (ADR 0090): the reviewed diff committed by kj, its message written by the commiter role.
  program
    .command("commit")
    .description("Commit the reviewed (staged) diff of an approved card: the commiter role writes the message, commitlint checks it; pushes nothing")
    .requiredOption("--card <ref>", "The card whose approved diff is committed")
    .option("--base <branch>", "Base branch the card's commits count from")
    .option("--json", "Emit { sha, header, writtenBy } as JSON")
    .option("--cycle", "Run the card's cycle: write this hop as a card event and launch what follows the commit (kj hu events --card <id> --follow)")
    .action(async (flags) => {
      await withConfig(pkgVersion, "commit", flags, async ({ config, logger }) => {
        await commitCommand({ config, flags, logger });
      });
    });

  // HU-5937 (ADR 0090): the card's pull request opened, or brought up to date, by kj.
  program
    .command("pr")
    .description("Open the card's pull request (or update the open one): fresh base, commits reviewed again, the pr-writer role writes the text, verdicts published; merges nothing")
    .requiredOption("--card <ref>", "The card whose pull request is opened")
    .option("--base <branch>", "Base branch of the pull request (an open one keeps its own base: another is refused)")
    .option("--draft", "Open the pull request as a draft")
    .option("--json", "Emit { number, url, moved, created, published, writtenBy } as JSON")
    .option("--cycle", "Part of the card's cycle: hand each open review thread to the coder or the tester, or stop for a person")
    .action(async (flags) => {
      await withConfig(pkgVersion, "pr", flags, async ({ config }) => {
        await prCommand({ config, flags });
      });
    });

  program
    .command("mutate")
    .description("Diff-scoped mutation testing (¿cazan tus tests los mutantes de tu cambio?)")
    .argument("[path]", "Target explícito a mutar (omite el diff)")
    .option("--since <ref>", "Ref git contra la que sacar el diff", "HEAD~1")
    .option("--max-survivors <n>", "Supervivientes tolerados antes de exit 1", "0")
    .option("--json", "Emitir el resultado normalizado como JSON")
    .action(async (pathArg, flags) => {
      const code = await withConfig(pkgVersion, "mutate", flags, async ({ logger }) =>
        mutateCommand({
          path: pathArg,
          since: flags.since,
          maxSurvivors: Number(flags.maxSurvivors),
          json: Boolean(flags.json),
          logger,
        })
      );
      if (Number.isInteger(code)) process.exit(code);
    });

  // KJC-TSK-0582: index of the advanced/specialized commands kept out of the
  // flat `kj --help` list. Descriptions are read from commander itself so they
  // never drift from each command's own --description.
  program
    .command("advanced")
    .description("List advanced & specialized commands, grouped by area")
    .action(() => {
      const descriptions = Object.fromEntries(program.commands.map((c) => [c.name(), c.description()]));
      console.log(formatAdvancedIndex(descriptions));
    });
}
