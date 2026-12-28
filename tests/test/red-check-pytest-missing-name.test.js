// HU-6241: kj test counts a pytest failure or collection ImportError on a name missing from a project module as red.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classify } from "../../src/test/red-check.js";

// Real pytest 9.0.2 JUnit XML output (with project root written as /project), recorded in tests/test only.
const FIXTURE = `<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="4" failures="7" skipped="0" tests="11" time="0.107" timestamp="2026-12-28T05:51:19.601005+01:00" hostname="host"><testcase classname="" name="tests.test_from_import" file="tests/test_from_import.py" time="0.000"><error message="collection failure">ImportError while importing test module '/project/tests/test_from_import.py'.
Hint: make sure your test modules/packages have valid Python names.
Traceback:
/usr/lib/python3.12/importlib/__init__.py:90: in import_module
    return _bootstrap._gcd_import(name[level:], package, level)
           ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
/project/tests/test_from_import.py:1: in &lt;module&gt;
    from shop.cart import total
E   ImportError: cannot import name 'total' from 'shop.cart' (/project/shop/cart.py)</error></testcase><testcase classname="" name="tests.test_stdlib_import" file="tests/test_stdlib_import.py" time="0.000"><error message="collection failure">ImportError while importing test module '/project/tests/test_stdlib_import.py'.
Hint: make sure your test modules/packages have valid Python names.
Traceback:
/usr/lib/python3.12/importlib/__init__.py:90: in import_module
    return _bootstrap._gcd_import(name[level:], package, level)
           ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
/project/tests/test_stdlib_import.py:1: in &lt;module&gt;
    from math import total
E   ImportError: cannot import name 'total' from 'math' (unknown location)</error></testcase><testcase classname="" name="tests.test_third_party" file="tests/test_third_party.py" time="0.000"><error message="collection failure">ImportError while importing test module '/project/tests/test_third_party.py'.
Hint: make sure your test modules/packages have valid Python names.
Traceback:
/usr/lib/python3.12/importlib/__init__.py:90: in import_module
    return _bootstrap._gcd_import(name[level:], package, level)
           ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
/project/tests/test_third_party.py:1: in &lt;module&gt;
    from not_installed_pkg import thing
E   ModuleNotFoundError: No module named 'not_installed_pkg'</error></testcase><testcase classname="tests.test_fixture" name="test_fixture" file="tests/test_fixture.py" line="9" time="0.002"><error message="failed on setup with &quot;AttributeError: module 'shop.cart' has no attribute 'total'&quot;">@pytest.fixture
    def total():
&gt;       return cart.total([1])
               ^^^^^^^^^^
E       AttributeError: module 'shop.cart' has no attribute 'total'

/project/tests/test_fixture.py:7: AttributeError</error></testcase><testcase classname="tests.test_inside_code" name="test_inside" file="tests/test_inside_code.py" line="3" time="0.001"><failure message="AttributeError: module 'shop.cart' has no attribute 'nothing_here'">def test_inside():
&gt;       assert cart.broken() == 0
               ^^^^^^^^^^^^^

/project/tests/test_inside_code.py:5: 
_ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ 

    def broken():
        from shop import cart
&gt;       return cart.nothing_here
               ^^^^^^^^^^^^^^^^^
E       AttributeError: module 'shop.cart' has no attribute 'nothing_here'

/project/shop/cart.py:11: AttributeError</failure></testcase><testcase classname="tests.test_module_attr" name="test_total" file="tests/test_module_attr.py" line="3" time="0.001"><failure message="AttributeError: module 'shop.cart' has no attribute 'total'">def test_total():
&gt;       assert cart.total([1]) == 1
               ^^^^^^^^^^
E       AttributeError: module 'shop.cart' has no attribute 'total'

/project/tests/test_module_attr.py:5: AttributeError</failure></testcase><testcase classname="tests.test_module_attr.TestTotal" name="test_empty" file="tests/test_module_attr.py" line="8" time="0.001"><failure message="AttributeError: module 'shop.cart' has no attribute 'total'">self = &lt;test_module_attr.TestTotal object at 0x79c37674cd70&gt;

    def test_empty(self):
&gt;       assert cart.total([]) == 0
               ^^^^^^^^^^
E       AttributeError: module 'shop.cart' has no attribute 'total'

/project/tests/test_module_attr.py:10: AttributeError</failure></testcase><testcase classname="tests.test_none_attr" name="test_none" file="tests/test_none_attr.py" line="0" time="0.001"><failure message="AttributeError: 'NoneType' object has no attribute 'total'">def test_none():
&gt;       assert None.total == 0
               ^^^^^^^^^^
E       AttributeError: 'NoneType' object has no attribute 'total'

/project/tests/test_none_attr.py:2: AttributeError</failure></testcase><testcase classname="tests.test_object_attr" name="test_total" file="tests/test_object_attr.py" line="3" time="0.001"><failure message="AttributeError: 'Cart' object has no attribute 'total'">def test_total():
&gt;       assert Cart().total() == 0
               ^^^^^^^^^^^^
E       AttributeError: 'Cart' object has no attribute 'total'

/project/tests/test_object_attr.py:5: AttributeError</failure></testcase><testcase classname="tests.test_raises" name="test_raises" file="tests/test_raises.py" line="4" time="0.001"><failure message="AttributeError: module 'shop.cart' has no attribute 'total'">def test_raises():
        with pytest.raises(ValueError):
&gt;           cart.total(None)
            ^^^^^^^^^^
E           AttributeError: module 'shop.cart' has no attribute 'total'

/project/tests/test_raises.py:7: AttributeError</failure></testcase><testcase classname="tests.test_stdlib_attr" name="test_std" file="tests/test_stdlib_attr.py" line="3" time="0.001"><failure message="AttributeError: module 'math' has no attribute 'total'">def test_std():
&gt;       assert math.total == 0
               ^^^^^^^^^^
E       AttributeError: module 'math' has no attribute 'total'

/project/tests/test_stdlib_attr.py:5: AttributeError</failure></testcase></testsuite></testsuites>`;

