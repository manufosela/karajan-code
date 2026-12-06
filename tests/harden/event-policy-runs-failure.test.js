// HU-5024: when the policy is unreadable AND the runs lookup fails too, the answer stays unverified (a warning).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adviseEventPolicy } from "../../src/harden/event-policy.js";

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-evpol-runs-"));
  fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github", "workflows", "kj-policy.yml"), "on: [pull_request_target]\njobs: {}\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("adviseEventPolicy: policies and runs both unreadable", () => {
  it("is unverified and warns, naming the reason", async () => {
    const run = async (cmd, args) => {
      if (cmd === "git") return { exitCode: 0, stdout: "git@github.com:acme/app.git\n" };
      if (args[1].endsWith("/actions/policies") || args[1].includes("/actions/runs")) return { exitCode: 1, stdout: "", stderr: "HTTP 403" };
      return { exitCode: 0, stdout: JSON.stringify({ visibility: "public" }) };
    };
    const warns = [];
    const res = await adviseEventPolicy({ projectDir: dir, logger: { info: () => {}, warn: (m) => warns.push(m) }, run, identity: () => {} });
    expect(res.status).toBe("unverified");
    expect(warns.join("\n")).toContain("HTTP 403");
  });
});
