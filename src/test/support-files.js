// HU-6249: the tester's support files (fixtures, data, helpers, conftest) belong to the card's contract but are never runner arguments.
// A file is a test when its runner's convention names it one or its code declares one; every other file is support, one of a kind kj does not know included.
import fs from "node:fs";
import { join } from "node:path";

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
const TEST_PARTS = [".test.", ".spec.", "_test.", "_spec."];
const hasTestPart = (name) => TEST_PARTS.some((part) => name.includes(part));
// Directories of what tests read, never of tests, whatever their files are named or declare: fixtures, Jest's and Vitest's snapshots and manual mocks, Go's testdata
const SUPPORT_DIRS = new Set(["fixtures", "fixture", "__fixtures__", "__snapshots__", "__mocks__", "testdata", "test-data", "test_data"]);
const inSupportDir = (path) => path.split("/").slice(0, -1).some((dir) => SUPPORT_DIRS.has(dir.toLowerCase()));
// pytest's default python_files; a conftest or an __init__ is never a test, whatever it holds (a conftest's fixture may be named test_client)
const PYTEST_FILE = /^test_.*\.py$|_test\.py$/;
const PYTEST_SUPPORT = new Set(["conftest.py", "__init__.py"]);
// Code whose runner takes a test by its file name: by a test part (cart_test.go, cart_spec.rb) or, in a class-based language, by the class's suffix too (CartTest.php, CartTests.swift)
const NAMED_BY_FILE = new Set(["go", "rb", "rs", "php", "java", "kt", "kts", "scala", "cs", "fs", "swift", "dart", "ex", "exs", "groovy", "c", "cc", "cpp", "cxx", "m", "mm"]);
const CLASS_BASED = new Set(["php", "java", "kt", "kts", "scala", "cs", "fs", "swift", "dart", "groovy"]);
const TEST_CLASS = /.(?:Tests?|TestCase|Specs?)$/; // a class under test before the suffix: TestHelper is a helper, and TestCase alone a base class (Laravel's tests/TestCase.php)
// What declares nothing, emptied before the search: first each escaped character, so an escaped quote never closes a literal;
// then comments (an unclosed one runs to the end) and literals ('…' and "…" end with their line; """…""", '''…''' and `…` with their close)
const ESCAPED = /\\[\s\S]/g;
const LITERALS = String.raw`"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|(["']).*?\1|` + "`[^`]*`";
const SLASHED = String.raw`\/\/.*|\/\*[\s\S]*?(?:\*\/|$)`;
// Built only from the fixed fragments of this module, at load: no file's text nor any input is live regex
// eslint-disable-next-line security/detect-non-literal-regexp
const inert = (...kinds) => new RegExp([...kinds, LITERALS].join("|"), "g");
const C_LIKE = inert(SLASHED);
const JUNIT = /@(?:[\w.]+\.)?(?:Parameterized|Repeated)?Test\b/; // JUnit 4 and 5, TestNG, kotlin.test
// Per language, what its code empties and what then declares a test; a language not here is a test by its name alone (Go: its toolchain only runs *_test.go)
const DECLARES = {
  // a call of it, test, describe or suite (.only, .skip, .each…): never a member (regex.test(s)), a definition (function test(x)) nor test.extend, which makes a test function and declares no test
  js: [C_LIKE, /(?<![\w.$])(?<!\bfunction\s+)(?:it|test|describe|suite)(?:\.(?!extend\b)\w+)*\s*\(/],
  // pytest's default python_functions and python_classes; a def right under an @pytest.fixture line is a fixture, never a test
  py: [inert("#.*", String.raw`(?<![^\n])[ \t]*@(?:\w+\.)?fixture\b[^\n]*\n[ \t]*(?:async[ \t]+)?def\b`), /^[ \t]*(?:async[ \t]+)?def[ \t]+test|^[ \t]*class[ \t]+Test/m],
  java: [C_LIKE, JUNIT],
  kt: [C_LIKE, JUNIT],
  cs: [C_LIKE, /\[\s*(?:Fact|Theory|Test(?:Case(?:Source)?|Method)?|DataTestMethod)\b/], // xUnit, NUnit, MSTest
  swift: [C_LIKE, /@Test\b|\bfunc\s+test\w*\s*\(\s*\)\s*(?:async\s+)?(?:throws\s*)?\{/], // Swift Testing; an XCTest test method takes and returns nothing
  php: [inert(SLASHED, String.raw`#(?!\[).*`), /\bfunction\s+test|#\[\s*Test\b/], // a # opens a comment unless it opens an attribute
  rb: [inert("#.*"), /\bRSpec\.describe\b|^describe\b.*(?:\bdo\b|\{)/m], // an example group, RSpec.describe or a top-level describe with a block: an it or a nested describe may sit in shared_examples
};

/** Whether a file's code declares a test of its language; an unreadable file, or one of a language not listed, declares none. */
function declaresTest(projectDir, path, ext) {
  const [inertCode, declares] = DECLARES[ext] ?? [];
  if (!declares) return false;
  try { return declares.test(fs.readFileSync(join(projectDir, path), "utf8").replaceAll(ESCAPED, " ").replaceAll(inertCode, " ")); } catch { return false; }
}

/** Whether a file is named as a test: a script by its test part, a pytest file by python_files, else a file of a language whose runner takes a test by its file name. */
function namedAsTest(name, ext) {
  if (ext === "js") return hasTestPart(name);
  if (ext === "py") return PYTEST_FILE.test(name);
  return NAMED_BY_FILE.has(ext) && (hasTestPart(name) || (CLASS_BASED.has(ext) && TEST_CLASS.test(name.slice(0, -ext.length - 1))));
}

/** A file a runner is given: never one in a support directory, a conftest.py nor an __init__.py; else one named as a test, or whose code declares one: either is enough by itself. Anything else is support. */
export function isRunnableTest(projectDir, path) {
  const name = path.split("/").at(-1);
  if (inSupportDir(path) || PYTEST_SUPPORT.has(name)) return false; // first: a fixture named like a test, or one that declares a test (fixtures/cart.test.js), is still a fixture
  const ext = SCRIPT.test(name) ? "js" : (/\.(\w+)$/.exec(name)?.[1] ?? ""); // every script reads as JavaScript
  return namedAsTest(name, ext) || declaresTest(projectDir, path, ext); // anything else never runs: data (.json, .xml, .snap), a shell script, a helper (spec_helper.rb, helpers.go, TestHelper.java), a file with no extension
}

/** The paths split into the ones a runner gets and the support files that are recorded but never run. */
export function splitSupport(projectDir, paths) {
  const { tests = [], support = [] } = Object.groupBy(paths, (path) => (isRunnableTest(projectDir, path) ? "tests" : "support"));
  return { tests, support };
}
