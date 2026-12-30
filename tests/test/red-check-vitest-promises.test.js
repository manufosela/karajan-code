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

  const browserFrame = (modifier, owner = "Assertion") => `    at ${owner}.__VITEST_${modifier}__ (http://localhost:23315/node_modules/.vite/vitest/da39/deps/index.js?v=f38860e8:3005:33)`;
  it.each([
    ["missing import rejects under resolves", 'Error: promise rejected "TypeError: Failed to fetch dynamically imported module: http://localhost:23315/src/missing.js" instead of resolving', "RESOLVES"],
    ["resolved promise under rejects", 'Error: promise resolved "1" instead of rejecting', "REJECTS"],
    ["failed property matcher under resolves", 'Error: expected {} to have property "thing"', "RESOLVES"],
  ])("counts browser %s as an assertion", (_label, message, modifier) => {
    expect(judged(`${message}\n${browserFrame(modifier)}\n    at Assertion.propertyGetter (http://localhost:23315/node_modules/.vite/vitest/da39/deps/chai.js?v=f38860e8:1280:24)`)).toEqual(red);
  });
  it.each(["RESOLVES", "REJECTS"])("keeps browser non-promise %s unverified", (modifier) => {
    expect(judged(`TypeError: You must provide a Promise to expect() when using .${modifier.toLowerCase()}, not 'number'.\n${browserFrame(modifier)}`)).toEqual(unverified);
  });
  it.each([
    ["hook", "Error: setup went wrong\n    at http://localhost:23315/p/tests/promise.test.js?import&browserv=1798647019184:21:9"],
    ["awaited import", "TypeError: Failed to fetch dynamically imported module: http://localhost:23315/src/missing.js"],
    ["own error", "Error: MARKER_FAILURE\n    at http://localhost:23315/p/tests/promise.test.js:5:9"],
  ])("keeps browser %s unverified", (_label, message) => {
    expect(judged(message)).toEqual(unverified);
  });
  it.each(["RESOLVES", "REJECTS"])("does not mistake a project Assertion subclass for browser %s", (modifier) => {
    expect(judged(`Error: MARKER_FAILURE\n${browserFrame(modifier, "MyAssertion")}`)).toEqual(unverified);
  });
  it.each(["RESOLVES", "REJECTS"])("does not mistake a project Assertion subclass for Node %s", (modifier) => {
    expect(judged(`Error: MARKER_FAILURE\n    at MyAssertion.__VITEST_${modifier}__ (file:///p/tests/helper.js:5:9)`)).toEqual(unverified);
  });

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
  it("keeps a synchronous throw passed to rejects unverified", () => {
    expect(judged(`Error: MARKER_HELPER\n    at ${file}:3:43\n    at _Assertion.__VITEST_REJECTS__ (file:///p/node_modules/@vitest/expect/dist/index.js:1752:47)\n    at _Assertion.propertyGetter (file:///p/node_modules/chai/index.js:1607:27)\n    at Reflect.get (<anonymous>)\n    at Object.proxyGetter [as get] (file:///p/node_modules/chai/index.js:1696:22)\n    at ${file}:3:73\n    at file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:302:11\n    at file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:1903:26\n    at file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:2326:20\n    at new Promise (<anonymous>)`)).toEqual(unverified);
  });
  it("keeps a non-promise passed to resolves unverified", () => {
    expect(judged(`TypeError: You must provide a Promise to expect() when using .resolves, not 'number'.\n    at _Assertion.__VITEST_RESOLVES__ (file:///p/node_modules/@vitest/expect/dist/index.js:1719:10)\n    at _Assertion.propertyGetter (file:///p/node_modules/chai/index.js:1607:27)\n    at Reflect.get (<anonymous>)\n    at Object.proxyGetter [as get] (file:///p/node_modules/chai/index.js:1696:22)\n    at ${file}:4:33\n    at file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:302:11\n    at file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:1903:26\n    at file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:2326:20\n    at new Promise (<anonymous>)\n    at runWithCancel (file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:2323:10)`)).toEqual(unverified);
  });
  it("keeps a non-promise passed to rejects unverified", () => {
    expect(judged(`TypeError: You must provide a Promise to expect() when using .rejects, not 'number'.\n    at _Assertion.__VITEST_REJECTS__ (file:///p/node_modules/@vitest/expect/dist/index.js:1757:10)\n    at _Assertion.propertyGetter (file:///p/node_modules/chai/index.js:1607:27)\n    at Reflect.get (<anonymous>)\n    at Object.proxyGetter [as get] (file:///p/node_modules/chai/index.js:1696:22)\n    at ${file}:5:32\n    at file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:302:11\n    at file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:1903:26\n    at file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:2326:20\n    at new Promise (<anonymous>)\n    at runWithCancel (file:///p/node_modules/@vitest/runner/dist/chunk-artifact.js:2323:10)`)).toEqual(unverified);
  });
});
