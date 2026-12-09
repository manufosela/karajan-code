// HU-5611: kj's node:test reporter writes one JSON line per passed or failed test, with its file.
import { describe, expect, it } from "vitest";
import reporter from "../../src/test/node-test-reporter.js";

const report = async (events) => (await Array.fromAsync(reporter(events))).join("").trimEnd().split("\n").map((l) => JSON.parse(l));
const fail = (error) => ({ type: "test:fail", data: { file: "/p/a.test.js", name: "t", nesting: 0, details: { error } } });
const failed = (cause, failureType = "testCodeFailure") => ({ failureType, cause, message: "outer" });

describe("node-test-reporter", () => {
  it("writes pass and fail events only; assertion true only for an assertion cause", async () => {
    const assertion = { code: "ERR_ASSERTION", message: "1 !== 2\nmore" };
    const lines = await report([
      { type: "test:start", data: {} },
      { type: "test:pass", data: { file: "/p/a.test.js", name: "ok", nesting: 1, details: { type: "suite" }, todo: true } },
      fail(failed(assertion)),
      fail(failed({ name: "AssertionError", message: "chai" })),
      fail(failed(new TypeError("boom"))),
      fail(failed("test failed")),
      fail(failed(assertion, "hookFailed")),
    ]);
    expect(lines[0]).toEqual({ result: "pass", file: "/p/a.test.js", name: "ok", nesting: 1, suite: true, skip: true, assertion: false });
    expect(lines[1]).toEqual({ result: "fail", file: "/p/a.test.js", name: "t", nesting: 0, suite: false, skip: false, failureType: "testCodeFailure", assertion: true, message: "1 !== 2" });
    expect(lines.slice(2).map((l) => [l.assertion, l.message])).toEqual([[true, "chai"], [false, "boom"], [false, "outer"], [false, "1 !== 2"]]);
  });
});
