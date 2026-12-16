/**
 * HU-5749 (ADR 0083): the line budget binds each COMMIT. kj review --staged judges the staged diff
 * against method_gates.commit_size_max and commit_test_size_max (200 and 400, weighed by language);
 * a policy net_lines_added max stays the code budget's single source. A project config still on the
 * old pr_size_max / pr_test_size_max has them read as its commit budget until it migrates, said once.
 */
import { DEFAULTS } from "../config/defaults.js";
import { loadPolicy } from "../policy/engine.js";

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
 * The commit budget: code limit, test limit, the ideal, where the code limit comes from, whether
 * an oversized commit blocks and the migration notice to say (null when there is none to say).
 * Precedence for code: policy net_lines_added max, commit_size_max, legacy pr_size_max, 200;
 * for tests: commit_test_size_max, legacy pr_test_size_max, 400.
 * @returns {{ideal: number, limit: number, testLimit: number, source: string, block: boolean, notice: string|null}}
 */
export function commitSizeLimit({ projectDir, config }) {
  const gates = config?.method_gates ?? {};
  const inv = policyBudget(projectDir);
  const legacy = legacyBudgetKeys(gates).filter(({ from }) => !(inv && from === "pr_size_max"));
  const pick = (to, from, fallback) => gates[to] ?? (legacy.some((k) => k.from === from) ? gates[from] : fallback);
  return {
    ideal: gates.pr_size_warn ?? 150,
    limit: inv?.max ?? pick("commit_size_max", "pr_size_max", COMMIT_SIZE_MAX),
    testLimit: pick("commit_test_size_max", "pr_test_size_max", COMMIT_TEST_SIZE_MAX),
    source: inv ? `policy [${inv.id}]` : "method_gates",
    block: (gates.commit_size ?? gates.pr_size ?? "warn") === "block",
    notice: migrationNotice(legacy),
  };
}
