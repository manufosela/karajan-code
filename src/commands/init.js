import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getConfigPath, getProjectConfigPath, loadConfig, writeConfig } from "../config.js";
import { sonarUp, checkVmMaxMapCount } from "../sonar/manager.js";
import { ollamaUp, waitForOllamaReady, normalizeOllamaConfig } from "../rag/ollama-manager.js";
import { checkOllamaCapability, pullOllamaModel } from "../rag/ollama-capability.js";
import { exists, ensureDir } from "../utils/fs.js";
import { ensureContractBlockPresent, ensureGateTrackable, excludeLocalArtifacts, excludeUncommittedBlock, PERSONAL_EXCLUDES } from "../review/gate-gitignore.js";
import { getKarajanHome } from "../utils/paths.js";
import { getTemplatesRoot } from "../utils/templates-root.js";
import { detectAvailableAgents, detectHostAgent } from "../utils/agent-detect.js";
import { applyDefaultPanel, applySingleAgent, askBackups, clearSingleAgent, panelLines, panelRoles, proposePanel, warnRefusedTester } from "./init-panel.js";
import { createWizard, isTTY } from "../utils/wizard.js";
import { detectRulesync } from "../utils/rulesync.js";
import { offerRulesyncAdoption } from "../utils/rulesync-adopt.js";
import { isTeamRepo, teamAdoptions } from "../utils/team-repo.js";
import { createNoOpSummary, handleTeamConfigSetup, loadPersonalConfig } from "./init-team.js";
import { runCommand } from "../utils/process.js";
import { getInstallCommand } from "../utils/os-detect.js";
import { detectOsLocale, SUPPORTED_LANGUAGES } from "../utils/locale.js";
import { buildTelemetryPayload, sendTelemetryEvent } from "../utils/telemetry.js";
import { detectRtk } from "../utils/rtk-detect.js";
import { installRtk } from "../utils/rtk-install.js";
import { detectSqueezr } from "../utils/squeezr-detect.js";
import { installSqueezr } from "../utils/squeezr-install.js";
import { setupAiTrash } from "../utils/ai-trash.js";
import { detectQmd } from "../utils/qmd-detect.js";
import { installQmd } from "../utils/qmd-install.js";
import { registerQmdCollections } from "../utils/qmd-collection.js";
import { linkWhenProvisioned } from "../utils/provisioned-wrappers.js";
import { isGitRepo } from "../harden/harden-engine.js";
import { assertNothingTracked } from "../harden/personal-mode.js";
import { isPhoneEnrolled } from "../harden/phone-sign.js";
import { printManualSteps } from "../harden/manual-steps.js";
import { identityCommand } from "./identity.js";
import { installKarajanCommands } from "./init-atril.js";
import { askBoardBackend } from "./init-board.js";
import { ensureCoderRules } from "./init-coder-rules.js";
import { REVIEW_RULES_TEXT } from "./init-review-rules.js";
import { hardenCommand } from "./harden.js";
import { installReviewGate, reviewGateState, reviewGateLines } from "./init-review-gate.js";
import { contractChanges } from "../environment/contract-commit.js";
import { detectProjectStack } from "../utils/stack-detect.js";
import { defaultBranchProblem } from "../checks/repo-state.js";
import { rulesAtClose } from "../gates/summary.js";
import { bootstrapSonarToken } from "../sonar/token-bootstrap.js";
import { configSecrets, secretAdvice } from "../config/secrets.js";

/**
 * Roles asked individually after coder/reviewer. Each entry:
 *   - key: config.roles.<key>.provider
 *   - pipelineKey: config.pipeline.<key>.enabled (omit when not gated by a flag)
 *   - default: which role's CLI to inherit ("coder" | "reviewer")
 *   - allowDisable: true if "off" is a valid choice
 *
 * Order matters — keep the most-impactful first so the wizard never hides
 * critical roles behind a long tail of opt-ins.
 */
const PER_ROLE_QUESTIONS = [
  { key: "planner",     pipelineKey: "planner",     default: "coder",    allowDisable: true,  label: "Planner (decomposes complex tasks into HUs)" },
  { key: "researcher",  pipelineKey: "researcher",  default: "coder",    allowDisable: true,  label: "Researcher (explores codebase before coding)" },
  { key: "architect",   pipelineKey: "architect",   default: "coder",    allowDisable: true,  label: "Architect (designs solution + contracts)" },
  { key: "tester",      pipelineKey: "tester",      default: "coder",    allowDisable: false, label: "Tester (writes the failing tests first + checks coverage)" },
  { key: "security",    pipelineKey: "security",    default: "coder",    allowDisable: false, label: "Security (OWASP audit)" },
  { key: "solomon",     pipelineKey: "solomon",     default: "reviewer", allowDisable: false, label: "Solomon (judge AI for dilemmas)" },
  { key: "refactorer",  pipelineKey: "refactorer",  default: "coder",    allowDisable: true,  label: "Refactorer (clarity passes)" },
  { key: "impeccable",  pipelineKey: "impeccable",  default: "coder",    allowDisable: true,  label: "Impeccable (UI/UX audit — frontend only)" },
  { key: "perf",        pipelineKey: "perf",        default: "coder",    allowDisable: true,  label: "Perf (Core Web Vitals gate — frontend only)" },
  { key: "hu_reviewer", pipelineKey: "hu_reviewer", default: "reviewer", allowDisable: true,  label: "HU Reviewer (mandatory user-story certification)" },
];

// ---- Sub-asks ----

async function askAgents(wizard, available, config, logger) {
  if (available.length === 1) {
    const only = available[0].name;
    logger.info(`Only one agent available: ${only}. Using it for all roles.\n`);
    config.coder = only;
    config.reviewer = only;
    config.roles.coder.provider = only;
    config.roles.reviewer.provider = only;
    return { coder: only, reviewer: only };
  }

  const agentOptions = available.map((a) => ({
    label: `${a.name} (${a.version})`,
    value: a.name,
    available: true,
  }));

  const coder = await wizard.select("Select default CODER agent:", agentOptions);
  config.coder = coder;
  config.roles.coder.provider = coder;
  logger.info(`  -> Coder: ${coder}`);

  const reviewer = await wizard.select("Select default REVIEWER agent:", agentOptions);
  config.reviewer = reviewer;
  config.roles.reviewer.provider = reviewer;
  logger.info(`  -> Reviewer: ${reviewer}`);

  return { coder, reviewer };
}

/**
 * For each non-coder/non-reviewer role, ask: use coder default | use reviewer
 * default | pick a specific CLI | (when allowed) disable. The choice is
 * persisted as `config.roles.<role>.provider` (null means "inherit from
 * coder" at runtime). Pipeline-flag-gated roles also flip
 * `config.pipeline.<role>.enabled`.
 *
 * `available.length === 1` short-circuits: every role uses the only CLI
 * available, no point asking.
 */
