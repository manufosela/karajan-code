// HU-5606: real `swift test` output (Swift 6.0.3, Linux): XCTest's console lines and Swift Testing's xunit.
const block = (name, result, ...issues) => [`Test Case '${name}' started at 2026-12-08 22:52:34.907`, ...issues, `Test Case '${name}' ${result} (0.0 seconds)`].join("\n");
const at = (name, message) => `/abs/Tests/CalcTests/X.swift:5: error: ${name} : ${message}`;
const threw = (name) => `<EXPR>:0: error: ${name} : threw error "Boom()"`;

export const XCTEST = {
  red: [block("RedTests.testAssertion", "failed", at("RedTests.testAssertion", 'XCTAssertEqual failed: ("2") is not equal to ("3") - ')), block("RedTests.testPasses", "passed")].join("\n"),
  fail: block("MoreTests.testFail", "failed", at("MoreTests.testFail", "failed - nope")),
  unwrap: block("MoreTests.testUnwrap", "failed", at("MoreTests.testUnwrap", 'XCTUnwrap failed: expected non-nil value of type "Int" - ')),
  throws: block("ThrowsTests.testThrows", "failed", threw("ThrowsTests.testThrows")),
  setUp: block("SetupTests.testAfterSetup", "failed", threw("SetupTests.testAfterSetup"), '<unknown>:0: SetupTests.testAfterSetup : Test skipped: threw error "Boom()"'),
  mixed: block("MixedTests.testBoth", "failed", at("MixedTests.testBoth", 'XCTAssertEqual failed: ("1") is not equal to ("2") - '), threw("MixedTests.testBoth")),
  passing: block("PassTests.testPasses", "passed"),
  mac: block("-[CalcTests.RedTests testAssertion]", "failed", at("-[CalcTests.RedTests testAssertion]", "XCTAssertTrue failed")),
  crash: ["Test Case 'CrashTests.testA' started at x", at("CrashTests.testA", "XCTAssertTrue failed"), "Fatal error: boom"].join("\n"),
};

const testcase = (type, name, ...messages) => `<testcase classname="CalcTests.${type}" name="${name}" time="0.0005">${messages.map((m) => `<failure message="${m}" />`).join("")}</testcase>`;
export const XUNIT = `<testsuites><testsuite name="TestResults">
${testcase("ExpectTests", "expectation()", "Expectation failed: (Calc().add(1, 1) &#8594; 2) == 3")}
<testcase classname="CalcTests.ExpectTests" name="passes()" time="0.0001" />
${testcase("SwiftThrowsTests", "throwsIt()", "Caught error: Boom()")}
${testcase("MoreSwiftTests", "requireIt()", "Expectation failed: x &#8594; nil")}
${testcase("RecordedTests", "recorded()", "Issue recorded: manual")}
${testcase("MixedSwiftTests", "both()", "Expectation failed: 1 == 2", "Caught error: Boom()")}
</testsuite></testsuites>`;
