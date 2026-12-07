/**
 * KJC-TSK-0864: the coder reads the card, not just a sentence. A card kj
 * cannot read is passed through as a reference, never as silence.
 */
import { describe, expect, it, vi } from "vitest";

import { resolveCardContext } from "../../src/prompts/card-context.js";
import { findBoardHu } from "../../src/hu/board-lookup.js";
import { createGithubManager } from "../../src/hu/managers/github/index.js";

const hu = {
  id: "HU-42-0",
  title: "the panel is announced",
  description: "As a user I want the panel said out loud",
  status: "pending",
  acceptanceCriteria: "Given a declared panel\nWhen the session starts\nThen it is announced",
};

describe("resolveCardContext", () => {
  it("no reference, no context (nothing invented)", async () => {
    expect(await resolveCardContext({ projectDir: "/x", ref: null })).toBeNull();
    expect(await resolveCardContext({ projectDir: "/x", ref: "   " })).toBeNull();
  });

  it("a local HU brings its statement and its criteria as gherkin", async () => {
    const getHu = vi.fn(async () => hu);
    const card = await resolveCardContext({ projectDir: "/x", ref: hu.id, deps: { getHu } });
    expect(getHu).toHaveBeenCalledWith("/x", hu.id);
    expect(card).toMatchObject({ huId: hu.id, title: hu.title, external: false });
    expect(card.section).toContain("the panel is announced");
    expect(card.section).toContain("As a user I want the panel said out loud");
    expect(card.acceptanceTests).toEqual([{ type: "gherkin", content: hu.acceptanceCriteria }]);
  });

  // HU-3533: the tier the card was planned with, and a model set on the board, reach kj code.
  it("a card brings the tier it was planned with and the model set on the board", async () => {
    const getHu = vi.fn(async () => ({ id: "x-2", short_id: "HU-0008", title: "Tiered", status: "pending", complexity: { tier: "trivial", reason: "one line" }, coder_model: "haiku" }));
    expect(await resolveCardContext({ projectDir: "/x", ref: "HU-0008", deps: { getHu } })).toMatchObject({ tier: "trivial", coderModel: "haiku" });
    expect(await resolveCardContext({ projectDir: "/x", ref: hu.id, deps: { getHu: async () => hu } })).toMatchObject({ tier: null, coderModel: null });
  });

  // HU-3533: a shared board's card comes from its manager with tier: { level, reason }.
  it("a shared board's card brings the tier its manager keeps", async () => {
    const getHu = vi.fn(async () => ({ short_id: "HU-42", title: "Shared", status: "pending", tier: { level: "standard", reason: "a view" } }));
    expect(await resolveCardContext({ projectDir: "/x", ref: "HU-42", deps: { getHu } })).toMatchObject({ tier: "standard" });
  });

  // KJC-BUG-0454: the HU Board keeps criteria as a list and the scope apart.
  it("a board card brings its criteria list and its scope", async () => {
    const getHu = vi.fn(async () => ({ id: "x-1", short_id: "HU-0007", title: "Local card", status: "pending", acceptance_criteria: ["Given a", "Then b"], scope: "src/a.js" }));
    const card = await resolveCardContext({ projectDir: "/x", ref: "HU-0007", deps: { getHu } });
    expect(card).toMatchObject({ huId: "HU-0007", title: "Local card", external: false });
    expect(card.acceptanceTests).toEqual([{ type: "gherkin", content: "Given a\nThen b" }]);
    expect(card.section).toContain("Scope: src/a.js");
  });

  // HU-5497: Solomon reads the card's criteria AND its acceptance tests.
  it("a board card brings its own acceptance tests, normalised, apart from its criteria", async () => {
    const acceptanceTests = ["npm test", { type: "gherkin", content: "Then c" }, "  "];
    const getHu = vi.fn(async () => ({
      short_id: "HU-0009",
      title: "Tested",
      status: "pending",
      acceptance_criteria: ["Given a"],
      acceptance_tests: acceptanceTests,
    }));
    const card = await resolveCardContext({ projectDir: "/x", ref: "HU-0009", deps: { getHu } });
    expect(card.tests).toEqual([{ type: "shell", content: "npm test" }, { type: "gherkin", content: "Then c" }]);
    expect(card.acceptanceTests).toEqual([{ type: "gherkin", content: "Given a" }]);
  });

  // HU-5531: on the GitHub board the card is an issue: its tests are the Tests section kj hu add --tests wrote.
  it("a card of the GitHub board brings the tests of its issue's Tests section", async () => {
    const body = "## Acceptance criteria\n- Given a\n\n## Tests\n- npm test\n\nRef: KJC-TSK-0042\n\n<!-- kj:hu -->";
    const labels = [{ name: "kj:hu" }, { name: "kj:pending" }];
    const issues = [{ number: 12, title: "Shared", state: "OPEN", labels, assignees: [], body }];
    const run = vi.fn(async () => ({ exitCode: 0, stdout: JSON.stringify(issues) }));
    const lookup = {
      boardConfig: async () => ({ backend: "github", repo: "acme/app" }),
      manager: createGithubManager({ repo: "acme/app", run }),
      pinGhIdentity: () => {},
      cache: { list: async ({ list }) => ({ rows: await list() }) },
    };
    const getHu = (projectDir, ref) => findBoardHu(projectDir, ref, lookup);
    const card = await resolveCardContext({ projectDir: "/x", ref: "HU-12", deps: { getHu } });
    expect(run).toHaveBeenCalledWith("gh", expect.arrayContaining(["issue", "list"]));
    expect(card.tests).toEqual([{ type: "shell", content: "npm test" }]);
    expect(card.acceptanceTests).toEqual([{ type: "gherkin", content: "Given a" }]);
  });

  it("a local HU without criteria passes none rather than an empty test", async () => {
    const getHu = vi.fn(async () => ({ ...hu, acceptanceCriteria: "  " }));
    const card = await resolveCardContext({ projectDir: "/x", ref: hu.id, deps: { getHu } });
    expect(card.acceptanceTests).toBeNull();
  });

  it("an id kj does not own travels as a reference, flagged external", async () => {
    const getHu = vi.fn();
    const card = await resolveCardContext({ projectDir: "/x", ref: "KJC-TSK-0864", deps: { getHu } });
    expect(getHu).not.toHaveBeenCalled();
    expect(card).toMatchObject({ huId: "KJC-TSK-0864", external: true, acceptanceTests: null });
    expect(card.section).toMatch(/kj cannot read/);
    expect(card.section).toMatch(/ASK instead of guessing/);
  });

  it("a local id that does not exist fails loudly", async () => {
    const getHu = vi.fn(async () => { throw new Error("HU HU-9 not found"); });
    await expect(resolveCardContext({ projectDir: "/x", ref: "HU-9", deps: { getHu } })).rejects.toThrow(/not found/);
  });
});