async function askPerRoleProviders(wizard, available, config, { coder, reviewer }, logger, ask = true) {
  if (available.length <= 1) return;

  // Make sure containers exist for every role/pipeline key we touch —
  // older configs may have a sparser shape than DEFAULTS.
  config.roles = config.roles || {};
  config.pipeline = config.pipeline || {};

  // KJC-TSK-0571: per-role provider selection is advanced. By default every
  // role inherits its provider from coder/reviewer — a newcomer has no context
  // to pick an agent for "refactorer" or "perf". Only init the containers.
  if (!ask) {
    for (const role of PER_ROLE_QUESTIONS) {
      config.roles[role.key] = config.roles[role.key] || { provider: null, model: null };
      if (role.pipelineKey) config.pipeline[role.pipelineKey] = config.pipeline[role.pipelineKey] || { enabled: false };
    }
    logger.info("  Agent routing: every role inherits from your coder/reviewer (default).");
    return;
  }

  logger.info("");
  logger.info("Configure provider per role (Enter accepts the default):");

  for (const role of PER_ROLE_QUESTIONS) {
    config.roles[role.key] = config.roles[role.key] || { provider: null, model: null };
    if (role.pipelineKey) {
      config.pipeline[role.pipelineKey] = config.pipeline[role.pipelineKey] || { enabled: false };
    }

    const defaultLabel = role.default === "coder" ? `coder (${coder})` : `reviewer (${reviewer})`;
    const baseOptions = [
      { label: `Use ${defaultLabel} — default`, value: "__default__", available: true },
    ];
    for (const a of available) {
      if ((role.default === "coder" && a.name === coder) || (role.default === "reviewer" && a.name === reviewer)) continue;
      baseOptions.push({ label: a.name, value: a.name, available: true });
    }
    if (role.allowDisable) {
      baseOptions.push({ label: "Disable role", value: "__disabled__", available: true });
    }

    const choice = await wizard.select(`  ${role.label}:`, baseOptions);

    if (choice === "__disabled__") {
      if (role.pipelineKey) config.pipeline[role.pipelineKey].enabled = false;
      logger.info(`    -> ${role.key}: disabled`);
    } else if (choice === "__default__") {
      // Inherit from coder/reviewer at runtime — leave provider null.
      config.roles[role.key].provider = null;
      if (role.pipelineKey) config.pipeline[role.pipelineKey].enabled = true;
      logger.info(`    -> ${role.key}: ${defaultLabel}`);
    } else {
      config.roles[role.key].provider = choice;
      if (role.pipelineKey) config.pipeline[role.pipelineKey].enabled = true;
      logger.info(`    -> ${role.key}: ${choice}`);
    }
  }
}

/**
 * KJC-TSK-0415 + HU-5945 (ADR 0090): Plan B, now mandatory. When a role's agent runs out of credits its backup takes
 * over: every role has one, and kj init refuses a role left without it. The user's own choice for each role.
 */
async function askFallbackChain(wizard, available, config, logger, host = detectHostAgent()) {
  logger.info("");
  logger.info("Plan B — every role has a backup for when its agent runs out of credits:");
  await askBackups(wizard, available, config, await panelRoles(config, available, host), logger);
}

const PANEL_PROPOSAL = "Accept this panel proposal (every role has its backup, shown above)? Answer no to choose them yourself.";

/**
 * HU-5945 (ADR 0090): with one agent installed, every role runs on it, said and marked as the same AI; with two or
 * more, the proposal (or the user's own choice) gives every role a backup, and a re-run leaves single-agent mode.
 */
async function askPanel(wizard, available, config, picks, logger) {
  if (available.length < 2) return applySingleAgent(config, available[0].name, logger);
  clearSingleAgent(config);
  const host = detectHostAgent();
  const roles = await panelRoles(config, available, host);
  logger.info("");
  logger.info("Proposed panel (agent → backup):");
  for (const line of panelLines(roles, available)) logger.info(line);
  const accepted = await wizard.confirm(PANEL_PROPOSAL, true);
  await askPerRoleProviders(wizard, available, config, picks, logger, !accepted);
  if (!accepted) return askFallbackChain(wizard, available, config, logger, host);
  proposePanel(config, roles, available, logger);
}

async function askMethodology(wizard, config, logger) {
  const methodology = await wizard.select("Development methodology:", [
    { label: "TDD (test-driven development)", value: "tdd", available: true },
    { label: "Standard (no TDD enforcement)", value: "standard", available: true },
  ]);
  config.development.methodology = methodology;
  config.development.require_test_changes = methodology === "tdd";
  logger.info(`  -> Methodology: ${methodology}`);
}

async function askLanguages(wizard, config, logger) {
  const detectedLocale = detectOsLocale();
  const allLangEntries = Object.entries(SUPPORTED_LANGUAGES).map(([code, name]) => ({
    label: `${name} (${code})`,
    value: code,
    available: true,
  }));
  const languageOptions = [
    ...allLangEntries.filter((o) => o.value === detectedLocale),
    ...allLangEntries.filter((o) => o.value !== detectedLocale),
  ];

  const pipelineLang = await wizard.select("Language for agent messages and reports:", languageOptions);
  config.language = pipelineLang;
  logger.info(`  -> Pipeline language: ${pipelineLang}`);

  const huLangOptions = [
    ...allLangEntries.filter((o) => o.value === pipelineLang),
    ...allLangEntries.filter((o) => o.value !== pipelineLang),
  ];
  const huLang = await wizard.select("Language for user stories (HUs):", huLangOptions);
  config.hu_language = huLang;
  logger.info(`  -> User-story language: ${huLang}`);
}

async function askGitAutomation(wizard, config, logger) {
  config.git = config.git || {};
  const autoCommit = await wizard.confirm("Auto-commit per user story? (not used in v5: `kj code` never commits; you commit after `kj review --staged`)", false);
  config.git.auto_commit = autoCommit;
  logger.info(`  -> auto_commit: ${autoCommit}`);

  const autoPush = await wizard.confirm("Auto-push to remote after each commit?", false);
  config.git.auto_push = autoPush;
  logger.info(`  -> auto_push: ${autoPush}`);

  const autoPr = await wizard.confirm("Auto-open a Pull Request when the run finishes?", false);
  config.git.auto_pr = autoPr;
  logger.info(`  -> auto_pr: ${autoPr}`);

  // Branch prefix only worth asking when auto_commit is on; otherwise leave default.
  if (autoCommit) {
    const prefix = await wizard.ask("Branch prefix (e.g. feat/, kj/, ai/) [feat/]: ");
    config.git.branch_prefix = (prefix && prefix.trim()) || "feat/";
    logger.info(`  -> branch_prefix: ${config.git.branch_prefix}`);
  }
}

