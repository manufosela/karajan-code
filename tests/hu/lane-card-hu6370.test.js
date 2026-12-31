import { afterEach, describe, expect, it, vi } from "vitest";
import { assertLaneCard } from "../../src/hu/lane-card.js";

afterEach(() => vi.restoreAllMocks());

describe("assertLaneCard (HU-6370)", () => {
  it.each(["HU-7-A", "HU-7"])("accepts HU-7-A-words when the board holds %s", async (id) => {
    await expect(assertLaneCard({ projectDir: "/tmp", slug: "HU-7-A-words", listCards: async () => [{ id }] })).resolves.toBeUndefined();
  });

  it.each([["HU-7-A-words", []], ["HU-7-B", [{ id: "HU-7-A" }]]])("refuses %s when its card is absent", async (slug, cards) => {
    await expect(assertLaneCard({ projectDir: "/tmp", slug, listCards: async () => cards })).rejects.toThrow(new RegExp(slug.startsWith("HU-7-A") ? "HU-7-A" : "HU-7-B", "i"));
  });

  it("accepts a board card named by the lane", async () => {
    const listCards = vi.fn(async () => [{ id: "HU-7", refs: [] }]);
    await expect(assertLaneCard({ projectDir: "/tmp", slug: "HU-7-words", listCards })).resolves.toBeUndefined();
    expect(listCards).toHaveBeenCalledWith("/tmp");
  });

  it("refuses an absent card and directs the user to create it", async () => {
    await expect(assertLaneCard({ projectDir: "/tmp", slug: "HU-7-words", listCards: async () => [] }))
      .rejects.toThrow(/HU-7.*no card.*kj hu add/i);
  });

  it.each(["bugfix-queue", "KJC-TSK-7-words"])("does not read the board for %s", async (slug) => {
    const listCards = vi.fn(async () => []);
    await assertLaneCard({ projectDir: "/tmp", slug, listCards });
    expect(listCards).not.toHaveBeenCalled();
  });

  it("warns with the card and cause when the board is unreadable", async () => {
    const warn = vi.fn();
    await expect(assertLaneCard({ projectDir: "/tmp", slug: "HU-7-words", listCards: async () => { throw new Error("MARKER_BOARD_OFFLINE"); }, warn })).resolves.toBeUndefined();
    expect(warn.mock.calls.flat().join(" ")).toMatch(/HU-7.*MARKER_BOARD_OFFLINE/i);
  });
});
