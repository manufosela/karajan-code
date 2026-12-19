import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

describe("hu-board public globals in eslint.config.js", () => {
  it("declares jsArg so classic scripts using it raise no no-undef", async () => {
    const eslint = new ESLint();
    const [result] = await eslint.lintFiles(["packages/hu-board/public/utils/story-detail-view.js"]);
    const undef = result.messages.filter((m) => m.ruleId === "no-undef");
    expect(undef).toEqual([]);
  }, 60000);
});
