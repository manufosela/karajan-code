// HU-6249: the tester's support files (fixtures, data, helpers, conftest) belong to the card's contract but are never runner arguments.
// A file is a test when its runner's convention names it one or its code declares one; every other file is support, one of a kind kj does not know included.
import fs from "node:fs";
import { join } from "node:path";
import { parse } from "@babel/parser";
import { plugins as scriptPlugins, walk } from "../audit/member-reachability.js";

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
// What declares nothing, emptied before the search: first each escaped character that is no letter, digit or _, so an escaped quote never closes a literal
// (a backslash before a name escapes nothing a literal ends with: PHP's namespace separator, \PHPUnit\Framework\Attributes\Test, stays);
// then comments and literals ('…' and "…" end with their line; """…""", '''…''' and `…` with their close)
const ESCAPED = /\\\W/g;
const LITERALS = String.raw`"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|(["']).*?\1|` + "`[^`]*`";
const BLOCK = String.raw`\/\*[\s\S]*?(?:\*\/|$)`; // one that never closes runs to the end of the file: read once, never again from each /* after it
const SLASHED = [String.raw`\/\/.*`, BLOCK];
// Built only from the fixed fragments of this module, at load: no file's text nor any input is live regex
// eslint-disable-next-line security/detect-non-literal-regexp
const inertOf = (kinds) => new RegExp([...kinds, LITERALS].join("|"), "g");

/** What empties a language's kinds of code and its literals, a block comment that closes into what `keep` makes of it. One that never closes empties its opener alone,
 * as a text read is not certain it is one (Swift's /[/*]/ is a regular expression): what follows it still counts, read without block comments, as none closes after it. */
function inert(kinds, keep = () => " ") {
  const [all, open] = [inertOf(kinds), inertOf(kinds.filter((kind) => kind !== BLOCK))];
  const empty = (match) => {
    if (!match.startsWith("/*")) return " ";
    return match.length > 3 && match.endsWith("*/") ? keep(match) : ` ${match.slice(2).replaceAll(open, " ")}`; // /*/ closes nothing
  };
  return (code) => code.replaceAll(all, empty);
}
const C_LIKE = inert(SLASHED);
// What declares a JUnit test method: JUnit 5's @Test, @ParameterizedTest, @RepeatedTest, @TestFactory and @TestTemplate, JUnit 4's @Test and @Theory, TestNG's and kotlin.test's @Test
const JUNIT = /@(?:[\w.]+\.)?(?:(?:Parameterized|Repeated)?Test|TestFactory|TestTemplate|Theory)\b/;
// A script's test functions are it, specify, test, describe, context and suite (Mocha's specify and context are it and describe by another name), and the names
// its imports of a test module give them: an alias (import { test as check }), or the module itself by a namespace, a default import, a require or the await
// of its import() (import * as t from "node:test"; t.test(…)); node:test's default is its test function
const TEST_CALLS = new Set(["it", "specify", "test", "describe", "context", "suite"]);
const TEST_MODULES = new Set(["node:test", "vitest", "@jest/globals", "mocha"]);
// A script is read by its parser, as a module or a script, whichever it is, past the errors the parser recovers from: with the plugins its extension needs, else with Flow's
const PARSE = { sourceType: "unambiguous", errorRecovery: true, allowReturnOutsideFunction: true };
const FLOW = ["jsx", "flow"];
const WHOLE_MODULE = { ImportDefaultSpecifier: "default", ImportNamespaceSpecifier: "*" };
const nameOf = (node) => (node?.type === "StringLiteral" ? node.value : node?.name); // import { "test" as check }, const { "it": check } = require(…)

/** The module a declarator's value requires or awaits the import of (const t = require("node:test"), await import("vitest")), or undefined. */
function loadedModule(init) {
  const call = init?.type === "AwaitExpression" ? init.argument : init;
  const loads = call?.type === "CallExpression" && (call.callee.type === "Import" || nameOf(call.callee) === "require");
  return loads && call.arguments[0]?.type === "StringLiteral" ? call.arguments[0].value : undefined;
}

/** What an import or a require binds of the module it loads, [module, [imported, local]…]: a name by its own, the module itself as "default" or, by a namespace, "*"; null for any other node. */
function bindingsOf(node) {
  if (node.type === "ImportDeclaration") return [node.source.value, node.specifiers.map((s) => [WHOLE_MODULE[s.type] ?? nameOf(s.imported), s.local.name])];
  const module = node.type === "VariableDeclarator" ? loadedModule(node.init) : undefined;
  if (module === undefined) return null;
  if (node.id.type === "Identifier") return [module, [["default", node.id.name]]];
  return [module, (node.id.properties ?? []).filter((p) => !p.computed && p.value?.type === "Identifier").map((p) => [nameOf(p.key), p.value.name])];
}

/** Adds the names an import or a require of a test module gives its test functions to `calls`, and those it gives the module, whose it, test, describe… are its test functions, to `spaces`. */
function bindTestModule(node, { calls, spaces }) {
  const [module, bindings] = bindingsOf(node) ?? [];
  if (!TEST_MODULES.has(module)) return;
  for (const [imported, local] of bindings) {
    if (TEST_CALLS.has(imported) || (imported === "default" && module === "node:test")) calls.add(local);
    if (imported === "default" || imported === "*") spaces.add(local);
  }
}

