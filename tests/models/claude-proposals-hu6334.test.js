import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { CLAUDE_NEWEST } from "../_helpers/claude-newest.js";
import { candidates, makeProbe } from "../_helpers/claude-probe-hu6333.js";

const current = CLAUDE_NEWEST.opus;
const [minor, major, majorZero] = candidates(current);
const proposal = (role, proposed) => ({ agent: "claude", role, current, proposed });
let fixture;
const record = (entries) => writeFileSync(join(fixture.home, "claude-probe.json"), JSON.stringify({ models: Object.fromEntries(entries.map(([id, offered]) => [id, { offered, date: "2026-12-30" }])) }));
const config = (text) => writeFileSync(join(fixture.home, "kj.config.yml"), text);
const run = (...args) => fixture.run(args, { KJ_NO_UPDATE_CHECK: "1" });
const radar = () => { const result = run("models", "--json"); if (!result.stdout) throw new Error(`models exited ${result.status}: ${result.stderr} ${result.error ?? ""}`); return JSON.parse(result.stdout); };
const claude = (result) => result.proposals.filter((p) => p.agent === "claude").map(({ agent, role, current: old, proposed }) => ({ agent, role, current: old, proposed }));
const retiredClaude = (result) => result.retired.filter((r) => r.agent === "claude");
const notice = () => {
  const file = join(fixture.home, "models-notice.json");
  if (existsSync(file)) unlinkSync(file);
  return fixture.run(["models", "--json"]).stderr;
};

