// HU-5398 — the Steward flags design and architecture decay between comparable audits.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VERDICTS, evaluateDesignDecay } from "../../src/steward/invariants.js";

const DAY = 86_400_000;
const now = Date.parse("2026-12-05T12:00:00Z");
const f = (dimension, severity = "high") => ({ dimension, severity });
const project = (reports) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-decay-"));
  const reportsDir = path.join(dir, ".karajan", "audit-reports");
  fs.mkdirSync(reportsDir, { recursive: true });
  for (const { daysAgo, mode = "full", reviewed = ["design", "architecture"], findings = [], raw } of reports) {
    const at = new Date(now - daysAgo * DAY).toISOString();
    fs.writeFileSync(path.join(reportsDir, `audit-${at.replaceAll(/[:.]/g, "-")}.json`), raw ?? JSON.stringify({ at, mode, reviewed, findings }));
  }
  return dir;
};
const decay = (reports) => evaluateDesignDecay({ projectDir: project(reports) });

describe("design-decay", () => {
  it("design grew: BROKEN with the counts and the Audit page remedy", () => {
    const r = decay([{ daysAgo: 30, findings: [f("design"), f("design")] }, { daysAgo: 1, findings: [f("design", "critical"), f("design"), f("design"), f("design"), f("design")] }]);
    expect(r).toEqual({ verdict: VERDICTS.BROKEN, evidence: "design: 2 -> 5", remedy: "review the new design and architecture findings in the HU Board's Audit page" });
  });
  it("both grew: BROKEN naming each", () => {
    const r = decay([{ daysAgo: 30 }, { daysAgo: 1, findings: [f("design"), f("architecture", "critical")] }]);
    expect(r.evidence).toBe("design: 0 -> 1; architecture: 0 -> 1");
  });
  it("only critical and high count, and only of the dimension", () => {
    const r = decay([{ daysAgo: 30, findings: [f("design")] }, { daysAgo: 1, findings: [f("design"), f("design", "medium"), f("design", "low"), f("security", "critical")] }]);
    expect(r).toEqual({ verdict: VERDICTS.OK, evidence: "design: 1 -> 1; architecture: 0 -> 0", remedy: null });
  });
  it("newest audit reviewed only design: architecture compares the two newest that reviewed it, never zero", () => {
    const arch = [f("architecture"), f("architecture"), f("architecture")];
    const r = decay([{ daysAgo: 60, findings: arch }, { daysAgo: 30, findings: [...arch, f("design")] }, { daysAgo: 1, reviewed: ["design"], findings: [f("design")] }]);
    expect(r).toEqual({ verdict: VERDICTS.OK, evidence: "design: 1 -> 1; architecture: 3 -> 3", remedy: null });
  });
  it("non-full or unreviewed reports are not comparable", () => {
    const r = decay([{ daysAgo: 30 }, { daysAgo: 10, mode: "security", findings: [f("design")] }, { daysAgo: 5, reviewed: ["security"], findings: [f("design")] }, { daysAgo: 1 }]);
    expect(r.verdict).toBe(VERDICTS.OK);
  });
  it("a dimension without a comparable pair is named in the OK", () => {
    const r = decay([{ daysAgo: 30, reviewed: ["design"] }, { daysAgo: 1 }]);
    expect(r).toEqual({ verdict: VERDICTS.OK, evidence: "design: 0 -> 0; architecture: no comparable pair", remedy: null });
  });
  it("no dimension with two comparable reports: UNKNOWN with the trend remedy", () => {
    for (const reports of [[], [{ daysAgo: 1 }], [{ daysAgo: 30, reviewed: ["design"] }, { daysAgo: 1, reviewed: ["architecture"] }]]) {
      const r = decay(reports);
      expect(r.verdict).toBe(VERDICTS.UNKNOWN);
      expect(r.remedy).toBe("a second audit reviewing design or architecture gives the trend");
    }
  });
  it("no reports directory: UNKNOWN", () => {
    expect(evaluateDesignDecay({ projectDir: fs.mkdtempSync(path.join(os.tmpdir(), "kj-decay-")) }).verdict).toBe(VERDICTS.UNKNOWN);
  });
  it("an unreadable report: UNKNOWN with the reason", () => {
    const r = decay([{ daysAgo: 30 }, { daysAgo: 1, raw: "{oops" }]);
    expect(r.verdict).toBe(VERDICTS.UNKNOWN);
    expect(r.evidence).toMatch(/unreadable/);
  });
  it("findings not a list of objects: UNKNOWN with the reason", () => {
    for (const findings of ["x", null, [1], [null]]) {
      const r = decay([{ daysAgo: 30 }, { daysAgo: 1, findings }]);
      expect(r.verdict).toBe(VERDICTS.UNKNOWN);
      expect(r.evidence).toMatch(/no valid findings list/);
    }
  });
  it("a reports path that is not a directory: UNKNOWN", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-decay-"));
    fs.mkdirSync(path.join(dir, ".karajan"));
    fs.writeFileSync(path.join(dir, ".karajan", "audit-reports"), "x");
    expect(evaluateDesignDecay({ projectDir: dir }).evidence).toMatch(/audit reports unreadable/);
  });
});
