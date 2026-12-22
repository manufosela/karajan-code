// Structural test for .github/workflows/shrink-budget.yml.
//
// The workflow itself is shell + GitHub Actions, not testable as a unit.
// What we CAN test is that the YAML parses, has the two expected jobs,
// keeps the env-level LOC_LIMIT switch, drops large-pr-justified (HU-5933),
// and preserves the new-dep-approved advisory opt-out. These are the
// pieces that, if accidentally renamed or removed, would silently disable
// the budget guard.
//
// Source: KJC-TSK-0352 / GitHub issue #573 (audit 2026-05-03 finding #3).

import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import yaml from "js-yaml";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_PATH = resolve(__dirname, "../.github/workflows/shrink-budget.yml");

async function loadWorkflow() {
  const raw = await readFile(WORKFLOW_PATH, "utf8");
  return yaml.load(raw);
}

describe("shrink-budget workflow", () => {
  // KJC-BUG-0519: the delta is counted by kj pr-size with kj's own budget (loc-budget.js, where
  // KJC-BUG-0375's nested lockfiles are tested), by the BASE branch's kj, never a list copied here.
  it("counts with the base branch's kj pr-size and keeps no exclusion list of its own", async () => {
    const wf = await loadWorkflow();
    const run = wf.jobs["loc-budget"].steps.find((s) => s.id === "loc").run;
    expect(run).toContain('git worktree add --detach "$JUDGE" "origin/${BASE_REF}"');
    expect(run).toContain('node "$JUDGE/bin/kj.js" pr-size --base "$BASE_REF" --limit "$LOC_LIMIT" --json');
    expect(await readFile(WORKFLOW_PATH, "utf8")).not.toContain(":(exclude)");
  });

  // HU-5593: code against LOC_LIMIT and tests against kj's test limit, as kj pr-size judges them.
  it("enforces code and tests apart, with kj pr-size's own judgment, naming the limit crossed", async () => {
    const wf = await loadWorkflow();
    const run = wf.jobs["loc-budget"].steps.find((s) => s.id === "loc").run;
    for (const field of [".codeNet", ".testNet", ".testLimit"]) expect(run).toContain(`jq -er '${field}'`);
    // jq -e exits 1 on a false value: the verdict is read as a string, or a PR within budget fails.
    expect(run).toContain("jq -er '.over | tostring'");
    const enforce = wf.jobs["loc-budget"].steps.find((s) => s.name === "Enforce LOC limit");
    expect(enforce.env).toMatchObject({ OVER: "${{ steps.loc.outputs.over }}", TESTS: "${{ steps.loc.outputs.tests }}" });
    expect(enforce.run).toMatch(/\$OVER" = "true"/);
    expect(enforce.run).toContain("net lines of code");
    expect(enforce.run).toContain("net lines of tests");
  });

  it("parses as valid YAML", async () => {
    const wf = await loadWorkflow();
    expect(wf).toBeTypeOf("object");
    expect(wf.name).toBe("Shrink Budget");
  });

  it("triggers on pull_request to main", async () => {
    const wf = await loadWorkflow();
    // js-yaml parses YAML's `on:` as boolean true (1.1 quirk). Either key
    // is acceptable as long as exactly one of them maps to the trigger.
    const onKey = "on" in wf ? "on" : true;
    const trigger = wf[onKey] ?? wf.on;
    expect(trigger?.pull_request?.branches).toContain("main");
  });

  it("reads LOC_LIMIT from the policy file, fail-loud, and exports it across steps (PL-C)", async () => {
    const wf = await loadWorkflow();
    // Single source of thresholds: the limit lives in .karajan/policy.yml,
    // not in a workflow env — the gate extracts it and refuses to guess.
    expect(wf.env?.KJ_POLICY_FILE).toBe(".karajan/policy.yml");
    expect(wf.env?.LOC_LIMIT).toBeUndefined();
    const run = wf.jobs["loc-budget"].steps.find((s) => s.id === "loc").run;
    expect(run).toContain("loc-budget");
    expect(run).toMatch(/refuses to guess.*exit 1/s);
    expect(run).toContain('echo "LOC_LIMIT=$LOC_LIMIT" >> "$GITHUB_ENV"');
  });

  it("defines exactly the two expected jobs", async () => {
    const wf = await loadWorkflow();
    const jobNames = Object.keys(wf.jobs ?? {});
    expect(jobNames.sort()).toEqual(["loc-budget", "new-deps-warning"]);
  });

  // HU-5933 (ADR 0090): size is measured per commit in CI, so large-pr-justified is gone.
  it("loc-budget job no longer reads or mentions the large-pr-justified label", async () => {
    const raw = await readFile(WORKFLOW_PATH, "utf8");
    const wf = await loadWorkflow();
    expect(wf.jobs["loc-budget"].if ?? "").not.toContain("large-pr-justified");
    expect(raw).not.toContain("large-pr-justified");
  });

  it("new-deps-warning job has the new-dep-approved label opt-out", async () => {
    const wf = await loadWorkflow();
    const ifClause = wf.jobs["new-deps-warning"].if ?? "";
    expect(ifClause).toContain("new-dep-approved");
  });

  it("both jobs checkout with full history (fetch-depth: 0)", async () => {
    const wf = await loadWorkflow();
    for (const jobName of ["loc-budget", "new-deps-warning"]) {
      const steps = wf.jobs[jobName].steps ?? [];
      const checkout = steps.find((s) => typeof s.uses === "string" && s.uses.startsWith("actions/checkout"));
      expect(checkout, `${jobName} must have a checkout step`).toBeDefined();
      expect(checkout.with?.["fetch-depth"], `${jobName} checkout must use fetch-depth: 0`).toBe(0);
    }
  });

  it("loc-budget enforces the limits by failing (exit 1) when code or tests are over", async () => {
    const raw = await readFile(WORKFLOW_PATH, "utf8");
    // The enforcement step uses bash. We assert the exit-1 contract is
    // present so a future cleanup that turns the gate into a soft warning
    // would have to remove this token (and we'd catch it).
    expect(raw).toMatch(/exit\s+1/);
    expect(raw).toContain("::error::Net lines of code:");
    expect(raw).toContain("::error::Net lines of tests:");
  });
});
