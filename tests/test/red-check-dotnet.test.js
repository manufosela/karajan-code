import { basename, dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { chooseRunner, classify } from "../../src/test/red-check.js";
import { trx, trxNotRun, trxWithErrors } from "./_trx.js";

const FILE = "Calc.Tests/Unit/Deep/RedTests.cs";
const PROJECT = "Calc.Tests/Calc.Tests.csproj";
const source = () => "namespace Calc.Tests;\npublic class RedTests { }\n";
const choose = (files, projects = [PROJECT], read = source) => chooseRunner({ list: (dir) => projects.filter((p) => dirname(p) === (dir || ".")).map((p) => basename(p)), source: read, reportFile: "/tmp/x/report", pkg: { devDependencies: { vitest: "^4" } } }, files);

describe("chooseRunner, .NET (HU-5609)", () => {
  it("runs the nearest test project up from the file, filtered to its classes, in English", () => {
    expect(choose([FILE])).toEqual({
      name: "dotnet", command: "dotnet",
      args: ["test", PROJECT, "--nologo", "--filter", "FullyQualifiedName~Calc.Tests.RedTests.", "--logger", "trx;LogFilePrefix=report", "--results-directory", "/tmp/x"],
      env: { DOTNET_CLI_UI_LANGUAGE: "en-US", VSLANG: "1033", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" },
      tests: { [FILE]: { project: PROJECT, classes: ["Calc.Tests.RedTests"] } },
    });
  });
  it("knows no runner without a test project", () => {
    expect(choose([FILE], [])).toBeNull();
  });
  it.each([
    ["a differently named project", "tests/Unit/MyApp.UnitTests.csproj", "tests/Unit/RedTests.cs"],
    ["a project at the root", "MyApp.Tests.csproj", "Unit/RedTests.cs"],
  ])("finds %s", (_, project, file) => {
    expect(choose([file], [project]).tests[file].project).toBe(project);
  });
  it("takes the nearest project over an outer one", () => {
    expect(choose([FILE], ["Outer.csproj", PROJECT]).args[1]).toBe(PROJECT);
  });
  it("cannot tell between several .csproj files in one directory", () => {
    const runner = choose([FILE, "two/X.cs"], [PROJECT, "two/A.csproj", "two/B.csproj", "Outer.csproj"]);
    const reason = "two holds several .csproj files (A.csproj, B.csproj), kj cannot tell which one builds two/X.cs";
    expect(runner.tests["two/X.cs"]).toMatchObject({ project: null, reason });
    expect(classify({ runner: "dotnet", exitCode: 1, report: { trx: [{ framework: "net8.0", text: trx() }], output: "" }, files: ["two/X.cs"], tests: runner.tests })).toEqual({ verdict: "unverified", reason });
  });
  it("filters only the classes of the first file's project", () => {
    const files = ["A.Tests/A.cs", "A.Tests/B.cs", "B.Tests/C.cs", "loose/D.cs"];
    const read = (f) => `class ${f.at(-4)} {}`;
    const runner = choose(files, ["A.Tests/A.Tests.csproj", "B.Tests/B.Tests.csproj"], read);
    expect(runner.args[4]).toBe("FullyQualifiedName~A.|FullyQualifiedName~B.");
    expect(runner.tests["B.Tests/C.cs"]).toEqual({ project: "B.Tests/B.Tests.csproj", classes: ["C"] });
    expect(runner.tests["loose/D.cs"]).toEqual({ project: null, classes: ["D"] });
  });
});

const tests = { [FILE]: { project: PROJECT, classes: ["Calc.Tests.RedTests"] } };
const one = (outcome, message, stack) => ({ className: "Calc.Tests.RedTests", name: "t", outcome, message, stack });
const judged = (results, { exitCode = 1, files = [FILE], map = tests } = {}) => classify({ runner: "dotnet", exitCode, report: results && { trx: [{ framework: "net8.0", text: trx(...results) }], output: "" }, files, tests: map });

describe("classify, .NET (HU-5609)", () => {
  it.each([
    "Assert.Equal() Failure: Values differ\nExpected: 2\nActual:   1", "Assert.True() Failure", "CollectionAssert.AreEqual failed. (Element at index 0 do not match.)",
    "  Expected string length 3 but was 5. Strings differ at index 3.",
    "  Expected: 2\n  But was:  1\n", "Multiple failures or warnings in test:\n  1) x",
    "Assert.AreEqual failed. Expected:<2>. Actual:<1>. ", "Assert.Fail failed. custom: reason",
  ])("counts the assertion %j as red", (message) => {
    expect(judged([one("Failed", message)])).toMatchObject({ verdict: "red" });
  });
  it.each([
    "System.InvalidOperationException : boom", "System.InvalidOperationException : hook boom",
    "OneTimeSetUp: System.InvalidOperationException : all boom", "TearDown : System.InvalidOperationException : boom",
    "Test method Calc.Mstest.Tests.ThrowsTests.Throws threw exception: \r\nSystem.InvalidOperationException: boom",
    "Initialization method X.Before threw exception. System.Exception", "Class Initialization method X.All threw exception. System.Exception",
  ])("leaves %j unverified", (message) => {
    expect(judged([one("Failed", message), one("Failed", "Assert.True() Failure")])).toMatchObject({ verdict: "unverified" });
  });
  const frame = "   at Calc.Nunit.Tests.FailTests.Fails() in /abs/FailTests.cs:line 7\n";
  it.each(["", "something else", "custom: reason"])("leaves %j, with no sign of an assertion, unverified", (message) => {
    expect(judged([one("Failed", message, frame)])).toMatchObject({ verdict: "unverified" });
  });
  it("counts an NUnit Assert.Fail, told by its numbered stack, as red", () => {
    expect(judged([one("Failed", "custom: reason", `${frame}\n1) ${frame}`)])).toMatchObject({ verdict: "red" });
  });
  it("leaves an exception unverified even with a numbered stack", () => {
    expect(judged([one("Failed", "System.Exception : boom", `1) ${frame}`)])).toMatchObject({ verdict: "unverified" });
  });
  it.each(["Error", "Timeout", "Aborted"])("leaves the outcome %s unverified", (outcome) => {
    expect(judged([one(outcome)])).toMatchObject({ verdict: "unverified" });
  });
  it("is green for a file with only passing tests, naming it", () => {
    expect(judged([one("Passed")])).toEqual({ verdict: "green", reason: `${FILE} has no failing test` });
    expect(judged([one("Passed")], { exitCode: 0 })).toEqual({ verdict: "green", reason: "the run passed" });
  });
  it("leaves a build failure unverified", () => {
    expect(judged(null)).toEqual({ verdict: "unverified", reason: "dotnet test did not build (does it use code the card has not written yet?)" });
  });
  it("is an error when a passed run wrote no report", () => {
    expect(judged(null, { exitCode: 0 })).toMatchObject({ verdict: "error" });
  });
  it.each([
    [{ project: "B.Tests/B.Tests.csproj", classes: ["X"] }, `x/X.cs is not in ${PROJECT}, the test project kj ran`],
    [{ project: null, classes: ["X"] }, "kj found no .csproj in the directories of x/X.cs"],
    [{ project: PROJECT, classes: [] }, "kj found no class in x/X.cs"],
    [{ project: PROJECT, classes: ["Other"] }, "x/X.cs: no test of it ran"],
  ])("leaves a file unverified: %j", (entry, reason) => {
    expect(judged([one("Failed", "Assert.True() Failure")], { files: [FILE, "x/X.cs"], map: { ...tests, "x/X.cs": entry } })).toEqual({ verdict: "unverified", reason });
  });
  const partialReason = (file) => `${file} declares the partial class Calc.Tests.RedTests; the TRX cannot tell which file its tests are in`;
  const mapOf = (code, files = [FILE]) => choose(files, [PROJECT], () => code).tests;
  const asserted = [one("Failed", "Assert.True() Failure")];
  it.each(["partial class", "public partial class", "public sealed partial class"])("leaves a `%s` file unverified, even with an assertion failure", (declaration) => {
    const map = mapOf(`namespace Calc.Tests;\n${declaration} RedTests { }`);
    expect(judged(asserted, { map })).toEqual({ verdict: "unverified", reason: partialReason(FILE) });
  });
  it("leaves both files of one partial class unverified", () => {
    const files = [FILE, "Calc.Tests/MoreTests.cs"];
    const map = mapOf("namespace Calc.Tests;\npublic partial class RedTests { }", files);
    for (const file of files) expect(judged(asserted, { files: [file], map })).toEqual({ verdict: "unverified", reason: partialReason(file) });
  });
  it("ignores a commented or quoted partial class", () => {
    const map = mapOf('namespace Calc.Tests;\n// partial class RedTests\n/* partial class A {} */\npublic class RedTests { string s = "partial class B"; }');
    expect(judged(asserted, { map })).toMatchObject({ verdict: "red" });
  });
  it.each(["NotExecuted", "Inconclusive"])("leaves a %s-only file unverified in a passed run", (outcome) => {
    expect(judged([one(outcome)], { exitCode: 0 })).toEqual({ verdict: "unverified", reason: `${FILE}: no test of it ran` });
  });
});

describe("classify, .NET with several target frameworks (HU-5609)", () => {
  const red = trx(one("Failed", "Assert.True() Failure"));
  const both = (other, exitCode = 1) => classify({ runner: "dotnet", exitCode, files: [FILE], tests, report: { trx: [{ framework: "net6.0", text: other }, { framework: "net8.0", text: red }], output: "" } });
  it("is red when both frameworks fail by assertion", () => {
    expect(both(red)).toEqual({ verdict: "red", reason: "2 test(s) failed" });
  });
  it("is red when one fails by assertion and the other passes", () => {
    expect(both(trx(one("Passed")))).toEqual({ verdict: "red", reason: "1 test(s) failed" });
  });
  it("is unverified when the other throws", () => {
    expect(both(trx(one("Failed", "System.InvalidOperationException : boom")))).toMatchObject({ verdict: "unverified" });
  });
  it.each([1, 0])("is unverified, with the reason, when the other could not run (exit %i)", (exitCode) => {
    const other = trxNotRun("Testhost process exited with error: You must install or update .NET\r\nArchitecture: x64");
    expect(both(other, exitCode)).toEqual({ verdict: "unverified", reason: "dotnet test could not run net6.0: Testhost process exited with error: You must install or update .NET" });
  });
});

describe("classify, .NET runs that did not complete (HU-5609)", () => {
  const failed = one("Failed", "Assert.True() Failure");
  const run = ({ text = trx(failed), output = "", frameworks } = {}) => classify({ runner: "dotnet", exitCode: 1, files: [FILE], tests, frameworks, report: { trx: [{ framework: "net8.0", text }], output } });
  it("is unverified with results and an Error RunInfo", () => {
    const text = trxWithErrors(["The active test run was aborted. Reason: Test host process crashed\nmore"], failed);
    expect(run({ text })).toEqual({ verdict: "unverified", reason: "dotnet test could not run net8.0: The active test run was aborted. Reason: Test host process crashed" });
  });
  const xunitFail = "[xUnit.net 00:00:00.10]     Calc.Tests.RedTests.t [FAIL]";
  it("is red when the Error RunInfo is only xUnit naming a failed test", () => {
    expect(run({ text: trxWithErrors([xunitFail], failed) })).toMatchObject({ verdict: "red" });
  });
  it("sees a crash listed after xUnit's failed test", () => {
    expect(run({ text: trxWithErrors([xunitFail, "crashed"], failed) })).toEqual({ verdict: "unverified", reason: "dotnet test could not run net8.0: crashed" });
  });
  it("is unverified when a declared framework wrote no report", () => {
    expect(run({ frameworks: ["net6.0", "net8.0"] })).toEqual({ verdict: "unverified", reason: "dotnet test wrote no report for net6.0 (did it build and start?)" });
  });
  it.each([[["net8.0"]], [undefined]])("is red with the declared frameworks %j", (frameworks) => {
    expect(run({ frameworks })).toMatchObject({ verdict: "red" });
  });
  it.each(["/src/A.cs(3,7): error CS0234: no such namespace", "error NETSDK1045: too old", "error MSB3027: could not copy"])("is unverified when the console says %j", (line) => {
    expect(run({ output: `Build started\r\n  ${line}\r\nFailed!` })).toEqual({ verdict: "unverified", reason: `dotnet test reported a build error: ${line}` });
  });
});

describe("chooseRunner, .NET target frameworks (HU-5609)", () => {
  const frameworks = (xml) => choose([FILE], [PROJECT], (path) => (path === PROJECT ? `<Project><PropertyGroup>${xml}</PropertyGroup></Project>` : source())).frameworks;
  it.each([
    ["<TargetFrameworks> net6.0; net8.0;</TargetFrameworks>", ["net6.0", "net8.0"]],
    ["<TargetFramework> net8.0 </TargetFramework>", ["net8.0"]],
    ["<!-- <TargetFramework>net6.0</TargetFramework> --><TargetFramework>net8.0</TargetFramework>", ["net8.0"]],
    ["", undefined],
    ["<TargetFramework>$(TestTargetFramework)</TargetFramework>", undefined],
    ["<TargetFramework>net6.0</TargetFramework><TargetFrameworks>net8.0</TargetFrameworks>", undefined],
    [`<TargetFramework Condition="'$(CI)' == 'true'">net8.0</TargetFramework>`, undefined],
    [`</PropertyGroup><PropertyGroup Condition="'$(V)' > '1'"><TargetFramework>net8.0</TargetFramework>`, undefined],
  ])("reads them from %j", (xml, expected) => {
    expect(frameworks(xml)).toEqual(expected);
  });
});
