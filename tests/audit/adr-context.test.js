// HU-5299: the audit checks the code against the project's accepted ADRs.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { collectAcceptedAdrs } from "../../src/audit/adr-context.js";
import { buildAuditPrompt } from "../../src/prompts/audit.js";
import { AuditRole } from "../../src/roles/audit-role.js";

let dir;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "kj-adr-ctx-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const adrDir = () => path.join(dir, ".karajan", "adrs");
async function writeAdr(n, { title = `T${n}`, status = "accepted", decision = `Decide ${n}.` } = {}) {
  await mkdir(adrDir(), { recursive: true });
  const body = `# ${title}\n\nStatus: ${status}\n\n## Context\n\nctx\n\n## Decision\n\n${decision}\n\n## Consequences\n\nmore\n`;
  await writeFile(path.join(adrDir(), `${String(n).padStart(4, "0")}-t.md`), body);
}

describe("collectAcceptedAdrs", () => {
  it("keeps accepted ADRs only, newest first, with the Decision section", async () => {
    await writeAdr(1);
    await writeAdr(2, { status: "proposed" });
    await writeAdr(3, { title: "Use SQLite" });
    const result = await collectAcceptedAdrs(dir);
    expect(result).toEqual({ available: true, adrs: [{ number: 3, title: "Use SQLite", decision: "Decide 3." }, { number: 1, title: "T1", decision: "Decide 1." }] });
  });

  async function writeRawAdr(n, body) {
    await mkdir(adrDir(), { recursive: true });
    await writeFile(path.join(adrDir(), `${String(n).padStart(4, "0")}-t.md`), `# T${n}\n\nStatus: accepted\n\n${body}`);
  }

  it("reads a qualified Decision heading up to the next level-2 heading", async () => {
    await writeRawAdr(1, "## Decision (propuesta)\n\nUse a ledger.\n\n### Detail\n\nsub\n\n## Consequences\n\nmore\n");
    await writeRawAdr(2, "## decision: split it\n\nTwo files.\n");
    const { adrs } = await collectAcceptedAdrs(dir);
    expect(adrs.map((a) => a.decision)).toEqual(["Two files.", "Use a ledger.\n\n### Detail\n\nsub"]);
  });

  it("reads the Spanish Decisión heading, in any case", async () => {
    await writeRawAdr(1, "## DECISIÓN\n\nUsar SQLite.\n\n## Consecuencias\n\nx\n");
    await writeRawAdr(2, "## Decisión tomada\n\nSin ORM.\n");
    const { adrs } = await collectAcceptedAdrs(dir);
    expect(adrs.map((a) => a.decision)).toEqual(["Sin ORM.", "Usar SQLite."]);
  });

  it("an accepted ADR with no decision section keeps its title and an empty decision", async () => {
    await writeRawAdr(1, "## Decisions log\n\nnot it\n\n## Context\n\nctx\n");
    expect((await collectAcceptedAdrs(dir)).adrs).toEqual([{ number: 1, title: "T1", decision: "" }]);
  });

  it("a Decision heading on the last line, with no newline, gives an empty decision", async () => {
    await writeRawAdr(1, "## Context\n\nctx\n\n## Decision");
    expect((await collectAcceptedAdrs(dir)).adrs).toEqual([{ number: 1, title: "T1", decision: "" }]);
  });

  it("trims the decision to 600 chars", async () => {
    await writeAdr(1, { decision: "x".repeat(700) });
    const [adr] = (await collectAcceptedAdrs(dir)).adrs;
    expect(adr.decision).toHaveLength(600);
  });

  it("returns at most 40", async () => {
    for (let n = 1; n <= 42; n++) await writeAdr(n);
    const { adrs } = await collectAcceptedAdrs(dir);
    expect(adrs).toHaveLength(40);
    expect(adrs[0].number).toBe(42);
  });

  it("no ADR dir: available with none", async () => {
    expect(await collectAcceptedAdrs(dir)).toEqual({ available: true, adrs: [] });
  });

  it("never throws: an unreadable ADR gives the reason", async () => {
    await mkdir(path.join(adrDir(), "0001-dir.md"), { recursive: true });
    const result = await collectAcceptedAdrs(dir);
    expect(result.available).toBe(false);
    expect(result.reason).toMatch(/EISDIR|illegal/i);
  });
});

describe("accepted ADRs in the audit prompt", () => {
  const adrs = { available: true, adrs: [{ number: 7, title: "No ORM", decision: "Plain SQL only." }] };

  it("lists each ADR with its decision", () => {
    const prompt = buildAuditPrompt({ task: "t", adrs });
    expect(prompt).toContain("## Accepted Architecture Decisions");
    expect(prompt).toContain("ADR 0007: No ORM");
    expect(prompt).toContain("Plain SQL only.");
  });

  it("is absent when there are none", () => {
    expect(buildAuditPrompt({ task: "t" })).not.toContain("## Accepted Architecture Decisions");
    expect(buildAuditPrompt({ task: "t", adrs: { available: true, adrs: [] } })).not.toContain("## Accepted Architecture Decisions");
    expect(buildAuditPrompt({ task: "t", adrs: { available: true } })).not.toContain("## Accepted Architecture Decisions");
    expect(buildAuditPrompt({ task: "t", adrs: { available: false, adrs: [{ number: 1, title: "T", decision: "D" }] } })).not.toContain("## Accepted Architecture Decisions");
  });

  it("the architecture dimension checks code against them", () => {
    expect(buildAuditPrompt({ task: "t" })).toContain("- Code that contradicts an accepted ADR listed below: cite the ADR number in `rule` and quote the decision it breaks");
  });

  it("the role template carries the same check", async () => {
    const template = await readFile(path.resolve(import.meta.dirname, "../../templates/roles/audit.md"), "utf8");
    expect(template).toContain("- Code that contradicts an accepted ADR listed below: cite the ADR number in `rule` and quote the decision it breaks");
  });
});

describe("AuditRole and the ADRs", () => {
  const logger = { info() {}, warn() {}, error() {} };

  it("collectDeterministic collects them, but not in securityOnly", async () => {
    await writeAdr(1);
    const role = new AuditRole({ config: { projectDir: dir }, logger });
    const skipAll = { noSonar: true, noOsv: true, noSemgrep: true, noMadge: true, noKnip: true, noAiSlop: true };
    expect((await role.collectDeterministic(skipAll)).adrs.adrs).toHaveLength(1);
    expect((await role.collectDeterministic({ ...skipAll, securityOnly: true })).adrs).toBeNull();
  });

  it("executeWithDeterministic passes them to the prompt", async () => {
    const runTask = vi.fn(async () => ({ ok: true, output: JSON.stringify({ summary: "ok", dimensions: {} }), exitCode: 0 }));
    const role = new AuditRole({ config: { projectDir: "/repo", roles: { audit: { provider: "claude" } } }, logger, createAgentFn: () => ({ runTask }) });
    await role.executeWithDeterministic({ task: "t" }, { projectDir: "/repo", adrs: { available: true, adrs: [{ number: 2, title: "X", decision: "Y" }] } });
    expect(runTask.mock.calls[0][0].prompt).toContain("ADR 0002: X");
  });
});
