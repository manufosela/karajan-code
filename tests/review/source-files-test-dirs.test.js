import { describe, it, expect } from "vitest";
import { sourceFilesOf } from "../../src/review/tests-with-code.js";

describe("sourceFilesOf: test helpers (HU-5112)", () => {
  it.each([
    "apps/webviews/test/e2e-api-mock.ts",
    "apps/webviews/e2e/api-mock.ts",
    "pkg/__tests__/helper.js",
  ])("%s is test code, not source", (file) => {
    const res = sourceFilesOf({}, [file], new Set());
    expect(res.sources).toEqual([]);
    expect(res.hasTests).toBe(true);
  });

  it.each(["apps/web/src/a.ts", "src/contest/a.js", "apps/web/latest/a.ts", "apps/web/checks/helper.ts"])("%s stays source", (file) => {
    expect(sourceFilesOf({}, [file], new Set()).sources).toEqual([file]);
  });
});
