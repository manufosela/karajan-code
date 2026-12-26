// HU-6171: a finding with no category that only names an author (or authorOf) is not counted as a security finding.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prCommand } from "../../src/commands/pr.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { securityReason } from "../../src/review/solomon-arbitration.js";
import { CARD, SRC, mkLaunch, mkThread, roleFn, setupPrCycleFixture } from "../_helpers/pr-cycle-fixture.js";

describe("HU-6171: securityReason treats author words as non-security while preserving auth and other security terms", () => {
  it.each([
    ["missing category, author in description", { id: "F1", description: "Check the author of the change" }],
    ["null category, authors in description", { category: null, id: "F1", description: "List all authors on the header" }],
    ["blank category, authored in description", { category: "   ", id: "F1", description: "Originally authored by the contributor" }],
    ["empty category, authoring in description", { category: "", id: "F1", description: "Avoid authoring duplicate entries" }],
    ["missing category, coauthor in description", { id: "F1", description: "Preserve coauthor trailer formatting" }],
    ["missing category, authorOf in description", { id: "F1", description: "Guard null input in authorOf before reading property" }],
    ["missing category, author in id", { id: "author-check", description: "Missing fallback value" }],
    ["null category, authorOf in id", { category: null, id: "authorOf", description: "Returns null on empty input" }],
    ["blank category, coauthor in id", { category: "", id: "coauthor-format", description: "Keep line breaks consistent" }],
  ])("returns null for uncategorized finding naming only author terms (%s)", (_label, issue) => {
    expect(securityReason(issue)).toBeNull();
  });

  it.each([
    "auth",
    "authn",
    "authz",
    "OAuth",
    "authentication",
    "authenticated",
    "authorization",
    "authorize",
    "unauthorized",
    "authority",
    "authToken",
    "requireAuth",
  ])("returns a matches reason for uncategorized finding containing %s", (term) => {
    expect(securityReason({ id: "F1", description: `Missing check around ${term} handler` })).toMatch(/^matches "/);
    expect(securityReason({ category: null, id: term, description: "Check missing" })).toMatch(/^matches "/);
    expect(securityReason({ category: "  ", id: "F2", description: `Uses ${term}` })).toMatch(/^matches "/);
  });

  it.each([
    ["authorOf and authToken", { id: "F1", description: "authorOf uses authToken without validation" }],
    ["coauthor and password", { category: null, id: "coauthor", description: "coauthor entry leaks password in trace" }],
    ["author in id and injection in description", { category: "", id: "author", description: "author query allows SQL injection" }],
  ])("stays fail-closed when author text also includes a security term (%s)", (_label, issue) => {
    expect(securityReason(issue)).toMatch(/^matches "/);
  });

  it("returns category security when category is security even if text only names the author", () => {
    expect(securityReason({ category: "security", id: "F1", description: "the author of the commit" })).toBe("category security");
    expect(securityReason({ category: " Security ", id: "author", description: "authorOf the commit" })).toBe("category security");
  });

  it.each([
    "SQL injection risk",
    "stored xss vector",
    "missing csrf guard",
    "exposed secret value",
    "hardcoded credential",
    "plaintext password",
    "avoid token leak",
    "weak crypt algorithm",
    "stale session state",
    "forgot to sanitize input",
    "path traversal bug",
    "remote rce vector",
    "allows remote code execution",
  ])("keeps matching other SECURITY_PATTERN terms (%s)", (phrase) => {
    expect(securityReason({ id: "F1", description: phrase })).toMatch(/^matches "/);
  });
});

describe("HU-6171: kj pr --card <id> --cycle resolves fixed thread quoting authorOf", () => {
  let fx;
  beforeEach(async () => { fx = await setupPrCycleFixture(); });
  afterEach(() => { fx.cleanup(); });

  it("resolves an open uncategorized thread quoting authorOf after a pushed approved fix instead of leaving it open as security", async () => {
    await fx.commitApproved("feat: MARKER_AUTHOR_OF_BASE", { [SRC]: "export const authorOf = (item) => item.author;\n" });
    fx.openPrFixture([
      mkThread("PRRT_6162", SRC, { body: "Guard against null in `authorOf` before reading `item.author`." }),
    ]);

    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: mkLaunch() } });
    await fx.commitApproved("fix: MARKER_AUTHOR_OF_GUARD", { [SRC]: "export const authorOf = (item) => item?.author ?? null;\n" }, ["PRRT_6162"]);

    const res = await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: mkLaunch() } });
    const ev = readCardEvents(fx.repo, CARD).at(-1);
    const ghState = fx.readFx();

    expect(res.threads).toMatchObject({ answered: 1, resolved: 1, open: [] });
    expect(ghState.threads[0].isResolved).toBe(true);
    expect(ev).toMatchObject({ stop: "done", next: null });
    expect(ev.reason).not.toMatch(/security finding/i);
  });
});