const MIXED_FIXTURE = `<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="0" failures="4" skipped="0" tests="4" time="0.061" timestamp="2026-12-28T05:55:58.510804+01:00" hostname="host"><testcase classname="tests.test_mixed_assert" name="test_assert" file="tests/test_mixed_assert.py" line="3" time="0.002"><failure message="assert 1 == 2&#10; +  where 1 = &lt;function add at 0x7dde43a35e40&gt;(1)&#10; +    where &lt;function add at 0x7dde43a35e40&gt; = cart.add">def test_assert():
&gt;       assert cart.add(1) == 2
E       assert 1 == 2
E        +  where 1 = &lt;function add at 0x7dde43a35e40&gt;(1)
E        +    where &lt;function add at 0x7dde43a35e40&gt; = cart.add

tests/test_mixed_assert.py:5: AssertionError</failure></testcase><testcase classname="tests.test_mixed_assert" name="test_missing" file="tests/test_mixed_assert.py" line="7" time="0.001"><failure message="AttributeError: module 'shop.cart' has no attribute 'total'">def test_missing():
&gt;       assert cart.total([1]) == 1
               ^^^^^^^^^^
E       AttributeError: module 'shop.cart' has no attribute 'total'

tests/test_mixed_assert.py:9: AttributeError</failure></testcase><testcase classname="tests.test_mixed_unexplained" name="test_none" file="tests/test_mixed_unexplained.py" line="3" time="0.001"><failure message="AttributeError: 'NoneType' object has no attribute 'total'">def test_none():
&gt;       assert None.total == 0
               ^^^^^^^^^^
E       AttributeError: 'NoneType' object has no attribute 'total'

tests/test_mixed_unexplained.py:5: AttributeError</failure></testcase><testcase classname="tests.test_mixed_unexplained" name="test_missing" file="tests/test_mixed_unexplained.py" line="7" time="0.002"><failure message="AttributeError: module 'shop.cart' has no attribute 'total'">def test_missing():
&gt;       assert cart.total([1]) == 1
               ^^^^^^^^^^
E       AttributeError: module 'shop.cart' has no attribute 'total'

tests/test_mixed_unexplained.py:9: AttributeError</failure></testcase></testsuite></testsuites>`;