async function askBoardSecurity(wizard, config, logger) {
  if (!config.hu_board?.enabled) return;

  const bindChoice = await wizard.select(
    "HU Board bind host:",
    [
      { label: "127.0.0.1 (loopback only — recommended for personal laptops)", value: "127.0.0.1", available: true },
      { label: "0.0.0.0 (LAN exposure — token auth auto-enforced for non-loopback peers)", value: "0.0.0.0", available: true },
    ],
  );
  config.hu_board.bind = bindChoice;
  logger.info(`  -> HU Board bind: ${bindChoice}`);

  if (bindChoice === "0.0.0.0") {
    logger.info("     A secret token will be auto-generated on first start at ~/.karajan/hu-board/token (mode 0600).");
    logger.info("     Open the URL printed by `kj board start` to grab it.");
  }

  const portInput = await wizard.ask("HU Board port [4000]: ");
  const port = Number.parseInt(portInput, 10);
  config.hu_board.port = Number.isFinite(port) && port > 0 && port < 65536 ? port : 4000;
  logger.info(`  -> HU Board port: ${config.hu_board.port}`);
}

/**
 * KJC-TSK-0997 (HUM-D4, ADR 0018): the level is max by default, so the dangerous
 * acts are signed from the phone and refused without one. Enrolling is a human
 * act of the catalog, never done from a wizard: init says what the phone
 * protects, how to enroll it and how one goes on without it.
 */
export function tellPhoneStep(logger, { enrolled = isPhoneEnrolled() } = {}) {
  logger.info("Security: the phone");
  if (enrolled) {
    logger.info("  A phone is enrolled on this machine. The level is max by default: sealing the supervisor, approving rules, enrolling");
    logger.info("  another phone and lowering the level are signed from it. `kj security show` tells the level of this project.");
    return;
  }
  logger.info("  No phone is enrolled. The level is max by default: sealing the supervisor (kj harden --commit), approving rules");
  logger.info("  and enrolling another phone are signed from your phone over the exact bytes, and refused until one is enrolled.");
  logger.info("  1. Open https://karajancode.com/sign on the phone: it creates a key pair and shows the PUBLIC key (the private one never leaves it).");
  logger.info("  2. From YOUR terminal, never from an agent session: kj identity enroll-phone <public key> --label <name>");
  logger.info("  3. Keep the recovery code it prints, off this machine: it replaces a lost phone (--recovery <code>).");
  logger.info("  Prefer the four layers alone? kj security normal lowers the level from your own terminal while no phone is enrolled (ADR 0020).");
}

/**
 * KJC-TSK-1046 (ADR 0020): with a person at the terminal and no phone, init
 * offers to enroll it now. The wizard only collects the public key: enrolling
 * reads a typed code from /dev/tty, so it runs once the wizard is closed.
 */
export async function offerPhoneEnrollment(wizard, logger, { enrolled = isPhoneEnrolled() } = {}) {
  if (enrolled) return null;
  const now = await wizard.confirm("Enroll your phone now? (at the max level, seals and approvals are refused without it)", true);
  const key = now ? String(await wizard.input("  Open https://karajancode.com/sign on the phone and paste the PUBLIC key it shows:", "")).trim() : "";
  if (key) return key;
  logger.info("  -> Phone: not now. Enroll it later from your own terminal: kj identity enroll-phone <public key> --label <name>");
  return null;
}

const enrollThroughIdentity = (key) => identityCommand({ action: "enroll-phone", config: { projectDir: process.cwd() }, flags: { publicKeyBase64: key, label: os.hostname() } });

/** Enrolls the key the wizard collected, with every check of the identity command; a failure is said and init goes on. */
export async function enrollPendingPhone(key, { enroll = enrollThroughIdentity, logger }) {
  if (!key) return false;
  let reason = "see the message above";
  try {
    if ((await enroll(key)) === 0) return true;
  } catch (err) {
    reason = err.message;
  }
  logger.info(`  -> Phone not enrolled (${reason}). Try again from your own terminal: kj identity enroll-phone <public key>`);
  return false;
}

/**
 * Explicit, opt-in telemetry consent. We do NOT inherit a "Karajan-installed
 * users want to help" assumption — silence and missing config keys both mean
 * "no". The prompt is English to match the rest of the wizard (KJC-BUG-0088).
 * See src/utils/telemetry.js and the
 * "Privacy & Telemetry" section of README.md for what gets sent.
 */
async function askTelemetry(wizard, config, logger) {
  // English to stay consistent with the rest of the wizard (KJC-BUG-0088); the
  // user's chosen pipeline/HU language drives `kj run` output, not this prompt.
  const t = {
    question: "Help improve Karajan by sending anonymous telemetry to the project?",
    detail: "  (version, OS, commands, pipeline duration — no code, no tasks, no personal data)",
    previewIntro: "  Example of the exact payload sent when you run `kj review` (inspect more with `kj telemetry preview`):",
    enabled: "  -> Telemetry: enabled (thank you!)",
    disabled: "  -> Telemetry: disabled",
  };
  logger.info(t.detail);
  const example = buildTelemetryPayload("cli_command", { version: "x.y.z", command: "review" });
  logger.info(t.previewIntro);
  logger.info(`    ${JSON.stringify(example)}`);
  const enabled = await wizard.confirm(t.question, false);
  config.telemetry = enabled;
  logger.info(enabled ? t.enabled : t.disabled);
}

