// HU-5340: a JUnit XML report read as plain testcases.
import { describe, expect, it } from "vitest";
import { readTestcases } from "../../src/test/junit-report.js";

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
    const tc = (name, outcome, over = {}) => ({ file: "tests/test_a.py", classname: "t.a", name, outcome, message: "", text: "", ...over });
    expect(readTestcases(XML)).toEqual([
      tc("ok", "passed"),
      tc('bad["<x>"]', "failure", { message: "assert 1 > 2\n&lt;", text: "e's!\nt.py:8: AssertionError" }),
      tc("t.b", "error", { file: "tests/test_b.py", classname: "", message: "collection failure", text: "boom" }),
      tc("later", "skipped", { file: "", message: "no", type: "pytest.skip" }),
      tc("short", "passed"),
    ]);
  });
  it("reads an outcome's type attribute, PHPUnit's only description (HU-5603)", () => {
    expect(readTestcases('<testcase name="t"><error type="Error">boom</error></testcase>')[0]).toMatchObject({ outcome: "error", type: "Error", message: "" });
  });
});
