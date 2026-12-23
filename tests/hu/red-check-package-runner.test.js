import { describe, expect, it } from "vitest";
import { packageRunner } from "../../src/test/red-check.js";

const files = ["tests/feature.test.js", "-other.test.js"];
const report = "/tmp/MARKER_REPORT.jsonl";
const noConfig = () => false;

describe("packageRunner (HU-6060)", () => {
  it("selects node:test and passes the package-relative files and report", () => {
    const runner = packageRunner({ scripts: { test: "node --test" } }, noConfig, files, report);
    expect(runner).toMatchObject({ name: "node-test", command: "node" });
    expect(runner.args).toEqual(expect.arrayContaining(["--test", `--test-reporter-destination=${report}`, "tests/feature.test.js", "./-other.test.js"]));
    expect(runner.args.some((arg) => arg.startsWith("--test-reporter="))).toBe(true);
  });

  it.each(["dependencies", "devDependencies"])("keeps declared vitest ahead of node:test in %s", (section) => {
    const pkg = { [section]: { vitest: "^4" }, scripts: { test: "node --test" } };
    expect(packageRunner(pkg, noConfig, files, report)).toEqual({ name: "vitest", command: "npx", args: ["vitest", "run", "--reporter=json", `--outputFile=${report}`, "tests/feature.test.js", "./-other.test.js"] });
  });

  it("keeps configured vitest ahead of node:test", () => {
    const runner = packageRunner({ scripts: { test: "node --test" } }, (name) => name === "vitest.config.ts", files, report);
    expect(runner).toMatchObject({ name: "vitest", command: "npx", args: expect.arrayContaining(["vitest", "tests/feature.test.js"]) });
  });

  it.each([{ }, { devDependencies: { jest: "^29", mocha: "^10" } }])("returns null when the package has no runner of its own", (pkg) => {
    expect(packageRunner(pkg, noConfig, files, report)).toBeNull();
  });
});
