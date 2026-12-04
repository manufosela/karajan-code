// KJC-TSK-1871 (the maintainer, 2026-12-04): kj stage lights each lane's Sonar while it analyses, so kj review
// says when the scan starts, not only how it ended: a `running` line in method.jsonl before the result.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { METHOD_FILE, traceMethod } from "../../src/review/method-trace.js";

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-method-running-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const lines = () => fs.readFileSync(path.join(dir, METHOD_FILE), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const gate = fs.readFileSync(new URL("../../src/commands/review-gate.js", import.meta.url), "utf8");

describe("a check that starts", () => {
  it("is a running line, then its result", () => {
    fs.mkdirSync(path.join(dir, ".karajan"));
    traceMethod(dir, { piece: "sonar", running: true });
    traceMethod(dir, { piece: "sonar", passed: true });
    expect(lines()).toEqual([
      { at: expect.any(String), piece: "sonar", outcome: "running" },
      { at: expect.any(String), piece: "sonar", outcome: "pass" },
    ]);
  });

  it("a check that did not run closes its running line as skipped", () => {
    fs.mkdirSync(path.join(dir, ".karajan"));
    traceMethod(dir, { piece: "sonar", running: true });
    traceMethod(dir, { piece: "sonar", skipped: true });
    expect(lines().map((l) => l.outcome)).toEqual(["running", "skipped"]);
  });

  it("kj review says nothing starts when the config turns Sonar off, and closes a scan that could not run", () => {
    const body = gate.slice(gate.indexOf("async function sonarPregate"));
    const off = body.indexOf("config?.review_gate?.sonar !== false");
    expect(off).toBeGreaterThan(-1);
    expect(off).toBeLessThan(body.indexOf('{ piece: "sonar", running: true }'));
    const unavailable = body.slice(body.indexOf("if (!pre.available)"), body.indexOf("return { record: { ran: false, reason: pre.reason } }"));
    expect(unavailable).toContain('{ piece: "sonar", skipped: true }');
  });

  it("kj review writes Sonar's running line before the scan runs", () => {
    const body = gate.slice(gate.indexOf("async function sonarPregate"));
    const running = body.indexOf('traceMethod(config?.projectDir || process.cwd(), { piece: "sonar", running: true })');
    expect(running).toBeGreaterThan(-1);
    expect(running).toBeLessThan(body.indexOf("await runSonarPregate("));
  });
});
