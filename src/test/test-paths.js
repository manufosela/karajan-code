// HU-6267: the one classifier of test paths. kj test's guard, kj code's contract and the size budget all read it, so a
// Go, Ruby, Swift, .NET, Dart or Python test is a test to the three of them.

// A test's own name: a dotted .test./.spec. part, a Go, Ruby or Dart *_test/*_spec stem, or a pytest test_*.py.
// The underscore forms end the stem, so my_test.config.go or latest_testing.rb stay code.
export const isTestName = (name) => name.includes(".test.") || name.includes(".spec.") || /_(test|spec)\.[^.]+$/.test(name)
  || (name.startsWith("test_") && name.endsWith(".py"));

const TEST_DIRS = new Set(["test", "tests", "Tests", "spec"]);
// Directories that only ever hold tests, wherever they are: Jest's __tests__, Android's androidTest*, a .NET *.Tests project.
const isTestOnlyDir = (dir) => dir === "__tests__" || dir.startsWith("androidTest") || /\.Tests?$/.test(dir);
const JVM_TEST_SOURCES = /(?:^|\/)src\/test\/(?:java|kotlin|scala|groovy|resources)\//;
const dirsOf = (path) => path.split("/").slice(0, -1);
// Every directory above a path, as a prefix: src/tests/fixtures/x.json gives src, src/tests and src/tests/fixtures.
export const prefixesOf = (path) => dirsOf(path).map((_, i, dirs) => dirs.slice(0, i + 1).join("/"));

/** The test/, tests/, Tests/ and spec/ directories above a path, as prefixes. */
export const testDirsAbove = (path) => prefixesOf(path).filter((prefix) => TEST_DIRS.has(prefix.split("/").at(-1)));

/** A test by convention alone: its name, a test-only directory, a JVM test source set or a top-level test directory. */
export const isConventionalTest = (path) => isTestName(path.split("/").at(-1)) || dirsOf(path).some(isTestOnlyDir)
  || JVM_TEST_SOURCES.test(path) || TEST_DIRS.has(dirsOf(path)[0]);
