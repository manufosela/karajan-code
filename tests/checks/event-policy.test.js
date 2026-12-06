// HU-5005: kj doctor and kj check warn, like kj harden, when a public repo has no Actions event policy.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEventPolicyCheck } from "../../src/checks/event-policy.js";
import { runChecks } from "../../src/checks/runner.js";
import { checkCommand } from "../../src/commands/check.js";

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-event-policy-check-"));
  fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github", "workflows", "kj-policy.yml"), "on:\n  pull_request_target:\njobs: {}\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const wfRun = (file, { event = "pull_request_target", created_at = "2026-12-03T10:00:00Z", id = 42 } = {}) => ({
  id, name: "Policy", path: `.github/workflows/${file}`, event, status: "completed", conclusion: "success", created_at,
  html_url: `https://github.com/acme/app/actions/runs/${id}`,
});
const fakeRun = ({ visibility = "public", policies = [], runs = [] } = {}) => async (cmd, args) => {
  if (cmd === "git") return { exitCode: 0, stdout: "git@github.com:acme/app.git\n" };
  if (args[1].endsWith("/actions/policies")) return typeof policies === "function" ? policies() : { exitCode: 0, stdout: JSON.stringify({ policies }) };
  if (args[1].includes("/actions/runs")) return { exitCode: 0, stdout: JSON.stringify({ workflow_runs: runs }) };
  return { exitCode: 0, stdout: JSON.stringify({ visibility }) };
};
const allowed = [{ enforcement: "active", rules: [{ type: "restrict_action_events", parameters: { allowed_events: ["pull_request_target"] } }] }];
const denied = () => ({ exitCode: 1, stdout: "", stderr: "HTTP 403" });
const identity = () => {};
const doctorReport = async (run) => (await runChecks([createEventPolicyCheck({ projectDir: dir, run, identity })], { config: {} }, { mode: "check-only" })).checks;

describe("kj doctor: Actions event policy check", () => {
  it("warns (not fails) without the policy, with the instructions as the fix, even if a past run exists", async () => {
    const [missing] = await doctorReport(fakeRun({ policies: [], runs: [wfRun("kj-policy.yml")] }));
    expect([missing.label, missing.status]).toEqual(["Actions event policy", "WARN"]);
    expect(missing.fix).toContain("https://github.com/acme/app/settings/actions");
  });
  it("reports ok confirmed by run on 403 with a qualifying run, and informative non-warning pending without one", async () => {
    const [confirmed] = await doctorReport(fakeRun({ policies: denied, runs: [wfRun("kj-policy.yml")] }));
    expect(confirmed.status).toBe("OK");
    expect(confirmed.detail).toMatch(/confirm/i);
    expect(confirmed.detail).toMatch(/run/i);
    const [pending] = await doctorReport(fakeRun({ policies: denied, runs: [] }));
    expect(pending.status).toBe("OK");
    expect(pending.detail).toMatch(/PR/i);
    expect(pending.detail).toMatch(/confirm/i);
    expect(pending.detail).not.toContain("403");
  });
  it("passes with the policy and is not listed for a private repo", async () => {
    expect((await doctorReport(fakeRun({ policies: allowed })))[0].status).toBe("OK");
    expect(await doctorReport(fakeRun({ visibility: "private" }))).toEqual([]);
  });
});

describe("kj check: Actions event policy line", () => {
  const output = async (run, json = false) => {
    const lines = [];
    await checkCommand({ projectDir: dir, json, logger: { info: (m) => lines.push(m), error: () => {} }, eventPolicyDeps: { run, identity } });
    return lines.join("\n");
  };
  it("shows the warning without the policy, nothing for a private repo, no warning with the policy", async () => {
    expect(await output(fakeRun())).toContain("⚠ event policy:");
    expect(await output(fakeRun({ visibility: "private" }))).not.toContain("event policy");
    const allowedText = await output(fakeRun({ policies: allowed }));
    expect(allowedText).not.toContain("⚠ event policy");
    expect(allowedText).toContain("pull_request_target is allowed");
  });
  it("never warns on a 403 from the policy endpoint: reports confirmation by run or pending PR hint", async () => {
    const confirmedRun = fakeRun({ policies: denied, runs: [wfRun("kj-policy.yml")] });
    const confirmedJson = JSON.parse(await output(confirmedRun, true));
    expect(confirmedJson.eventPolicy.status).toBe("ok");
    expect(confirmedJson.eventPolicy.lines.join("\n")).toMatch(/confirm/i);
    expect(confirmedJson.eventPolicy.lines.join("\n")).toMatch(/run/i);
    expect(await output(confirmedRun)).not.toContain("⚠ event policy");

    const pendingRun = fakeRun({ policies: denied, runs: [] });
    const pendingJson = JSON.parse(await output(pendingRun, true));
    expect(pendingJson.eventPolicy.status).toBe("pending");
    expect(pendingJson.eventPolicy.lines.join("\n")).toMatch(/PR/i);
    expect(pendingJson.eventPolicy.lines.join("\n")).toMatch(/confirm/i);
    const pendingText = await output(pendingRun);
    expect(pendingText).not.toContain("⚠ event policy");
    expect(pendingText).not.toContain("HTTP 403");
  });
});
