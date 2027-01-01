import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { headerLint } from "../../src/git/header-lint.js";
import { findCommitlintConfig } from "../../src/gates/project-conventions.js";

let dir;
const put = (file, contents) => {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
};
const config = (rules = {}, extendsList = ["@commitlint/config-conventional"]) =>
  JSON.stringify({ extends: extendsList, rules });
const reader = (files) => (path) => {
  if (Object.hasOwn(files, path)) return files[path];
  throw new Error("missing file");
};

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-header-hu6381-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("findCommitlintConfig", () => {
  it("finds a standalone config and can skip one by content", () => {
    const read = reader({ "commitlint.config.js": "MARKER_MANAGED", ".commitlintrc.json": "{}" });
    expect(findCommitlintConfig(read)).toBe(".commitlintrc.json");
    expect(findCommitlintConfig(read, (text) => text === "{}")).toBe("commitlint.config.js");
  });

  it.each([
    ["package.json", '{"commitlint":{"rules":{}}}', "package.json (commitlint)", ".commitlintrc"],
    ["package.yaml", "commitlint:\n  rules: {}\n", "package.yaml (commitlint)", ".commitlintrc"],
    [".commitlintrc.yaml", "rules: {}", ".commitlintrc.yaml", ".commitlintrc.yml"],
    [".commitlintrc.mjs", "export default {}", ".commitlintrc.mjs", "commitlint.config.js"],
    ["commitlint.config.mjs", "export default {}", "commitlint.config.mjs", ".commitlintrc.ts"],
    [".commitlintrc.cts", "module.exports = {}", ".commitlintrc.cts", "commitlint.config.ts"],
  ])("prefers %s in commitlint search order", (first, contents, expected, second) => {
    expect(findCommitlintConfig(reader({ [first]: contents, [second]: "{}" }))).toBe(expected);
  });

  it.each(["package.json", "package.yaml", ".commitlintrc"])("passes over %s without config", (file) => {
    const contents = file === "package.json" ? '{}' : file === "package.yaml" ? "name: example" : "";
    expect(findCommitlintConfig(reader({ [file]: contents, "commitlint.config.js": "{}" }))).toBe("commitlint.config.js");
  });

  it.each([
    ...[".commitlintrc", ".commitlintrc.yaml", ".commitlintrc.yml"].flatMap((file) =>
      ["# comment only\n", "---\n", "null\n"].map((contents) => [file, contents])),
    [".commitlintrc.json", "null"],
  ])("passes over %s containing %j to find the next config", (file, contents) => {
    expect(findCommitlintConfig(reader({ [file]: contents, "commitlint.config.js": "{}" }))).toBe("commitlint.config.js");
  });

  it.each([
    ["package.json", '{"commitlint":false}'],
    ["package.yaml", "commitlint: false\n"],
  ])("stops at a false commitlint key in %s", (file, contents) => {
    expect(findCommitlintConfig(reader({ [file]: contents, ".commitlintrc.yml": "rules: {}" }))).toBe(`${file} (commitlint)`);
  });

  it("finds package.json configuration and returns null when none exists", () => {
    expect(findCommitlintConfig(reader({ "package.json": '{"commitlint":{"rules":{}}}' }))).toBe("package.json (commitlint)");
    expect(findCommitlintConfig(reader({ "package.json": "{ invalid" }))).toBeNull();
  });
});

