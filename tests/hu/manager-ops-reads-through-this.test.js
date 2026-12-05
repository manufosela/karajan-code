// KJC-TSK-1886 (ADR 0073): the default held check reads through the manager it is called on,
// so a manager derived with a list already read reuses that read.
import { describe, it, expect, vi } from "vitest";
import { withManagerDefaults } from "../../src/hu/manager-ops.js";

const contractOnly = (row) => ({ list: vi.fn(async () => [row]), move: async () => {}, claim: async () => {} });

describe("the default assertNotHeld", () => {
  it("reads the list of the manager it is called on", async () => {
    const raw = contractOnly({ short_id: "T-1", status: "pending", claimed_by: null });
    const manager = withManagerDefaults(raw);
    const read = [{ short_id: "T-1", status: "running", claimed_by: "bob" }];
    const derived = Object.assign(Object.create(manager), { list: async () => read });
    await expect(derived.assertNotHeld("T-1", "ana")).rejects.toMatchObject({ name: "HuClaimedError" });
    expect(raw.list).not.toHaveBeenCalled();
  });

  it("still lets the holder, or a card nobody runs, through", async () => {
    const own = withManagerDefaults(contractOnly({ short_id: "T-1", status: "running", claimed_by: "ana" }));
    await expect(own.assertNotHeld("T-1", "ana")).resolves.toBeUndefined();
    const free = withManagerDefaults(contractOnly({ short_id: "T-1", status: "pending", claimed_by: "bob" }));
    await expect(free.assertNotHeld("T-1", "ana")).resolves.toBeUndefined();
  });
});
