// HU-5340: a JUnit XML report read as plain testcases.
import { describe, expect, it } from "vitest";
import { readTestcases } from "../../src/test/junit-report.js";
import { XUNIT } from "./_swift-output.js";

const XML = `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" tests="5">
<testcase classname="t.a" name="ok" file="tests/test_a.py" time="0.1"></testcase>
<testcase classname="t.a" name="bad[&quot;&lt;x&gt;&quot;]" file="tests/test_a.py"><failure message="assert 1 &gt; 2&#10;&amp;lt;">e&apos;s&#x21;
t.py:8: AssertionError</failure></testcase>
<testcase classname="" name="t.b" file="tests/test_b.py"><error message="collection failure">boom</error></testcase>
<testcase classname="t.a" name="later"><skipped type="pytest.skip" message="no" /></testcase>
<testcase classname="t.a" name="short" file="tests/test_a.py" />
</testsuite></testsuites>`;

describe("readTestcases", () => {
  it("reads every outcome, self-closing testcases and entities", () => {
    const tc = (name, outcome, over = {}) => ({ file: "tests/test_a.py", classname: "t.a", name, outcome, message: "", text: "", failures: [], ...over });
    expect(readTestcases(XML)).toEqual([
      tc("ok", "passed"),
      tc('bad["<x>"]', "failure", { message: "assert 1 > 2\n&lt;", text: "e's!\nt.py:8: AssertionError", failures: [{ message: "assert 1 > 2\n&lt;", text: "e's!\nt.py:8: AssertionError" }] }),
      tc("t.b", "error", { file: "tests/test_b.py", classname: "", message: "collection failure", text: "boom", failures: [{ message: "collection failure", text: "boom" }] }),
      tc("later", "skipped", { file: "", message: "no", type: "pytest.skip" }),
      tc("short", "passed"),
    ]);
  });
  it("keeps CDATA verbatim, without its wrapper, and decodes the text outside it (HU-5604)", () => {
    const xml = '<testcase name="t"><failure message="a &lt; b">&lt;x&gt; <![CDATA[expected: <2> &amp; <1>\n]]> &amp;</failure></testcase>';
    expect(readTestcases(xml)[0]).toMatchObject({ message: "a < b", text: "<x> expected: <2> &amp; <1>\n &" });
  });
  it("reads a closing tag or a testcase written inside CDATA as its text, never as markup, however many sections (HU-5604)", () => {
    const xml = '<testcase name="t"><failure type="E"><![CDATA[got </failure></testcase>]]> end</failure></testcase><system-out><![CDATA[<testcase name="fake"><error/></testcase>]]></system-out>';
    expect(readTestcases(xml)).toEqual([{ file: "", classname: "", name: "t", outcome: "failure", message: "", type: "E", text: "got </failure></testcase> end", failures: [{ message: "", type: "E", text: "got </failure></testcase> end" }] }]);
    const texts = Array.from({ length: 12 }, (_, i) => `c${i}`);
    expect(readTestcases(texts.map((c) => `<testcase name="t"><failure><![CDATA[${c}]]></failure></testcase>`).join("")).map((t) => t.text)).toEqual(texts);
  });
  it("reads an outcome's type attribute, PHPUnit's only description (HU-5603)", () => {
    expect(readTestcases('<testcase name="t"><error type="Error">boom</error></testcase>')[0]).toMatchObject({ outcome: "error", type: "Error", message: "" });
  });
  it("lists every failure of a testcase (HU-5606)", () => {
    const both = readTestcases(XUNIT).find((t) => t.name === "both()");
    expect(both.failures.map((f) => f.message)).toEqual(["Expectation failed: 1 == 2", "Caught error: Boom()"]);
  });
});
