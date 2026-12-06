// KJC-BUG-0532: GitHub blocks pull_request_target in public repos without an Actions event policy.
// kj never changes the setting: it reads it and tells the admin what to do.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adviseEventPolicy } from "../../src/harden/event-policy.js";

let dir;
let wf;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-event-policy-"));
  wf = path.join(dir, ".github", "workflows");
  fs.mkdirSync(wf, { recursive: true });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const withWorkflows = () => {
  fs.writeFileSync(path.join(wf, "kj-policy.yml"), "name: Policy\non:\n  pull_request_target:\njobs:\n  p:\n    runs-on: ubuntu-latest\n");
  fs.writeFileSync(path.join(wf, "ci.yml"), "name: CI\non: [push, pull_request]\njobs:\n  t:\n    runs-on: ubuntu-latest\n");
  fs.writeFileSync(path.join(wf, "nightly.yaml"), "name: Nightly\non:\n  schedule:\n    - cron: '0 0 * * *'\n  push:\njobs:\n  n:\n    runs-on: ubuntu-latest\n");
};

const logger = () => {
  const lines = { info: [], warn: [] };
  return { lines, info: (m) => lines.info.push(m), warn: (m) => lines.warn.push(m) };
};

/** gh answers: visibility, policies and actions/runs calls (each a result function). */
const fakeRun = ({ visibility = "public", policies, runs = runsOf([]) }) => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "git") return { exitCode: 0, stdout: "git@github.com:acme/app.git\n" };
    if (args[1].endsWith("/actions/policies")) return policies();
    if (args[1].includes("/actions/runs")) return runs(args[1]);
    return { exitCode: 0, stdout: JSON.stringify({ visibility }) };
  };
  return { run, calls };
};
const policiesOf = (policies) => () => ({ exitCode: 0, stdout: JSON.stringify({ policies }) });
const runsOf = (workflow_runs) => () => ({ exitCode: 0, stdout: JSON.stringify({ workflow_runs }) });
const wfRun = (file, { event = "pull_request_target", created_at = "2026-12-03T10:00:00Z", id = 42 } = {}) => ({
  id, name: "Workflow", path: `.github/workflows/${file}`, event, status: "completed", conclusion: "success", created_at,
  html_url: `https://github.com/acme/app/actions/runs/${id}`,
});
const allowing = (enforcement, events) => ({ enforcement, rules: [{ type: "restrict_action_events", parameters: { allowed_events: events } }] });
const denied = (msg = "HTTP 403") => () => ({ exitCode: 1, stdout: "", stderr: msg });
const identity = () => {};

