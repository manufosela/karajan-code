import { describe, expect, it } from "vitest";
import { boardGate } from "../../src/review/board-pending.js";

const pending = (card, pr) => ({ card, pr });
const gate = (cards, unavailable = false, localCards = [], issueOverride) => {
  const pruned = [];
  const run = (_cmd, args) => {
    if (args[0] === "issue") {
      if (unavailable) throw new Error("MARKER_GH_OFFLINE");
      if (issueOverride) return JSON.stringify(issueOverride);
      const number = args[2];
      return JSON.stringify({ url: `https://github.com/example/repo/${number === "7" ? "pull" : "issues"}/${number}`, state: number === "7" ? "MERGED" : "OPEN", labels: number === "7" ? [] : [{ name: "kj:hu" }], assignees: [] });
    }
    if (args[0] === "pr" && args[1] === "list") return "[]";
    throw new Error("unavailable");
  };
  const result = boardGate({ sessionId: "s1", localCards, deps: { readState: () => ({ sessions: { s1: { pending_moves: cards } } }), run, prune: (sid, ids) => pruned.push([sid, ids]) } });
  return { result, pruned };
};
describe("HU-6370 board-sync", () => {
  it.each([[[]], [["HU-7-B"]]])("prunes split pending HU-7-A when local cards are %s", (localCards) => {
    const { result, pruned } = gate([pending("HU-7-A", 70)], false, localCards);
    expect(result.blocking).toEqual([]); expect(pruned).toEqual([["s1", ["HU-7-A"]]]);
  });
  it.each([[["HU-7-A"]], [["HU-7"]], [["HU-0007"]], [null]])("keeps split pending HU-7-A when local cards are %s", (localCards) => {
    const { result, pruned } = gate([pending("HU-7-A", 70)], false, localCards);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7-A"]); expect(pruned).toEqual([]);
  });
  it("keeps a split card when its parent issue is closed and done", () => {
    const issue = { url: "https://github.com/example/repo/issues/7", state: "CLOSED", labels: [{ name: "kj:done" }], assignees: [] };
    const { result, pruned } = gate([pending("HU-7-A", 70)], false, [], issue);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7-A"]); expect(pruned).toEqual([]);
  });
  it("keeps a pull request pending when localCards is omitted", () => {
    const pruned = [];
    const run = (_cmd, args) => args[0] === "issue" ? JSON.stringify({ url: "https://github.com/example/repo/pull/7", state: "MERGED", labels: [], assignees: [] }) : "[]";
    const result = boardGate({ sessionId: "s1", deps: { readState: () => ({ sessions: { s1: { pending_moves: [pending("HU-7", 70)] } } }), run, prune: (sid, ids) => pruned.push([sid, ids]) } });
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7"]); expect(pruned).toEqual([]);
  });
  it.each([[["HU-7"]], [["hu-7"]], [["HU-0007"]], [null]])("keeps a possible local card with localCards %s", (localCards) => {
    const { result, pruned } = gate([pending("HU-7", 70)], false, localCards);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7"]); expect(pruned).toEqual([]);
  });
  it("prunes the pull request when local plans hold a different card", () => {
    const { result, pruned } = gate([pending("HU-7", 70)], false, ["HU-9"]);
    expect(result.blocking).toEqual([]); expect(pruned).toEqual([["s1", ["HU-7"]]]);
  });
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
