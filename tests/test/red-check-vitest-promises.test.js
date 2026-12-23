import { describe, expect, it } from "vitest";
import { classify } from "../../src/test/red-check.js";

describe("classify vitest promise assertions (HU-6027)", () => {
  const file = "/p/tests/promise.test.js";
  const judged = (message) => classify({ runner: "vitest", exitCode: 1, files: [file], report: { testResults: [{
    name: file, status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: [message] }],
  }] } });
  const frame = (modifier) => `    at _Assertion.__VITEST_${modifier}__ (file:///p/node_modules/@vitest/expect/dist/index.js:1710:17)`;
  const red = { verdict: "red", reason: "1 test(s) failed" };
  const unverified = { verdict: "unverified", reason: `${file}: the report could not tell an assertion from a hook error` };

  it("counts a failed resolves matcher reported as Error", () => {
    expect(judged(`Error: expected 1 to be 2 // Object.is equality\n${frame("RESOLVES")}\n    at ${file}:5:30`)).toEqual(red);
  });
  it("counts a failed rejects matcher reported as Error", () => {
    expect(judged(`Error: expected [Function] to throw error including 'MARKER_EXPECTED' but got 'MARKER_ACTUAL'\n${frame("REJECTS")}\n    at ${file}:8:30`)).toEqual(red);
  });
  it("counts a promise rejecting when resolves expected it to resolve", () => {
    expect(judged(`Error: promise rejected "Error: MARKER_FAILURE" instead of resolving\n${frame("RESOLVES")}\n    at ${file}:11:30`)).toEqual(red);
  });
  it("keeps a hook throwing an Error unverified", () => {
    expect(judged(`Error: MARKER_HOOK\n    at beforeEach (${file}:3:9)\n    at file:///p/node_modules/@vitest/runner/dist/index.js:100:11`)).toEqual(unverified);
  });
  it("keeps an assertion-like Error thrown by a helper unverified", () => {
    expect(judged(`Error: expected 1 to be 2 // Object.is equality\n    at helper (/p/tests/helper.js:4:9)\n    at ${file}:7:3`)).toEqual(unverified);
  });
  it("keeps an assertion-like Error thrown by a hook unverified", () => {
    expect(judged(`Error: promise rejected "Error: MARKER_FAILURE" instead of resolving\n    at beforeEach (${file}:3:9)\n    at file:///p/node_modules/@vitest/runner/dist/index.js:100:11`)).toEqual(unverified);
  });
});
