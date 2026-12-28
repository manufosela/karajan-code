/**
 * HU-5749 (ADR 0083): the line budget binds each COMMIT. kj review --staged judges the staged diff
 * against method_gates.commit_size_max and commit_test_size_max (200 and 400, weighed by language);
 * a policy net_lines_added max stays the code budget's single source. A project config still on the
 * old pr_size_max / pr_test_size_max has them read as its commit budget until it migrates, said once.
 */
import { DEFAULTS } from "../config/defaults.js";
import { loadPolicy } from "../policy/engine.js";
import { ciSizeLimit } from "./ci-size-limit.js";

export const COMMIT_SIZE_MAX = 200;
export const COMMIT_TEST_SIZE_MAX = 400;

const LEGACY = [
  { from: "pr_size_max", to: "commit_size_max" },
  { from: "pr_test_size_max", to: "commit_test_size_max" },
];

let migrationSaid = false;

/** The policy's net_lines_added invariant, when the policy is valid and declares one. */
function policyBudget(projectDir) {
  const pol = loadPolicy({ projectDir });
  if (pol.errors.length > 0) return null;
  return (pol.policy.invariants || []).find((i) => i.kind === "diff-threshold" && i.metric === "net_lines_added") ?? null;
}

/**
 * The old keys a config still relies on: set to a value of its own (not the shipped default)
 * while the new key is absent. Defaults are merged into every loaded config, so the default
 * value alone says nothing about what the project wrote.
 */
export function legacyBudgetKeys(gates = {}) {
  return LEGACY.filter(({ from, to }) => gates[to] == null && gates[from] != null && gates[from] !== DEFAULTS.method_gates[from]);
}

/** Once per process: which old keys are read as the commit budget and what to rename them to; else null. */
function migrationNotice(legacy) {
  if (migrationSaid || legacy.length === 0) return null;
  migrationSaid = true;
  const pairs = legacy.map(({ from, to }) => `method_gates.${from} → method_gates.${to}`).join(", ");
  return `ℹ commit-size: the old ${legacy.map((k) => k.from).join(" and ")} is read as the commit budget (ADR 0083); rename it in your config: ${pairs}`;
}

/**
 * HU-6256: the commit size gate the config writes, method_gates.commit_size, else the old pr_size, or null when
 * neither is written. The defaults carry neither key, so the merged config holds one only when somebody wrote it.
 */
function writtenGate(gates) {
  const key = ["commit_size", "pr_size"].find((k) => gates[k] != null);
  return key ? { key, value: gates[key] } : null;
}

/** HU-6256: whether an oversized commit blocks, and why: the gate the config writes, else a workflow that limits the size. */
function blockingOf(written, ciFile) {
  if (written) return { block: written.value === "block", blockedBy: `method_gates.${written.key}: block` };
  if (!ciFile) return { block: false, blockedBy: null };
  return { block: true, blockedBy: `${ciFile} limits the size of a commit (a project whose CI only measures sets method_gates.commit_size: warn)` };
}

/** HU-6256: a limit of the config and its source: the key it writes (the new one, else the old one it relies on), else the default. */
function configLimit(gates, legacy, [to, from], fallback) {
  if (gates[to] != null) return { value: gates[to], source: `method_gates.${to}` };
  if (legacy.some((k) => k.from === from)) return { value: gates[from], source: `method_gates.${from}` };
  return { value: fallback, source: "default" };
}

/** HU-6256: the code limit and its source: the workflow's LOC_LIMIT, the policy's net_lines_added max, else the config's. */
function codeLimit(workflow, inv, gates, legacy) {
  if (workflow?.limit != null) return { value: workflow.limit, source: workflow.file };
  if (inv?.max != null) return { value: inv.max, source: `policy [${inv.id}]` };
  return configLimit(gates, legacy, ["commit_size_max", "pr_size_max"], COMMIT_SIZE_MAX);
}

/**
 * The commit budget: code limit, test limit, the ideal, where each limit comes from, whether an oversized
 * commit blocks and why, and the notice to say (null when there is none to say).
 * Precedence for code: the workflow's LOC_LIMIT, policy net_lines_added max, commit_size_max, legacy pr_size_max,
 * 200; for tests, always the project's own: commit_test_size_max, legacy pr_test_size_max, 400. The source of each
 * is the workflow file, `policy [<id>]`, the method_gates key written or "default".
 * HU-6256: method_gates.commit_size (else pr_size) written decides whether it blocks; unwritten, the staged
 * commit's gate (`ci`) asks the project's known workflows (ci-size-limit.js), and one that names pr-size blocks.
 * fromWorkflow: the code limit is the workflow's LOC_LIMIT, so a zero there is a real ceiling, not a disabled gate.
 * @returns {{ideal: number, limit: number, testLimit: number, source: string, testSource: string, block: boolean, blockedBy: string|null, fromWorkflow: boolean, notice: string|null}}
 */
export function commitSizeLimit({ projectDir, config, ci = false }) {
  const gates = config?.method_gates ?? {};
  const inv = policyBudget(projectDir);
  const legacy = legacyBudgetKeys(gates).filter(({ from }) => !(inv && from === "pr_size_max"));
  const written = writtenGate(gates);
  const notes = [];
  const workflow = ci && !written ? ciSizeLimit(projectDir, (note) => notes.push(note)) : null;
  const code = codeLimit(workflow, inv, gates, legacy);
  const tests = configLimit(gates, legacy, ["commit_test_size_max", "pr_test_size_max"], COMMIT_TEST_SIZE_MAX);
  return {
    ideal: gates.pr_size_warn ?? 150,
    limit: code.value,
    testLimit: tests.value,
    source: code.source,
    testSource: tests.source,
    ...blockingOf(written, workflow?.file ?? null),
    fromWorkflow: workflow?.limit != null,
    notice: [migrationNotice(legacy), ...notes].filter(Boolean).join("\n") || null,
  };
}
