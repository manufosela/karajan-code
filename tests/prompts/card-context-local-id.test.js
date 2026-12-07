// HU-5537: the id of a local HU is read from the board whatever its shape; without `local` it stays a reference.
import { describe, expect, it, vi } from "vitest";
import { resolveCardContext } from "../../src/prompts/card-context.js";

const hu = { id: "hu_l_001", short_id: "HU-0007", title: "Linked", status: "running", acceptance_criteria: ["AC one"] };

describe("resolveCardContext with a local HU id (HU-5537)", () => {
  it("reads the HU when the caller says the id is local", async () => {
    const getHu = vi.fn(async () => hu);
    const context = await resolveCardContext({ projectDir: "/p", ref: hu.id, local: true, deps: { getHu } });
    expect(getHu).toHaveBeenCalledWith("/p", hu.id);
    expect(context).toMatchObject({ huId: "HU-0007", external: false, acceptanceTests: [{ type: "gherkin", content: "AC one" }] });
  });

  it("keeps the same id as an external reference by default", async () => {
    const getHu = vi.fn();
    const context = await resolveCardContext({ projectDir: "/p", ref: hu.id, deps: { getHu } });
    expect(getHu).not.toHaveBeenCalled();
    expect(context.external).toBe(true);
  });
});
