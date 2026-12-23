import { describe, expect, it } from "vitest";
import { classify } from "../../src/test/red-check.js";

const files = ["tests/a.test.js", "tests/b.test.js"];
const entry = (file) => ({ name: `/p/${file}`, status: "passed", assertionResults: [{ status: "passed" }] });
const judge = (reported, proveGreen) => classify({ runner: "vitest", exitCode: 0, root: "/p", files, report: { testResults: reported.map(entry) }, proveGreen });

describe("prove green from a vitest report", () => {
  it("is green when every file has a passing test", () => {
    expect(judge(files, true).verdict).toBe("green");
  });
  it("is not green when a file is missing", () => {
    expect(judge([files[0]], true).verdict).not.toBe("green");
  });
  it("keeps the existing exit-zero behavior without proveGreen", () => {
    expect(judge([files[0]], false).verdict).toBe("green");
  });
});