async function runWizard(config, logger) {
  const agents = await detectAvailableAgents();
  const available = agents.filter((a) => a.available);
  const unavailable = agents.filter((a) => !a.available);

  logger.info("\n=== Karajan Code Setup Wizard ===\n");

  if (available.length === 0) {
    logger.warn("No AI agents detected. Install at least one:");
    for (const agent of unavailable) {
      logger.warn(`  ${agent.name}: ${agent.install}`);
    }
    logger.info("\nGenerating config with defaults (claude). You can change it later in kj.config.yml.\n");
    return config;
  }

  logger.info("Detected agents:");
  for (const agent of available) {
    logger.info(`  OK   ${agent.name} (${agent.version})`);
  }
  for (const agent of unavailable) {
    logger.info(`  MISS ${agent.name}`);
  }
  logger.info("");

  const wizard = createWizard();
  let pendingPhoneKey;
  try {
    const { coder, reviewer } = await askAgents(wizard, available, config, logger);

    const enableTriage = await wizard.confirm("Enable triage (auto-pick a lighter pipeline for simple tasks)?", false);
    config.pipeline.triage = config.pipeline.triage || {};
    config.pipeline.triage.enabled = enableTriage;
    logger.info(`  -> Triage: ${enableTriage ? "enabled" : "disabled"}`);

    const enableSonar = await wizard.confirm("Enable SonarQube analysis?", true);
    config.sonarqube.enabled = enableSonar;
    logger.info(`  -> SonarQube: ${enableSonar ? "enabled" : "disabled"}`);

    // KJC-TSK-0884: on by default, like Sonar; answering no is a declared opt-out.
    const enableHuBoard = await wizard.confirm("Enable the HU Board — a local web UI to track user stories (HUs)?", true);
    config.hu_board = config.hu_board || {};
    config.hu_board.enabled = enableHuBoard;
    if (enableHuBoard) {
      config.hu_board.port = 4000;
      config.hu_board.auto_start = true;
    }
    logger.info(`  -> HU Board: ${enableHuBoard ? "enabled (start it with kj board start)" : "disabled"}`);
    if (enableHuBoard) await askBoardBackend(wizard, logger, { personal: config.harden?.personal === true });

    // KJC-TSK-0571 + HU-5945: one gate. Default: the panel proposal (every role inherits its agent, each with a
    // backup); answering no is the advanced path, a different AI per role and the backup of each.
    await askPanel(wizard, available, config, { coder, reviewer }, logger);
    await askMethodology(wizard, config, logger);
    await askLanguages(wizard, config, logger);

    logger.info("");
    logger.info("Git automation:");
    await askGitAutomation(wizard, config, logger);

    // Iteration gate (KJC-TSK-0628): opt-in step mode, default no.
    config.session = config.session || {};
    const stepMode = await wizard.confirm(
      "Pause after each iteration with a report and ask before continuing (step mode)?",
      false,
    );
    config.session.iteration_gate = stepMode;
    logger.info(`  -> iteration_gate: ${stepMode}`);

    if (enableHuBoard) {
      logger.info("");
      logger.info("HU Board security:");
      await askBoardSecurity(wizard, config, logger);
    }

    logger.info("");
    logger.info("Privacy:");
    await askTelemetry(wizard, config, logger);

    logger.info("");
    tellPhoneStep(logger);
    pendingPhoneKey = await offerPhoneEnrollment(wizard, logger);
    logger.info("");
  } finally {
    wizard.close();
  }
  await enrollPendingPhone(pendingPhoneKey, { logger });

  return config;
}

/** HU-5403: in a team repo only the personal choices are asked: agents, languages, phone. */
async function runPersonalWizard(config, logger) {
  const agents = await detectAvailableAgents();
  const available = agents.filter((a) => a.available);
  if (available.length === 0) {
    logger.warn("No AI agents detected. Install at least one:");
    for (const agent of agents) logger.warn(`  ${agent.name}: ${agent.install}`);
    return config;
  }
  logger.info("Detected agents:");
  for (const agent of available) logger.info(`  OK   ${agent.name} (${agent.version})`);
  const wizard = createWizard();
  let pendingPhoneKey;
  try {
    await askAgents(wizard, available, config, logger);
    await askLanguages(wizard, config, logger);
    tellPhoneStep(logger);
    pendingPhoneKey = await offerPhoneEnrollment(wizard, logger);
  } finally {
    wizard.close();
  }
  await enrollPendingPhone(pendingPhoneKey, { logger });
  return config;
}

/**
 * Backwards-compatible alias for `writeConfig`. Pre-KJC-BUG-0036 this
 * wrapper was the *only* writer that stripped `sonarqube.enabled`
 * before serialising — we needed it because the global `writeConfig`
 * would happily persist the wizard's transient hint. KJC-BUG-0036
 * moved that strip (and the equivalent `_deprecated` strip) into
 * `writeConfig` itself, so this is now a thin alias kept around to
 * keep callers and tests stable. Prefer `writeConfig` in new code.
 *
 * @param {string} configPath
 * @param {object} config
 */
export async function writeInitConfig(configPath, config) {
  return writeConfig(configPath, config);
}

async function handleConfigSetup({ config, configExists, interactive, configPath, logger }) {
  if (configExists && interactive) {
    const wizard = createWizard();
    try {
      const reconfigure = await wizard.confirm("Config already exists. Reconfigure?", false);
      if (reconfigure) {
        const updated = await runWizard(config, logger);
        await writeInitConfig(configPath, updated);
        logger.info(`Updated ${configPath}`);
      } else {
        logger.info("Keeping existing config.");
      }
    } finally {
      wizard.close();
    }
  } else if (!configExists && interactive) {
    const updated = await runWizard(config, logger);
    await writeInitConfig(configPath, updated);
    logger.info(`Created ${configPath}`);
  } else {
    // HU-6240: the panel is worked out only for a user with no config at all, neither at this scope nor the global one
    const hasConfig = configExists || (await exists(getConfigPath()));
    if (hasConfig) warnRefusedTester(config, logger);
    else await setNonInteractivePanel(config, logger);
    if (configExists) return;
    await writeInitConfig(configPath, config);
    logger.info(`Created ${configPath}`);
  }
}

/** HU-6240: no terminal, so the panel the wizard proposes is saved; with no agent installed the defaults stay and the installs are named. */
async function setNonInteractivePanel(config, logger) {
  const agents = await detectAvailableAgents();
  const available = agents.filter((a) => a.available);
  if (available.length === 0) {
    logger.warn("No AI agents detected. Install at least one:");
    for (const agent of agents) logger.warn(`  ${agent.name}: ${agent.install}`);
    return;
  }
  await applyDefaultPanel(config, available, detectHostAgent(), logger);
}

async function ensureReviewRules(reviewRulesPath, logger) {
  if (await exists(reviewRulesPath)) return;
  await fs.writeFile(reviewRulesPath, REVIEW_RULES_TEXT, "utf8");
  logger.info("Created .karajan/review-rules.md");
}

