import { describe, expect, it } from "vitest";
import path from "node:path";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { reportPaths, toStructured, prune, keepReport, isDesignReview, TRACKED_DIMENSIONS } from "../../src/audit/report-store.js";

describe("audit/report-store (HU-5363)", () => {
  it("reportPaths names the md and json pair after the run timestamp", () => {
    const p = reportPaths("/proj", "2026-12-04T10:20:30.123Z");
    expect(p.dir).toBe(path.join("/proj", ".karajan", "audit-reports"));
    expect(p.md).toBe(path.join(p.dir, "audit-2026-12-04T10-20-30-123Z.md"));
    expect(p.json).toBe(path.join(p.dir, "audit-2026-12-04T10-20-30-123Z.json"));
  });

  it("toStructured flattens the parsed LLM audit into findings with their dimension", () => {
    const parsed = {
      summary: { overallHealth: "fair", totalFindings: 1, critical: 0, high: 1, medium: 0, low: 0 },
      dimensions: { security: { score: "B", findings: [{ severity: "high", file: "a.js", line: 3, rule: "R1", description: "d", recommendation: "r" }] } },
      reviewed: ["security"],
    };
    const s = toStructured({ at: "T", gitSha: "abc", mode: "full", parsed });
    expect(s).toEqual({
      at: "T", gitSha: "abc", mode: "full", reviewed: ["security"],
      summary: { overallHealth: "fair", critical: 0, high: 1, medium: 0, low: 0, unknown: 0 },
      findings: [{ dimension: "security", severity: "high", file: "a.js", line: 3, rule: "R1", description: "d", recommendation: "r" }],
    });
  });

  it("toStructured maps the deterministic sections with their severity and counts them", () => {
    const deterministic = {
      sonarFindings: { issues: [{ severity: "BLOCKER", component: "x.js", line: 1, rule: "S1", message: "m" }] },
      osvFindings: { vulnerabilities: [{ id: "GHSA-1", severity: "HIGH", package: "lodash", version: "1", fixed: "2", summary: "proto" }] },
      semgrepFindings: { findings: [{ severity: "WARNING", file: "y.js", line: 9, rule: "sg", message: "w" }] },
      injectionFindings: { findings: [{ severity: "LOW", file: "AGENTS.md", line: 2, type: "t", pattern: "p" }] },
    };
    const s = toStructured({ at: "T", gitSha: null, mode: "security", deterministic });
    expect(s.summary).toEqual({ overallHealth: null, critical: 1, high: 1, medium: 1, low: 1, unknown: 0 });
    expect(s.reviewed).toEqual([]); // HU-5367: no AI result, no dimension reviewed
    expect(toStructured({ at: "T", mode: "full", parsed: { dimensions: { design: { findings: [] } } } }).reviewed).toEqual([]);
    expect(s.findings.map((f) => [f.dimension, f.severity, f.file, f.rule])).toEqual([
      ["sonar", "critical", "x.js", "S1"],
      ["osv", "high", "lodash@1", "GHSA-1"],
      ["semgrep", "medium", "y.js", "sg"],
      ["injection", "low", "AGENTS.md", "t"],
    ]);
    expect(s.findings[1].recommendation).toBe("Upgrade to 2");
  });

  it("toStructured keeps a missing or unrecognized severity as unknown, never low", () => {
    const deterministic = { osvFindings: { vulnerabilities: [{ severity: "UNKNOWN" }] }, semgrepFindings: { findings: [{}] } };
    const s = toStructured({ at: "T", mode: "security", deterministic });
    expect(s.summary).toEqual({ overallHealth: null, critical: 0, high: 0, medium: 0, low: 0, unknown: 2 });  });

  it("toStructured normalizes LLM severities with the same aliases and counts each finding in one bucket", () => {
    const findings = ["urgent", "BLOCKER", "UNKNOWN", "Minor", undefined].map((severity) => ({ severity }));
    const s = toStructured({ at: "T", mode: "full", parsed: { summary: { overallHealth: "poor", critical: 9 }, dimensions: { code: { findings } } } });
    expect(s.findings.map((f) => [f.severity, f.rawSeverity])).toEqual([["unknown", "urgent"], ["critical", "BLOCKER"], ["unknown", "UNKNOWN"], ["medium", "Minor"], ["unknown", undefined]]);
    expect(s.summary).toEqual({ overallHealth: "poor", critical: 1, high: 0, medium: 1, low: 0, unknown: 3 });
  });

  it("toStructured keeps one finding per item of every section the markdown lists as findings", () => {
    const one = [{ severity: "LOW" }];
    const deterministic = { sonarFindings: { issues: one }, osvFindings: { vulnerabilities: one }, semgrepFindings: { findings: one }, infraFindings: { findings: one },
      npmSignatures: { invalid: [{ name: "a", version: "1" }], missing: [{ name: "b", version: "2" }] }, circularDeps: { cycles: one },
      deadExports: { exports: one, files: one }, injectionFindings: { findings: one }, aiSlop: { worst: [{ path: "s.js", category: "c" }] },
      envKeys: { incomplete: [{ key: "K" }], divergent: [{ key: "D", kind: "env", rules: [] }] }, trustBoundaries: { boundaries: one }, basalCost: { deadExports: one } };
    const s = toStructured({ at: "T", mode: "security", deterministic });
    expect(Object.entries(Object.groupBy(s.findings, (f) => f.dimension)).map(([d, l]) => [d, l.length])).toEqual([["sonar", 1], ["osv", 1], ["semgrep", 1], ["infra", 1],
      ["npmSignatures", 2], ["circularDeps", 1], ["deadExports", 2], ["injection", 1], ["aiSlop", 1], ["envKeys", 2]]);
    expect(s.summary).toMatchObject({ high: 1, medium: 1, low: 8, unknown: 3 });
  });

  it("a full run keeps every deterministic finding beside the LLM ones, a repeated tool result once, as the tool said it", () => {
    const sonar = { severity: "BLOCKER", component: "a.js", line: 3, rule: "S1", message: "m" };
    const deterministic = { injectionFindings: { findings: [{ severity: "HIGH", file: "AGENTS.md", line: 2, type: "t", pattern: "p" }] }, sonarFindings: { issues: [sonar] } };
    const parsed = { dimensions: { security: { findings: [] }, code: { findings: [{ severity: "low", file: "a.js", line: 3, rule: "S1", description: "llm" }] } } };
    const s = toStructured({ at: "T", mode: "full", parsed, deterministic });
    expect(s.findings.map((f) => [f.dimension, f.rule, f.severity, f.description])).toEqual([["sonar", "S1", "critical", "m"], ["injection", "t", "high", "p"]]);
    expect(s.summary).toMatchObject({ critical: 1, high: 1, low: 0 });
  });

  it("a knip:unused-exports repeat and a line-0 repeat of a lineless OSV finding stay once, the tool's", () => {
    const deterministic = { deadExports: { exports: [{ rule: "unused-exports", path: "c.js", line: 4, name: "foo" }] }, osvFindings: { vulnerabilities: [{ id: "GHSA-1", package: "lodash", version: "4.0.0", summary: "osv" }] } };
    const parsed = { dimensions: { code: { findings: [{ severity: "minor", file: "c.js", line: 4, rule: "KNIP:Unused-Exports", description: "llm" }, { file: "lodash@4.0.0", line: 0, rule: "GHSA-1" }] } } };
    expect(toStructured({ at: "T", mode: "full", parsed, deterministic }).findings.map((f) => [f.dimension, f.description])).toEqual([["osv", "osv"], ["deadExports", "foo"]]);
  });

  it("a cycle and a dead export keep their file and description", () => {
    const deterministic = { circularDeps: { cycles: [{ cycle: ["a.js", "b.js"] }] }, deadExports: { exports: [{ path: "c.js", name: "foo" }] } };
    expect(toStructured({ at: "T", mode: "full", deterministic }).findings.map((f) => [f.file, f.description])).toEqual([["a.js", "a.js -> b.js"], ["c.js", "foo"]]);
  });

  it("prune keeps the newest pairs and returns the older files to delete", () => {
    const names = ["audit-1.md", "audit-1.json", "audit-3.md", "audit-3.json", "audit-2.json", "audit-2.md", "notes.txt"];
    expect(prune(names, 2).toSorted()).toEqual(["audit-1.json", "audit-1.md"]);
    expect(prune(names, 20)).toEqual([]);
  });

  it("keepReport keeps the full report after 25 deterministic ones (HU-5366)", async () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), "kj-keep-"));
    const at = (i) => new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), { dir } = reportPaths(projectDir, at(0));
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "audit-0-bad.json"), "{bad"); // unreadable: never counts as full
      for (let i = 0; i <= 25; i += 1) await keepReport({ projectDir, at: at(i), markdown: "m", structured: { at: at(i), mode: i === 0 ? "full" : "deterministic" } });
      const left = readdirSync(dir).filter((n) => n.endsWith(".json"));
      expect([left.length, left.includes(path.basename(reportPaths(projectDir, at(0)).json))]).toEqual([21, true]);
    } finally { rmSync(projectDir, { recursive: true, force: true }); }
  });

  it("keepReport keeps the newest design-reviewed report and the newest full one after 20 deterministic runs (HU-5367)", async () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), "kj-keep-"));
    const at = (i) => new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), { dir } = reportPaths(projectDir, at(0));
    const structured = (i) => (i === 0 ? { mode: "full", reviewed: ["design", "security"] } : i === 1 ? { mode: "full", reviewed: ["security"] } : { mode: "deterministic" });
    try {
      for (let i = 0; i <= 22; i += 1) await keepReport({ projectDir, at: at(i), markdown: "m", structured: { at: at(i), ...structured(i) } });
      const left = readdirSync(dir).filter((n) => n.endsWith(".json"));
      const kept = (i) => left.includes(path.basename(reportPaths(projectDir, at(i)).json));
      expect([left.length, kept(0), kept(1), kept(2), kept(3)]).toEqual([22, true, true, false, true]);
    } finally { rmSync(projectDir, { recursive: true, force: true }); }
  });

  it("keepReport keeps the two newest full reports reviewing each tracked dimension after 25 deterministic runs (HU-5398)", async () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), "kj-keep-"));
    const at = (i) => new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), { dir } = reportPaths(projectDir, at(0));
    const structured = (i) => (i <= 1 ? { mode: "full", reviewed: [...TRACKED_DIMENSIONS] } : { mode: "deterministic" });
    try {
      for (let i = 0; i <= 26; i += 1) await keepReport({ projectDir, at: at(i), markdown: "m", structured: { at: at(i), ...structured(i) } });
      const left = readdirSync(dir).filter((n) => n.endsWith(".json"));
      const kept = (i) => left.includes(path.basename(reportPaths(projectDir, at(i)).json));
      expect([TRACKED_DIMENSIONS, left.length, kept(0), kept(1), kept(2)]).toEqual([["design", "architecture"], 22, true, true, false]);
    } finally { rmSync(projectDir, { recursive: true, force: true }); }
  });

  it("a newer non-full report with design in reviewed does not displace the full design review (HU-5367)", async () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), "kj-keep-"));
    const at = (i) => new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), { dir } = reportPaths(projectDir, at(0));
    const structured = (i) => (i === 0 ? { mode: "full", reviewed: ["design"] } : i === 1 ? { mode: "deterministic", reviewed: ["design"] } : { mode: "deterministic" });
    try {
      for (let i = 0; i <= 22; i += 1) await keepReport({ projectDir, at: at(i), markdown: "m", structured: { at: at(i), ...structured(i) } });
      const left = readdirSync(dir).filter((n) => n.endsWith(".json"));
      const kept = (i) => left.includes(path.basename(reportPaths(projectDir, at(i)).json));
      expect([left.length, kept(0), kept(1)]).toEqual([21, true, false]);
      expect([isDesignReview({ mode: "full", reviewed: ["design"] }), isDesignReview({ mode: "deterministic", reviewed: ["design"] }), isDesignReview(null)]).toEqual([true, false, false]);
    } finally { rmSync(projectDir, { recursive: true, force: true }); }
  });
});
