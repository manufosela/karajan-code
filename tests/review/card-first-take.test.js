// KJC-TSK-1885 (ADR 0073): the review takes the branch's card while it is still pending, or blocks.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkCardFirst, takeIfPending } from "../../src/review/card-first.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { generatePlanId } from "../../src/plan/plan-id.js";

let dir;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-cf-take-"));
  await savePlan(dir, {
    version: 2, planId: generatePlanId(), name: "backlog", task: "t", status: "ready", createdAt: new Date().toISOString(),
    hus: [
      { id: "hu_p_001", short_id: "HU-7", title: "Pending", status: "pending", external_ref: "KJC-TSK-9" },
      { id: "hu_p_002", short_id: "HU-8", title: "Running", status: "running" },
    ],
  });
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe("checkCardFirst says which card passed and in what state", () => {
  it("a pending card passes with its status and its HU id, also when the branch names its replica", async () => {
    expect(await checkCardFirst({ projectDir: dir, branch: "feat/HU-7-x" })).toMatchObject({ ok: true, ref: "HU-7", id: "hu_p_001", status: "pending" });
    expect(await checkCardFirst({ projectDir: dir, branch: "feat/KJC-TSK-9-x" })).toMatchObject({ ok: true, ref: "KJC-TSK-9", id: "hu_p_001", status: "pending" });
    expect(await checkCardFirst({ projectDir: dir, branch: "feat/HU-8-x" })).toMatchObject({ ok: true, id: "hu_p_002", status: "running" });
  });

  // Codex on #5429: a short id can repeat between plans; the canonical id is the one kj hu take resolves alone.
  it("gives the canonical id, so a short id repeated in another plan does not make the take ambiguous", async () => {
    await savePlan(dir, { version: 2, planId: generatePlanId(), name: "other", task: "t", status: "ready", createdAt: new Date().toISOString(),
      hus: [{ id: "hu_q_001", short_id: "HU-7", title: "Twin", status: "done" }] });
    expect(await checkCardFirst({ projectDir: dir, branch: "feat/KJC-TSK-9-x" })).toMatchObject({ ok: true, id: "hu_p_001", status: "pending" });
  });
});

describe("takeIfPending", () => {
  const config = { projectDir: "/p" };
  it("takes a pending card with kj hu take by its HU id, and the gate passes", async () => {
    const hu = vi.fn(async () => ({ taken: true }));
    const card = { ok: true, mode: "pass", ref: "KJC-TSK-9", id: "HU-7", status: "pending" };
    expect(await takeIfPending({ config, card, hu })).toMatchObject({ ok: true, mode: "pass", status: "running" });
    expect(hu).toHaveBeenCalledWith(expect.objectContaining({ config, action: "take", args: ["HU-7"] }));
  });

  it("a pending card kj cannot take blocks the gate with the reason", async () => {
    const hu = vi.fn(async () => { throw new Error("HU-7 is held by ana"); });
    const r = await takeIfPending({ config, card: { ok: true, mode: "pass", ref: "HU-7", id: "HU-7", status: "pending" }, hu });
    expect(r).toMatchObject({ ok: false, mode: "block" });
    expect(r.reason).toMatch(/HU-7 is pending and kj could not take it: HU-7 is held by ana/);
  });

  it("a running card, a failed check or an exemption are left as they are", async () => {
    const hu = vi.fn();
    for (const card of [{ ok: true, mode: "pass", id: "HU-8", status: "running" }, { ok: false, mode: "block", reason: "x" }, { ok: true, mode: "exempt" }]) {
      expect(await takeIfPending({ config, card, hu })).toBe(card);
    }
    expect(hu).not.toHaveBeenCalled();
  });
});
