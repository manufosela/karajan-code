// HU-5606: kj test picks `swift test` for a Swift package and reads XCTest's console and Swift Testing's xunit.
import { describe, expect, it } from "vitest";
import { chooseRunner, classify } from "../../src/test/red-check.js";
import { XCTEST, XUNIT } from "./_swift-output.js";

const fileOf = (type, target = "CalcTests") => `Tests/${target}/${type}.swift`;

describe("chooseRunner swift", () => {
  const has = (name) => name === "Package.swift";
  const chosen = (files, over = {}) => chooseRunner({ pkg: { devDependencies: { vitest: "^4" } }, has, reportFile: "/tmp/r.xml", ...over }, files);

  it("runs swift, before vitest, filtering each file's target and type", () => {
    const files = [fileOf("RedTests"), "Tests/CalcTests/deep/ExpectTests.swift"];
    expect(chosen(files)).toEqual({ name: "swift", command: "swift",
      args: ["test", "--xunit-output", "/tmp/r.xml", "--filter", "^CalcTests\\.RedTests/", "--filter", "^CalcTests\\.ExpectTests/"],
      types: { [files[0]]: "CalcTests.RedTests", [files[1]]: "CalcTests.ExpectTests" } });
  });
  it("gives the report an .xml name, which Swift Testing's file is named after", () => {
    expect(chosen([fileOf("A")], { reportFile: "/tmp/r" }).args[2]).toBe("/tmp/r.xml");
  });
  it("escapes regex metacharacters in names", () => {
    expect(chosen([fileOf("Calc+Tests")]).args[4]).toBe("^CalcTests\\.Calc\\+Tests/");
  });
  it("filters and maps by the target's module name, not its directory name", () => {
    const file = fileOf("RedTests", "Calc-Tests");
    const runner = chosen([file]);
    expect(runner.args.slice(3)).toEqual(["--filter", "^Calc_Tests\\.RedTests/"]);
    expect(runner.types).toEqual({ [file]: "Calc_Tests.RedTests" });
    expect(chosen([fileOf("A", "1Tests")]).types).toEqual({ [fileOf("A", "1Tests")]: "_1Tests.A" });
  });
  it("has no runner for a file outside Tests/<Target>/ or without Package.swift", () => {
    expect(chosen(["Tests/RedTests.swift"])).toBeNull();
    expect(chosen([fileOf("RedTests"), "Sources/Calc/A.swift"])).toBeNull();
    expect(chosen([fileOf("RedTests")], { pkg: null, has: () => false })).toBeNull();
  });
});

describe("classify swift", () => {
  const judged = (types, output, { xunit = XUNIT, exitCode = 1 } = {}) => {
    const files = types.map((t) => fileOf(t));
    return classify({ runner: "swift", exitCode, report: { output, xunit }, files, types: Object.fromEntries(files.map((f, i) => [f, `CalcTests.${types[i]}`])) });
  };
  const red = (n = 1) => ({ verdict: "red", reason: `${n} test(s) failed` });
  const untold = (type) => ({ verdict: "unverified", reason: `${fileOf(type)}: the report could not tell an assertion from a hook error` });
  const absent = (type) => ({ verdict: "unverified", reason: `swift's report has no test for ${fileOf(type)} (does the test code compile?)` });

  it.each([
    ["XCTAssertEqual", "RedTests", XCTEST.red, red()],
    ["XCTFail and XCTUnwrap", "MoreTests", `${XCTEST.fail}\n${XCTEST.unwrap}`, red(2)],
    ["a throw", "ThrowsTests", XCTEST.throws, untold("ThrowsTests")],
    ["a throwing setUp", "SetupTests", XCTEST.setUp, untold("SetupTests")],
    ["an assertion and a throw", "MixedTests", XCTEST.mixed, untold("MixedTests")],
    ["a crash after an assertion", "CrashTests", XCTEST.crash, untold("CrashTests")],
    ["the macOS name form", "RedTests", XCTEST.mac, red()],
    ["#expect", "ExpectTests", "", red()],
    ["#require", "MoreSwiftTests", "", red()],
    ["Issue.record", "RecordedTests", "", red()],
    ["a caught error", "SwiftThrowsTests", "", untold("SwiftThrowsTests")],
    ["#expect and a caught error", "MixedSwiftTests", "", untold("MixedSwiftTests")],
  ])("%s", (_, type, output, expected) => expect(judged([type], output)).toEqual(expected));

  it("is green, naming it, for a passing-only file, and 'the run passed' on exit 0", () => {
    expect(judged(["PassTests"], XCTEST.passing)).toEqual({ verdict: "green", reason: `${fileOf("PassTests")} has no failing test` });
    expect(judged(["PassTests"], XCTEST.passing, { exitCode: 0 })).toEqual({ verdict: "green", reason: "the run passed" });
  });
  it("stays unverified when the build failed or a file did not run", () => {
    expect(judged(["RedTests"], "error: cannot find 'Calc' in scope", { xunit: null })).toEqual(absent("RedTests"));
    expect(judged(["RedTests", "NewTests"], XCTEST.red)).toEqual(absent("NewTests"));
  });
  it("does not let two targets share an XCTest type name the Linux console cannot tell apart", () => {
    const files = [fileOf("RedTests"), fileOf("RedTests", "OtherTests")];
    const types = { [files[0]]: "CalcTests.RedTests", [files[1]]: "OtherTests.RedTests" };
    expect(classify({ runner: "swift", exitCode: 1, report: { output: XCTEST.red, xunit: null }, files, types })).toEqual(untold("RedTests"));
  });
});
