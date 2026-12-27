// HU-6163 (part 1): unit tests for src/review/solomon-family.js exports.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordDeadModel } from "../../src/agents/dead-models.js";
import {
  arbiterCandidates,
  arbiterConfig,
  arbiterRepeat,
  coderSide,
  loopAgents,
  repeatMark,
  repeatOf,
  reviewSides,
  sideName,
} from "../../src/review/solomon-family.js";

const CLAUDE_PIN = "claude-sonnet-5-5";
const GEMINI_PIN = "gemini-3-pro";

let karajanHome;
beforeEach(() => {
  karajanHome = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sol-fam-unit-"));
  vi.stubEnv("KARAJAN_HOME", karajanHome);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(karajanHome, { recursive: true, force: true });
});

describe("sideName and loopAgents", () => {
  it("extracts a side's CLI name from either a string or a { provider, role } object", () => {
    expect(sideName("codex")).toBe("codex");
    expect(sideName({ provider: "agy", role: "coder" })).toBe("agy");
    expect(sideName({ provider: "agy", role: "reviewer" })).toBe("agy");
  });

  it("lists the host without a model and each reviewer with its reviewer or coder model", () => {
    const config = {
      roles: {
        coder: { provider: "agy", model: CLAUDE_PIN },
        reviewer: { provider: "codex", model: "gpt-5.4" },
      },
    };
    const loop = loopAgents(config, { hostAgent: "agy", reviewers: ["codex", "agy", "opencode"] });
    expect(loop).toEqual([
      { provider: "agy", model: null, as: "the brain (host)" },
      { provider: "codex", model: "gpt-5.4", as: "a reviewer of the loop" },
      { provider: "agy", model: CLAUDE_PIN, as: "a reviewer of the loop" },
      { provider: "opencode", model: null, as: "a reviewer of the loop" },
    ]);
  });

  it("judges each { provider, role } side by its own role model, never another role on the same CLI", () => {
    const config = {
      roles: {
        coder: { provider: "agy", model: CLAUDE_PIN },
        reviewer: { provider: "agy", model: GEMINI_PIN },
      },
    };
    const loop = loopAgents(config, {
      hostAgent: "codex",
      reviewers: [
        { provider: "agy", role: "coder" },
        { provider: "agy", role: "reviewer" },
        { provider: "opencode", role: "reviewer" },
      ],
    });
    expect(loop).toEqual([
      { provider: "codex", model: null, as: "the brain (host)" },
      { provider: "agy", model: CLAUDE_PIN, as: "a reviewer of the loop" },
      { provider: "agy", model: GEMINI_PIN, as: "a reviewer of the loop" },
      { provider: "opencode", model: null, as: "a reviewer of the loop" },
    ]);
  });
});

describe("repeatOf and repeatMark", () => {
  it("bars the host CLI even with a declared model of another family", () => {
    const loop = [{ provider: "agy", model: null, as: "the brain (host)" }];
    const repeat = repeatOf("agy", CLAUDE_PIN, loop);
    expect(repeat).toEqual({ barred: "the brain (host)" });
    expect(repeatMark("agy", repeat)).toBe("agy is also the brain (host)");
  });

  it("allows the same CLI as a reviewer only when both families are known and different", () => {
    const loop = [{ provider: "agy", model: GEMINI_PIN, as: "a reviewer of the loop" }];
    expect(repeatOf("agy", CLAUDE_PIN, loop)).toEqual({});
    expect(repeatMark("agy", {})).toBeNull();
    expect(repeatOf("agy", "nebula-9", loop)).toEqual({ barred: "a reviewer of the loop" });
    expect(repeatOf("opencode", null, [{ provider: "opencode", model: null, as: "a reviewer of the loop" }])).toEqual({
      barred: "a reviewer of the loop",
    });
  });

  it("marks a different CLI when its proven model family matches the host or a reviewer", () => {
    const loop = [
      { provider: "claude", model: null, as: "the brain (host)" },
      { provider: "claude", model: null, as: "a reviewer of the loop" },
    ];
    const repeat = repeatOf("agy", CLAUDE_PIN, loop);
    expect(repeat).toEqual({ family: "the claude family of the brain (host) and a reviewer of the loop" });
    expect(repeatMark("agy", repeat)).toBe("agy is also the claude family of the brain (host) and a reviewer of the loop");
    expect(repeatOf("agy", null, loop)).toEqual({});
  });

  it("treats a retired declared model as proving no family", () => {
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const loop = [{ provider: "claude", model: null, as: "the brain (host)" }];
    expect(repeatOf("agy", CLAUDE_PIN, loop)).toEqual({});
  });
});

