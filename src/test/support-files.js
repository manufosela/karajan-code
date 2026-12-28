// HU-6249: the tester's support files (fixtures, data, helpers, conftest) belong to the card's contract but are never runner arguments.
// A file is a test only when its runner's convention names it one; every other file is support, one of a kind kj does not know included.
import fs from "node:fs";
import { join } from "node:path";

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
const TEST_PARTS = [".test.", ".spec.", "_test.", "_spec."];
const hasTestPart = (name) => TEST_PARTS.some((part) => name.includes(part));
// Directories of what tests read, never of tests, whatever their files are named or declare: fixtures, Jest's and Vitest's snapshots and manual mocks, Go's testdata
const SUPPORT_DIRS = new Set(["fixtures", "fixture", "__fixtures__", "__snapshots__", "__mocks__", "testdata", "test-data", "test_data"]);
const inSupportDir = (path) => path.split("/").slice(0, -1).some((dir) => SUPPORT_DIRS.has(dir.toLowerCase()));
// pytest's default python_files: a conftest, an __init__ or a helper module is none
const PYTEST_FILE = /^test_.*\.py$|_test\.py$/;
// Code whose runner takes a test by its file name: by a test part (cart_test.go, cart_spec.rb) or, in a class-based language, by the class's suffix too (CartTest.php, CartTests.swift)
const NAMED_BY_FILE = new Set(["go", "rb", "rs", "php", "java", "kt", "kts", "scala", "cs", "fs", "swift", "dart", "ex", "exs", "groovy", "c", "cc", "cpp", "cxx", "m", "mm"]);
const CLASS_BASED = new Set(["php", "java", "kt", "kts", "scala", "cs", "fs", "swift", "dart", "groovy"]);
const TEST_CLASS = /.(?:Tests?|TestCase|Specs?)$/; // a class under test before the suffix: TestHelper is a helper, and TestCase alone a base class (Laravel's tests/TestCase.php)
// What declares nothing, emptied before the search: first each escaped character, so an escaped quote never closes a literal;
// then comments (an unclosed one runs to the end) and string and template literals ('…' and "…" end with their line)
const ESCAPED = /\\[\s\S]/g;
const INERT = /\/\/.*|\/\*[\s\S]*?(?:\*\/|$)|(["']).*?\1|`[^`]*`/g;
// A call of it, test, describe or suite (.only, .skip, .each…): never a member (regex.test(s)), a definition (function test(x)) nor test.extend, which makes a test function and declares no test
const DECLARES_TEST = /(?<![\w.$])(?<!\bfunction\s+)(?:it|test|describe|suite)(?:\.(?!extend\b)\w+)*\s*\(/;

const declaresTest = (projectDir, path) => {
  try { return DECLARES_TEST.test(fs.readFileSync(join(projectDir, path), "utf8").replaceAll(ESCAPED, " ").replaceAll(INERT, " ")); } catch { return false; }
};

/** Whether a file of a language whose runner takes a test by its file name is named as one. */
function namedAsTest(name) {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  return NAMED_BY_FILE.has(ext) && (hasTestPart(name) || (CLASS_BASED.has(ext) && TEST_CLASS.test(name.slice(0, dot))));
}

/** A file a runner is given: never one in a support directory; else a script named as a test or declaring one, a pytest test_*.py or *_test.py, or code its runner takes by that name. Anything else is support. */
export function isRunnableTest(projectDir, path) {
  const name = path.split("/").at(-1);
  if (inSupportDir(path)) return false; // first: a fixture named like a test, or one that declares a test (fixtures/cart.test.js), is still a fixture
  if (SCRIPT.test(name)) return hasTestPart(name) || declaresTest(projectDir, path);
  if (name.endsWith(".py")) return PYTEST_FILE.test(name);
  return namedAsTest(name); // anything else never runs: data (.json, .xml, .snap), a shell script, a helper (spec_helper.rb, helpers.go, TestHelper.java), a file with no extension
}

/** The paths split into the ones a runner gets and the support files that are recorded but never run. */
export function splitSupport(projectDir, paths) {
  const { tests = [], support = [] } = Object.groupBy(paths, (path) => (isRunnableTest(projectDir, path) ? "tests" : "support"));
  return { tests, support };
}
