import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/commands/review-gate.js", () => ({ reviewGateCommand: vi.fn() }));
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { GATE_COMMAND, installReviewGate, reviewGateLines, reviewGateState } from "../../src/commands/init-review-gate.js";

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("HU-6246 review gate helpers", () => {
  it("installs through the shared review gate command", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-gate-helper-"));
    dirs.push(projectDir);
    reviewGateCommand.mockResolvedValue({ enforced: true });
    const result = await installReviewGate({ projectDir });
    expect(reviewGateCommand).toHaveBeenCalledWith({ config: { projectDir }, flags: { installGate: true } });
    expect(result).toEqual({ enforced: true });
  });

  it("reports skipped hardening as off and names the activation command", () => {
    const state = reviewGateState({ projectDir: "/unused", harden: "skipped", personal: false, installed: false });
    expect(GATE_COMMAND).toBe("kj review --install-gate");
    expect(state).toMatchObject({ on: false, declared: false, command: GATE_COMMAND });
    expect(reviewGateLines(state).join("\n")).toMatch(/review gate.*off.*kj review --install-gate/i);
  });

  it("explains a declared gate that has no enforcing hook", () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-gate-helper-"));
    dirs.push(projectDir);
    const state = reviewGateState({ projectDir, harden: "done", personal: false, installed: true });
    expect(state).toMatchObject({ on: false, declared: true });
    expect(reviewGateLines(state).join("\n")).toMatch(/declared.*not enforced.*hook/i);
  });

  it("says when an enforced gate is on", () => {
    const lines = reviewGateLines({ on: true, declared: true });
    expect(lines.join("\n")).toMatch(/review gate on.*approved.*verdict/i);
  });
});