describe("headerLint", () => {
  it.each([
    ["package.json", '{"commitlint":false}'],
    ["package.yaml", "commitlint: false\n"],
  ])("reports the false config in %s as unread without applying a later config", (file, contents) => {
    put(file, contents);
    put(".commitlintrc.yml", "extends: ['@commitlint/config-conventional']\n");
    const judge = headerLint(dir);
    expect(judge.config).toBe(`${file} (commitlint)`);
    expect(judge.unread).toContain(file);
    expect(judge.unread).toMatch(/read|check/i);
    expect(judge.judge("MARKER arbitrary header")).toEqual([]);
  });

  it.each([
    ["other: good subject", "type-enum"],
    ["feat: Uppercase subject", "subject-case"],
    ["feat: ending.", "subject-full-stop"],
    [`feat: ${"a".repeat(101)}`, "header-max-length"],
  ])("reports the broken preset rule for %s", (header, rule) => {
    put(".commitlintrc.json", config());
    const judge = headerLint(dir);
    expect(judge.config).toBe(".commitlintrc.json");
    expect(judge.judge(header).join(" ")).toContain(rule);
  });

  it("accepts a header satisfying the preset", () => {
    put(".commitlintrc.json", config());
    expect(headerLint(dir).judge("feat(cycle): handle returned tests")).toEqual([]);
  });

  it.each(["feat(): support empty scope", "feat:  support two spaces", "feat(a(b)c): nested parentheses"])(
    "accepts commitlint-compatible header %s", (header) => {
      put(".commitlintrc.json", config());
      expect(headerLint(dir).judge(header)).toEqual([]);
    },
  );

  it.each([
    ["feat:no space", ["type-empty", "subject-empty"]],
    ["feat(): Uppercase", ["subject-case"]],
    ["feat:  Uppercase", ["subject-case"]],
    ["feat:   ", ["header-trim"]],
  ])("reports commitlint parser rules for %s", (header, rules) => {
    put(".commitlintrc.json", config());
    const problems = headerLint(dir).judge(header).join(" ");
    for (const rule of rules) expect(problems).toContain(rule);
  });

  it("uses the default parser without the conventional preset", () => {
    put(".commitlintrc.json", JSON.stringify({ rules: { "type-empty": [2, "never"] } }));
    const judge = headerLint(dir);
    expect(judge.judge("feat!: x").join(" ")).toContain("type-empty");
    expect(judge.judge("feat: x")).toEqual([]);
  });

  it("uses the conventional parser with the preset", () => {
    put(".commitlintrc.json", config());
    expect(headerLint(dir).judge("feat!: x")).toEqual([]);
  });

  it.each([
    ["package.json", JSON.stringify({ commitlint: { extends: ["@commitlint/config-conventional"], rules: { "type-enum": [2, "always", ["card"]] } } })],
    ["package.yaml", "commitlint:\n  extends:\n    - '@commitlint/config-conventional'\n  rules:\n    type-enum: [2, always, [card]]\n"],
  ])("uses the config in %s before a JavaScript config", (file, contents) => {
    put(file, contents);
    put("commitlint.config.js", "export default {};");
    const judge = headerLint(dir);
    expect(judge.unread).toBe("");
    expect(judge.judge("feat: subject").join(" ")).toContain("type-enum");
    expect(judge.judge("card: subject")).toEqual([]);
  });

  it("matches commitlint's subject case and default ignores", () => {
    put(".commitlintrc.json", config());
    const judge = headerLint(dir);
    expect(judge.judge("feat: API responses are cached").join(" ")).toContain("subject-case");
    expect(judge.judge("feat: iOS build")).toEqual([]);
    for (const header of ["Revert the cache change", "reapply x", "Merged PR 12: title"]) expect(judge.judge(header)).toEqual([]);
    expect(judge.judge("Merge the helpers").join(" ")).toContain("type-empty");
  });

  it.each([
    ["feat: valid ", "header-trim"],
    ["Revert ", "type-empty"],
    ["Merge branch ", "type-empty"],
    ["\nRevert x", "type-empty"],
    [" chore: 1.2.3", "header-trim"],
  ])("judges whitespace in %j using %s", (message, rule) => {
    put(".commitlintrc.json", config());
    expect(headerLint(dir).judge(message).join(" ")).toContain(rule);
  });

  it.each(["", "  \n  ", "feat: valid\r", "chore: 1.2.3 \n\nbody"]) (
    "accepts or ignores message %j", (message) => {
      put(".commitlintrc.json", config());
      expect(headerLint(dir).judge(message)).toEqual([]);
    },
  );

  it.each(["project", "conventional", "free"])("reports a missing config for %s only when needed", (convention) => {
    const judge = headerLint(dir, convention);
    if (convention === "project") expect(judge.unread).toMatch(/config.*(none|no |not found)|finds none/i);
    else expect(judge.unread).toBe("");
  });

  it.each([
    [false, false],
    [true, true],
    ["false", true],
  ])("handles defaultIgnores %s for normally ignored headers", (defaultIgnores, ignored) => {
    put(".commitlintrc.json", JSON.stringify({ extends: ["@commitlint/config-conventional"], defaultIgnores }));
    const judge = headerLint(dir);
    const headers = [
      "fixup! feat: handle changes",
      "squash! feat: handle changes",
      "amend! feat: handle changes",
      'Revert "feat: handle changes"',
      "Merge branch 'feature'",
    ];
    for (const header of headers) {
      if (ignored) expect(judge.judge(header)).toEqual([]);
      else expect(judge.judge(header).join(" ")).toContain("type-empty");
    }
    if (typeof defaultIgnores === "boolean") expect(judge.unread).toBe("");
    else expect(judge.unread).toContain("defaultIgnores");
  });

  it("honors overrides and does not reject disabled or warning rules", () => {
    put(".commitlintrc.json", config({ "type-enum": [2, "always", ["card"]], "header-max-length": [2, "always", 20], "subject-case": [0], "subject-full-stop": [1, "never", "."] }));
    const judge = headerLint(dir);
    expect(judge.judge("card: Uppercase.")).toEqual([]);
    expect(judge.judge("feat: lowercase").join(" ")).toContain("type-enum");
    expect(judge.judge("card: a long subject exceeding the limit").join(" ")).toContain("header-max-length");
  });

  it.each([
    ["commitlint.config.ts", "export default {};", /execute/i],
    [".commitlintrc.json", "{ invalid", /read/i],
  ])("reports unread config %s without rejecting an unknown header", (file, contents, reason) => {
    put(file, contents);
    const judge = headerLint(dir);
    expect(judge.unread).toContain(file);
    expect(judge.unread).toMatch(reason);
    expect(judge.judge("MARKER arbitrary header")).toEqual([]);
  });

  it("reports an unknown preset while applying readable rules", () => {
    put(".commitlintrc.json", config({ "type-enum": [2, "always", ["card"]] }, ["MARKER_UNKNOWN_PRESET"]));
    const judge = headerLint(dir);
    expect(judge.unread).toContain(".commitlintrc.json");
    expect(judge.unread).toContain("MARKER_UNKNOWN_PRESET");
    expect(judge.judge("feat: subject").join(" ")).toContain("type-enum");
    expect(judge.judge("card: Uppercase.")).toEqual([]);
  });

  it("uses the installed commitlint verdict", () => {
    put(".commitlintrc.json", config());
    put("node_modules/.bin/commitlint", "#!/bin/sh\necho 'MARKER_COMMITLINT_RULE' >&2\nexit 1\n");
    chmodSync(join(dir, "node_modules/.bin/commitlint"), 0o755);
    expect(headerLint(dir).judge("feat: valid subject").join(" ")).toContain("MARKER_COMMITLINT_RULE");
  });

  it("applies no new rule when there is no config or installed commitlint", () => {
    const judge = headerLint(dir);
    expect(judge.config).toBeNull();
    expect(judge.judge("MARKER arbitrary header")).toEqual([]);
  });
});
