// HU-5367 — the Steward watches design and architecture decay through the reports kj audit keeps.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VERDICTS, resolveFreshness, evaluateDesignReview, evaluateDesignDecay } from "../../src/steward/invariants.js";
import { parseAuditOutput } from "../../src/prompts/audit.js";
import { toStructured } from "../../src/audit/report-store.js";

const DAY = 86_400_000;
const now = Date.parse("2026-12-05T12:00:00Z");
const finding = (dimension, severity = "high") => ({ dimension, severity });
const project = (reports = []) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-design-"));
  if (reports === null) return dir;
  const reportsDir = path.join(dir, ".karajan", "audit-reports");
  fs.mkdirSync(reportsDir, { recursive: true });
  for (const { daysAgo, mode = "full", reviewed = ["design"], findings = [], raw } of reports) {
    const at = new Date(now - daysAgo * DAY).toISOString();
    const body = raw ?? JSON.stringify({ at, mode, reviewed, summary: {}, findings });
    fs.writeFileSync(path.join(reportsDir, `audit-${at.replaceAll(/[:.]/g, "-")}.json`), body);
  }
  return dir;
};

describe("design-review freshness", () => {
  it("defaults to 35 days, overridable like the others", () => {
    expect(resolveFreshness({}).values.design_review_days).toBe(35);
    expect(resolveFreshness({ steward: { freshness: { design_review_days: 10 } } }).values.design_review_days).toBe(10);
  });
  it("no reports directory: BROKEN, run kj audit", () => {
    const r = evaluateDesignReview({ projectDir: project(null), nowMs: now });
    expect(r.verdict).toBe(VERDICTS.BROKEN);
    expect(r.evidence).toMatch(/no audit with the design review on record/);
    expect(r.remedy).toMatch(/run kj audit/);
  });
  it("only security audits: BROKEN, they carry no design review", () => {
    expect(evaluateDesignReview({ projectDir: project([{ daysAgo: 1, mode: "security" }]), nowMs: now }).verdict).toBe(VERDICTS.BROKEN);
  });
  it("a full report whose AI review lacks design, or an older one without reviewed, does not count", () => {
    const reports = [{ daysAgo: 40 }, { daysAgo: 2, reviewed: ["security"] }, { daysAgo: 1, reviewed: null }];
    const r = evaluateDesignReview({ projectDir: project(reports), nowMs: now });
    expect(r.verdict).toBe(VERDICTS.BROKEN);
    expect(r.evidence).toMatch(/40 days/);
  });
  it("a full audit whose AI returned only security, parsed and stored, does not count", () => {
    const parsed = parseAuditOutput(JSON.stringify({ dimensions: { security: { score: "A", findings: [] } } }));
    const raw = JSON.stringify(toStructured({ at: new Date(now - DAY).toISOString(), mode: "full", parsed }));
    expect(evaluateDesignReview({ projectDir: project([{ daysAgo: 1, raw }]), nowMs: now }).verdict).toBe(VERDICTS.BROKEN);
  });
  it("newest full audit older than the window: BROKEN with the age", () => {
    const r = evaluateDesignReview({ projectDir: project([{ daysAgo: 40 }, { daysAgo: 1, mode: "security" }]), nowMs: now });
    expect(r.verdict).toBe(VERDICTS.BROKEN);
    expect(r.evidence).toMatch(/40 days/);
  });
  it("fresh full audit: OK with the date", () => {
    const r = evaluateDesignReview({ projectDir: project([{ daysAgo: 3 }]), nowMs: now });
    expect(r.verdict).toBe(VERDICTS.OK);
    expect(r.evidence).toMatch(/2026-12-02/);
  });
  it("a malformed newest report: UNKNOWN with the reason, never a silent verdict", () => {
    const r = evaluateDesignReview({ projectDir: project([{ daysAgo: 40 }, { daysAgo: 1, raw: "{oops" }]), nowMs: now });
    expect(r.verdict).toBe(VERDICTS.UNKNOWN);
    expect(r.evidence).toMatch(/unreadable/);
  });
  it("a design-reviewed report whose findings is not a list: UNKNOWN with the reason", () => {
    const r = evaluateDesignDecay({ projectDir: project([{ daysAgo: 30 }, { daysAgo: 1, findings: "x" }]) });
    expect(r.verdict).toBe(VERDICTS.UNKNOWN);
    expect(r.evidence).toMatch(/findings is not a list of findings/);
  });
  it("a findings list holding null: UNKNOWN, never a throw", () => {
    const r = evaluateDesignDecay({ projectDir: project([{ daysAgo: 30 }, { daysAgo: 1, findings: [null] }]) });
    expect(r.verdict).toBe(VERDICTS.UNKNOWN);
  });
  it("a reports path that is not a directory: UNKNOWN", () => {
    const dir = project(null);
    fs.mkdirSync(path.join(dir, ".karajan"));
    fs.writeFileSync(path.join(dir, ".karajan", "audit-reports"), "x");
    expect(evaluateDesignReview({ projectDir: dir, nowMs: now }).verdict).toBe(VERDICTS.UNKNOWN);
  });
});

describe("design-decay trend", () => {
  it("fewer than two full reports: UNKNOWN, a second full audit gives the trend", () => {
    const r = evaluateDesignDecay({ projectDir: project([{ daysAgo: 1 }, { daysAgo: 2, mode: "security" }]) });
    expect(r.verdict).toBe(VERDICTS.UNKNOWN);
    expect(r.evidence).toMatch(/a second full audit gives the trend/);
  });
  it("full reports without the design review are ignored for the trend", () => {
    const r = evaluateDesignDecay({ projectDir: project([{ daysAgo: 30 }, { daysAgo: 1, reviewed: ["security"], findings: [finding("design")] }]) });
    expect(r.verdict).toBe(VERDICTS.UNKNOWN);
  });
  it("a dimension grew: BROKEN naming each growth, low and medium ignored", () => {
    const previous = [finding("design"), finding("design"), finding("architecture", "critical")];
    const latest = [...Array(5)].map(() => finding("design")).concat(finding("architecture"), finding("circularDeps", "medium"), finding("sonar"));
    const r = evaluateDesignDecay({ projectDir: project([{ daysAgo: 30, findings: previous }, { daysAgo: 1, findings: latest }]) });
    expect(r.verdict).toBe(VERDICTS.BROKEN);
    expect(r.evidence).toMatch(/design: 2 -> 5/);
    expect(r.evidence).not.toMatch(/architecture|circularDeps/);
    expect(r.remedy).toMatch(/Audit page/);
  });
  it("nothing grew: OK with the totals", () => {
    const r = evaluateDesignDecay({ projectDir: project([{ daysAgo: 30, findings: [finding("circularDeps")] }, { daysAgo: 1 }]) });
    expect(r.verdict).toBe(VERDICTS.OK);
    expect(r.evidence).toMatch(/design 0, architecture 0, circularDeps 0/);
  });
  it("a malformed report among the newest: UNKNOWN", () => {
    expect(evaluateDesignDecay({ projectDir: project([{ daysAgo: 30 }, { daysAgo: 1, raw: "nope" }]) }).verdict).toBe(VERDICTS.UNKNOWN);
  });
});
