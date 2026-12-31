import { describe, expect, it } from "vitest";
import { boardGate } from "../../src/review/board-pending.js";

const pending = (card, pr) => ({ card, pr });
const gate = (cards, unavailable = false) => {
  const pruned = [];
  const run = (_cmd, args) => {
    if (args[0] === "issue") {
      if (unavailable) throw new Error("MARKER_GH_OFFLINE");
      const number = args[2];
      return JSON.stringify({ url: `https://github.com/example/repo/${number === "7" ? "pull" : "issues"}/${number}`, state: number === "7" ? "MERGED" : "OPEN", labels: number === "7" ? [] : [{ name: "kj:hu" }], assignees: [] });
    }
    if (args[0] === "pr" && args[1] === "list") return "[]";
    throw new Error("unavailable");
  };
  const result = boardGate({ sessionId: "s1", deps: { readState: () => ({ sessions: { s1: { pending_moves: cards } } }), run, prune: (sid, ids) => pruned.push([sid, ids]) } });
  return { result, pruned };
};
describe("HU-6370 board-sync", () => {
  it("prunes a pull request mistaken for a card and explains why", () => {
    const { result, pruned } = gate([pending("HU-7", 70)]);
    expect(result.blocking).toEqual([]); expect(pruned).toEqual([["s1", ["HU-7"]]]);
    expect(JSON.stringify(result)).toMatch(/HU-7/i); expect(JSON.stringify(result)).toMatch(/pull request/i);
  });
  it("still blocks a real card beside the pull request", () => {
    const { result, pruned } = gate([pending("HU-7", 70), pending("HU-8", 80)]);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-8"]); expect(pruned).toEqual([["s1", ["HU-7"]]]);
  });
  it("retains the pending when GitHub cannot classify it", () => {
    const { result, pruned } = gate([pending("HU-7", 70)], true);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7"]); expect(pruned).toEqual([]);
  });
});
