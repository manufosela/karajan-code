import { describe, expect, it } from "vitest";
import { commitlintIn } from "../../src/gates/project-conventions.js";

describe("commitlintIn", () => {
  it("reads the complete standalone JSON config including preset and overrides", () => {
    const text = JSON.stringify({ extends: ["@commitlint/config-conventional"], rules: { "type-enum": [2, "always", ["feat"]], "header-max-length": [2, "always", 80] } });
    expect(commitlintIn(".commitlintrc.json", text)).toEqual({ extends: ["@commitlint/config-conventional"], rules: { "type-enum": [2, "always", ["feat"]], "header-max-length": [2, "always", 80] } });
  });

  it.each([".commitlintrc", ".commitlintrc.yaml", ".commitlintrc.yml"])("reads a standalone YAML config from %s", (file) => {
    const text = "extends: ['@commitlint/config-conventional']\nrules:\n  subject-case: [0]\n";
    expect(commitlintIn(file, text)).toEqual({ extends: ["@commitlint/config-conventional"], rules: { "subject-case": [0] } });
  });

  it.each([
    ["package.json", '{"name":"MARKER_PACKAGE","commitlint":{"rules":{"subject-full-stop":[1]}}}'],
    ["package.yaml", "name: MARKER_PACKAGE\ncommitlint:\n  rules:\n    subject-full-stop: [1]\n"],
  ])("extracts only the commitlint field from %s", (file, text) => {
    expect(commitlintIn(file, text)).toEqual({ rules: { "subject-full-stop": [1] } });
  });

  it.each([["package.json", '{"name":"MARKER_PACKAGE"}'], ["package.yaml", "name: MARKER_PACKAGE\n"]])(
    "returns undefined when %s has no commitlint field", (file, text) => {
      expect(commitlintIn(file, text)).toBeUndefined();
    },
  );

  it.each([[".commitlintrc.json", "{ invalid"], [".commitlintrc.yaml", "rules: [unterminated"]])(
    "throws when %s cannot be parsed", (file, text) => {
      expect(() => commitlintIn(file, text)).toThrow();
    },
  );
});