describe("arbiterConfig and arbiterRepeat", () => {
  it("keeps the declared solomon config and strips the declared model for any substitute", () => {
    const config = { roles: { coder: { provider: "claude" }, solomon: { provider: "codex", model: "gpt-5.4" } } };
    expect(arbiterConfig(config, "codex")).toBe(config);
    const substitute = arbiterConfig(config, "agy");
    expect(substitute.roles.solomon).toEqual({ provider: "agy", model: null });
    expect(config.roles.solomon.model).toBe("gpt-5.4");
  });

  it("evaluates the declared solomon on its model and substitutes on their own default", () => {
    const config = {
      roles: {
        coder: { provider: "claude" },
        reviewer: { provider: "codex" },
        solomon: { provider: "agy", model: CLAUDE_PIN },
      },
    };
    expect(arbiterRepeat(config, "agy", { hostAgent: "claude", reviewers: ["codex"] })).toEqual({
      family: "the claude family of the brain (host)",
    });
    expect(arbiterRepeat(config, "gemini", { hostAgent: "claude", reviewers: ["codex"] })).toEqual({});
    expect(arbiterRepeat(config, "claude", { hostAgent: "claude", reviewers: ["codex"] })).toEqual({
      barred: "the brain (host)",
    });
  });

  it("evaluates { provider, role } sides against their own role model", () => {
    const config = {
      roles: {
        coder: { provider: "agy", model: CLAUDE_PIN },
        reviewer: { provider: "agy", model: GEMINI_PIN },
        solomon: { provider: "agy", model: GEMINI_PIN },
      },
    };
    expect(arbiterRepeat(config, "agy", { hostAgent: "codex", reviewers: [{ provider: "agy", role: "coder" }] })).toEqual({});
    expect(arbiterRepeat(config, "claude", { hostAgent: "codex", reviewers: [{ provider: "agy", role: "coder" }] })).toEqual({
      family: "the claude family of a reviewer of the loop",
    });
  });
});

describe("arbiterCandidates", () => {
  it("yields a family-repeating declared solomon only to known other families, ahead of unknown-family CLIs", () => {
    const config = {
      roles: {
        coder: { provider: "claude" },
        reviewer: { provider: "codex" },
        solomon: { provider: "agy", model: CLAUDE_PIN },
      },
    };
    const candidates = arbiterCandidates(config, {
      hostAgent: "claude",
      reviewers: ["codex"],
      installed: ["claude", "codex", "opencode", "agy", "gemini"],
    });
    expect(candidates).toEqual(["gemini", "agy", "opencode"]);
  });

  it("keeps the declared solomon first when it runs a known family different from the reviewer on the same CLI", () => {
    const config = {
      roles: {
        coder: { provider: "codex" },
        reviewer: { provider: "agy", model: GEMINI_PIN },
        solomon: { provider: "agy", model: CLAUDE_PIN },
      },
    };
    const candidates = arbiterCandidates(config, {
      hostAgent: "codex",
      reviewers: ["agy"],
      installed: ["codex", "opencode", "agy"],
    });
    expect(candidates).toEqual(["agy", "opencode"]);
  });

  it("keeps clean candidates before repeating ones when the declared solomon is not installed", () => {
    const config = {
      roles: {
        coder: { provider: "claude" },
        reviewer: { provider: "codex" },
        solomon: { provider: "gemini" },
      },
    };
    const candidates = arbiterCandidates(config, {
      hostAgent: "claude",
      reviewers: ["codex"],
      installed: ["claude", "codex", "opencode"],
    });
    expect(candidates).toEqual(["opencode"]);
  });
});

describe("reviewSides and coderSide (HU-6163)", () => {
  it("builds unique review sides from verdict models and falls back by role or CLI when unrecorded", () => {
    const config = { roles: { reviewer: { provider: "agy", model: GEMINI_PIN } } };
    const sides = reviewSides(config, [
      { reviewer: "agy", model: CLAUDE_PIN },
      { reviewer: "agy", model: CLAUDE_PIN },
      { reviewer: "agy", model: GEMINI_PIN },
      { reviewer: "agy", model: null },
      { reviewer: "agy" },
      { reviewer: "codex" },
    ]);
    expect(sides).toEqual([
      { provider: "agy", model: CLAUDE_PIN, ran: true },
      { provider: "agy", model: GEMINI_PIN, ran: true },
      { provider: "agy", model: null, ran: true },
      { provider: "agy", role: "reviewer" },
      { provider: "codex", byCli: true },
    ]);
  });

  it("reads the declared coder by its role and a backup coder by its CLI alone", () => {
    const config = { roles: { coder: { provider: "codex" }, reviewer: { provider: "agy", model: GEMINI_PIN } } };
    expect(coderSide(config, "codex")).toEqual({ provider: "codex", role: "coder" });
    expect(coderSide(config, "agy")).toEqual({ provider: "agy", byCli: true });
  });

  it("evaluates ran and byCli sides in loopAgents and repeatOf", () => {
    const config = { roles: { reviewer: { provider: "agy", model: GEMINI_PIN } } };
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const loop = loopAgents(config, {
      hostAgent: "codex",
      reviewers: [
        { provider: "agy", model: CLAUDE_PIN, ran: true },
        { provider: "opencode", byCli: true },
      ],
    });
    expect(loop).toEqual([
      { provider: "codex", model: null, as: "the brain (host)" },
      { provider: "agy", model: CLAUDE_PIN, ran: true, as: "a reviewer of the loop" },
      { provider: "opencode", model: null, byCli: true, as: "a reviewer of the loop" },
    ]);
    expect(repeatOf("claude", null, loop)).toEqual({ family: "the claude family of a reviewer of the loop" });
    expect(repeatOf("agy", GEMINI_PIN, loop)).toEqual({});
    expect(repeatOf("opencode", CLAUDE_PIN, loop)).toEqual({ barred: "a reviewer of the loop" });
  });
});
