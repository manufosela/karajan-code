// HU-5339: the tester's recorded tests (kj test --card) are the coder's contract. Reads it and says which files drifted.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

const contractFile = (projectDir, cardId) => join(projectDir, ".karajan", "harness", "test-contract", `${cardId}.json`);
/** A contract path kj can trust: a non-empty relative path that stays inside the project. */
export const insideProject = (path) => typeof path === "string" && path !== "" && !isAbsolute(path) && !normalize(path).startsWith("..");

const isTestName = (name) => [".test.", ".spec.", "_test.", "_spec."].some((part) => name.includes(part)) || (name.startsWith("test_") && name.endsWith(".py"));
const TEST_DIRS = new Set(["test", "tests", "Tests", "spec"]);
// Directories that only ever hold tests, wherever they are: Jest's __tests__, Android's androidTest*, a .NET *.Tests project.
const isTestOnlyDir = (dir) => dir === "__tests__" || dir.startsWith("androidTest") || /\.Tests?$/.test(dir);
const JVM_TEST_SOURCES = /(?:^|\/)src\/test\/(?:java|kotlin|scala|groovy|resources)\//;
const dirsOf = (path) => path.split("/").slice(0, -1);
// Every directory above a path, as a prefix: src/tests/fixtures/x.json gives src, src/tests and src/tests/fixtures.
const prefixesOf = (path) => dirsOf(path).map((_, i, dirs) => dirs.slice(0, i + 1).join("/"));
const testDirsAbove = (path) => prefixesOf(path).filter((prefix) => TEST_DIRS.has(prefix.split("/").at(-1)));

/** HU-5949: the tracked and the new not-ignored files that are on disk; a tracked file deleted from the tree is not one. */
export function workingTreeFiles(projectDir) {
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(listed.split("\0"))].filter((path) => path && fs.existsSync(join(projectDir, path)));
}

// The test/, tests/, Tests/ and spec/ directories the tree proves hold tests: a test-named or a contract file lies inside.
const evidenceTestDirs = (files, contract) => {
  const named = files.filter((path) => isTestName(path.split("/").at(-1)));
  const recorded = (contract?.files ?? []).map((file) => file?.path).filter(insideProject);
  return new Set([...named, ...recorded].flatMap(testDirsAbove));
};

const isCreatedTest = (path, evidence) => isTestName(path.split("/").at(-1)) || dirsOf(path).some(isTestOnlyDir)
  || JVM_TEST_SOURCES.test(path) || TEST_DIRS.has(dirsOf(path)[0]) || prefixesOf(path).some((prefix) => evidence.has(prefix));

/** HU-5953: which of the tree's files are test files, by the same rule as the created ones. */
export function testFiles(files, contract) {
  const evidence = evidenceTestDirs(files, contract);
  return files.filter((path) => isCreatedTest(path, evidence));
}

/** HU-5949: the test files the coder created: on disk now, absent from filesBefore. A file that was there is never one, and a
 * test/ inside src/ counts only when the tree proves it holds tests, so kj's own src/test/ stays production code. */
export function createdTestFiles(projectDir, filesBefore, contract) {
  const filesAfter = workingTreeFiles(projectDir);
  const created = filesAfter.filter((path) => !filesBefore.has(path));
  if (created.length === 0) return [];
  const tests = new Set(testFiles(filesAfter, contract));
  return created.filter((path) => tests.has(path));
}

/** The card's contract as kj test wrote it; null when there is none. A contract kj cannot read throws. */
export function readContract(projectDir, cardId) {
  if (!/^[\w-]+$/.test(cardId ?? "")) return null;
  const file = contractFile(projectDir, cardId);
  if (!fs.existsSync(file)) return null;
  const contract = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(contract?.files)) throw new Error(`the test contract of ${cardId} has no files list: run kj test --card ${cardId} again`);
  return contract;
}

/** The contract's paths that are missing, outside the project or no longer hold their recorded hash. */
export function contractDrift(projectDir, contract) {
  return contract.files.filter(({ path, sha256 }) => {
    if (!insideProject(path)) return true;
    const file = join(projectDir, path);
    if (!fs.existsSync(file)) return true;
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== sha256;
  }).map((f) => String(f.path));
}

/** The coder prompt's section naming the tests it must make pass and never touch. */
export function contractSection(contract) {
  const provider = contract.ranBy ?? contract.tester?.provider ?? "unknown";
  const listed = contract.files.map((f) => `- ${f.path}`).join("\n");
  return `## Tester's tests\nThe tester (${provider}) wrote these tests; they are the contract: make them pass; never edit, move or delete them.\nTests are the tester's: write no new test file; a behaviour they leave uncovered reaches the tester with kj test --card ${contract.card} --retry.\n${listed}`;
}