const CHAINED_FIXTURE = `<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="0" failures="3" skipped="0" tests="3" time="0.038" timestamp="2026-12-28T07:30:53.118253+01:00" hostname="host"><testcase classname="tests.test_chained_other" name="test_other" file="tests/test_chained_other.py" line="3" time="0.001"><failure message="ValueError: invalid test setup">def test_other():
        try:
&gt;           cart.total([])
            ^^^^^^^^^^
E           AttributeError: module 'shop.cart' has no attribute 'total'

tests/test_chained_other.py:6: AttributeError

The above exception was the direct cause of the following exception:

    def test_other():
        try:
            cart.total([])
        except AttributeError as exc:
&gt;           raise ValueError('invalid test setup') from exc
E           ValueError: invalid test setup

tests/test_chained_other.py:8: ValueError</failure></testcase><testcase classname="tests.test_chained_none" name="test_none" file="tests/test_chained_none.py" line="3" time="0.001"><failure message="AttributeError: 'NoneType' object has no attribute 'total'">def test_none():
        try:
&gt;           cart.total([])
            ^^^^^^^^^^
E           AttributeError: module 'shop.cart' has no attribute 'total'

tests/test_chained_none.py:6: AttributeError

During handling of the above exception, another exception occurred:

    def test_none():
        try:
            cart.total([])
        except AttributeError:
&gt;           None.total
E           AttributeError: 'NoneType' object has no attribute 'total'

tests/test_chained_none.py:8: AttributeError</failure></testcase><testcase classname="tests.test_chained_missing_last" name="test_missing_last" file="tests/test_chained_missing_last.py" line="3" time="0.001"><failure message="AttributeError: module 'shop.cart' has no attribute 'total'">def test_missing_last():
        try:
&gt;           int('x')
E           ValueError: invalid literal for int() with base 10: 'x'

tests/test_chained_missing_last.py:6: ValueError

During handling of the above exception, another exception occurred:

    def test_missing_last():
        try:
            int('x')
        except ValueError:
&gt;           cart.total([])
            ^^^^^^^^^^
E           AttributeError: module 'shop.cart' has no attribute 'total'

tests/test_chained_missing_last.py:8: AttributeError</failure></testcase></testsuite></testsuites>`;

const CHAINED_IMPORT_FIXTURE = `<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="1" failures="0" skipped="0" tests="1" time="0.109" timestamp="2026-12-28T07:30:53.485232+01:00" hostname="host"><testcase classname="" name="tests.test_chained_import" file="tests/test_chained_import.py" time="0.000"><error message="collection failure">try:
&gt;       from shop.cart import total
E       ImportError: cannot import name 'total' from 'shop.cart' (/project/shop/cart.py)

tests/test_chained_import.py:2: ImportError

The above exception was the direct cause of the following exception:

    try:
        from shop.cart import total
    except ImportError as exc:
&gt;       raise RuntimeError('invalid test setup') from exc
E       RuntimeError: invalid test setup

tests/test_chained_import.py:4: RuntimeError</error></testcase></testsuite></testsuites>`;

const keepCase = (xml, testName) => xml.replace(/<testcase\b[\s\S]*?<\/testcase>/g, (tc) => (tc.includes(`name="${testName}"`) ? tc : ""));

