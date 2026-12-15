import { describe, it, expect } from "vitest";
import config from "../../eslint.config.js";

const ignoredPaths = config
  .filter((block) => Array.isArray(block.ignores))
  .flatMap((block) => block.ignores);

describe("eslint ignores the vendored three.js bundles of kj stage", () => {
  it("ignores the film's copy (ADR 0046)", () => {
    expect(ignoredPaths).toContain("packages/hu-board/public/stage/three.min.js");
  });

  it("ignores the stage's own bundle (ADR 0082)", () => {
    expect(ignoredPaths).toContain("packages/hu-board/public/stage/three-stage.min.js");
  });
});
