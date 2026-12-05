// HU-5441: kj models shows, next to each reviewer proposal, the rejection rate of the current
// and the proposed model, or says there is no record.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendUsage } from "../../src/usage/record.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli.js");
const SLUGS = ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-terra", "gpt-6.2-sol"];
const NO_REC = /no\s+(?:(?:rejection|verdict|usage)\s+)?record/i;
let tmp, binDir, codexDir, kjHome, projectDir;

const log = (model, extra = {}, iso = "2026-12-02T10:00:00Z") =>
  appendUsage({ provider: "codex", role: "reviewer", model, tokensIn: 200, tokensOut: 50, durationMs: 2000, ...extra }, { home: kjHome, now: new Date(iso) });
const runKj = (args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: projectDir, encoding: "utf8",
    env: { ...process.env, HOME: tmp, KARAJAN_HOME: kjHome, CODEX_HOME: codexDir, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`, NO_COLOR: "1", KJ_NO_UPDATE_CHECK: "1" },
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout ?? "";
};
const reviewerJson = () => JSON.parse(runKj(["models", "--json"])).proposals.find((p) => p.agent === "codex" && p.role === "reviewer");
const lineFor = (stdout, role) => stdout.slice(stdout.search(/proposals/i), stdout.search(/retired/i)).split("\n").find((l) => l.includes(`codex ${role}:`)) ?? "";
const detailsOf = (line) => line.slice(Math.max(0, line.indexOf("("))).replace(/;\s*no record yet:.*$/i, "");

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-models-rej-"));
  [binDir, codexDir, kjHome, projectDir] = ["bin", "codex", ".karajan", "project"].map((d) => path.join(tmp, d));
  for (const d of [binDir, codexDir, kjHome, projectDir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(kjHome, "kj.config.yml"), "");
  fs.writeFileSync(path.join(codexDir, "models_cache.json"), JSON.stringify({ models: SLUGS.map((slug) => ({ slug, visibility: "list" })) }));
  fs.writeFileSync(path.join(binDir, "agy"), "#!/bin/sh\nprintf 'gemini-4-neon-high\\tGemini 4 Neon\\n'\n", { mode: 0o755 });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("kj models reviewer rejection rate (HU-5441)", () => {
  it("shows current and proposed rejection rates across months, ignoring verdict-less calls and other scopes", () => {
    for (const row of [
      ["gpt-6.1-terra", { verdict: "rejected" }, "2026-11-28T10:00:00Z"],
      ["gpt-6.1-terra", { verdict: "approved" }, "2026-11-29T10:00:00Z"],
      ["gpt-6.1-terra", { verdict: "approved" }], ["gpt-6.1-terra", { verdict: "approved" }],
      ["gpt-6.1-terra"], // legacy call without verdict must not dilute 1/4 = 25%
      ["gpt-6.2-terra", { verdict: "approved" }], ["gpt-6.2-terra", { verdict: "approved" }],
      ["gpt-6.1-terra", { provider: "claude", verdict: "rejected" }],
      ["gpt-6.1-terra", { role: "coder", verdict: "rejected" }], ["gpt-6.2-terra", { role: "coder" }],
      ["gpt-6.2-sol", { verdict: "rejected" }],
    ]) log(...row);

    const out = runKj(["models"]);
    const details = detailsOf(lineFor(out, "reviewer"));
    expect(details).toMatch(/reject/i);
    expect(details).toMatch(/gpt-6\.1-terra[\s\S]*\b25%[\s\S]*gpt-6\.2-terra[\s\S]*\b0%/);
    expect(details).not.toMatch(/20%/);
    expect(details).not.toMatch(NO_REC);
    expect(lineFor(out, "coder")).not.toMatch(/reject|%/i);
    expect(reviewerJson()).toMatchObject({ current: "gpt-6.1-terra", proposed: "gpt-6.2-terra", usage: { current: { calls: 5, rejectionRate: 0.25 }, proposed: { calls: 2, rejectionRate: 0 } } });
  });

  it("says there is no record when a reviewer model has no verdicts, with legacy calls or with no calls at all", () => {
    log("gpt-6.1-terra");
    log("gpt-6.2-terra");
    const legacyDetails = detailsOf(lineFor(runKj(["models"]), "reviewer"));
    expect(legacyDetails).toMatch(new RegExp(`gpt-6\\.1-terra[\\s\\S]*${NO_REC.source}[\\s\\S]*gpt-6\\.2-terra[\\s\\S]*${NO_REC.source}`, "i"));
    expect(legacyDetails).not.toMatch(/\d+%|NaN/i);
    expect(reviewerJson().usage).toMatchObject({ current: { calls: 1, rejectionRate: null }, proposed: { calls: 1, rejectionRate: null } });

    fs.rmSync(path.join(kjHome, "usage"), { recursive: true, force: true });
    log("gpt-6.1-terra", { verdict: "rejected" });
    log("gpt-6.1-terra", { verdict: "approved" });
    const partialDetails = detailsOf(lineFor(runKj(["models"]), "reviewer"));
    expect(partialDetails).toMatch(/reject/i);
    expect(partialDetails).toMatch(new RegExp(`gpt-6\\.1-terra[\\s\\S]*\\b50%[\\s\\S]*gpt-6\\.2-terra[\\s\\S]*${NO_REC.source}`, "i"));
    expect(reviewerJson().usage).toMatchObject({ current: { calls: 2, rejectionRate: 0.5 }, proposed: { calls: 0, rejectionRate: null } });
  });
});
