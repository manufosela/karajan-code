// HU-5993: kj-verdicts.yml runs on pull requests from forks and bots too,
// with read-only permissions and no secret, instead of skipping them.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installWorkflows } from "../../src/harden/workflow-engine.js";
import { verdictsWorkflowFor } from "../../src/harden/workflow-templates.js";

describe("HU-5993: kj-verdicts.yml runs on forks and bots with read-only permissions and no secret", () => {
  let dir;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-verdicts-forks-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it.each([
    ["default", { automaticReview: null }],
    ["automatic review", { automaticReview: "codex-state" }],
  ])("verdictsWorkflowFor (%s) does not skip forks or bots and uses read-only permissions without secrets", (_label, opts) => {
    const text = verdictsWorkflowFor("9.9.9", "karajan-code", opts);
    const parsed = yaml.load(text);
    const job = parsed.jobs.verdicts;
    const allPermissions = { ...parsed.permissions, ...job.permissions };

    expect(parsed.on).toHaveProperty("pull_request");
    expect(parsed.on).toHaveProperty("pull_request_review");
    expect(parsed.on).not.toHaveProperty("pull_request_target");
    expect(job.if).toBeUndefined();
    expect(parsed.permissions).toEqual({ contents: "read", "pull-requests": "read" });
    expect(Object.values(allPermissions).every((level) => level === "read")).toBe(true);
    expect(text).not.toMatch(/\bsecrets\./);
    expect(job.steps.at(-1).run).toContain('$KJ review --verify-pr "$PR"');
    expect(job.steps.at(-1).run).not.toMatch(/node bin\/kj\.js|@latest/);
  });

  it("installWorkflows writes kj-verdicts.yml without skipping forks or bots, read-only and with no secret", () => {
    installWorkflows({ projectDir: dir, kjVersion: "9.9.9" });
    const text = readFileSync(join(dir, ".github", "workflows", "kj-verdicts.yml"), "utf8");
    const parsed = yaml.load(text);

    expect(parsed.on).toHaveProperty("pull_request");
    expect(parsed.on).not.toHaveProperty("pull_request_target");
    expect(parsed.jobs.verdicts.if).toBeUndefined();
    expect(parsed.permissions).toEqual({ contents: "read", "pull-requests": "read" });
    expect(text).not.toMatch(/\bsecrets\./);
  });
});