async function setupSonarQube(config, logger, { interactive } = {}) {
  if (config.sonarqube?.enabled === false) {
    logger.info("SonarQube disabled — skipping container setup.");
    return;
  }

  // Check Docker first — if not available, disable sonar gracefully
  const dockerCheck = await runCommand("docker", ["--version"]);
  if (dockerCheck.exitCode !== 0) {
    logger.info("Docker not found — disabling SonarQube. Install Docker to enable it later.");
    config.sonarqube.enabled = false;
    return;
  }

  const vmCheck = await checkVmMaxMapCount(os.platform());
  if (!vmCheck.ok) {
    logger.warn(`vm.max_map_count check failed: ${vmCheck.reason}`);
    if (vmCheck.fix) {
      logger.warn(`Fix: ${vmCheck.fix}`);
    }
  }

  const sonar = await sonarUp();
  if (sonar.exitCode !== 0) {
    logger.info(`SonarQube could not be started — disabling for now. You can enable it later with 'kj sonar start'.`);
    config.sonarqube.enabled = false;
    return;
  }

  logger.info("SonarQube container started");

  // KJC-TSK-0367: try to bootstrap the analysis token automatically. The
  // bootstrapper logs in with admin/admin, rotates the password if it's
  // still the default, and POSTs to /api/user_tokens/generate. On 401 or
  // any other failure, we fall back to the manual flow that was the only
  // option before this card.
  if (interactive) {
    logger.info("Bootstrapping SonarQube token automatically...");
    const result = await bootstrapSonarToken({
      host: config.sonarqube.host || "http://localhost:9000",
      configPath: getConfigPath(),
    });
    if (result.ok) {
      config.sonarqube = { ...config.sonarqube, token: result.token }; // HU-5557: used for the rest of the run, kept only in the home; DEFAULTS untouched
      logger.info(`  -> Sonar token saved to ${result.savedTo}`);
      if (result.passwordRotated) {
        logger.info(`  -> Sonar admin password rotated. New value at ${result.passwordSavedTo}`);
      } else if (result.passwordRotationError) {
        // KJC-BUG-0035: rotation failed but token generation succeeded.
        // admin/admin is still live — surface it loudly so the user can
        // fix it manually before someone else exploits it.
        logger.warn(`  -> SonarQube admin password NOT rotated: ${result.passwordRotationError}`);
        logger.warn("     admin/admin remains active. Rotate it manually at http://localhost:9000/account/security");
      }
      return;
    }
    logger.warn(`Could not auto-generate Sonar token: ${result.reason}`);
    logger.info("Falling back to manual flow:");
  }

  logger.info("");
  logger.info("To configure the SonarQube token manually:");
  logger.info("  1. Open http://localhost:9000");
  logger.info("  2. Log in (default credentials: admin / admin)");
  logger.info("  3. Go to: My Account > Security > Generate Token");
  logger.info("  4. Name: karajan-cli, Type: Global Analysis Token");
  logger.info("  5. Put the token from step 3 in place of YOUR_TOKEN and run:");
  logger.info("     export KJ_SONAR_TOKEN=YOUR_TOKEN"); // unquoted: a quoted placeholder reads as a hardcoded secret to the CI scan
}

async function scaffoldCiGateway(config, flags, logger) {
  if (!config.ci?.enabled && !flags.scaffoldCi) return;
  const projectDir = process.cwd();
  const workflowDir = path.join(projectDir, ".github", "workflows");
  await ensureDir(workflowDir);

  const templatesDir = path.join(getTemplatesRoot(), "workflows");
  const workflows = ["kj-ci-gateway.yml", "automerge.yml", "houston-override.yml"];

  for (const wf of workflows) {
    const destPath = path.join(workflowDir, wf);
    if (await exists(destPath)) {
      logger.info(`${wf} already exists — skipping`);
    } else {
      const srcPath = path.join(templatesDir, wf);
      try {
        const content = await fs.readFile(srcPath, "utf8");
        await fs.writeFile(destPath, content, "utf8");
        logger.info(`Created ${path.relative(projectDir, destPath)}`);
      } catch (err) {
        logger.warn(`Could not scaffold ${wf}: ${err.message}`);
      }
    }
  }

  logger.info("");
  logger.info("Karajan CI Gateway scaffolded. Next steps:");
  logger.info("  1. Create a GitHub App named 'kj-reviewer' with pull_request write permissions");
  logger.info("  2. Install the App on your repository");
  logger.info("  3. Add secrets: KJ_CI_APP_ID and KJ_CI_PRIVATE_KEY");
  logger.info("  4. Push the workflow files. The gateway publishes, as the kj-reviewer App, the PR comments and reviews");
  logger.info("     sent to it as repository_dispatch events (kj-comment, kj-review); it never reviews a pull request itself");
}

// KJC-TSK-0436 — RAG embedder bootstrap. Default-on, opt-out with
// `--no-ollama`. Skipped automatically when the host can't run it
// (no Docker, daemon down, < 4 GB free RAM) — a one-line warning
// tells the user how to wire an external embedder instead.
async function bootstrapOllama({ flags, config, logger, interactive }) {
  // Commander maps `--no-ollama` to `flags.ollama=false`.
  const skip = flags?.noOllama === true || flags?.ollama === false;
  if (skip) {
    logger.info("Ollama bootstrap skipped (--no-ollama). RAG embedder will be unavailable until you configure one.");
    return;
  }
  const cap = await checkOllamaCapability();
  if (!cap.capable) {
    logger.warn(`Ollama bootstrap skipped: ${cap.reasons.join("; ")}.`);
    logger.warn("  Wire an external embedder via `config.rag.embedder` or rerun `kj init` after fixing the cause.");
    return;
  }
  const result = await ollamaUp(config?.rag?.embedder || null);
  if (result.exitCode !== 0) {
    logger.warn(`Ollama bootstrap failed: ${result.stderr || result.stdout}`);
    return;
  }
  if (result.reusedHost) {
    logger.info(`Reusing existing Ollama at ${result.reusedHost}.`);
  } else {
    logger.info("Ollama container started. Waiting for /api/tags...");
    const ollamaCfg = normalizeOllamaConfig(config?.rag?.embedder || {});
    const ready = await waitForOllamaReady(ollamaCfg.host, ollamaCfg.timeouts.readyMs);
    if (!ready) {
      logger.warn(`Ollama did not become ready within ${ollamaCfg.timeouts.readyMs} ms. Continuing — pull the model manually with \`kj ollama pull nomic-embed-text\`.`);
      return;
    }
  }
  const model = config?.rag?.embedder?.model || "nomic-embed-text";
  logger.info(`Pulling embedder model ${model} (first run downloads ~270 MB)...`);
  const pull = await pullOllamaModel(model, { containerName: config?.rag?.embedder?.container_name });
  if (pull.exitCode === 0) {
    logger.info(`  -> ${model} ready. RAG embedder available.`);
    if (interactive) logger.info("  -> Enable pre-loop retrieval with `yq -i '.rag.preload.enabled = true' " + getConfigPath() + "`");
  } else {
    logger.warn(`Model pull failed: ${pull.stderr || pull.stdout}. Retry with \`kj ollama pull ${model}\`.`);
  }
}

// KJC-TSK-1219 (ADR 0021, step 15d): Karajan's commands go to atril's store, not .claude/commands.
async function installSkills(logger, interactive, offerRulesync, onNoOp) {
  let doInstall = true;
  if (interactive) {
    const wizard = createWizard();
    try {
      doInstall = await wizard.confirm("Install Karajan's commands (kj-code, kj-review, kj-audit...) into atril's store, on demand?", true);
    } finally {
      wizard.close();
    }
  }
  if (!doInstall) {
    logger.info("Karajan's commands skipped.");
    return;
  }
  installKarajanCommands({ projectDir: process.cwd(), logger, offerRulesync, onNoOp });
}