/** The names a callee is made of, from the one it starts with (test.only.each: test, only, each); null when it starts with no name (/x/.test, f()(), this.test). */
function calleeChain(node) {
  if (node.type === "Identifier") return [node.name];
  if (node.type !== "MemberExpression" || node.computed) return null;
  const chain = calleeChain(node.object);
  return chain && [...chain, node.property.name];
}

/** Whether a script's tree calls one of its test functions (.only, .skip, .each… too, test.each`…` as well), by any name it has; never through .extend, which makes a test function and declares no test. */
function callsTest(program) {
  const bound = { calls: new Set(TEST_CALLS), spaces: new Set() };
  const chains = [];
  walk(program, (node) => {
    bindTestModule(node, bound);
    if (node.type === "CallExpression" || node.type === "TaggedTemplateExpression") chains.push(calleeChain(node.callee ?? node.tag));
  });
  return chains.some((chain) => chain !== null && !chain.includes("extend")
    && (bound.calls.has(chain[0]) || (bound.spaces.has(chain[0]) && TEST_CALLS.has(chain[1]))));
}

/** A script's syntax tree, or null when no parser option reads it; a comment left open runs to the end of the file, so the tree is then that of the code before it. */
function treeOf(code, path) {
  for (const plugins of [scriptPlugins(path), FLOW]) {
    try { return parse(code, { ...PARSE, plugins }); } catch (error) {
      if (error.reasonCode === "UnterminatedComment") return treeOf(code.slice(0, error.pos), path);
    }
  }
  return null;
}

/** Whether a script declares a test; one no parser option reads does, as it is not certain that it declares none: a helper given to the runner is seen in its report, a test left out is not. */
function declaresScriptTest(code, path) {
  const tree = treeOf(code, path);
  return tree === null || callsTest(tree.program);
}
// A docblock's @test, PHPUnit's annotation where it starts one of the docblock's lines, reads as the #[Test] attribute that replaced it; a @test inside a sentence is text
const DOC_TEST = /^\/\*\*(?:[\s\S]*\n)?[ \t]*(?:\*[ \t]*)?@test\b/;
const asAttribute = (comment) => (DOC_TEST.test(comment) ? " #[Test] " : " ");
// Per language, what its code empties and what then declares a test; a language not here is a test by its name alone (Go: its toolchain only runs *_test.go)
const DECLARES = {
  js: [null, { test: declaresScriptTest }], // a script empties nothing: its parser reads comments, literals and regular expressions as what they are
  // pytest's default python_functions and python_classes; a def right under an @pytest.fixture line is a fixture, never a test
  py: [inert(["#.*", String.raw`(?<![^\n])[ \t]*@(?:\w+\.)?fixture\b[^\n]*\n[ \t]*(?:async[ \t]+)?def\b`]), /^[ \t]*(?:async[ \t]+)?def[ \t]+test|^[ \t]*class[ \t]+Test/m],
  java: [C_LIKE, JUNIT],
  kt: [C_LIKE, JUNIT],
  // xUnit, NUnit, MSTest: anywhere in its attribute list, qualified or with its Attribute suffix ([Trait(…), Fact], [Xunit.Fact], [NUnit.Framework.TestAttribute])
  cs: [C_LIKE, /\[(?:[^\][]*?,)?\s*(?:[\w:.]+\.)?(?:Fact|Theory|Test|TestCase|TestCaseSource|TestMethod|DataTestMethod)(?:Attribute)?\s*[\](,]/],
  swift: [C_LIKE, /@Test\b|\bfunc\s+test\w*\s*\(\s*\)\s*(?:async\s+)?(?:throws\s*)?\{/], // Swift Testing; an XCTest test method takes and returns nothing
  // a # opens a comment unless it opens an attribute; PHPUnit's #[Test] anywhere in its attribute list, bare or qualified (#[\PHPUnit\Framework\Attributes\Test], #[DataProvider('cases'), Test]), a docblock's @test as well
  php: [inert([...SLASHED, String.raw`#(?!\[).*`], asAttribute), /\bfunction\s+test|#\[(?:[^\][]*?,)?\s*\\?(?:\w+\\)*Test\s*[\](,]/],
  // an example group, RSpec's describe, context or example_group, or a top-level describe or context with a block: an it or a nested describe may sit in shared_examples
  rb: [inert(["#.*"]), /\bRSpec\.(?:describe|context|example_group)\b|^(?:describe|context)\b.*(?:\bdo\b|\{)/m],
};

/** Whether a file's code declares a test of its language; a file that cannot be opened, or one of a language not listed, declares none. */
function declaresTest(projectDir, path, ext) {
  const [empty, declares] = DECLARES[ext] ?? [];
  if (!declares) return false;
  let code;
  try { code = fs.readFileSync(join(projectDir, path), "utf8"); } catch { return false; }
  return declares.test(empty ? empty(code.replaceAll(ESCAPED, " ")) : code, path);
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
