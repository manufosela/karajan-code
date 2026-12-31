/**
 * Base class for provider-specific agent adapters (claude, codex, agy, ...).
 * Every concrete agent must implement runTask() and may override reviewTask().
 *
 * @typedef {import("../types/config.js").KarajanConfig} KarajanConfig
 * @typedef {import("../types/stage.js").Logger} Logger
 * @typedef {import("../types/agent.js").AgentResult} AgentResult
 * @typedef {import("../infrastructure/environment.js").Environment} Environment
 * @typedef {import("../infrastructure/command-runner.js").CommandRunResult} CommandRunResult
 * @typedef {import("../infrastructure/command-runner.js").CommandRunOptions} CommandRunOptions
 */

import { defaultEnvironment } from "../infrastructure/environment.js";
import { buildAgentEnv } from "../utils/role-env.js";
import { accountFor } from "../accounts/store.js";
import { pacer } from "../accounts/pacer.js";
import { AccountsExhaustedError, markExhausted, limitHold } from "../accounts/exhausted.js";
import { agentOwnError, detectRateLimit } from "../utils/rate-limit-detector.js";
import { isModelUnavailableText, pickModelUnavailableMessage } from "./model-errors.js";
import { projectKey } from "../accounts/project-key.js";
import { callContext } from "../accounts/call-context.js";
import { rescuePlan } from "../accounts/rescue-plan.js";
import { isModelCompatible } from "../config/role-resolver.js";
import { deadModelRecord, recordDeadModel } from "./dead-models.js";

/** Where the args carry the model's id (after --model or -m); -1 when they name none. */
const modelIndex = (args) => {
  const flag = args.findLastIndex((arg) => arg === "--model" || arg === "-m");
  return flag >= 0 ? flag + 1 : -1;
};

export class BaseAgent {
  /**
   * @param {string} name                    - agent slug (claude|codex|agy|aider|opencode)
   * @param {KarajanConfig} config
   * @param {Logger} logger
   * @param {Environment} [environment]      - DI-friendly fs + runner bundle. Defaults
   *                                           to the native filesystem and execa-based
   *                                           command runner. Tests pass a mock env to
   *                                           unit-test agent paths without spawning
   *                                           real processes.
   */
  constructor(name, config, logger, environment = defaultEnvironment) {
    this.name = name;
    this.config = config;
    this.logger = logger;
    this.environment = environment;
  }

  /**
   * KJC-BUG-0217 (issue #1409) — los flags con los que kj invoca el CLI de un
   * provider eran una constante del codigo, y hay versiones que rechazan la
   * combinacion: kimi-code 0.27.0 responde "Cannot combine --prompt with
   * --yolo" y dejaba `kj agent run` inutilizable, sin mas salida que parchear
   * kj. Ahora el proyecto puede declararlos:
   *
   *   agents: { kimi: { task_args: [], review_args: [] } }
   *
   * Sin declaracion valen los de siempre. Una declaracion que no sea una lista
   * de cadenas se ignora: la config no puede romper la invocacion.
   *
   * @param {"task"|"review"} kind
   * @param {string[]} fallback
   * @returns {string[]}
   */
  declaredArgs(kind, fallback) {
    const declared = this.config?.agents?.[this.name]?.[`${kind}_args`];
    if (!Array.isArray(declared) || declared.some((a) => typeof a !== "string")) return fallback;
    return declared;
  }