const GITIGNORE_ENTRIES = [
  { pattern: ".kj/", comment: "Karajan runtime (logs, worktrees)" },
  { pattern: ".agent/", comment: "Agent skills (OpenSkills)" },
  { pattern: ".scannerwork/", comment: "SonarQube scanner temp" },
  { pattern: ".reviews/", comment: "Legacy review artifacts" },
];

async function ensureGitignoreEntries(projectDir, logger) {
  const gitignorePath = path.join(projectDir, ".gitignore");
  let content;
  try {
    content = await fs.readFile(gitignorePath, "utf8");
  } catch {
    // No .gitignore yet — will create one
  }
  if (!content) content = "";

  const missing = GITIGNORE_ENTRIES.filter(e => !content.includes(e.pattern));
  if (missing.length > 0) {
    const block = [
      "",
      "# Karajan Code",
      ...missing.map(e => e.pattern)
    ].join("\n") + "\n";
    await fs.appendFile(gitignorePath, block, "utf8");
    logger.info(`Added to .gitignore: ${missing.map(e => e.pattern).join(", ")}`);
  }

  // KJC-BUG-0123 (issue #1268): the .karajan entries were missing entirely —
  // and they must land as the CONTRACT BLOCK (`.karajan/*` + re-includes),
  // never a bare `.karajan/` dir-exclude, or git cannot re-include the
  // review-gate/hooks/adrs the whole team inherits (KJC-TSK-0646).
  const res = await ensureContractBlockPresent(projectDir);
  if (res.changed) logger.info("Added the .karajan contract block to .gitignore (verdicts stay local; gate/hooks/adrs tracked)");
  // ADR 0032: an existing project gets the block completed with what the team now shares.
  else if ((await ensureGateTrackable(projectDir)).changed) logger.info("Completed the .karajan contract block in .gitignore with the team's shared state (ADR 0032)");
}

/**
 * KJC-TSK-0395: decide where the config is written based on the flags
 * and (when interactive) a wizard prompt. Returns { configPath, scope }.
 * Throws when both --global and --local are passed (mutually exclusive).
 */
export async function resolveConfigScope({ flags, interactive, teamRepo = false }) {
  if (flags?.global && flags?.local) {
    throw new Error("Cannot pass both --global and --local — pick one scope for the config.");
  }
  if (flags?.global) return { configPath: getConfigPath(), scope: "global" };
  if (flags?.local) return { configPath: getProjectConfigPath(process.cwd()), scope: "local" };
  if (teamRepo) return { configPath: getConfigPath(), scope: "global" }; // HU-5403: the team decided the project side
  if (interactive) {
    const globalPath = getConfigPath();
    // KJC-BUG-0087: on a true first run (no global config yet) there is no
    // meaningful choice — set up the global config and skip a cold question a
    // newcomer has no context to answer. Only when a global already exists is
    // "override just for this project?" an actual decision worth asking.
    if (!(await exists(globalPath))) {
      return { configPath: globalPath, scope: "global" };
    }
    const wizard = createWizard();
    try {
      const choice = await wizard.select(
        "You already have a global Karajan config. For this project, do you want to…",
        [
          { value: "global", label: "Use the global config (your default for every project)" },
          { value: "local", label: `Override it just for this project (${getProjectConfigPath(process.cwd())})` },
        ]
      );
      return { configPath: choice === "local" ? getProjectConfigPath(process.cwd()) : globalPath, scope: choice };
    } finally {
      wizard.close();
    }
  }
  // Non-interactive + no flags → legacy behaviour: global. Keeps CI scripts working.
  return { configPath: getConfigPath(), scope: "global" };
}

/** KJC-BUG-0473 (#3080): said at the close, so a master repo never ends init looking governed. */
export function warnIfDefaultBranchNotMain({ projectDir, logger }) {
  const problem = defaultBranchProblem(projectDir);
  if (!problem) return false;
  logger.warn(`⚠ ${problem.detail}`);
  logger.warn(`  Fix: ${problem.fix}`);
  return true;
}

/**
 * KJC-BUG-0187: the enforcement gates live in git hooks, so a project without
 * a repo gets no harness at all. Init creates it, exactly like `kj run` does
 * (src/orchestrator/config-init.js), and reports failure instead of carrying
 * on half-installed. No seed commit: that is the bootstrap commit's job.
 */
export function ensureGitRepo({ projectDir, logger, gitFn = null }) {
  if (isGitRepo(projectDir)) return true;
  const run = gitFn || ((args) => execFileSync("git", args, { cwd: projectDir, stdio: "pipe" }));
  try {
    run(["init"]);
    logger?.info?.("Initialized git repository (no seed commit) — the quality harness needs it");
    return true;
  } catch (err) {
    logger?.warn?.(`git init failed: ${err.message}`);
    return false;
  }
}

/** One yes/no question through a wizard of its own, closed after the answer. */
const askOnce = (question) => {
  const wizard = createWizard();
  return wizard.confirm(question, false).finally(() => wizard.close());
};

/** Non-interactive and without a config yet, the OS locale is the language of the pipeline and the HUs. */
const applyOsLocale = (config, locale = detectOsLocale()) => Object.assign(config, { language: locale, hu_language: locale });

