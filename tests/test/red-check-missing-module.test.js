// HU-5571: red-check counts a test statically importing a missing relative project module as red (naming it) and keeps all other load failures as errors.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classify } from "../../src/test/red-check.js";

const VITEST_BIN = resolve("node_modules/.bin/vitest");
let root, exitCode, report;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-red-missing-")));
  const put = (p, t) => { mkdirSync(join(root, p, ".."), { recursive: true }); writeFileSync(join(root, p), t); };
  put("package.json", JSON.stringify({ type: "module" }));
  put("src/throws.js", 'throw new Error("MARKER_IMPORT_BOOM");\n');
  const fixtures = {
    "tests/missing-rel.test.js": 'import { expect, it } from "vitest"; import { greet } from "../src/new-feature.js"; it("x", () => expect(greet()).toBe("MARKER_OK"));\n',
    "tests/missing-nested.test.js": 'import { expect, it } from "vitest"; import { widget } from "../src/nested/widget.js"; it("x", () => expect(widget()).toBe("MARKER_OK"));\n',
    "tests/red-assert.test.js": 'import { expect, it } from "vitest"; it("x", () => expect(1).toBe(2));\n',
    "tests/green.test.js": 'import { expect, it } from "vitest"; it("x", () => expect(1).toBe(1));\n',
    "tests/syntax.test.js": 'import { expect, it } from "vitest"; const broken = (((;\n',
    "tests/missing-pkg.test.js": 'import { expect, it } from "vitest"; import pkg from "nonexistent-pkg-hu5571"; it("x", () => expect(pkg).toBeDefined());\n',
    "tests/missing-scoped-pkg.test.js": 'import { expect, it } from "vitest"; import pkg from "@missing-hu5571/pkg"; it("x", () => expect(pkg).toBeDefined());\n',
    "tests/outside.test.js": 'import { expect, it } from "vitest"; import { out } from "../../outside-hu5571.js"; it("x", () => expect(out).toBeDefined());\n',
    "tests/outside-prefix.test.js": `import { expect, it } from "vitest"; import { out } from "../../${basename(root)}-outside/mod.js"; it("x", () => expect(out).toBeDefined());\n`,
    "tests/throws.test.js": 'import { expect, it } from "vitest"; import "../src/throws.js"; it("x", () => expect(1).toBe(1));\n',
  };
  Object.entries(fixtures).forEach(([p, t]) => put(p, t));
  const outFile = join(root, "report.json");
  exitCode = spawnSync(VITEST_BIN, ["run", "--reporter=json", `--outputFile=${outFile}`, ...Object.keys(fixtures)], { cwd: root, encoding: "utf8" }).status;
  report = JSON.parse(readFileSync(outFile, "utf8"));
});
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

describe("classify with missing project modules (HU-5571)", () => {
  it("counts a test statically importing a missing relative project module as red and names the missing module", () => {
    const direct = classify({ exitCode, report, files: ["tests/missing-rel.test.js"], root });
    const nested = classify({ exitCode, report, files: ["tests/missing-nested.test.js"], root });
    expect([direct.verdict, nested.verdict]).toEqual(["red", "red"]);
    expect(direct.reason).toContain("src/new-feature.js");
    expect(nested.reason).toContain("src/nested/widget.js");
  });
  it("judges each file independently when a missing-module red file is paired with red, green, or broken files", () => {
    const withRed = classify({ exitCode, report, files: ["tests/red-assert.test.js", "tests/missing-rel.test.js"], root });
    const withGreen = classify({ exitCode, report, files: ["tests/missing-rel.test.js", "tests/green.test.js"], root });
    const withBroken = classify({ exitCode, report, files: ["tests/missing-rel.test.js", "tests/syntax.test.js"], root });
    expect([withRed.verdict, withGreen.verdict, withBroken.verdict]).toEqual(["red", "green", "error"]);
    expect(withRed.reason).toContain("src/new-feature.js");
  });
  it.each([
    ["syntax error", "tests/syntax.test.js"], ["missing node_modules package", "tests/missing-pkg.test.js"],
    ["missing scoped node_modules package", "tests/missing-scoped-pkg.test.js"], ["relative import outside the project", "tests/outside.test.js"],
    ["relative import matching root prefix outside the project", "tests/outside-prefix.test.js"], ["existing module that throws on import", "tests/throws.test.js"],
  ])("keeps verdict error when a test fails to load due to %s", (_label, file) => {
    const result = classify({ exitCode, report, files: [file], root });
    expect(result.verdict).toBe("error");
    expect(result.reason).toContain("failed to run");
  });
});