  /**
   * Run a shell command through the injected CommandRunner. Subclasses should
   * call this instead of importing runCommand directly so tests can swap in
   * MockCommandRunner.
   * @param {string} command
   * @param {string[]} [args]
   * @param {CommandRunOptions} [options]
   * @returns {Promise<CommandRunResult>}
   */
  async runCommand(command, args = [], options = {}) {
    // HU-4752: a limit message from an account holds it until its reset and the same command goes to the
    // next account of the project. Each pass holds one more account, so the loop ends.
    for (;;) {
      const account = accountFor(this.name, { projectKey: projectKey(options.cwd) });
      if (account.allExhausted) return this.#allExhausted(account.allExhausted, command, args, options);
      const result = await this.#runOrAlias(account, command, args, options);
      // HU-6350: a call kj cut at its limit says nothing of the account or the model.
      if (result?.exitCode === 0 || result?.timedOut) return result;
      // HU-6290: what the agent said itself, without the prompt it echoed; a model it says is gone is remembered.
      const failure = { ...result, input: options.input };
      this.#rememberRetiredModel(agentOwnError(failure), args, account.env);
      if (!account.id) return result;
      const limit = detectRateLimit(failure);
      if (!limit.isRateLimit || limit.isProviderOutage) return result;
      const until = limitHold(limit.message, account.pace);
      if (until <= new Date()) return result;
      markExhausted(account.id, until);
      this.logger?.warn?.(`account "${account.id}" hit its limit; held until ${until.toISOString()}, trying the next`);
    }
  }