beforeEach(() => {
  fixture = makeProbe();
  writeFileSync(join(fixture.bin, "agy"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const codex = join(fixture.root, "codex");
  mkdirSync(codex);
  writeFileSync(join(codex, "models_cache.json"), JSON.stringify({ models: [] }));
  fixture.env.CODEX_HOME = codex;
  writeFileSync(join(fixture.home, "claude-probe-stamp.json"), JSON.stringify({ startedAt: Date.now() }));
  config(`reviewer_model_by_tier:\n  claude:\n    standard: ${current}\n`);
});
afterEach(() => fixture.cleanup());

describe("Claude proposals from the daily probe (HU-6334)", () => {
  it("proposes the offered next minor once for each role using opus", () => {
    record([[minor, true]]);
    expect(claude(radar())).toEqual(expect.arrayContaining([proposal("coder", minor), proposal("reviewer", minor)]));
    expect(claude(radar())).toHaveLength(2);
  });

  it.each([[major], [majorZero], [major, majorZero]])("proposes an offered next major without duplicates: %s", (...ids) => {
    record(ids.map((id) => [id, true]));
    const results = claude(radar());
    expect(results).toHaveLength(2);
    expect(results.map((p) => p.role).sort()).toEqual(["coder", "reviewer"]);
    expect(results.every((p) => p.current === current && ids.includes(p.proposed))).toBe(true);
  });

  it("chooses the highest offered version using numeric minor ordering", () => {
    const match = current.match(/^(.*)-(\d+)-(\d+)$/);
    const nine = `${match[1]}-${match[2]}-9`, ten = `${match[1]}-${match[2]}-10`;
    record([[minor, true], [major, true], [nine, true], [ten, true]]);
    expect(claude(radar())).toEqual(expect.arrayContaining([proposal("coder", major), proposal("reviewer", major)]));
    record([[nine, true], [ten, true]]);
    expect(claude(radar())).toEqual(expect.arrayContaining([proposal("coder", ten), proposal("reviewer", ten)]));
  });

  it("never proposes a sonnet for an opus", () => {
    record([[candidates(CLAUDE_NEWEST.sonnet)[0], true]]);
    expect(claude(radar()).filter((p) => p.current === current)).toEqual([]);
  });

  it.each(["opus", "sonnet", "haiku"])("does not propose or retire a pinned %s alias", (alias) => {
    config(`model_routing:\n  by_provider:\n    claude:\n      trivial: ${alias}\n      simple: ${alias}\n      medium: ${alias}\n      complex: ${alias}\nreviewer_model_by_tier:\n  claude:\n    standard: ${alias}\n`);
    record([[minor, true]]);
    const result = radar();
    expect(claude(result).filter((p) => p.current === alias)).toEqual([]);
    expect(retiredClaude(result).filter((r) => r.model === alias)).toEqual([]);
  });

  it("counts pending proposals in the daily notice and excludes dismissed ones", () => {
    record([[minor, true]]);
    const before = notice();
    const dismissed = run("models", "dismiss", "claude", "coder", minor);
    const after = notice();
    expect(dismissed.status).toBe(0);
    expect(before).toMatch(/2 model proposal\(s\)/);
    expect(after).toMatch(/1 model proposal\(s\)/);
    expect(fixture.calls()).toEqual([]);
  });

  it("accepts for every matching coder level and leaves other levels and roles alone", () => {
    config(`model_routing:\n  by_provider:\n    claude:\n      trivial: ${current}\n      simple: ${current}\n      medium: ${CLAUDE_NEWEST.sonnet}\n      complex: ${current}\nreviewer_model_by_tier:\n  claude:\n    standard: ${current}\n`);
    record([[minor, true]]);
    const result = run("models", "accept", "claude", "coder", minor);
    const saved = parse(readFileSync(join(fixture.home, "kj.config.yml"), "utf8"));
    expect(result.status, result.stderr).toBe(0);
    expect(saved.model_routing.by_provider.claude).toEqual({ trivial: minor, simple: minor, medium: CLAUDE_NEWEST.sonnet, complex: minor });
    expect(saved.reviewer_model_by_tier.claude.standard).toBe(current);
    expect(claude(radar()).filter((p) => p.role === "coder" && p.current === current)).toEqual([]);
    expect(retiredClaude(radar())).toEqual([]);
  });

  it("refuses an accept when a project layer overrides a matching level", () => {
    record([[minor, true]]);
    const personal = join(fixture.home, "kj.config.yml"), before = readFileSync(personal, "utf8");
    mkdirSync(join(fixture.root, ".karajan"));
    writeFileSync(join(fixture.root, ".karajan", "kj.config.yml"), `model_routing:\n  by_provider:\n    claude:\n      complex: ${current}\n`);
    const result = run("models", "accept", "claude", "coder", minor);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/precedence/i);
    expect(readFileSync(personal, "utf8")).toBe(before);
  });

  it("refuses an accept when the personal table is shared through a YAML anchor", () => {
    record([[minor, true]]);
    const personal = join(fixture.home, "kj.config.yml");
    config(`model_routing:\n  by_provider:\n    claude: &shared\n      complex: ${current}\n    codex: *shared\n`);
    const before = readFileSync(personal, "utf8");
    const result = run("models", "accept", "claude", "coder", minor);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/anchor/i);
    expect(readFileSync(personal, "utf8")).toBe(before);
  });

  it("dismisses a proposal but proposes a later model", () => {
    record([[minor, true]]);
    expect(claude(radar())).toContainEqual(proposal("coder", minor));
    expect(run("models", "dismiss", "claude", "coder", minor).status).toBe(0);
    expect(claude(radar())).not.toContainEqual(proposal("coder", minor));
    record([[major, true]]);
    expect(claude(radar())).toContainEqual(proposal("coder", major));
  });

  it.each(["missing", "broken", "not offered", "unknown"])("does not propose, retire, or note Claude when the record is %s", (state) => {
    if (state === "broken") writeFileSync(join(fixture.home, "claude-probe.json"), "{");
    if (state === "not offered") record([[minor, false]]);
    if (state === "unknown") record([[minor, null]]);
    const result = radar();
    expect(claude(result)).toEqual([]);
    expect(retiredClaude(result)).toEqual([]);
    expect(result.notes.filter((note) => /^claude:/i.test(note))).toEqual([]);
    expect(notice()).not.toMatch(/claude/i);
    expect(fixture.calls()).toEqual([]);
  });

  it("never calls the Claude CLI when listing models or showing the notice", () => {
    record([[minor, true]]);
    const result = run("models", "--json");
    const output = notice();
    expect(result.status).toBe(0);
    expect(output).toMatch(/model proposal\(s\)/);
    expect(fixture.calls()).toEqual([]);
  });
});
