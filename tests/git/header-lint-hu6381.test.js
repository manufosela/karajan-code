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
    expect(findCommitlintConfig(read)).toBe("commitlint.config.js");
    expect(findCommitlintConfig(read, (text) => text.includes("MARKER_MANAGED"))).toBe(".commitlintrc.json");
  });

  it("finds package.json configuration and returns null when none exists", () => {
    expect(findCommitlintConfig(reader({ "package.json": '{"commitlint":{"rules":{}}}' }))).toBe("package.json (commitlint)");
    expect(findCommitlintConfig(reader({ "package.json": "{ invalid" }))).toBeNull();
  });
});

describe("headerLint", () => {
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

  it("matches commitlint's subject case and default ignores", () => {
    put(".commitlintrc.json", config());
    const judge = headerLint(dir);
    expect(judge.judge("feat: API responses are cached").join(" ")).toContain("subject-case");
    expect(judge.judge("feat: iOS build")).toEqual([]);
    for (const header of ["Revert the cache change", "reapply x", "Merged PR 12: title"]) expect(judge.judge(header)).toEqual([]);
    expect(judge.judge("Merge the helpers").join(" ")).toContain("type-empty");
  });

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
