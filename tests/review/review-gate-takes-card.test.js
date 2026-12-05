// KJC-TSK-1885 (ADR 0073): kj review --staged and --check take the branch's pending card, or reject.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const reviewMock = vi.fn();
const takeMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/card-first.js", async (orig) => ({
  ...(await orig()),
  checkCardFirst: vi.fn().mockResolvedValue({ ok: true, mode: "pass", ref: "HU-7", id: "HU-7", status: "pending" }),
  takeIfPending: (...a) => takeMock(...a),
}));

import { reviewGateCommand } from "../../src/commands/review-gate.js";

let dir;
const cwd0 = process.cwd();
beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-gate-take-"));
  execFileSync("git", ["-C", dir, "init", "-q"]);
  process.chdir(dir);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { process.chdir(cwd0); vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); process.exitCode = 0; });

describe("the review takes the pending card of the branch", () => {
  it("--check hands the card-first result to takeIfPending, and a card it cannot take rejects before the reviewer", async () => {
    takeMock.mockResolvedValue({ ok: false, mode: "block", reason: "HU-7 is pending and kj could not take it: offline" });
    const r = await reviewGateCommand({ config: { projectDir: dir }, flags: { check: true } });
    expect(takeMock).toHaveBeenCalledWith(expect.objectContaining({ card: expect.objectContaining({ id: "HU-7", status: "pending" }) }));
    expect(r).toMatchObject({ verdict: "rejected", reviewer: "card-first" });
    expect(r.issues[0].description).toMatch(/could not take it/);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});
