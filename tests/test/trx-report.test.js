import { describe, expect, it } from "vitest";
import { csharpClasses, readTrx } from "../../src/test/trx-report.js";
import { trx } from "./_trx.js";

describe("readTrx (HU-5609)", () => {
  it("joins each result to its definition by testId, unescaping entities", () => {
    const report = trx(
      { className: "Calc.Tests.RedTests", name: "Passes" },
      { className: "Calc.Tests.RedTests", name: "Fails", outcome: "Failed", message: "Assert.AreEqual failed. Expected:<2>. Actual:<1>. \r\n\"a\" & b" },
      { className: "Calc.Tests.SkipTests", name: "Skipped", outcome: "NotExecuted" },
    );
    expect(readTrx(report)).toEqual([
      { className: "Calc.Tests.RedTests", name: "Passes", outcome: "Passed", message: "", stack: "" },
      { className: "Calc.Tests.RedTests", name: "Fails", outcome: "Failed", message: "Assert.AreEqual failed. Expected:<2>. Actual:<1>. \r\n\"a\" & b", stack: "at X() in /x.cs:line 1" },
      { className: "Calc.Tests.SkipTests", name: "Skipped", outcome: "NotExecuted", message: "", stack: "" },
    ]);
  });
});

describe("csharpClasses (HU-5609)", () => {
  it("names the top-level classes of a file-scoped namespace, not nested, commented or quoted ones", () => {
    const code = `using Xunit;
namespace Calc.Tests;
// class Commented {}
/* class Blocked {} */
#region class Region
public class RedTests {
  class Nested {}
  string s = "class Quoted {";
  string v = @"class ""Verbatim"" {";
  string r = """
    class Raw {
    """;
  char c = '{';
}
public sealed class Box<T> where T : class
{ }`;
    expect(csharpClasses(code)).toEqual(["Calc.Tests.RedTests", "Calc.Tests.Box"]);
  });
  it("reads block namespaces, nested ones and no namespace", () => {
    expect(csharpClasses("namespace A\n{\n  class B { }\n  namespace C { class D { } }\n}\nclass E { }")).toEqual(["A.B", "A.C.D", "E"]);
  });
});