  /**
   * HU-6290: when the call's own error says its model is gone, the model the call passed (after --model or -m)
   * is remembered as retired, so getRoleModel drops it from the next call, and one warning names it.
   * @param {string} ownError
   * @param {string[]} args
   * @param {object} env the one of the account that ran
   */
  #rememberRetiredModel(ownError, args, env) {
    if (!isModelUnavailableText(ownError)) return;
    const model = args[modelIndex(args)];
    if (!model || this.modelAlias(model)) return; // one with an alias is #runOrAlias's to remember
    recordDeadModel({ provider: this.name, model, reason: pickModelUnavailableMessage(ownError), env });
    this.logger?.warn?.(`model "${model}" is not available on ${this.name}: kj remembers it as retired and its next calls use the provider default. Change it with ${this.#modelKey(model)} in kj.config.yml`);
  }

  /** HU-6329: what a call goes on with when its account lacks `model`; null, as here, when the agent has no alias for it. */
  modelAlias(_model) {
    return null;
  }

  /** HU-6329: the call; when its model has an alias and the account lacks it (remembered, or said now), the same call once on the alias. */
  async #runOrAlias(account, command, args, options) {
    const at = modelIndex(args);
    const model = args[at];
    const alias = this.modelAlias(model);
    if (!alias) return this.#runOn(account, command, args, options);
    const { env } = account;
    // The result says it ran on the alias, so the work is recorded under the model that did it.
    const onAlias = async () => ({ ...(await this.#runOn(account, command, args.with(at, alias), options)), modelAlias: alias });
    if (deadModelRecord(this.name, model, Date.now(), env)) return onAlias();
    const result = await this.#runOn(account, command, args, options);
    const ownError = result?.exitCode === 0 || result?.timedOut ? "" : agentOwnError({ ...result, input: options.input });
    if (!isModelUnavailableText(ownError)) return result;
    recordDeadModel({ provider: this.name, model, reason: pickModelUnavailableMessage(ownError), env });
    this.logger?.warn?.(`model "${model}" is not available on this ${this.name} account: kj remembers it and goes on with "${alias}"`);
    return onAlias();
  }

  /** HU-6290: the config key that pins `model`: the call's role, else the first role of the config that pins it. */
  #modelKey(model) {
    const roles = this.config?.roles ?? {};
    const role = callContext.getStore()?.role ?? Object.keys(roles).find((name) => roles[name]?.model === model);
    return `roles.${role ?? "<role>"}.model`;
  }

  /** HU-4752: every account is out. The hook may hand back a rescue env to take over; otherwise stop, naming each. */
  async #allExhausted(all, command, args, options) {
    const rescue = await this.onAllExhausted({ agent: this.name, accounts: all });
    if (rescue?.env) return this.#runOrAlias({ id: null, env: rescue.env }, command, args, options);
    const list = all.map(({ id, until }) => `${id} until ${until.toISOString()}`).join(", ");
    const why = rescue?.denied ? `; rescue key not used: ${rescue.denied}` : "";
    throw new AccountsExhaustedError(`accounts: every ${this.name} account is out of its limit: ${list}${why}`);
  }

  /**
   * HU-4623: every account is out; the rescue key serves the call only if its rules allow it (rescuePlan).
   * The call's role and model come from the usage record's context; a rescued call is marked there.
   * @returns {Promise<{env: object}|{denied: string}|null>}
   */
  async onAllExhausted({ agent }) {
    const context = callContext.getStore();
    const plan = rescuePlan(agent, { role: context?.role, model: context?.model });
    if (plan.env && context) context.rescue = true;
    return plan;
  }

  async #runOn(account, command, args, options) {
    // HU-4587 (ADR 0064): the provider's default account, when one is added, wins over the inherited login.
    if (Object.keys(account.env).length > 0) options = { ...options, env: { ...options.env, ...account.env } };
    // KJC-TSK-0693: the subprocess gets an env allowlist, never the user's
    // whole environment. security.env_allowlist:false opts out.
    if (this.config?.security?.env_allowlist !== false) {
      // Solomon-arbitrated contract (KJC-TSK-0693): an explicit env WITH a
      // PATH is a COMPLETE child env (agents build those from process.env and
      // deliberately strip vars — cleanExecaOpts drops CLAUDECODE, qwen
      // unsets gemini's trust var) and is filtered AS GIVEN. An env WITHOUT
      // a PATH is a partial overlay and merges over the inherited env first,
      // so an overlay caller can never cost the child PATH/HOME.
      const complete = options.env && ("PATH" in options.env || "Path" in options.env);
      const base = complete ? options.env : { ...process.env, ...options.env };
      // HU-5194: execa 9 merges process.env back in unless extendEnv is false,
      // which would make the allowlist a no-op: the filtered env is the whole env.
      options = {
        ...options,
        extendEnv: false,
        env: buildAgentEnv(base, {
          agent: this.name,
          passthrough: this.config?.security?.env_passthrough || [],
        }),
      };
    }
    const run = () => this.environment.runner.run(command, args, options);
    // HU-4591: paced only when the account declares a pace; otherwise exactly the plain call.
    return account.pace ? pacer.run(account.id, account.pace, run, options.input) : run();
  }

  /**
   * Execute a coding/agentic task. Subclasses MUST override.
   * @param {string|Object} _task
   * @returns {Promise<AgentResult>}
   */
  async runTask(_task) {
    throw new Error("runTask not implemented");
  }

  /**
   * Execute a review task. Subclasses MAY override for different behaviour.
   * @param {string|Object} _task
   * @returns {Promise<AgentResult>}
   */
  async reviewTask(_task) {
    throw new Error("reviewTask not implemented");
  }

  /**
   * @param {string} role
   * @returns {string|null}
   */
  getRoleModel(role) {
    const roleModel =
      this.config?.roles?.[role]?.model ||
      (role === "reviewer" ? this.config?.reviewer_options?.model : this.config?.coder_options?.model) ||
    null;
    // KJC-BUG-0144 (campo, issue #1465): un default por-rol (start: haiku)
    // puede caer sobre un provider de OTRA familia (agy, codex...) — el
    // modelo se descarta con aviso y el agente usa su propio default,
    // nunca se le pasa un --model ajeno.
    if (roleModel && !isModelCompatible(this.name, roleModel)) {
      this.logger?.warn?.(`model "${roleModel}" belongs to another family — dropping it for ${this.name} (role ${role})`);
      return null;
    }
    // KJC-TSK-0827: a model kj has watched this provider retire is not worth
    // a call. The pin stays the user's to change, so the warning names the
    // exact line instead of kj editing their config behind their back.
    // HU-6329: one with an alias stays: runCommand puts the alias on the account that lacks it.
    const dead = roleModel && !this.modelAlias(roleModel) ? deadModelRecord(this.name, roleModel) : null;
    if (dead) {
      this.logger?.warn?.(`model "${roleModel}" was retired by ${this.name} (seen ${dead.at}) — using the provider default. Change it with roles.${role}.model in kj.config.yml`);
      return null;
    }
    return roleModel;
  }

  /**
   * @param {string} role
   * @returns {boolean}
   */
  isAutoApproveEnabled(role) {
    if (role === "reviewer") return false;
    return Boolean(this.config?.coder_options?.auto_approve);
  }
}