/** `rerun` (HU-6389): kj bootstrap, when it runs init, for kj harden to name it on the base branch (see hardenCommand). */
export async function initCommand({ logger, flags = {}, rerun = undefined }) {
  // AB-B (KJC-TSK-0656): with --json, stdout is a machine contract — every
  // human log moves to stderr so the only stdout line is the summary object.
  if (flags.json) {
    const toStderr = (...args) => console.error(...args);
    logger = { ...logger, info: toStderr, warn: toStderr, error: toStderr };
  }
  // KJC-BUG-0289: what is dirty NOW is the person's; kj harden commits only what
  // init and harden generate below (skills, settings, hooks, configs, guidelines).
  // Outside a repository (ensureGitRepo runs later) git cannot answer and the
  // baseline is empty: everything generated afterwards is kj's.
  const contractBefore = contractChanges(process.cwd());
  const karajanHome = getKarajanHome();
  await ensureDir(karajanHome);
  logger.info(`Ensured ${karajanHome} exists`);

  const interactive = flags.noInteractive !== true && isTTY();
  // AB-B (KJC-TSK-0656): the agent is the UI. When there is no TTY the
  // wizard silently used defaults — say so, so a brain (or a CI log
  // reader) knows WHY nothing was asked and which flags override what.
  if (!interactive && flags.noInteractive !== true) {
    logger.info("No TTY detected — running non-interactive with defaults (pass flags to override; see kj init --help)");
  }
  const teamRepo = isTeamRepo(process.cwd());
  const noOps = teamRepo ? createNoOpSummary() : null; // HU-5411: steps that did nothing, one line in a team repo
  const inPlace = (label, line) => (noOps ? noOps.note(label) : logger.info(line));
  const { configPath, scope } = await resolveConfigScope({ flags, interactive, teamRepo });
  if (teamRepo && scope === "local") throw new Error("This repo is set up for Karajan by its team: its project config is the team's. kj init keeps your choices in your personal config: run it without --local.");
  logger.info(`Config scope: ${scope} → ${configPath}`);
  // HU-5410: a team member's personal file first (loadConfig refuses the team's config without it); below, the effective config.
  if (teamRepo) {
    const [personalConfig, personalExists] = await Promise.all([loadPersonalConfig(), exists(configPath)]);
    if (!interactive && !personalExists) applyOsLocale(personalConfig);
    await handleTeamConfigSetup({ config: personalConfig, configExists: personalExists, interactive, configPath, logger, adoptions: teamAdoptions(process.cwd()), askPersonal: runPersonalWizard, write: writeInitConfig });
  }
  const { config } = await loadConfig();
  const personal = config.harden?.personal === true; // HU-5202: no team file is written; it refuses first, a subdirectory included
  const personalRepo = personal && (isGitRepo(process.cwd()) || (await runCommand("git", ["-C", process.cwd(), "rev-parse"])).exitCode === 0);
  if (personalRepo) assertNothingTracked(process.cwd());
  const karajanDir = path.join(process.cwd(), ".karajan");
  await ensureDir(karajanDir);
  const reviewRulesPath = path.resolve(karajanDir, "review-rules.md");
  const coderRulesPath = path.resolve(karajanDir, "coder-rules.md");

  // KJC-BUG-0087: ask "reconfigure?" only when a config exists AT THE CHOSEN
  // scope path — not when the global cascade has one. Picking local scope in a
  // fresh dir must not report the unrelated global config as "already exists".
  const configExists = await exists(configPath);
  // HU-6240: without a terminal a config that exists is left byte for byte, unless it holds a secret the write strips
  const keepConfig = !interactive && configExists && configSecrets(await fs.readFile(configPath, "utf8")).length === 0;

  // Auto-detect language from OS locale for non-interactive mode
  if (!teamRepo && !interactive && !configExists) applyOsLocale(config);

  if (!teamRepo) await handleConfigSetup({ config, configExists, interactive, configPath, logger });
  await ensureReviewRules(reviewRulesPath, logger);
  await ensureCoderRules(coderRulesPath, { config, projectDir: process.cwd(), logger });
  if (personalRepo) await excludeLocalArtifacts(process.cwd(), undefined, PERSONAL_EXCLUDES);
  if (!personal && !teamRepo) await ensureGitignoreEntries(process.cwd(), logger);
  if (!personal || !detectRulesync(process.cwd())) await installSkills(logger, interactive && !teamRepo, flags.rulesync !== false, noOps?.note);
  await bootstrapOllama({ flags, config, logger, interactive });

  // Auto-detect project stack and preconfigure
  const stack = await detectProjectStack(process.cwd());
  if (stack.frameworks.length > 0 || stack.language) {
    const parts = [];
    if (stack.frameworks.length > 0) parts.push(stack.frameworks.join(" + "));
    if (stack.language) parts.push(stack.language);
    const stackType = stack.isFullstack ? "fullstack" : stack.isFrontend ? "frontend" : stack.isBackend ? "backend" : "unknown";
    logger.info(`Detected stack: ${parts.join(" / ")} (${stackType})`);

    if (stack.suggestions.impeccable) {
      config.impeccable = config.impeccable || {};
      config.impeccable.enabled = true;
      logger.info("  -> Impeccable design audit enabled (frontend detected)");
    }

    if (stack.suggestions.skills.length > 0) {
      logger.info(`  -> Suggested skills: ${stack.suggestions.skills.join(", ")}`);
    }

    if (stack.language && !configExists) {
      config.development = config.development || {};
      config.development.methodology = config.development.methodology || "tdd";
    }

    if (!teamRepo && !keepConfig) await writeInitConfig(configPath, config); // HU-5410: in a team repo it carries the team and local layers, which never go to the personal file
  } else {
    logger.info("No project stack detected — using default configuration.");
  }

  // Check RTK availability — auto-install if missing (opt-out: --no-rtk)
  const skipRtk = flags?.noRtk === true || flags?.rtk === false;
  if (skipRtk) {
    logger.info("RTK setup skipped (--no-rtk). Bash outputs will not be token-optimized.");
  } else {
    const rtk = await detectRtk();
    if (rtk.available) {
      inPlace("RTK", `RTK ${rtk.version || ""} detected.`);
    } else {
      const installResult = await installRtk(logger);
      if (!installResult.ok) {
        logger.warn("RTK install failed — Bash outputs will not be token-optimized.");
        logger.warn(`  Manual install: ${getInstallCommand("rtk")}`);
      }
    }
  }

  // Check Squeezr availability — auto-install if missing (opt-out: --no-squeezr)
  const skipSqueezr = flags?.noSqueezr === true || flags?.squeezr === false;
  if (skipSqueezr) {
    logger.info("Squeezr setup skipped (--no-squeezr). Tool outputs will not be compressed.");
  } else {
    const squeezr = await detectSqueezr();
    if (squeezr.available) {
      inPlace("Squeezr", `Squeezr ${squeezr.version || ""} detected.`);
    } else {
      const installResult = await installSqueezr(logger);
      if (!installResult.ok) {
        logger.warn("Squeezr install failed — tool outputs will not be compressed.");
        logger.warn(`  Manual install: ${getInstallCommand("squeezr")}`);
      }
    }
    // HU-6191: on the Node install.sh provisioned, npm leaves squeezr off the PATH.
    linkWhenProvisioned(["squeezr"], { logger });
  }

  // Check QMD availability — auto-install if missing and register project
  // collections (docs/, .reviews/, .karajan/plans/). Opt-out: --no-qmd.
  const skipQmd = flags?.noQmd === true || flags?.qmd === false;
  if (skipQmd) {
    logger.info("QMD setup skipped (--no-qmd). Semantic wiki indexing disabled.");
  } else {
    const qmd = await detectQmd();
    if (qmd.available) {
      inPlace("QMD", `QMD ${qmd.version || ""} detected.`);
    } else {
      const installResult = await installQmd(logger);
      if (!installResult.ok) {
        logger.warn("QMD install failed — semantic wiki unavailable.");
        logger.warn(`  Manual install: ${getInstallCommand("qmd")}`);
      }
    }
    linkWhenProvisioned(["qmd"], { logger });
    const recheck = await detectQmd();
    if (recheck.available) {
      await registerQmdCollections(process.cwd(), logger, { onNoOp: noOps?.note });
    }
  }

  // KJC-BUG-0184: the container is a heavy side effect — opt-out: --no-sonar.
  // Only the bootstrap is skipped; the review gate still demands Sonar.
  const skipSonar = flags?.noSonar === true || flags?.sonar === false;
  if (skipSonar) {
    logger.info("SonarQube container not started (--no-sonar). Start it later with 'kj sonar start'.");
  } else {
    await setupSonarQube(config, logger, { interactive });
  }
  if (!personal) await scaffoldCiGateway(config, flags, logger);

  // HU-0004 (ADR 0022): before the harness writes kj's rules, so they land in
  // rulesync's source when the project adopts it.
  if (!personal && !teamRepo) await offerRulesyncAdoption({ projectDir: process.cwd(), flags, interactive, logger, confirm: askOnce });

  // Install the quality harness (git hooks, lint/format/commit config, CI
  // quality gates, agent guidelines) through the SAME engine as `kj harden`,
  // so init and harden never drift. Opt-out: --no-harden. Needs a git repo.
  const skipHarden = flags?.noHarden === true || flags?.harden === false;
  let hardened = false;
  let hardenState = "skipped";
  let gateInstalled = false;
  let contract = null; // HU-6246: what kj harden did with the contract, the marker in it
  let hardenError = null;
  if (skipHarden) {
    logger.info("Quality harness skipped (--no-harden).");
  } else if (ensureGitRepo({ projectDir: process.cwd(), logger })) {
    if (personal) await excludeLocalArtifacts(process.cwd(), undefined, PERSONAL_EXCLUDES); // a new repo: written earlier, it would leave half a .git
    // HU-6246: the gate marker goes in before harden, which commits the contract; a team's own files are never written.
    if (!teamRepo) gateInstalled = Boolean((await installReviewGate({ projectDir: process.cwd() }))?.installed);
    logger.info("Installing quality harness (kj harden)...");
    const harden = await hardenCommand({ projectDir: process.cwd(), logger, contractBefore, rerun });
    contract = harden?.contract ?? null;
    // HU-6246: a harden that failed (ok:false) installed no harness; the close says so, with its error.
    hardened = harden?.ok !== false;
    hardenState = hardened ? "done" : "failed";
    hardenError = harden?.error ?? null;
    if (!hardened) process.exitCode = 1; // HU-6246: callers and CI see the failure, with and without --json
  } else {
    hardenState = "no-git";
    logger.warn("Quality harness NOT installed: this is not a git repository and `git init` failed — Karajan's guarantees live in git hooks. Fix git, then run `kj harden`.");
  }
  if (!hardened && !personal) await excludeUncommittedBlock(process.cwd()); // HU-6392: kj harden does it after its contract commit
  // ADR 0075: kj harden above already named the two manual steps; without it, init names them.
  if (!hardened) await printManualSteps({ projectDir: process.cwd(), logger });
  // HU-5206: opt-in and per project, so after the repository exists.
  await setupAiTrash({ flags, interactive: interactive && !teamRepo, confirm: askOnce, logger, projectDir: process.cwd() });

  // Persist any changes setupSonarQube made (token, etc.) back to disk.
  // Use writeInitConfig so the deprecated `sonarqube.enabled` key —
  // which setupSonarQube still mutates as an in-memory hint — never
  // reaches the YAML file.
  const written = teamRepo || keepConfig ? null : await writeInitConfig(configPath, config);
  // KJC-BUG-0253: said out loud, so nobody looks for the token where it was not written.
  if (written?.strippedSecrets?.length) {
    logger.info([`Kept out of ${configPath}:`, ...secretAdvice(written.strippedSecrets)].join("\n"));
  }

  // Telemetry: anonymous install event (non-blocking)
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  try {
    // TSK-0340: use the already-static `path` default import for resolve/dirname.
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../package.json");
    const version = JSON.parse(readFileSync(pkgPath, "utf8")).version;
    sendTelemetryEvent("install", { version }, config).catch(() => {});
  } catch { /* non-blocking */ }

  noOps?.flush(logger);

  // AB-B (KJC-TSK-0656): machine contract for brains — one JSON object with
  // what init actually did, instead of parsing the human log.
  const gate = reviewGateState({ projectDir: process.cwd(), harden: hardenState, error: hardenError, personal, installed: gateInstalled, contract, config });
  if (flags.json) {
    console.log(JSON.stringify({
      ok: hardenState !== "failed", configPath, scope, interactive,
      skipped: ["ollama", "rtk", "squeezr", "qmd", "sonar", "harden"].filter((t) => flags[t] === false),
      reviewGate: { on: gate.on, reason: gate.reason, command: gate.command },
    }));
    return;
  }

  // Clear close so a first-time user knows setup finished and what to do next,
  // instead of being left at the end of a wall of detection logs (KJC-BUG-0088).
  logger.info("");
  // KJC-BUG-0187: never declare a setup that did not happen. Without the
  // harness there are no gates, and saying otherwise is the worst outcome.
  if (gate.on) logger.info("✓ Karajan is set up in this project."); // also with --no-harden, when HEAD and the hook already gate
  else if (!hardened && !skipHarden) logger.info("⚠ Karajan is set up EXCEPT the quality harness — without it there are no gates.");
  else logger.info("⚠ Karajan is set up, but the review gate is not on.");
  for (const line of reviewGateLines(gate)) logger.info(line);
  warnIfDefaultBranchNotMain({ projectDir: process.cwd(), logger });
  // KJC-TSK-1388 (ADR 0045): init asks nothing about rules; it says which ones govern and how to change them.
  const { config: loaded } = await loadConfig(process.cwd());
  // HU-6246: with the gate not on, the rule's "every diff reviewed" line would say what is not true.
  for (const line of rulesAtClose({ config: loaded, projectDir: process.cwd() })) {
    if (gate.on || !line.includes("cross-ai-review:")) logger.info(line);
  }
  logger.info("  Next:  ask your agent for the work; it follows the method kj installed");
  logger.info("  More:  kj --help   ·   kj doctor (check your setup)");
}

// Internal exports for unit testing (KJC-TSK-0367)
export const __test__ = {
  askAgents,
  askPerRoleProviders,
  askFallbackChain,
  askMethodology,
  askLanguages,
  askGitAutomation,
  askBoardSecurity,
  scaffoldCiGateway,
  PER_ROLE_QUESTIONS,
};