function makeProject(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kj-red-py6241-")));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

describe("classify pytest missing name (HU-6241)", () => {
  let root;
  let report;

  beforeAll(() => {
    root = makeProject({ "shop/__init__.py": "", "shop/cart.py": "class Cart:\n    pass\n" });
    report = FIXTURE.replaceAll("/project", root);
  });
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });

  it.each([
    ["AttributeError in test file", "tests/test_module_attr.py", 1],
    ["AttributeError inside pytest.raises", "tests/test_raises.py", 1],
    ["collection ImportError from project module", "tests/test_from_import.py", 2],
  ])("is red and names module and missing name on %s", (_label, file, exitCode) => {
    const result = classify({ runner: "pytest", exitCode, report, files: [file], root });
    expect(result.verdict).toBe("red");
    expect(result.reason).toContain("shop.cart");
    expect(result.reason).toContain("total");
    expect(result.reason).not.toContain("missing module");
  });

  it.each([
    ["attribute on an object", "tests/test_object_attr.py", 1],
    ["attribute on None", "tests/test_none_attr.py", 1],
    ["attribute on a stdlib module", "tests/test_stdlib_attr.py", 1],
    ["from-import on a stdlib module", "tests/test_stdlib_import.py", 2],
    ["AttributeError raised inside project code", "tests/test_inside_code.py", 1],
    ["AttributeError raised in a fixture", "tests/test_fixture.py", 1],
    ["missing third-party package on collection", "tests/test_third_party.py", 2],
  ])("stays unverified on %s", (_label, file, exitCode) => {
    const result = classify({ runner: "pytest", exitCode, report, files: [file], root });
    expect(result.verdict).toBe("unverified");
  });

  it("gives a module-level function and a test class method the same red verdict", () => {
    const fnResult = classify({ runner: "pytest", exitCode: 1, report: keepCase(report, "test_total"), files: ["tests/test_module_attr.py"], root });
    const methodResult = classify({ runner: "pytest", exitCode: 1, report: keepCase(report, "test_empty"), files: ["tests/test_module_attr.py"], root });
    expect(fnResult.verdict).toBe("red");
    expect(fnResult.reason).toContain("shop.cart");
    expect(fnResult.reason).toContain("total");
    expect(methodResult).toEqual(fnResult);
  });

  it("treats a package __init__.py and src/ layout as project modules", () => {
    const pkgDir = makeProject({ "shop/__init__.py": "", "shop/cart/__init__.py": "" });
    const srcDir = makeProject({ "src/shop/__init__.py": "", "src/shop/cart.py": "" });
    try {
      const pkgRes = classify({ runner: "pytest", exitCode: 1, report: FIXTURE.replaceAll("/project", pkgDir), files: ["tests/test_module_attr.py"], root: pkgDir });
      const srcAttr = classify({ runner: "pytest", exitCode: 1, report: FIXTURE.replaceAll("/project", srcDir), files: ["tests/test_module_attr.py"], root: srcDir });
      const srcImportReport = FIXTURE.replaceAll("/project/shop/cart.py", `${srcDir}/src/shop/cart.py`).replaceAll("/project", srcDir);
      const srcImport = classify({ runner: "pytest", exitCode: 2, report: srcImportReport, files: ["tests/test_from_import.py"], root: srcDir });
      expect([pkgRes.verdict, srcAttr.verdict, srcImport.verdict]).toEqual(["red", "red", "red"]);
      expect(srcImport.reason).toContain("shop.cart");
      expect(srcImport.reason).toContain("total");
    } finally {
      rmSync(pkgDir, { recursive: true, force: true });
      rmSync(srcDir, { recursive: true, force: true });
    }
  });

  it("stays unverified when the module is only in .venv/site-packages or absent from disk", () => {
    const venvDir = makeProject({ ".venv/lib/python3.12/site-packages/shop/cart.py": "" });
    const emptyDir = makeProject({});
    try {
      const venvAttr = classify({ runner: "pytest", exitCode: 1, report: FIXTURE.replaceAll("/project", venvDir), files: ["tests/test_module_attr.py"], root: venvDir });
      const venvImportReport = FIXTURE.replaceAll("/project/shop/cart.py", `${venvDir}/.venv/lib/python3.12/site-packages/shop/cart.py`).replaceAll("/project", venvDir);
      const venvImport = classify({ runner: "pytest", exitCode: 2, report: venvImportReport, files: ["tests/test_from_import.py"], root: venvDir });
      const missingMod = classify({ runner: "pytest", exitCode: 1, report: FIXTURE.replaceAll("/project", emptyDir), files: ["tests/test_module_attr.py"], root: emptyDir });
      expect([venvAttr.verdict, venvImport.verdict, missingMod.verdict]).toEqual(["unverified", "unverified", "unverified"]);
    } finally {
      rmSync(venvDir, { recursive: true, force: true });
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("is red beside a failed assertion in the same file, and unverified beside an unexplained failure", () => {
    const withAssert = classify({ runner: "pytest", exitCode: 1, report: MIXED_FIXTURE, files: ["tests/test_mixed_assert.py"], root });
    const withNone = classify({ runner: "pytest", exitCode: 1, report: MIXED_FIXTURE, files: ["tests/test_mixed_unexplained.py"], root });
    expect(withAssert.verdict).toBe("red");
    expect(withAssert.reason).toContain("shop.cart");
    expect(withAssert.reason).toContain("total");
    expect(withNone.verdict).toBe("unverified");
  });

  it("aggregates multiple files so all-red stays red and any unverified keeps the run unverified", () => {
    const bothRed = classify({ runner: "pytest", exitCode: 1, report, files: ["tests/test_module_attr.py", "tests/test_raises.py"], root });
    const mixed = classify({ runner: "pytest", exitCode: 1, report, files: ["tests/test_module_attr.py", "tests/test_object_attr.py"], root });
    expect(bothRed.verdict).toBe("red");
    expect(bothRed.reason).toContain("shop.cart");
    expect(bothRed.reason).toContain("total");
    expect(mixed.verdict).toBe("unverified");
  });

  it.each([
    ["chained into another exception", "tests/test_chained_other.py"],
    ["chained into None attribute", "tests/test_chained_none.py"],
  ])("stays unverified when the failure is %s", (_label, file) => {
    const result = classify({ runner: "pytest", exitCode: 1, report: CHAINED_FIXTURE, files: [file], root });
    expect(result.verdict).toBe("unverified");
  });

  it("is red when a chained failure ends with the missing name", () => {
    const result = classify({ runner: "pytest", exitCode: 1, report: CHAINED_FIXTURE, files: ["tests/test_chained_missing_last.py"], root });
    expect(result.verdict).toBe("red");
    expect(result.reason).toContain("shop.cart");
    expect(result.reason).toContain("total");
  });

  it("treats a collection import chained into another error as an error", () => {
    const result = classify({ runner: "pytest", exitCode: 2, report: CHAINED_IMPORT_FIXTURE.replaceAll("/project", root), files: ["tests/test_chained_import.py"], root });
    expect(result.verdict).toBe("error");
  });
});