describe("adviseEventPolicy", () => {
  it("says nothing and calls no gh when no workflow runs on pull_request_target", async () => {
    const { run, calls } = fakeRun({ policies: policiesOf([]) });
    expect(await adviseEventPolicy({ projectDir: dir, logger: logger(), run, identity })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("warns for kj-secrets.yml alone, naming it (KJC-BUG-0574)", async () => {
    fs.writeFileSync(path.join(wf, "kj-secrets.yml"), "on:\n  pull_request_target:\njobs: {}\n");
    const log = logger();
    const { run } = fakeRun({ policies: policiesOf([]) });
    const res = await adviseEventPolicy({ projectDir: dir, logger: log, run, identity });
    expect(res.status).toBe("missing");
    expect(res.workflows).toEqual(["kj-secrets.yml"]);
    expect(log.lines.warn[0]).toContain("kj-secrets.yml needs it");
  });

  it("warns once naming both workflows that need the policy", async () => {
    withWorkflows();
    fs.writeFileSync(path.join(wf, "kj-secrets.yml"), "on: [pull_request_target]\njobs: {}\n");
    const log = logger();
    const { run } = fakeRun({ policies: policiesOf([]) });
    await adviseEventPolicy({ projectDir: dir, logger: log, run, identity });
    expect(log.lines.warn.filter((l) => l.includes("event policy"))).toHaveLength(1);
    expect(log.lines.warn[0]).toContain("kj-policy.yml and kj-secrets.yml need it");
  });

  it("ignores pull_request_target mentioned only in a comment", async () => {
    fs.writeFileSync(path.join(wf, "ci.yml"), "# moved off pull_request_target\non:\n  pull_request: # not pull_request_target\njobs: {}\n");
    const log = logger();
    const { run, calls } = fakeRun({ policies: policiesOf([]) });
    expect(await adviseEventPolicy({ projectDir: dir, logger: log, run, identity })).toBeNull();
    expect(calls).toEqual([]);
    expect(log.lines.warn).toEqual([]);
  });

  it("returns null for a private repo", async () => {
    withWorkflows();
    const { run, calls } = fakeRun({ visibility: "private", policies: policiesOf([]) });
    expect(await adviseEventPolicy({ projectDir: dir, logger: logger(), run, identity })).toBeNull();
    expect(calls.some((c) => c[2]?.endsWith("/actions/policies"))).toBe(false);
  });

  it("is ok when an active policy allows pull_request_target", async () => {
    withWorkflows();
    const log = logger();
    const { run, calls } = fakeRun({ policies: policiesOf([allowing("active", ["push", "pull_request_target"])]) });
    const res = await adviseEventPolicy({ projectDir: dir, logger: log, run, identity });
    expect(res.status).toBe("ok");
    expect(log.lines.info[0]).toContain("pull_request_target is allowed");
    expect(calls.some((c) => c[2]?.includes("/actions/runs"))).toBe(false);
  });

  it("is missing with no policies, naming every event the workflows use, sorted and unique", async () => {
    withWorkflows();
    const log = logger();
    const { run } = fakeRun({ policies: policiesOf([]) });
    const res = await adviseEventPolicy({ projectDir: dir, logger: log, run, identity });
    expect(res.status).toBe("missing");
    expect(res.events).toEqual(["pull_request", "pull_request_target", "push", "schedule"]);
    const text = log.lines.warn.join("\n");
    expect(text).toContain("2026-12-02");
    expect(text).toContain("pull_request, pull_request_target, push, schedule");
    expect(text).toContain("https://github.com/acme/app/settings/actions");
  });

  it("keeps missing authoritative when policies have no allowing rule, even if a past run exists", async () => {
    withWorkflows();
    const log = logger();
    const { run, calls } = fakeRun({ policies: policiesOf([]), runs: runsOf([wfRun("kj-policy.yml")]) });
    const res = await adviseEventPolicy({ projectDir: dir, logger: log, run, identity });
    expect(res.status).toBe("missing");
    expect(log.lines.warn.join("\n")).toContain("https://github.com/acme/app/settings/actions");
    expect(calls.some((c) => c[2]?.includes("/actions/runs"))).toBe(false);
  });

  it("confirms ok from a listed workflow run on or after 2026-12-02 when policies cannot be read (403 or other error)", async () => {
    withWorkflows();
    const log = logger();
    const { run, calls } = fakeRun({ policies: denied("HTTP 403"), runs: runsOf([wfRun("kj-policy.yml")]) });
    const res = await adviseEventPolicy({ projectDir: dir, logger: log, run, identity });
    const runsEndpoint = calls.find((c) => c[0] === "gh" && c[2]?.includes("/actions/runs"))?.[2] ?? "";
    expect(runsEndpoint).toContain("repos/acme/app/actions/runs");
    expect(runsEndpoint).toContain("event=pull_request_target");
    expect(res.status).toBe("ok");
    expect(log.lines.warn).toEqual([]);
    expect(log.lines.info.join("\n")).toMatch(/confirm/i);
    expect(log.lines.info.join("\n")).toMatch(/run/i);
    expect(log.lines.info.join("\n")).toMatch(/kj-policy\.yml|42|2026-12-03/);

    fs.writeFileSync(path.join(wf, "kj-secrets.yml"), "on: [pull_request_target]\njobs: {}\n");
    const log2 = logger();
    const { run: run2 } = fakeRun({
      policies: denied("HTTP 500"),
      runs: runsOf([wfRun("kj-secrets.yml", { created_at: "2026-12-02T00:00:00Z", id: 99 })]),
    });
    const res2 = await adviseEventPolicy({ projectDir: dir, logger: log2, run: run2, identity });
    expect(res2.status).toBe("ok");
    expect(log2.lines.warn).toEqual([]);
    expect(log2.lines.info.join("\n")).toMatch(/confirm/i);
  });

  it("is pending (informative, never a warning) when policies fail and no qualifying run exists", async () => {
    withWorkflows();
    const log = logger();
    const { run } = fakeRun({ policies: denied("HTTP 403"), runs: runsOf([]) });
    const res = await adviseEventPolicy({ projectDir: dir, logger: log, run, identity });
    expect(res.status).toBe("pending");
    expect(log.lines.warn).toEqual([]);
    expect(log.lines.info.join("\n")).toMatch(/PR/i);
    expect(log.lines.info.join("\n")).toMatch(/confirm/i);
    expect(log.lines.info.join("\n")).not.toContain("⚠");

    const log2 = logger();
    const { run: run2 } = fakeRun({
      policies: denied("HTTP 403"),
      runs: runsOf([
        wfRun("kj-policy.yml", { created_at: "2026-12-01T23:59:59Z", id: 10 }),
        wfRun("ci.yml", { created_at: "2026-12-03T10:00:00Z", id: 11 }),
        wfRun("kj-policy.yml", { event: "pull_request", created_at: "2026-12-03T10:00:00Z", id: 12 }),
      ]),
    });
    const res2 = await adviseEventPolicy({ projectDir: dir, logger: log2, run: run2, identity });
    expect(res2.status).toBe("pending");
    expect(log2.lines.warn).toEqual([]);
  });

  it("does not count a policy that is not active", async () => {
    withWorkflows();
    const { run } = fakeRun({ policies: policiesOf([allowing("disabled", ["pull_request_target"])]) });
    const res = await adviseEventPolicy({ projectDir: dir, logger: logger(), run, identity });
    expect(res.status).toBe("missing");
  });
});
