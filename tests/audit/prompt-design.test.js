import { describe, it, expect, vi } from "vitest";
import { buildAuditPrompt, AUDIT_DIMENSIONS, parseAuditOutput } from "../../src/prompts/audit.js";
import { formatAudit } from "../../src/commands/audit.js";
import { AuditRole } from "../../src/roles/audit-role.js";

// HU-5297: the audit reasons about each trust boundary in a "design" dimension.
const boundary = (i, kind = "subprocess") => ({ kind, file: `src/f${i}.js`, line: i + 1, snippet: `spawn(cmd${i})` });
const inventory = (boundaries, extra = {}) => ({ available: true, scanned: 10, boundaries, unreadableCount: 0, ...extra });

describe("design dimension", () => {
  it("comes right after architecture", () => {
    expect(AUDIT_DIMENSIONS.indexOf("design")).toBe(AUDIT_DIMENSIONS.indexOf("architecture") + 1);
  });

  it("asks who controls each boundary, the attack, least privilege and fail-open", () => {
    const prompt = buildAuditPrompt({ task: "t" });
    expect(prompt).toContain("## Design & Trust Boundaries Analysis");
    expect(prompt).toMatch(/who controls what crosses it/i);
    expect(prompt).toMatch(/attack scenario/i);
    expect(prompt).toMatch(/least privilege/i);
    expect(prompt).toMatch(/fail-open/i);
    expect(prompt).toContain("`rule`");
  });

  it("asks who can write each decision asset, an AI agent included, and how a gate is routed around (HU-5306)", () => {
    const prompt = buildAuditPrompt({ task: "t" });
    expect(prompt).toMatch(/Decision assets:.*who can write it/);
    expect(prompt).toMatch(/AI agent runs in the repo with the user's permissions/);
    expect(prompt).toMatch(/Gates: can a check be passed by running the same action another way/);
  });

  it("lists design in the JSON schema", () => {
    expect(buildAuditPrompt({ task: "t" })).toContain('"design":{"score":"A|B|C|D|F","findings":[]}');
  });
});

describe("parseAuditOutput records what the AI reviewed (HU-5367)", () => {
  it("an AI result with only security gives reviewed [security], though every dimension is filled", () => {
    const parsed = parseAuditOutput(JSON.stringify({ dimensions: { security: { score: "B", findings: [] }, design: "n/a" } }));
    expect(parsed.reviewed).toEqual(["security"]);
    expect(Object.keys(parsed.dimensions)).toEqual(AUDIT_DIMENSIONS);
  });
  it("an empty object or an array is not a reviewed dimension", () => {
    expect(parseAuditOutput(JSON.stringify({ dimensions: { design: {} } })).reviewed).toEqual([]);
    expect(parseAuditOutput(JSON.stringify({ dimensions: { design: [] } })).reviewed).toEqual([]);
    expect(parseAuditOutput(JSON.stringify({ dimensions: { design: { score: null } } })).reviewed).toEqual([]);
  });
});

describe("trust boundaries inventory section", () => {
  it("counts by kind and lists the entries as kind file:line snippet", () => {
    const prompt = buildAuditPrompt({ task: "t", trustBoundaries: inventory([boundary(0), boundary(1, "http-listener")]) });
    expect(prompt).toContain("## Trust Boundaries Inventory");
    expect(prompt).toContain("- subprocess: 1");
    expect(prompt).toContain("- http-listener: 1");
    expect(prompt).toContain("  - subprocess src/f0.js:1 spawn(cmd0)");
  });

  it("caps the entries at 80 and says how many were left out", () => {
    const prompt = buildAuditPrompt({ task: "t", trustBoundaries: inventory(Array.from({ length: 85 }, (_, i) => boundary(i))) });
    expect(prompt).toContain("src/f79.js:80");
    expect(prompt).not.toContain("src/f80.js:81");
    expect(prompt).toContain("... and 5 more");
  });

  it("says the inventory is incomplete when files could not be read", () => {
    const prompt = buildAuditPrompt({ task: "t", trustBoundaries: inventory([boundary(0)], { unreadableCount: 3 }) });
    expect(prompt).toMatch(/3 files or directories could not be read: the inventory is incomplete/);
  });

  it("is absent when the inventory is missing or not available", () => {
    expect(buildAuditPrompt({ task: "t" })).not.toContain("## Trust Boundaries Inventory");
    expect(buildAuditPrompt({ task: "t", trustBoundaries: { available: false, reason: "x" } })).not.toContain("## Trust Boundaries Inventory");
  });
});

describe("AuditRole passes the inventory to the prompt", () => {
  it("executeWithDeterministic renders the trust boundaries from the deterministic context", async () => {
    const runTask = vi.fn(async () => ({ ok: true, output: JSON.stringify({ summary: "ok", dimensions: {} }), exitCode: 0 }));
    const role = new AuditRole({ config: { projectDir: "/repo", roles: { audit: { provider: "claude" } } }, logger: { info() {}, warn() {}, error() {} }, createAgentFn: () => ({ runTask }) });
    await role.executeWithDeterministic({ task: "t" }, { projectDir: "/repo", trustBoundaries: inventory([boundary(0)]) });
    expect(runTask.mock.calls[0][0].prompt).toContain("  - subprocess src/f0.js:1 spawn(cmd0)");
  });
});

describe("design findings in the output", () => {
  const finding = { severity: "high", file: "src/server.js", line: 4, rule: "http-listener", description: "A remote client reaches it on 0.0.0.0", recommendation: "Bind to 127.0.0.1" };

  it("parseAuditOutput keeps design findings", () => {
    const parsed = parseAuditOutput(JSON.stringify({ result: { summary: { overallHealth: "fair" }, dimensions: { design: { score: "C", findings: [finding] } } } }));
    expect(parsed.dimensions.design).toEqual({ score: "C", findings: [finding] });
    expect(parsed.summary.high).toBe(1);
  });

  it("the CLI report labels it Design & Trust Boundaries", () => {
    const text = formatAudit({ summary: { overallHealth: "fair", totalFindings: 1, critical: 0, high: 1, medium: 0, low: 0 }, dimensions: { design: { score: "C", findings: [finding] } }, topRecommendations: [] });
    expect(text).toContain("### Design & Trust Boundaries — Score: C");
  });
});
